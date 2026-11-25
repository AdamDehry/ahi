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

// The Windows installer (build/installer.nsh): an update runs the OLD version's uninstaller, which deletes the whole
// install folder. When the owner's home IS that folder (an app installed into "Desktop\My AI" lands in
// "Desktop\My AI\AHI"), the old uninstaller is never run, the app's own code folders are replaced, and uninstalling
// refuses instead of deleting the home.
const nsh = readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8');
const macro = (text, name) => (new RegExp(`!macro ${name}(?: [A-Z]+)?\\r?\\n([\\s\\S]*?)!macroend`).exec(text) || [])[1] || '';
const template = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis');
const MARKER = 'AHI_OS\\setup-owner.json';

test('the Windows installer never runs an uninstaller over the owner\'s home, and refuses to uninstall it', () => {
  // The marker is the file setup writes into every home it makes (service.cjs prepareFolder).
  assert.match(readFileSync(path.join(__dirname, '..', 'src', 'service.cjs'), 'utf8'), /path\.join\(root,'AHI_OS','setup-owner\.json'\)/);
  const keep = macro(nsh, 'ahiKeepHomeIn');
  assert.match(keep, /ReadRegStr \$R9 \$\{ROOT\} "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation/, 'the earlier install\'s folder, from the registry');
  assert.ok(keep.includes(`\${FileExists} "$R9\\${MARKER}"`));
  assert.match(keep, /DeleteRegValue \$\{ROOT\} "\$\{UNINSTALL_REGISTRY_KEY\}" UninstallString/);
  assert.match(keep, /DeleteRegValue \$\{ROOT\} "\$\{UNINSTALL_REGISTRY_KEY_2\}" UninstallString/);
  const init = macro(nsh, 'customInit');
  assert.match(init, /ahiKeepHomeIn HKCU[\s\S]*ahiKeepHomeIn HKLM/, 'both hives: per-user and per-machine installs');
  for (const m of [keep, init]) assert.doesNotMatch(m, /RMDir|Delete /);

  const check = macro(nsh, 'customUnInstallCheck');
  const clear = check.slice(check.indexOf(`\${if} \${FileExists} "$INSTDIR\\${MARKER}"`));
  assert.ok(clear.includes('${andIf} ${FileExists} "$INSTDIR\\resources\\app.asar"'), 'only over an app that is really there');
  assert.deepEqual(clear.match(/RMDir[^\n]*/g), ['RMDir /r "$INSTDIR\\resources"', 'RMDir /r "$INSTDIR\\locales"'], 'only the app\'s own folders');

  const unInit = macro(nsh, 'customUnInit');
  assert.ok(unInit.includes(`\${FileExists} "$INSTDIR\\${MARKER}"`));
  assert.match(unInit, /MessageBox MB_OK\|MB_ICONSTOP "Your AHI folder[^"]*\$\\r\$\\n\$\\r\$\\nתיקיית ה-AHI שלכם[^"]*" \/SD IDOK\r?\n\s*Quit/, 'English and Hebrew, silent too, before anything is removed');
});

// Where these hooks run, read from the electron-builder template this app is built with (absent in a checkout
// without the setup app's packages).
test('electron-builder runs the hooks where the installer relies on them', { skip: !existsSync(template) && 'electron-builder is not installed here' }, () => {
  const read = (f) => readFileSync(path.join(template, f), 'utf8');
  const before = (text, a, b, why) => { const i = text.indexOf(a), j = text.indexOf(b); assert.ok(i >= 0 && j > i, why); };
  const onInit = /Function \.onInit\r?\n([\s\S]*?)FunctionEnd/.exec(read('installer.nsi'))[1];
  before(onInit, '!insertmacro initMultiUser', '!insertmacro customInit', '.onInit: customInit runs after initMultiUser');
  // initMultiUser picks this user's or everyone's install and sets $INSTDIR from that hive's InstallLocation...
  const multiUser = read('multiUser.nsh');
  for (const hive of ['HKCU', 'HKLM']) assert.match(multiUser, new RegExp(`ReadRegStr \\$per(?:User|Machine)InstallationFolder ${hive} "\\$\\{INSTALL_REGISTRY_KEY\\}" InstallLocation\\r?\\n\\s*\\$\\{if\\} \\$per(?:User|Machine)InstallationFolder != ""\\r?\\n\\s*StrCpy \\$INSTDIR`));
  // ...but the install-mode page after .onInit can switch hives, which is why customInit reads both hives itself.
  assert.match(read('multiUserUi.nsh'), /setInstallModePerUser[\s\S]*setInstallModePerAllUsers|setInstallModePerAllUsers[\s\S]*setInstallModePerUser/);
  // The install section: close the app, (maybe) run the old uninstaller, check it, then copy the new files.
  const section = read('installSection.nsh');
  before(section, 'CHECK_APP_RUNNING', '!insertmacro uninstallOldVersion SHELL_CONTEXT', 'the app is closed first');
  before(section, '!insertmacro uninstallOldVersion SHELL_CONTEXT', '!insertmacro handleUninstallResult SHELL_CONTEXT', '');
  before(section, '!insertmacro handleUninstallResult SHELL_CONTEXT', '!insertmacro installApplicationFiles', 'our check runs before the copy');
  const util = read(path.join('include', 'installUtil.nsh'));
  // With no UninstallString in either key, no old uninstaller runs.
  assert.match(util, /readReg \$uninstallString "\$rootKey" "\$\{UNINSTALL_REGISTRY_KEY\}" UninstallString\r?\n\s*\$\{if\} \$uninstallString == ""[\s\S]*?UNINSTALL_REGISTRY_KEY_2[\s\S]*?\$\{if\} \$uninstallString == ""\r?\n\s*ClearErrors\r?\n\s*Return/);
  const result = /Function handleUninstallResult\r?\n([\s\S]*?)FunctionEnd/.exec(util)[1];
  assert.match(result, /"SHELL_CONTEXT"\r?\n\s*!ifmacrodef customUnInstallCheck\r?\n\s*!insertmacro customUnInstallCheck\r?\n\s*Return/);
  // Our customUnInstallCheck replaces electron-builder's own check: it must start with that check, word for word.
  const words = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean);
  const theirs = words(result.slice(result.indexOf('IfErrors 0 +3')));
  assert.deepEqual(words(macro(nsh, 'customUnInstallCheck')).slice(0, theirs.length), theirs);
});
