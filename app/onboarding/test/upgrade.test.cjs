// The upgrade path, the 0.2.6 gate: an owner who finished setup on 0.2.5 (home in "Desktop\My AI\AHI", his own
// secrets\*.ps1, MCP servers in the Claude provider home's .claude.json and an allow list in its settings.json)
// installs this version over it. The installer keeps the app's own data folder ("AHI Setup", where setup.json lives:
// electron-builder's uninstaller never deletes app data on an update) and the home is outside the app, so this is
// what the new version then does with what 0.2.5 left: it must open AHI, never setup, and change nothing of his.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { SetupService } = require('../src/service.cjs');
const { firstWindow } = require('../src/desktop.cjs');
const { isInsideDir } = require('../src/system.cjs');

const repo = path.resolve(__dirname, '../../..');
const serverDir = path.resolve(__dirname, '../..');
const runner = async (_c, args) => ({ code: 0, out: args.includes('status') ? '{"loggedIn":true}\n' : 'AHI_READY' });

/** v0.2.5's own setup code from the release tag; null when this checkout has no tag (a shallow CI clone). */
function release025(dir) {
  if (spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', 'v0.2.5^{commit}'], { stdio: 'ignore' }).status !== 0) return null;
  execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['-C', repo, 'archive', 'v0.2.5', 'app/onboarding/src', 'app/onboarding/ui']) });
  return require(path.join(dir, 'app/onboarding/src/service.cjs')).SetupService;
}

async function seed(dir, version) {
  const s = path.join(dir, `seed-${version}`);
  await fs.mkdir(path.join(s, 'agents', 'soul'), { recursive: true });
  await fs.mkdir(path.join(s, 'mission-control'), { recursive: true });
  await fs.writeFile(path.join(s, 'agents', 'soul', 'MICHAEL.md'), `# Michael (${version})\n- **{{USER_NAME}}**, your human\n`);
  await fs.writeFile(path.join(s, 'agents', 'soul', 'NESHAMA.md'), `Neshama (${version}).\n`);
  await fs.writeFile(path.join(s, 'agents', 'soul', 'AHI-FOUNDATION.md'), `Foundation (${version}).\n`);
  await fs.writeFile(path.join(s, 'mission-control', 'TODO.md'), `# Todo (${version})\n`);
  return s;
}

/** Every file under dir, by its sha256. */
async function snapshot(dir) {
  const out = {};
  const walk = async (d) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out[path.relative(dir, p).split(path.sep).join('/')] = crypto.createHash('sha256').update(await fs.readFile(p)).digest('hex');
    }
  };
  await walk(dir);
  return out;
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// What the owner added by hand after setup: nothing AHI made, so nothing AHI may change.
const OWN = {
  'AHI_OS/secrets/openai.ps1': "$env:OPENAI_API_KEY = 'placeholder-not-a-key'\r\n",
  'AHI_OS/secrets/voice.ps1': "$env:ELEVENLABS_API_KEY = 'placeholder-not-a-key'\r\n",
  'AHI_OS/providers/claude/.claude.json': JSON.stringify({ mcpServers: { files: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:\\Users\\דנה\\Desktop\\My AI\\AHI\\Personal'] } } }, null, 2),
  'AHI_OS/providers/claude/.claude/settings.json': JSON.stringify({ permissions: { allow: ['Bash(python3 "C:/Users/דנה/Desktop/My AI/AHI/AHI_OS/skills/*)', 'WebFetch(domain:example.org)'] } }, null, 2),
  'Personal/notes.md': '# My notes\n',
};

test('an owner who finished setup on 0.2.5 installs this version over it: AHI opens, setup never shows, nothing of his changes', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-upgrade-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'v0.2.5'));
  // Without the tag (CI checks out one commit, on Windows too) the finished home is made by this version's own setup:
  // setup.json and the home are the same format, so everything below still runs; only the 0.2.5 bug line needs the tag.
  const released = release025(path.join(dir, 'v0.2.5'));
  if (!released) t.diagnostic('no v0.2.5 tag in this checkout: the finished home is made by this version\'s setup');
  const Release025 = released || SetupService;

  const user = path.join(dir, 'Users', 'דנה');
  const desktop = path.join(user, 'Desktop', 'My AI');
  const dataDir = path.join(user, 'AppData', 'Roaming', 'AHI Setup');
  await fs.mkdir(desktop, { recursive: true });
  const port = await freePort();

  // 0.2.5, by its own released code: setup finished in Hebrew (souls, the owner's key, the hidden OS folder).
  const old = new Release025({ dataDir, chooseFolder: async () => desktop, openExternal: async () => {}, runner, ahi: { serverDir, seed: await seed(dir, '0.2.5'), port } });
  await old.init();
  await old.patch({ owner: 'Dana', workspace: 'My AHI', language: 'he' });
  await old.prepareFolder();
  await old.verifyProvider('claude');
  await old.complete();
  assert.equal(old.state.completed, true);
  const home = path.join(desktop, 'AHI');
  assert.equal(old.state.root, await fs.realpath(home));

  // Then he set things up by hand, and edited Michael's soul.
  for (const [rel, body] of Object.entries(OWN)) {
    const file = path.join(home, ...rel.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, body);
  }
  await fs.appendFile(path.join(home, 'AHI_OS', 'agents', 'soul', 'MICHAEL.md'), '\nDana: answer me in Hebrew.\n');
  const before = await snapshot(home);
  const setupBefore = JSON.parse(await fs.readFile(path.join(dataDir, 'setup.json'), 'utf8'));
  // The bug this version fixes, on the released code: looking around Setup from the tray re-saves the name on every
  // click, and that alone marked setup unfinished, so the next start showed the setup screens.
  if (released) {
    const copy = path.join(dir, 'copy-of-app-data');
    await fs.cp(dataDir, copy, { recursive: true });
    const looked = new released({ dataDir: copy, runner });
    await looked.init();
    await looked.patch({ owner: 'Dana', workspace: 'My AHI' });
    assert.equal(looked.state.completed, false, '0.2.5: an unchanged name re-saved reopened setup');
    // ...and that saved state is repaired by this version: the same setup, finished with these same answers.
    const repaired = new SetupService({ dataDir: copy, runner, ahi: { serverDir, seed: path.join(dir, 'seed-0.2.5'), port } });
    await repaired.init();
    assert.equal(repaired.state.completed, true, 'a 0.2.5 setup left unfinished by looking around is finished again');
    assert.equal(firstWindow({ completed: repaired.state.completed, hiddenStart: false }), 'start');
  }

  // 0.2.6 installed over it: the same app data folder, a newer bundled seed.
  const app = new SetupService({ dataDir, chooseFolder: async () => assert.fail('setup must not ask for a folder again'), openExternal: async () => {}, runner, ahi: { serverDir, seed: await seed(dir, '0.2.6'), port } });
  await app.init();
  assert.equal(firstWindow({ completed: app.state.completed, hiddenStart: false }), 'start', 'the start screen, which opens his chat');
  assert.equal(firstWindow({ completed: app.state.completed, hiddenStart: true }), 'hidden', 'at login: AHI starts hidden, no setup');
  assert.equal(firstWindow({ completed: false, hiddenStart: false }), 'setup', 'only an unfinished setup shows the setup screens');
  assert.equal(app.language, 'he');

  // He opens Setup from the tray and looks around: nothing changed, so it stays finished.
  await app.patch({ owner: 'Dana', workspace: 'My AHI' });
  await app.patch({ language: 'he' });
  await app.navigate('space');
  assert.equal(app.state.completed, true, 'looking at setup does not reopen it');
  // ...and presses Finish again: the newer seed goes in only where nothing is.
  await app.complete();
  assert.equal(app.state.completed, true);

  // The real 0.2.6 server starts on his home, and his key signs him into his chat.
  if (existsSync(path.join(serverDir, 'dist', 'index.js'))) {
    try {
      const url = new URL(await app.ensureAhi());
      url.hostname = '127.0.0.1';
      const login = await fetch(new URL('ui/login', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: await app.ownerToken() }), redirect: 'error' });
      assert.equal(login.status, 200);
      const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const session = await (await fetch(new URL('ui/session', url), { headers: { cookie } })).json();
      assert.equal(session.user.name, 'Dana');
      assert.equal(session.user.language, 'he');
      assert.equal((await fetch(url, { headers: { cookie } })).status, 200, 'the app itself loads');
      t.diagnostic(`the 0.2.6 server started on the 0.2.5 home and signed ${session.user.name} in (${url.host})`);
    } finally {
      await app.stopAhi();
    }
    // The server's own Claude settings go to AHI's state folder, never the provider home's settings.json.
    assert.ok(existsSync(path.join(home, 'AHI_OS', 'state', 'claude-settings.json')));
  } else t.diagnostic('dist/ not built: the server start was not exercised');

  // Nothing he had changed: every file that existed before is byte for byte the same. The one exception is AHI
  // Setup's own finish record, rewritten by the second Finish (no secrets, never the owner's).
  const after = await snapshot(home);
  const changed = Object.keys(before).filter((rel) => rel !== 'AHI_OS/setup-handoff.json' && after[rel] !== before[rel]);
  assert.deepEqual(changed, [], 'files changed by the update');
  for (const rel of Object.keys(OWN)) assert.equal(readFileSync(path.join(home, ...rel.split('/')), 'utf8'), OWN[rel]);
  assert.match(readFileSync(path.join(home, 'AHI_OS', 'agents', 'soul', 'MICHAEL.md'), 'utf8'), /\(0\.2\.5\)[\s\S]*answer me in Hebrew/);
  const setupAfter = JSON.parse(await fs.readFile(path.join(dataDir, 'setup.json'), 'utf8'));
  for (const key of ['id', 'root', 'owner', 'workspace', 'language', 'brain', 'completed']) assert.deepEqual(setupAfter[key], setupBefore[key], `setup.json ${key}`);
});

test('only a real change to a finished setup makes a new finish necessary', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-patch-'));
  try {
    await fs.mkdir(path.join(dir, 'home'));
    const s = new SetupService({ dataDir: path.join(dir, 'state'), chooseFolder: async () => path.join(dir, 'home'), runner });
    await s.init();
    await s.patch({ owner: 'Alex', workspace: 'My AHI', selected: ['claude'], connections: ['gmail'] });
    await s.prepareFolder();
    await s.verifyProvider('claude');
    await s.complete();
    await s.patch({ owner: 'Alex', workspace: 'My AHI', selected: ['claude'], connections: ['gmail'], brain: 'claude', language: 'en' });
    assert.equal(s.state.completed, true, 'the same answers again');
    await s.patch({ language: 'he' });
    assert.equal(s.state.completed, true, 'the language follows Settings');
    await s.patch({ connections: ['gmail', 'calendar'] });
    assert.equal(s.state.completed, false, 'a new connection needs a new finish');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a setup saved unfinished is repaired only when its own home recorded this exact finish', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-repair-'));
  try {
    await fs.mkdir(path.join(dir, 'home'));
    const dataDir = path.join(dir, 'state');
    const s = new SetupService({ dataDir, chooseFolder: async () => path.join(dir, 'home'), runner });
    await s.init();
    await s.patch({ owner: 'Alex', workspace: 'My AHI', connections: ['gmail'] });
    await s.prepareFolder();
    await s.verifyProvider('claude');
    await s.complete();
    const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'setup.json'), 'utf8'));
    const reopen = async (state) => { await fs.writeFile(path.join(dataDir, 'setup.json'), JSON.stringify(state)); const again = new SetupService({ dataDir, runner }); await again.init(); return again.state.completed; };
    assert.equal(await reopen({ ...saved, completed: false }), true, 'the 0.2.5 case: same answers, same home');
    assert.equal(await reopen({ ...saved, completed: false, connections: ['gmail', 'calendar'] }), false, 'an answer changed since the finish');
    assert.equal(await reopen({ ...saved, completed: false, id: 'another-setup' }), false, 'the home belongs to another setup');
    assert.equal(await reopen({ ...saved, completed: false, providers: {} }), false, 'Claude not verified');
    await fs.rm(path.join(saved.root, 'AHI_OS', 'setup-handoff.json'));
    assert.equal(await reopen({ ...saved, completed: false }), false, 'never finished');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('setup never puts the owner\'s home inside the app\'s own folder, which an update deletes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-appdir-'));
  try {
    const appDir = path.join(dir, 'Programs', 'AHI');
    await fs.mkdir(path.join(appDir, 'resources'), { recursive: true });
    for (const picked of [path.join(appDir, 'resources'), appDir]) {
      const s = new SetupService({ dataDir: path.join(dir, 'state', path.basename(picked)), chooseFolder: async () => picked, runner, appDir });
      await s.init();
      await s.patch({ owner: 'Alex', workspace: 'My AHI' });
      await assert.rejects(s.prepareFolder(), /installed in|not empty|already data/);
      assert.equal(s.state.root, null);
    }
    assert.deepEqual(await fs.readdir(path.join(appDir, 'resources')), [], 'nothing was made there');
    const ok = new SetupService({ dataDir: path.join(dir, 'state', 'ok'), chooseFolder: async () => dir, runner, appDir });
    await ok.init();
    await ok.patch({ owner: 'Alex', workspace: 'My AHI' });
    await ok.prepareFolder();
    assert.equal(ok.state.root, await fs.realpath(path.join(dir, 'AHI')));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
  // The containment is Windows-correct: either slash, either drive-letter case, another drive.
  const w = path.win32;
  assert.equal(isInsideDir('C:\\Program Files\\AHI', 'c:\\program files\\ahi\\resources\\AHI', w), true);
  assert.equal(isInsideDir('C:\\Users\\דנה\\Desktop\\My AI\\AHI', 'C:/Users/דנה/Desktop/My AI/AHI', w), true);
  assert.equal(isInsideDir('C:\\Program Files\\AHI', 'C:\\Program Files\\AHI Setup\\x', w), false);
  assert.equal(isInsideDir('C:\\Program Files\\AHI', 'D:\\Program Files\\AHI', w), false);
});

// The Windows installer (build/installer.nsh). electron-builder removes an install with RMDir /r on the whole install
// folder (the old version's uninstaller on every update, and uninstalling). Up to 0.2.5 that folder could be chosen
// and a home could sit inside it, at any depth. From 0.2.6 it cannot be chosen; for older installs, a folder holding a
// home anywhere below loses only the app's own files, by name, checked at the moment of removal.
const nsh = readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8');
const macro = (text, name) => (new RegExp(`!macro ${name}(?: [A-Z]+)?\\r?\\n([\\s\\S]*?)\\n!macroend`).exec(text) || [])[1] || '';
const template = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis');
const words = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean);

test('from 0.2.6 the install folder cannot be chosen, so no new home can land inside it', () => {
  const nsis = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).build.nsis;
  assert.equal(nsis.allowToChangeInstallationDirectory, false);
  assert.notEqual(nsis.perMachine, true, 'per-user by default');
});

test('the installer and uninstaller remove only the app\'s own files wherever a home is below, at the moment of removal', () => {
  // The markers are the files setup writes into every home (service.cjs prepareFolder).
  const service = readFileSync(path.join(__dirname, '..', 'src', 'service.cjs'), 'utf8');
  assert.match(service, /path\.join\(root,'AHI_OS','setup-owner\.json'\)/);
  assert.match(service, /path\.join\(root,'\.ahi-setup-claim'\)/);
  const find = macro(nsh, 'ahiHomeUnderFunction');
  assert.ok(find.includes('${FileExists} "$R2\\.ahi-setup-claim"') && find.includes('${FileExists} "$R2\\AHI_OS\\setup-owner.json"'), 'either marker');
  assert.match(find, /FindFirst[\s\S]*Call \$\{PREFIX\}ahiHomeUnder[\s\S]*FindNext/, 'searches every folder below');
  assert.match(find, /\$\{ElseIf\} \$R1 > 0\s+IntOp \$R5 \$R1 - 1/, 'to a bounded depth');

  // The app's own files: two named folders, named files, *.pak and *.dll. Never the folder, never anything else.
  const remove = words(macro(nsh, 'ahiRemoveAppFiles'));
  assert.deepEqual(remove.filter((l) => l.startsWith('RMDir')), ['RMDir /r "${DIR}\\resources"', 'RMDir /r "${DIR}\\locales"']);
  for (const l of remove.filter((x) => x.startsWith('Delete'))) assert.match(l, /^Delete "\$\{DIR\}\\(?:[A-Za-z0-9 _.-]+\.(?:exe|ico|dat|bin|json|txt|html)|\*\.pak|\*\.dll)"$/, l);
  assert.equal(remove.length, remove.filter((l) => /^(RMDir|Delete) /.test(l)).length, 'nothing but removals by name');
  // Everything an install of this app holds (Electron 45's Windows files, as electron-builder unpacks them, plus the
  // uninstaller and its icon) is on that list, so nothing the new version dropped is left to load.
  const covered = (name) => remove.some((l) => { const m = /"\$\{DIR\}\\(.+)"$/.exec(l); return m && (m[1] === name || (m[1].startsWith('*') && name.endsWith(m[1].slice(1)))); });
  for (const name of ['AHI.exe', 'Uninstall AHI.exe', 'uninstallerIcon.ico', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'resources.pak', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'electron_wer.dll', 'ffmpeg.dll', 'vk_swiftshader.dll', 'vulkan-1.dll', 'icudtl.dat', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader_icd.json', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'locales', 'resources']) assert.ok(covered(name), `${name} is removed`);
  assert.doesNotMatch(nsh, /AHI_OS"|\\Personal|\\Work/, 'never names the owner\'s folders');
  assert.match(macro(nsh, 'ahiFilesInUse'), /MessageBox MB_OK\|MB_ICONSTOP "AHI could not remove[^"]*\$\\r\$\\n\$\\r\$\\nAHI לא הצליחה להסיר[^"]*" \/SD IDOK/, 'English and Hebrew');

  // Installing over an older install: a section (it runs only once installing proceeds, never on Cancel), before the
  // template's "install" section; registry untouched unless the app's files are really gone.
  const header = macro(nsh, 'customHeader');
  assert.match(header, /Section "-ahiKeepHomes"[\s\S]*ahiKeepHomeIn SHELL_CONTEXT[\s\S]*\$installMode == "all"[\s\S]*ahiKeepHomeIn HKCU[\s\S]*SectionEnd/);
  assert.doesNotMatch(nsh, /!macro customInit|!macro customUnInit|!macro customUnInstallCheck/, 'nothing changes before installing proceeds');
  const keep = macro(nsh, 'ahiKeepHomeIn');
  const at = (needle) => { const i = keep.indexOf(needle); assert.ok(i >= 0, needle); return i; };
  assert.ok(at('ReadRegStr $R9 ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation') < at('Call ahiHomeUnder'));
  assert.ok(at('Push 5') < at('Call ahiHomeUnder'));
  assert.ok(at('Call ahiHomeUnder') < at('!insertmacro ahiRemoveAppFiles $R9'));
  assert.ok(at('!insertmacro ahiAppFilesLeft $R9') < at('!insertmacro ahiFilesInUse "$R9"'));
  assert.ok(at('Quit') < at('DeleteRegKey ${ROOT} "${UNINSTALL_REGISTRY_KEY}"'), 'a file in use stops before the registry changes');
  for (const k of ['UNINSTALL_REGISTRY_KEY', 'UNINSTALL_REGISTRY_KEY_2', 'INSTALL_REGISTRY_KEY']) assert.ok(keep.includes(`DeleteRegKey \${ROOT} "\${${k}}"`), `${k}: UninstallString and QuietUninstallString go with the key`);

  // Uninstalling: checked inside the removal itself, with the final $INSTDIR.
  const removeFiles = macro(nsh, 'customRemoveFiles');
  assert.match(removeFiles, /^\s*Push \$INSTDIR\s+Push 5\s+Call un\.ahiHomeUnder\s+\$\{if\} \$R0 == "1"/);
  const own = removeFiles.slice(0, removeFiles.indexOf('${else}'));
  assert.doesNotMatch(own, /RMDir/);
  assert.match(own, /ahiAppFilesLeft \$INSTDIR[\s\S]*ahiFilesInUse "\$INSTDIR"[\s\S]*Abort/);
});

// Where these hooks run, read from the electron-builder template this app is built with (absent in a checkout
// without the setup app's packages).
test('electron-builder runs the hooks where the installer relies on them', { skip: !existsSync(template) && 'electron-builder is not installed here' }, () => {
  const read = (f) => readFileSync(path.join(template, f), 'utf8');
  const before = (text, a, b, why) => { const i = text.indexOf(a), j = text.indexOf(b); assert.ok(i >= 0 && j > i, why || `${a} before ${b}`); };
  // installer.nsh is included before the template; customHeader is expanded after the install-mode variables exist
  // and before the "install" section, so our section runs first; uninstaller.nsh comes after it.
  const main = read('installer.nsi');
  before(main, '!include "multiUser.nsh"', '!insertmacro customHeader');
  before(main, '!insertmacro customHeader', 'Section "install"');
  before(main, 'Section "install"', '!include "installSection.nsh"');
  before(main, '!insertmacro customHeader', '!include "uninstaller.nsh"');
  assert.match(read('multiUser.nsh'), /Var installMode/);
  // The install section closes the app, runs the old uninstaller (none without an UninstallString), then copies.
  const section = read('installSection.nsh');
  before(section, '!insertmacro uninstallOldVersion SHELL_CONTEXT', '!insertmacro installApplicationFiles');
  assert.match(section, /\$\{if\} \$installMode == "all"\r?\n\s*!insertmacro uninstallOldVersion HKEY_CURRENT_USER/, 'the same hives as ahiKeepHomes');
  const util = read(path.join('include', 'installUtil.nsh'));
  assert.match(util, /readReg \$uninstallString "\$rootKey" "\$\{UNINSTALL_REGISTRY_KEY\}" UninstallString\r?\n\s*\$\{if\} \$uninstallString == ""[\s\S]*?UNINSTALL_REGISTRY_KEY_2[\s\S]*?\$\{if\} \$uninstallString == ""\r?\n\s*ClearErrors\r?\n\s*Return/);
  // The uninstaller: customRemoveFiles IS the removal, after the mode page and app check, so its $INSTDIR is final.
  const un = read('uninstaller.nsh');
  const unSection = /Section "un\.\$\{UNINSTALL_SECTION_NAME\}"\r?\n([\s\S]*?)SectionEnd/.exec(un)[1];
  assert.match(unSection, /!ifmacrodef customRemoveFiles\r?\n\s*!insertmacro customRemoveFiles\r?\n\s*!else\r?\n([\s\S]*?)\r?\n\s*!endif/);
  const theirs = words(/!ifmacrodef customRemoveFiles\r?\n\s*!insertmacro customRemoveFiles\r?\n\s*!else\r?\n([\s\S]*?)\r?\n\s*!endif/.exec(unSection)[1]);
  const removeFiles = macro(nsh, 'customRemoveFiles');
  const ours = words(removeFiles.slice(removeFiles.indexOf('${else}') + '${else}'.length, removeFiles.lastIndexOf('${endif}')));
  assert.deepEqual(ours, theirs, 'with no home below, electron-builder\'s own removal, word for word');
});
