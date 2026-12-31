// The upgrade path, the 0.2.7 gate: an owner who finished setup on 0.2.5 (home in "Desktop\My AI\AHI", his own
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
    // This version does not guess: 0.2.5 never wrote the record of a complete finish, so setup shows its last
    // screen, and one Finish (nothing of the owner's changes; checked at the end) puts it right.
    const again = new SetupService({ dataDir: copy, runner, ahi: { serverDir, seed: path.join(dir, 'seed-0.2.5'), port } });
    await again.init();
    assert.equal(again.state.completed, false, 'no proof of a complete finish in a 0.2.5 home');
    await again.complete();
    assert.equal(again.state.completed, true);
    assert.ok(existsSync(path.join(home, 'AHI_OS', 'state', 'setup-finished.json')), 'the finish is recorded now');
  }

  // 0.2.7 installed over it: the same app data folder, a newer bundled seed.
  const app = new SetupService({ dataDir, chooseFolder: async () => assert.fail('setup must not ask for a folder again'), openExternal: async () => {}, runner, ahi: { serverDir, seed: await seed(dir, '0.2.7'), port } });
  await app.init();
  assert.equal(firstWindow({ completed: app.state.completed, hiddenStart: false }), 'start', 'the start screen, which opens his chat');
  assert.equal(firstWindow({ completed: app.state.completed, hiddenStart: true }), 'hidden', 'at login: AHI starts hidden, no setup');
  assert.equal(firstWindow({ completed: false, hiddenStart: false }), 'setup', 'only an unfinished setup shows the setup screens');
  assert.equal(firstWindow({ completed: false, hiddenStart: true, talks: true }), 'none', 'at login, only for hold to talk: nothing opens');
  assert.equal(firstWindow({ completed: false, hiddenStart: false, talks: true, again: true }), 'talk', 'opened again while it runs for that: its window');
  assert.equal(firstWindow({ completed: true, hiddenStart: false, talks: true, again: true }), 'start', 'with AHI on this computer: AHI');
  assert.equal(app.language, 'he');

  // He opens Setup from the tray and looks around: nothing changed, so it stays finished.
  await app.patch({ owner: 'Dana', workspace: 'My AHI' });
  await app.patch({ language: 'he' });
  await app.navigate('space');
  assert.equal(app.state.completed, true, 'looking at setup does not reopen it');
  // ...and presses Finish again: the newer seed goes in only where nothing is.
  await app.complete();
  assert.equal(app.state.completed, true);

  // The real 0.2.7 server starts on his home, and his key signs him into his chat.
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
      t.diagnostic(`the 0.2.7 server started on the 0.2.5 home and signed ${session.user.name} in (${url.host})`);
    } finally {
      await app.stopAhi();
    }
    // The server's own Claude settings go to AHI's state folder, never the provider home's settings.json.
    assert.ok(existsSync(path.join(home, 'AHI_OS', 'state', 'claude-settings.json')));
  } else t.diagnostic('dist/ not built: the server start was not exercised');

  // Nothing he had changed: every file that existed before is byte for byte the same. The exceptions are AHI
  // Setup's own finish records, rewritten by the second Finish (no secrets, never the owner's); 0.2.5 wrote only the first.
  const ours = ['AHI_OS/setup-handoff.json', 'AHI_OS/state/setup-finished.json'];
  // Claude's own program keeps its notes in .claude.json whenever it is asked anything (the server asks if it is signed
  // in): the owner's part of that file is what must be the same.
  const claudes = 'AHI_OS/providers/claude/.claude.json';
  const after = await snapshot(home);
  const changed = Object.keys(before).filter((rel) => !ours.includes(rel) && rel !== claudes && after[rel] !== before[rel]);
  assert.deepEqual(changed, [], 'files changed by the update');
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, ...claudes.split('/')), 'utf8')).mcpServers, JSON.parse(OWN[claudes]).mcpServers);
  for (const rel of Object.keys(OWN)) if (rel !== claudes) assert.equal(readFileSync(path.join(home, ...rel.split('/')), 'utf8'), OWN[rel]);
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

test('a setup saved unfinished is repaired only on the record a complete finish writes last', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-repair-'));
  try {
    await fs.mkdir(path.join(dir, 'home'));
    const dataDir = path.join(dir, 'state');
    const ahi = { serverDir, seed: await seed(dir, '0.2.7'), port: 1 };
    const s = new SetupService({ dataDir, chooseFolder: async () => path.join(dir, 'home'), runner, ahi });
    await s.init();
    await s.patch({ owner: 'Alex', workspace: 'My AHI', selected: ['claude'], connections: ['gmail'] });
    await s.prepareFolder();
    await s.verifyProvider('claude');
    await s.complete();
    const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'setup.json'), 'utf8'));
    const record = path.join(saved.root, 'AHI_OS', 'state', 'setup-finished.json');
    const reopen = async (state) => { await fs.writeFile(path.join(dataDir, 'setup.json'), JSON.stringify(state)); const again = new SetupService({ dataDir, runner, ahi }); await again.init(); return again.state.completed; };
    assert.equal(await reopen({ ...saved, completed: false }), true, 'same setup, same answers, a complete finish on record');
    assert.equal(await reopen({ ...saved, completed: false, selected: ['claude', 'gemini'] }), false, 'the chosen providers changed');
    assert.equal(await reopen({ ...saved, completed: false, connections: ['gmail', 'calendar'] }), false, 'a connection changed');
    assert.equal(await reopen({ ...saved, completed: false, owner: 'Alexa' }), false, 'the name changed');
    assert.equal(await reopen({ ...saved, completed: false, id: 'another-setup' }), false, 'the home belongs to another setup');
    assert.equal(await reopen({ ...saved, completed: false, providers: {} }), false, 'Claude not verified');
    const good = await fs.readFile(record, 'utf8');
    await fs.writeFile(record, good.slice(0, 20));
    assert.equal(await reopen({ ...saved, completed: false }), false, 'a cut-off record proves nothing');
    await fs.rm(record);
    assert.ok(existsSync(path.join(saved.root, 'AHI_OS', 'state', 'users.json')));
    assert.equal(await reopen({ ...saved, completed: false }), false, 'the owner key alone (a finish that failed later) is not proof');
    await fs.writeFile(record, good);
    const noServer = new SetupService({ dataDir, runner });
    await fs.writeFile(path.join(dataDir, 'setup.json'), JSON.stringify({ ...saved, completed: false }));
    await noServer.init();
    assert.equal(noServer.state.completed, false, 'without the bundled server there is no install to prove');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('the record of a complete finish is written last, only when install succeeded', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-finished-'));
  try {
    const managed = path.join(dir, 'AHI_OS');
    await fs.mkdir(managed);
    const { install, finishedFile } = require('../src/ahi-runtime.cjs');
    await assert.rejects(install({ managed, seed: path.join(dir, 'no-such-seed'), owner: 'Alex', finished: { setupId: 'x' } }));
    assert.equal(existsSync(finishedFile(managed)), false, 'a failed install leaves no record');
    await install({ managed, seed: await seed(dir, '0.2.7'), owner: 'Alex', finished: { setupId: 'x', answers: '[]' } });
    assert.equal(JSON.parse(readFileSync(finishedFile(managed), 'utf8')).setupId, 'x');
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
// and a home could sit inside it, at any depth. From 0.2.7 it cannot be chosen; for older installs, a folder holding a
// home anywhere below loses only the app's own files, by name, checked at the moment of removal.
const nsh = readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8');
const macro = (text, name) => (new RegExp(`!macro ${name}(?: [A-Z_]+)*\\r?\\n([\\s\\S]*?)\\n!macroend`).exec(text) || [])[1] || '';
const template = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis');
const words = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean);

test('from 0.2.7 the install folder cannot be chosen, so no new home can land inside it', () => {
  const nsis = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).build.nsis;
  assert.equal(nsis.allowToChangeInstallationDirectory, false);
  assert.notEqual(nsis.perMachine, true, 'per-user by default');
});

test('one rule keeps every home out of every deletion path; migration happens only after the new files are in', () => {
  const service = readFileSync(path.join(__dirname, '..', 'src', 'service.cjs'), 'utf8');
  assert.match(service, /path\.join\(root,'AHI_OS','setup-owner\.json'\)/);
  assert.match(service, /path\.join\(root,'\.ahi-setup-claim'\)/);
  const order = (text, needles) => needles.reduce((at, n) => { const i = text.indexOf(n, at); assert.ok(i >= at, n); return i + n.length; }, 0);

  // The search: either marker anywhere below; the folder itself or anything below a reparse point (we cannot see
  // through it) = a home; a folder or entry that cannot be read = a home; one that does not exist = nothing; no depth limit.
  const find = macro(nsh, 'ahiHomeUnderFunction');
  order(find, ['GetFileAttributesW(w "$R2") i .R5 ?e', 'Pop $R6', '${If} $R5 = -1', '${If} $R6 <> 2', '${AndIf} $R6 <> 3', 'StrCpy $R0 "1"',
    'IntOp $R6 $R5 & 0x400', '${If} $R6 <> 0', '${FileExists} "$R2\\setup-owner.json"', '${FileExists} "$R2\\.ahi-setup-claim"', 'StrCpy $R0 "1"', 'FindFirst', '${If} ${Errors}', 'StrCpy $R0 "1"',
    'IntOp $R6 $R5 & 0x410', '${If} $R5 = -1', 'StrCpy $R0 "1"', '${ElseIf} $R6 >= 0x400', 'StrCpy $R0 "1"', '${ElseIf} $R6 = 0x10', 'Call ${PREFIX}ahiHomeUnder']);
  // LogicLib's == and != compare TEXT: a number compared that way ("16" == "0x10") silently never matches.
  assert.doesNotMatch(nsh, /\$R[56] (==|!=) (-?\d|0x)/, 'numbers compared as numbers');
  assert.doesNotMatch(find, /Push \d|IntOp \$R\d \$R\d - 1/, 'no depth limit');

  // THE rule, in customInit, only reads: every registered old folder in both hives (InstallLocation and the
  // UninstallString program's folder) and the app-data folders the old uninstaller deletes with --delete-app-data.
  const init = macro(nsh, 'customInit');
  order(init, ['ahiOldIn HKCU $ahiOldCU $ahiUninstCU', 'ahiOldIn HKLM $ahiOldLM $ahiUninstLM', 'ahiProtectIf $ahiOldCU', 'ahiProtectIf $ahiOldLM',
    '${GetParent} $ahiUninstCU $R7', 'ahiProtectIf $R7', '${GetParent} $ahiUninstLM $R7', 'ahiProtectIf $R7', 'SetShellVarContext current',
    'ahiProtectIf "$APPDATA\\${APP_FILENAME}"', 'ahiProtectIf "$APPDATA\\${APP_PRODUCT_FILENAME}"', 'ahiProtectIf "$APPDATA\\${APP_PACKAGE_NAME}"']);
  const oldIn = macro(nsh, 'ahiOldIn');
  order(oldIn, ['InstallLocation', '"${UNINSTALL_REGISTRY_KEY}" UninstallString', '"${UNINSTALL_REGISTRY_KEY_2}" UninstallString', 'Call ahiProgramPath', '${If} ${FOLDER} == ""', '${GetParent} ${PROGRAM} ${FOLDER}']);
  for (const m of [init, oldIn, macro(nsh, 'ahiProtectIf')]) assert.doesNotMatch(m, /Write|Delete|Rename|RMDir/, 'the rule changes nothing');

  // Once installing proceeds, a protected update: an install for everyone stops; the new folder is chosen (never a
  // registered old one) but $INSTDIR stays the OLD folder, so the template's running-app check closes an old AHI
  // still running from there; SHELL_CONTEXT is everyone's hive, so uninstallOldVersion finds no uninstaller.
  const header = macro(nsh, 'customHeader');
  order(header, ['Section "-ahiKeepHomes"', '${If} $ahiProtected != ""',
    '${If} $ahiOldLM != ""', '${OrIf} $ahiUninstLM != ""', '${OrIf} $installMode == "all"', 'ahiStop',
    'StrCpy $R7 "$LOCALAPPDATA\\Programs\\${APP_FILENAME}"', '${OrIf} $R7 == $ahiOldCU', 'StrCpy $R7 "$LOCALAPPDATA\\Programs\\${APP_FILENAME} app"', '${OrIf} $R7 == $ahiOldCU', 'ahiStop',
    'StrCpy $ahiNewDir $R7', 'StrCpy $installMode CurrentUser', 'StrCpy $hasPerMachineInstallation "0"', 'SetShellVarContext all', 'StrCpy $INSTDIR $ahiOldCU',
    '${Else}', 'Push $INSTDIR', 'Call ahiHomeUnder', 'ahiStop', 'SectionEnd']);
  // Until the new files are in, NOTHING is written, renamed or removed: a Quit anywhere (Cancel on the running-app
  // prompt or the extraction retry, which skip .onInstFailed) leaves everything exactly as it was.
  const check = macro(nsh, 'customUnInstallCheck');
  for (const m of [header.replace(/RMDir "\$ahiKeptDir"/, ''), check]) assert.doesNotMatch(m, /Rename|RMDir|Delete|DeleteReg|WriteReg|CopyFiles|File /, 'nothing changes before extraction'); // (its own folder, and only if empty)
  // The one copy made before extraction only reads the old folder: every install's own .env, into a folder no uninstaller
  // removes, on the disk and compared before anything changes; if that fails the installer stops. (Not the installer's
  // temporary folder: it goes with the installer, however that ends.)
  const keep = macro(nsh, 'ahiKeepSettings'), sure = macro(nsh, 'ahiCopySureFunction');
  assert.doesNotMatch(nsh, /ahi-settings\.env|PLUGINSDIR[^\n]*\.env/);
  order(keep, ['${DoWhile} ${FileExists} "$ahiKeptDir\\server-$R7.env"', 'Push "${DIR}\\resources\\ahi-server\\.env"', 'Push "$ahiKeptDir\\server-$R7.env.part"', 'Call ahiCopySure', 'Rename "$ahiKeptDir\\server-$R7.env.part" "$ahiKeptDir\\server-$R7.env"', '${If} $R0 != "1"', '${OrIf} $ahiKeptReal == ""', 'ahiStop']);
  order(sure, ['CopyFileW(w "$R2", w "$R3", i 1)', 'FlushFileBuffers', 'FileReadByte $R4', 'FileReadByte $R5', '${If} "x$R6" != "x$R7"']);
  assert.doesNotMatch(sure, /Rename|RMDir|Delete|WriteReg|File \//);
  assert.doesNotMatch(keep.replace(/^ *(Delete|RMDir|Rename)( "\$ahiKeptDir[^"]*")+( ;.*)?$/gm, ''), /Rename|RMDir|Delete|WriteReg|File \//, 'only inside its own folder');
  // The folder they are kept in must not itself be inside one that is removed, wherever a link or a short name leads; and
  // the person's own settings get the higher number, which wins over everyone's.
  order(header, ['StrCpy $ahiKeptDir "$LOCALAPPDATA\\AHI kept settings"', '${If} $ahiProtected != ""', 'Pop $ahiKeptReal', 'ahiKeptOutside $ahiOldCU', 'ahiKeptOutside $ahiOldLM', 'ahiKeptOutside $INSTDIR',
    '${GetParent} $ahiUninstCU $R5', 'ahiKeptOutside $R5', '${GetParent} $ahiUninstLM $R5', 'ahiKeptOutside $R5', 'ahiKeptOutside "$APPDATA\\${APP_FILENAME}"',
    'ahiKeepSettings $INSTDIR', 'ahiKeepSettings $ahiOldLM', 'ahiKeepSettings $ahiOldCU', 'SectionEnd']);
  assert.match(macro(nsh, 'ahiRealPathFunction'), /GetFinalPathNameByHandleW/);
  // A folder that is there, and Windows does not say where: stop, for each of them and for the kept folder itself.
  order(macro(nsh, 'ahiKeptOutside'), ['Call ahiRealPath', '${If} $R6 == "?"', 'ahiStopUnknownPlace', '${If} $R6 != ""']);
  order(header, ['Pop $ahiKeptReal', '${If} $ahiKeptReal == "?"', 'ahiStopUnknownPlace', 'ahiKeptOutside $ahiOldCU']);
  // It only keeps: no settings are ever written into an app folder, where everyone on the computer could read them.
  assert.equal([...nsh.matchAll(/ahi-server\\\.env"/g)].length, [...keep.matchAll(/ahi-server\\\.env"/g)].length, 'the app\'s .env is named only where it is read');
  assert.doesNotMatch(macro(nsh, 'customInstall'), /\.env|ahiKept|ahiCopySure/);
  assert.match(readFileSync(path.join(__dirname, '../src/main.cjs'), 'utf8'), /kept:.*LOCALAPPDATA,'AHI kept settings'/, 'the app looks where the installer put it');
  assert.doesNotMatch(nsh, /onInstFailed|ahiPutBack/, 'nothing to put back');
  // Right before extraction: the new folder in the user's context, the app and shortcut paths for it, then the FINAL
  // destination is checked, then electron-builder's own result check (error flag and $R0 kept).
  order(check, ['IfErrors 0 +2', '${If} $ahiNewDir != ""', 'SetShellVarContext current', 'StrCpy $INSTDIR $ahiNewDir', 'StrCpy $appExe "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"', '!insertmacro setLinkVars',
    'Push $R0', 'Push $INSTDIR', 'Call ahiHomeUnder', 'Pop $R0', 'ahiStop', 'SetErrors', 'ClearErrors', 'IfErrors 0 +3']);

  // Only after extraction (customInstall): the login item, the record, the second key, old-named shortcuts, and the
  // no longer registered old uninstaller set aside so nobody runs it by hand.
  const install = macro(nsh, 'customInstall');
  order(install, ['${If} $ahiProtected != ""', 'EnumRegValue', 'WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" $R6 \'"$INSTDIR\\${APP_EXECUTABLE_FILENAME}" --hidden\'',
    'OldAppFolder $ahiOldCU', 'DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY_2}"', 'Delete "$SMPROGRAMS\\AHI Setup.lnk"', 'Delete "$DESKTOP\\AHI Setup.lnk"',
    'Rename "$ahiUninstCU" "$ahiUninstCU.set-aside-by-AHI"']);
  assert.equal([...nsh.matchAll(/^\s*Rename (?!"\$ahiKeptDir)/gm)].length, 1, 'the only rename outside our own folder is after extraction');
  assert.doesNotMatch(nsh, /SetShellVarContext all\s+Delete|COMMON|\$SMPROGRAMS[^\n]*all/i, 'everyone\'s shortcuts are never touched');

  // Uninstalling: the install folder, and the app-data folders --delete-app-data removes, before anything.
  const removeFiles = macro(nsh, 'customRemoveFiles');
  order(removeFiles, ['Push $INSTDIR', 'Call un.ahiHomeUnder', '"--delete-app-data"', 'DELETE_APP_DATA_ON_UNINSTALL', 'SetShellVarContext current',
    'ahiAppDataHome "$APPDATA\\${APP_FILENAME}"', 'ahiAppDataHome "$APPDATA\\${APP_PRODUCT_FILENAME}"', 'ahiAppDataHome "$APPDATA\\${APP_PACKAGE_NAME}"', 'ahiStop', '${if} ${isUpdated}', 'RMDir /r $INSTDIR']);
  assert.match(macro(nsh, 'ahiStop'), /MessageBox MB_OK\|MB_ICONSTOP "\$\{EN\}\$\\r\$\\n\$\\r\$\\n\$\{HE\}" \/SD IDOK\s+SetErrorLevel 2\s+Quit/);
  const stops = [...nsh.matchAll(/!insertmacro ahiStop "[^"]+" "([^"]+)"/g)];
  assert.equal(stops.length, 8);
  for (const [, he] of stops) assert.match(he, /[֐-׿]/, 'every stop is in Hebrew too');
});

// Where these hooks run, read from the electron-builder template this app is built with (absent in a checkout
// without the setup app's packages).
test('electron-builder runs the hooks where the installer relies on them', { skip: !existsSync(template) && 'electron-builder is not installed here' }, () => {
  const read = (f) => readFileSync(path.join(template, f), 'utf8');
  const before = (text, a, b, why) => { const i = text.indexOf(a), j = text.indexOf(b); assert.ok(i >= 0 && j > i, why || `${a} before ${b}`); };
  const main = read('installer.nsi');
  // customHeader: after the install-mode variables, before .onInit (which runs customInit after initMultiUser) and
  // before the "install" section, whose start may reset a silent update to everyone's folder when
  // $hasPerMachineInstallation is "1" (the variable the section sets to "0").
  before(main, '!include "multiUser.nsh"', '!insertmacro customHeader');
  before(main, '!insertmacro customHeader', 'Function .onInit');
  const onInit = /Function \.onInit\r?\n([\s\S]*?)FunctionEnd/.exec(main)[1];
  before(onInit, '!insertmacro initMultiUser', '!insertmacro customInit');
  before(main, '!insertmacro customHeader', 'Section "install"');
  assert.match(main, /\$\{if\} \$hasPerMachineInstallation == "1"[^\n]*\r?\n\s*\$\{andIf\} \$\{Silent\}[\s\S]*?!insertmacro setInstallModePerAllUsers[\s\S]*?!include "installSection\.nsh"/);
  // The running-app check finds and closes processes by $INSTDIR (PowerShell: Path.StartsWith('$INSTDIR')), and runs
  // before uninstallOldVersion, which reads the SHELL_CONTEXT hive (and the current user's only when installing for
  // everyone). setLinkVars only assigns (safe to run again for the new folder).
  const once = read(path.join('include', 'allowOnlyOneInstallerInstance.nsh'));
  assert.match(once, /!macro FIND_PROCESS[\s\S]*?StartsWith\('\$INSTDIR'/);
  assert.match(once, /!macro KILL_PROCESS[\s\S]*?StartsWith\('\$INSTDIR'/);
  const sec = read('installSection.nsh');
  for (const [a, b] of [['!insertmacro setLinkVars', '!insertmacro CHECK_APP_RUNNING'], ['!insertmacro CHECK_APP_RUNNING', '!insertmacro uninstallOldVersion SHELL_CONTEXT']]) before(sec, a, b);
  assert.match(sec, /\$\{if\} \$installMode == "all"\r?\n\s*!insertmacro uninstallOldVersion HKEY_CURRENT_USER/);
  assert.match(read(path.join('include', 'installUtil.nsh')), /!macro readReg VAR ROOT_KEY SUB_KEY NAME\s+\$\{if\} "\$\{ROOT_KEY\}" == "SHELL_CONTEXT"\s+ReadRegStr "\$\{VAR\}" SHELL_CONTEXT/);
  const linkVars = /!macro setLinkVars([\s\S]*?)!macroend/.exec(read('common.nsh'))[1];
  assert.doesNotMatch(linkVars, /\bVar\b/);
  // The install section: the old uninstaller, its result check (our hook: after any reset, before extraction),
  // extraction, registration, shortcuts, then customInstall.
  const section = read('installSection.nsh');
  for (const [a, b] of [['!insertmacro uninstallOldVersion SHELL_CONTEXT', '!insertmacro handleUninstallResult SHELL_CONTEXT'], ['!insertmacro handleUninstallResult SHELL_CONTEXT', '!insertmacro installApplicationFiles'],
    ['!insertmacro installApplicationFiles', '!insertmacro registryAddInstallInfo'], ['!insertmacro registryAddInstallInfo', '!insertmacro addStartMenuLink'], ['!insertmacro addDesktopLink', '!insertmacro customInstall']]) before(section, a, b);
  const util = read(path.join('include', 'installUtil.nsh'));
  assert.match(util, /!insertmacro readReg \$uninstallString "\$rootKey" "\$\{UNINSTALL_REGISTRY_KEY\}" UninstallString[\s\S]*?UNINSTALL_REGISTRY_KEY_2[\s\S]*?!insertmacro GetInQuotes \$uninstallerFileName "\$uninstallString"/);
  // With the old uninstaller's program gone, uninstallOldVersion's copy and both ExecWaits fail and it reports
  // "not able to launch", and the install goes on: nothing of the old folder is removed.
  assert.match(util, /!insertmacro copyFile "\$uninstallerFileName" "\$uninstallerFileNameTemp"[\s\S]*?ExecWait[\s\S]*?ifErrors TryInPlace CheckResult[\s\S]*?ExecWait[\s\S]*?ifErrors DoesNotExist[\s\S]*?DoesNotExist:\s+SetErrors/);
  const result = /Function handleUninstallResult\r?\n([\s\S]*?)FunctionEnd/.exec(util)[1];
  assert.match(result, /"SHELL_CONTEXT"\r?\n\s*!ifmacrodef customUnInstallCheck\r?\n\s*!insertmacro customUnInstallCheck\r?\n\s*Return/);
  const theirsCheck = words(result.slice(result.indexOf('IfErrors 0 +3')));
  const ours = macro(nsh, 'customUnInstallCheck');
  assert.deepEqual(words(ours.slice(ours.indexOf('IfErrors 0 +3'))), theirsCheck, 'electron-builder\'s own result check, word for word');
  // registryAddInstallInfo rewrites the same uninstall entry, both strings, for this install.
  const reg = /!macro registryAddInstallInfo([\s\S]*?)!macroend/.exec(read(path.join('include', 'installer.nsh')))[1];
  assert.match(reg, /WriteRegStr SHELL_CONTEXT "\$\{UNINSTALL_REGISTRY_KEY\}" UninstallString[\s\S]*WriteRegStr SHELL_CONTEXT "\$\{UNINSTALL_REGISTRY_KEY\}" QuietUninstallString/);
  // The uninstaller: customRemoveFiles comes before the app-data removal, which honours --delete-app-data whatever
  // deleteAppDataOnUninstall says, in the current user's context.
  const un = read('uninstaller.nsh');
  const unSection = /Section "un\.\$\{UNINSTALL_SECTION_NAME\}"\r?\n([\s\S]*?)SectionEnd/.exec(un)[1];
  before(unSection, '!insertmacro customRemoveFiles', 'RMDir /r "$APPDATA\\${APP_FILENAME}"');
  assert.match(unSection, /\$\{GetOptions\} \$R0 "--delete-app-data" \$R1[\s\S]*StrCpy \$isDeleteAppData "1"/);
  for (const d of ['${APP_FILENAME}', '${APP_PRODUCT_FILENAME}', '${APP_PACKAGE_NAME}']) assert.ok(unSection.includes(`RMDir /r "$APPDATA\\${d}"`), d);
  const theirs = words(/!ifmacrodef customRemoveFiles\r?\n\s*!insertmacro customRemoveFiles\r?\n\s*!else\r?\n([\s\S]*?)\r?\n\s*!endif/.exec(unSection)[1]);
  const removeFiles = macro(nsh, 'customRemoveFiles');
  assert.deepEqual(words(removeFiles.slice(removeFiles.indexOf('${if} ${isUpdated}'))), theirs, 'with nothing protected, electron-builder\'s own removal, word for word');
});
