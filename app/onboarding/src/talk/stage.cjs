/**
 * The part of Hold to talk that needs a screen: one small window that never takes the keyboard. It shows the mark, and the
 * microphone and the loudspeaker live in it, so what is recorded and what is shown cannot come apart. The microphone may
 * be opened only between start and stop; if the window does not say in time that it closed it, the window is ended.
 */
const { BrowserWindow, globalShortcut, ipcMain, screen, session } = require('electron');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Mic } = require('./mic.cjs');
const { Track } = require('./track.cjs');
const { t, isRtl } = require('../../ui/i18n.js');

const SHOWN = { sent: 1200, note: 4500 };
/** Escape in the program in front, together with the key that is held. On Windows the key program takes it while the key is held. */
const ESCAPES = { held: process.platform === 'darwin' ? ['Escape', 'Alt+Escape', 'Command+Escape'] : [], sounding: ['Escape'] };
const markUrl = pathToFileURL(path.join(__dirname, '../../ui/mark.html')).href;
const mac = process.platform === 'darwin';
/** Whether this Mac's sound is off, so an answer would play to nobody. What cannot be told counts as on. */
const isMuted = () => !mac ? Promise.resolve(false) : new Promise((ok) => execFile('/usr/bin/osascript', ['-e', 'set v to (get volume settings)', '-e', '((output muted of v) as text) & " " & ((output volume of v) as text)'], { timeout: 1500 }, (_e, out) => ok(/^true | 0$/.test(String(out ?? '').trim()))));

/**
 * agent        the name on the mark           stopAnswer   its stop button
 * sounds       of an answer: it is sounding, waiting (it stands still) or over. The mark follows the same word.
 * micLost      the microphone closed by itself
 */
function createStage({ outbox, language, agent, stopAnswer, sounds, micLost }) {
  let win = null, wanted = false, playing = null, hide = null, shown = false, loaded = null;
  let said = { is: 'none' }, sound = 'over';
  const say = (type, more = {}) => { if (win && !win.isDestroyed()) loaded.then(() => { if (!win?.isDestroyed()) win?.webContents.send('mark', { type, ...more }); }); };

  const mic = new Mic({ say, add: (id, bytes) => outbox().add(id, bytes), end: again, lost: micLost, torn: (id) => outbox().tear(id, 'interrupted') });

  function make() {
    const ses = session.fromPartition('ahi-talk'); // in memory only
    const may = (permission, url) => permission === 'media' && mic.mayBeOpen && url === markUrl;
    ses.setPermissionRequestHandler((wc, permission, answer, about) => answer(may(permission, about.requestingUrl || wc.getURL()) && (about.mediaTypes ?? []).every((k) => k === 'audio')));
    ses.setPermissionCheckHandler((wc, permission) => may(permission, wc?.getURL()));
    const w = win = new BrowserWindow({
      width: 320, height: 68, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, title: 'AHI', ...(mac ? { type: 'panel' } : {}),
      webPreferences: { session: ses, preload: path.join(__dirname, 'mark-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    if (mac) w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    w.setIgnoreMouseEvents(true);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.on('render-process-gone', () => { if (win === w) again(); });
    loaded = w.loadURL(markUrl).catch(() => {});
  }
  function drop() {
    const w = win;
    win = null;
    shown = false;
    said = { is: 'none' };
    clearTimeout(hide);
    if (w && !w.isDestroyed()) w.destroy(); // whatever it had open is closed with it
    mic.gone();
    played('no');
  }
  function again() {
    drop();
    if (wanted) make();
  }
  function played(how) {
    const done = playing?.done;
    playing = null;
    sounding('over');
    done?.(how);
  }
  function sounding(is) {
    if (is === sound) return;
    sound = is;
    sounds(is);
    paint();
  }
  /** An answer that is not over has its stop button, and a note shares the mark with it. */
  function paint() {
    if (!win || win.isDestroyed()) return;
    const l = language(), name = agent(), answer = sound !== 'over' && said.is !== 'recording', is = answer ? 'speaking' : said.is;
    const words = said.is === 'note' ? t(l, `talk.note.${said.word}`) : { recording: t(l, 'talk.mark.listening'), sent: t(l, 'talk.mark.sent', { name }), speaking: name, none: '' }[is];
    const aside = is === 'recording' ? t(l, 'talk.mark.escape') : answer && sound === 'sounding' && taken.has('Escape') ? t(l, 'talk.mark.escapeStops') : '';
    shown = is !== 'none';
    if (!shown) win.hide();
    win.setIgnoreMouseEvents(!answer); // clicks go through to what is below, except on the stop button
    say('mark', { is, sound, long: said.is === 'note', words, aside, stop: t(l, 'talk.mark.stop', { name }), rtl: isRtl(l), lang: l });
  }

  ipcMain.on('mark', (event, m) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== markUrl) return;
    if (m.type === 'sound' && m.bytes instanceof Uint8Array) mic.sound(m.id, m.bytes);
    else if (m.type === 'mic-closed') mic.closed(m.id, Number.isFinite(m.seconds) ? m.seconds : null);
    else if (m.type === 'played' && m.n === playing?.n) played(['end', 'enough'].includes(m.how) ? m.how : 'no');
    else if (m.type === 'sounds' && m.n === playing?.n) sounding(m.is === 'sounding' ? 'sounding' : 'waiting');
    else if (m.type === 'dry' && m.n === playing?.n) playing.dry();
    else if (m.type === 'stop') stopAnswer();
    else if (m.type === 'size' && shown) place(Math.min(Math.ceil(m.width), 640), Math.min(Math.ceil(m.height), 200));
  });

  function place(width, height) {
    const { x, y, width: w, height: h } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    win.setBounds({ x: Math.round(x + (w - width) / 2), y: Math.round(y + h - height - 16), width, height });
    win.showInactive();
  }
  /** Escape as it is ours now: what the system gave us, and what to do when it is pressed. */
  const taken = new Set();
  let pressed = () => {}, count = 0, paused = false;
  return {
    mic,
    speaker: {
      async play(what, dry) {
        const n = ++count, how = new Promise((done) => { playing = { n, done, dry, begun: false }; });
        sounding('waiting'); // it can be stopped from its first moment
        const muted = await isMuted();
        if (playing?.n !== n) return how; // stopped meanwhile
        if (muted) played('no');
        else {
          playing.begun = true;
          if (what instanceof Track) {
            say('play', { n, rate: what.rate, paused });
            what.feed({ more: (bytes) => say('more', { n, bytes }), whole: () => say('whole', { n }) });
          } else say('play', { n, note: what, paused });
        }
        return how;
      },
      pause() { paused = true; say('pause'); },
      resume() { paused = false; say('resume'); },
      /** One that has not begun was not heard. */
      stop() { paused = false; if (playing?.begun) say('stop'); else played('no'); },
    },
    mark(is, word) {
      clearTimeout(hide);
      said = { is, word };
      paint();
      if (SHOWN[is]) hide = setTimeout(() => { said = { is: 'none' }; paint(); if (!wanted) drop(); }, SHOWN[is]);
    },
    show(on) {
      wanted = on;
      if (on && !win) make();
      if (!on && said.is !== 'note') drop(); // the last thing it says stays to be read
    },
    /** `when`: held, sounding, or null. Taken from the program in front then, and at no other time. The system can refuse it. */
    escape(when, then) {
      pressed = then;
      const wanted = ESCAPES[when] ?? [], had = taken.has('Escape');
      for (const keys of taken) if (!wanted.includes(keys)) { globalShortcut.unregister(keys); taken.delete(keys); }
      for (const keys of wanted) if (!taken.has(keys) && globalShortcut.register(keys, () => pressed())) taken.add(keys);
      if (had !== taken.has('Escape')) paint();
    },
    end() { wanted = false; drop(); },
  };
}
module.exports = { createStage };
