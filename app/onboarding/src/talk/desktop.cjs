/** Hold to talk inside the AHI app: the parts it is made of, and its own small window. That window may ask for what is in
 * `CALLS` and nothing else; AHI's own pages can only ask for it to be opened, through AHI Setup's private line. */
const { BrowserWindow, app, ipcMain, powerMonitor, safeStorage, shell, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { HoldToTalk } = require('./index.cjs');
const { createStage } = require('./stage.cjs');

const talkUrl = pathToFileURL(path.join(__dirname, '../../ui/talk.html')).href;
const mac = process.platform === 'darwin';
const SETTINGS = mac
  ? { mic: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone', keys: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent' }
  : { mic: 'ms-settings:privacy-microphone' };
const micAccess = () => {
  const s = systemPreferences.getMediaAccessStatus('microphone');
  return s === 'denied' || s === 'restricted' ? 'denied' : s === 'not-determined' && mac ? 'unknown' : 'granted';
};

/** runtime: the folder of the programs that come with the app. here, openVoice, onSwitch: see main.cjs. */
function createTalk({ dir, runtime, language, here, canOpenVoice, openVoice, onSwitch, log }) {
  const file = path.join(runtime, process.platform === 'win32' ? 'hold-key.exe' : 'hold-key');
  let win = null;
  const stage = createStage({ outbox: () => talk.outbox, language, agent: () => talk.agent?.name ?? '', stopAnswer: () => talk.hush(), sounds: (is) => talk.sounds(is), micLost: () => talk.hold.interrupt() });
  const talk = new HoldToTalk({
    dir, version: app.getVersion(), program: fs.existsSync(file) ? file : null, stage, here, log,
    seal: { can: () => safeStorage.isEncryptionAvailable(), close: (s) => safeStorage.encryptString(s).toString('base64'), open: (s) => safeStorage.decryptString(Buffer.from(s, 'base64')) },
    access: { mic: micAccess, askMic: () => systemPreferences.askForMediaAccess('microphone'), openMic: () => shell.openExternal(SETTINGS.mic), openKeys: () => shell.openExternal(SETTINGS.keys) },
    changed: () => { if (win && !win.isDestroyed()) win.webContents.send('talk'); },
  });
  const CALLS = {
    get: () => talk.view(), look: () => talk.look(),
    on: () => talk.turnOn(), off: () => talk.turnOff(), key: (k) => talk.setKey(k), mic: () => talk.askMic(), keys: () => talk.askKeys(),
    'sign-in': (a) => talk.signInTo(a), voice: async () => { if (canOpenVoice()) await openVoice(); return talk.view(); }, send: (id) => talk.send(id), delete: (id) => talk.remove(id),
  };
  ipcMain.handle('talk', async (event, what, arg) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== talkUrl || !Object.hasOwn(CALLS, what)) throw Error('Untrusted window.');
    const v = await CALLS[what](arg);
    if (what === 'on' || what === 'off') await onSwitch();
    return { ...v, lang: language(), canOpenVoice: canOpenVoice() };
  });
  if (talk.available) for (const [event, why, on] of [['suspend', 'asleep', true], ['resume', 'asleep', false], ['lock-screen', 'locked', true], ['unlock-screen', 'locked', false], ['user-did-resign-active', 'switched', true], ['user-did-become-active', 'switched', false]]) powerMonitor.on(event, () => talk.shutFor(why, on));

  return {
    get available() { return talk.available; },
    get on() { return talk.on; },
    look: () => talk.look(),
    away: () => talk.away(),
    view: () => talk.view(),
    hush: () => talk.hush(),
    /** Quitting: the microphone closes and what was said is kept. */
    async end() { await talk.stop(); stage.end(); },
    open() {
      if (!talk.available) return;
      if (win && !win.isDestroyed()) { win.show(); win.focus(); return; }
      win = new BrowserWindow({
        width: 660, height: 820, minWidth: 420, minHeight: 480, backgroundColor: '#fffbf1', title: 'AHI', autoHideMenuBar: true,
        webPreferences: { preload: path.join(__dirname, 'talk-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      win.on('closed', () => { win = null; });
      void win.loadURL(talkUrl);
    },
  };
}
module.exports = { createTalk };
