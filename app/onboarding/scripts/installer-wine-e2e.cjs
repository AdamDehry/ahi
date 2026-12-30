// Run AHI's REAL Windows installers under wine, on Linux: 0.2.5 built from its release tag, then this version, each
// scenario in a fresh Windows prefix, for every layout a 0.2.5 owner could have. A home is a folder with setup's
// markers (.ahi-setup-claim, AHI_OS\setup-owner.json) and the owner's files; every file of it must survive.
// Needs a wine build: AHI_WINE_BIN=<dir>/bin/wine (WoW64 builds run the 32-bit installer without root).
// Usage: AHI_WINE_BIN=... node scripts/installer-wine-e2e.cjs [--keep] [--only name,name] [--reuse]
// --reuse takes the installers and base prefix an earlier --only run left, so scenarios can be split across processes.
// AHI_NEW_INSTALLER=<exe> runs the checks on that installer in place of this branch's.
// AHI_EARLIER_INSTALLER=<exe> also proves the update over that installer (a build handed out between releases).
// Work folder: .tmp/wine-e2e (installers, prefixes; deleted per scenario unless --keep). Wine's HOME is a temp
// folder there and winemenubuilder is off, so nothing reaches this machine's own desktop or menus.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const WINE = process.env.AHI_WINE_BIN;
if (!WINE || !fs.existsSync(WINE)) { console.error('Set AHI_WINE_BIN to a wine binary.'); process.exit(2); }
const keep = process.argv.includes('--keep');
const reuse = process.argv.includes('--reuse');
const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1].split(',') : null; })();
const onboarding = path.resolve(__dirname, '..');
const repo = path.resolve(onboarding, '../..');
const work = path.join(onboarding, '.tmp', 'wine-e2e');
fs.mkdirSync(work, { recursive: true });
const log = (...a) => console.log('[wine-e2e]', ...a);

// One wrapper for every wine call: its own prefix and HOME, no desktop integration, no debug noise.
const wrapper = path.join(work, 'wine.sh');
fs.writeFileSync(wrapper, `#!/bin/sh\nexport WINEPREFIX="$AHI_E2E_PREFIX" HOME="$AHI_E2E_HOME" WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml=;winemenubuilder.exe=d" DISPLAY=\nexec "${WINE}" "$@"\n`, { mode: 0o755 });
const wineEnv = (prefix) => ({ ...process.env, AHI_E2E_PREFIX: prefix, AHI_E2E_HOME: path.join(path.dirname(prefix), 'home') });
// A protected update walks every file of the old folder more than once: minutes on a busy machine.
const wine = (prefix, args, timeout = 2700000) => spawnSync(wrapper, args, { env: wineEnv(prefix), encoding: 'utf8', timeout });
/** The same, not waited for, in a process group of its own. */
const wineStart = (prefix, args) => spawn(wrapper, args, { env: wineEnv(prefix), stdio: 'ignore', detached: true });
// wineserver is its own program (not one wine runs): -w waits for the prefix to go idle, -k stops it.
const wineserver = (prefix, flag) => spawnSync(path.join(path.dirname(WINE), 'wineserver'), [flag], { env: { ...wineEnv(prefix), WINEPREFIX: prefix }, timeout: 120000 });

/** Build a small Windows program with electron-builder's own NSIS. */
function makensis(script) {
  const nsis = execFileSync('find', [path.join(process.env.HOME, '.cache', 'electron-builder'), '-path', '*/linux/makensis', '-type', 'f'], { encoding: 'utf8' }).split('\n')[0];
  execFileSync(nsis, ['-V1', script], { env: { ...process.env, NSISDIR: path.dirname(path.dirname(nsis)) } });
}

/** A stand-in for powershell.exe that answers exactly what electron-builder's installer asks it:
 *  "is Get-CimInstance there" and "is the policy Restricted" (yes, no: exit 0), and "is a process running whose
 *  path starts with '<dir>'" (exit 0 if so, else 1; with Stop-Process, also close it). The paths come from wmic,
 *  matched without regard to case, as StartsWith(..., 'CurrentCultureIgnoreCase') does. Built once with NSIS. */
function fakePowerShell() {
  const exe = path.join(work, 'powershell.exe');
  if (fs.existsSync(exe)) return exe;
  fs.writeFileSync(path.join(work, 'powershell.nsi'), [
    'Unicode true', 'SilentInstall silent', 'RequestExecutionLevel user', `OutFile "${exe}"`,
    '!include LogicLib.nsh', '!include FileFunc.nsh', '!include WordFunc.nsh',
    'Section',
    '  ${GetParameters} $0',
    '  ClearErrors',
    '  ${WordFind} "$0" "StartsWith(\'" "E+1}" $1',
    '  ${If} ${Errors}',
    '    SetErrorLevel 0',
    '    Quit',
    '  ${EndIf}',
    '  ${WordFind} "$1" "\'" "+1{" $2',
    '  nsExec::ExecToStack \'cmd /c wmic process get ExecutablePath\'',
    '  Pop $3',
    '  Pop $4',
    '  StrCpy $3 1',
    '  ClearErrors',
    '  ${WordFind} "$4" "$2" "E+1{" $5',
    '  ${IfNot} ${Errors}',
    '    StrCpy $3 0',
    '  ${EndIf}',
    '  ${If} $3 != 0',
    '    SetErrorLevel 1',
    '    Quit',
    '  ${EndIf}',
    '  ClearErrors',
    '  ${WordFind} "$0" "Stop-Process" "E+1{" $5',
    '  ${IfNot} ${Errors}',
    '    nsExec::Exec \'taskkill /f /im AHI.exe\'',
    '    Pop $6',
    '  ${EndIf}',
    '  SetErrorLevel 0',
    'SectionEnd', ''].join('\n'));
  makensis(path.join(work, 'powershell.nsi'));
  return exe;
}

function newPrefix(dir) {
  fs.mkdirSync(path.join(dir, 'home'), { recursive: true });
  const prefix = path.join(dir, 'prefix');
  const r = wine(prefix, ['wineboot', '-i']);
  if (r.status !== 0) throw Error(`wineboot failed: ${r.stderr}`);
  // Two differences from a real Windows that would stop electron-builder's installer before it does anything:
  // - no display here: wine's null driver lets the (hidden) installer window exist;
  // - wine's powershell.exe is a stub that answers "yes" to everything (the installer thinks AHI is running and gives
  //   up), and wine's taskkill has no /FI (the template's fallback cannot close anything). It is replaced by a stand-in
  //   that answers electron-builder's three PowerShell commands as Windows does, matching processes by the folder
  //   they run from (wmic's ExecutablePath), which is the part under test.
  wine(prefix, ['reg', 'add', 'HKCU\\Software\\Wine\\Drivers', '/v', 'Graphics', '/d', 'null', '/f']);
  wineserver(prefix, '-w');
  for (const sys of ['system32', 'syswow64']) fs.copyFileSync(fakePowerShell(), path.join(prefix, 'drive_c', 'windows', sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  return prefix;
}

// --- the two installers -------------------------------------------------------------------------------------------
function buildInstaller(project, version, { released = false } = {}) {
  const out = path.join(work, `installer-${version}`);
  const exe = path.join(out, `AHI-Setup-${version}-win-x64.exe`);
  if ((released || reuse) && fs.existsSync(exe)) return exe; // this branch's is built fresh unless --reuse
  fs.rmSync(out, { recursive: true, force: true });
  const prefix = path.join(work, 'build', 'prefix');
  if (!fs.existsSync(prefix)) newPrefix(path.join(work, 'build'));
  const r = spawnSync(process.execPath, [path.join(__dirname, 'installer-compile-check.cjs'), '--project', project, '--out', out, '--version', version],
    { cwd: onboarding, env: { ...wineEnv(prefix), AHI_WINE: wrapper }, encoding: 'utf8', timeout: 1800000 });
  if (r.status !== 0 || !fs.existsSync(exe)) throw Error(`building ${version} failed:\n${(r.stdout + r.stderr).slice(-3000)}`);
  return exe;
}
function release025Project() {
  const dir = path.join(work, 'v0.2.5-src');
  const project = path.join(dir, 'app', 'onboarding');
  if (!fs.existsSync(project)) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['-C', repo, 'archive', 'v0.2.5', 'app/onboarding'], { maxBuffer: 1 << 30 }) });
    execFileSync('cp', ['-al', path.join(onboarding, 'node_modules'), path.join(project, 'node_modules')]);
  }
  return project;
}

// --- a Windows prefix as seen from here --------------------------------------------------------------------------
function machine(prefix) {
  const drive = path.join(prefix, 'drive_c');
  const users = fs.readdirSync(path.join(drive, 'users'));
  const user = users.find((u) => u === process.env.USER) || users.find((u) => !['Public', 'Default'].includes(u));
  // Windows paths are case-insensitive; wine's folders here are as wine made them (C:\\users, not C:\\Users).
  const linux = (winPath) => winPath.replace(/^C:\\/i, '').split('\\').filter(Boolean).reduce((dir, part) => {
    const match = fs.existsSync(dir) && fs.readdirSync(dir).find((e) => e.toLowerCase() === part.toLowerCase());
    return path.join(dir, match || part);
  }, drive);
  const profile = `C:\\users\\${user}`;
  const reg = (key) => {
    const r = wine(prefix, ['reg', 'query', key, '/s']);
    const keys = {};
    let current = null;
    for (const line of (r.stdout || '').split(/\r?\n/)) {
      if (/^HKEY_/.test(line)) keys[(current = line.trim())] = {};
      else if (current && /^\s+\S/.test(line)) { const m = /^\s+(.*?)\s+REG_\w+\s*(.*)$/.exec(line); if (m) keys[current][m[1]] = m[2]; }
    }
    return keys;
  };
  const run = (exe, args) => wine(prefix, [exe, ...args]).status;
  return { drive, user, profile, linux, reg, run, prefix };
}
const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const ahiEntries = (m) => Object.entries(m.reg(UNINSTALL)).filter(([, v]) => /^AHI\b/.test(v.DisplayName || ''));
const installKey = (m) => Object.entries(m.reg('HKCU\\Software')).find(([, v]) => v.InstallLocation !== undefined && v.KeepShortcuts !== undefined) || Object.entries(m.reg('HKCU\\Software')).find(([k, v]) => v.InstallLocation !== undefined && /\\[0-9a-f-]{36}$/i.test(k));

/** A home as setup makes it, plus the owner's files: returns a check that every one of them is byte for byte there. */
function makeHome(dir) {
  const files = {
    '.ahi-setup-claim': 'setup-id', 'AHI_OS/setup-owner.json': '{"id":"setup-id","version":1}', 'AHI_OS/state/users.json': '[{"name":"Dana"}]',
    'AHI_OS/secrets/openai.ps1': "$env:OPENAI_API_KEY = 'placeholder'\r\n", 'AHI_OS/providers/claude/.claude.json': '{"mcpServers":{}}',
    'Personal/עצים בחורף.txt': 'trees', 'Work/notes.md': '# notes\n',
  };
  for (const [rel, body] of Object.entries(files)) { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
  const sums = Object.fromEntries(Object.entries(files).map(([rel, body]) => [rel, crypto.createHash('sha256').update(body).digest('hex')]));
  return () => Object.entries(sums).filter(([rel, sum]) => { const f = path.join(dir, ...rel.split('/')); return !fs.existsSync(f) || crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') !== sum; }).map(([rel]) => rel);
}

// --- scenarios -----------------------------------------------------------------------------------------------------
const results = [];
function check(name, ok, detail = '') { results.push({ name, ok }); log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); }

const BASE = path.join(work, 'base', 'prefix');
let base = null, last = Promise.resolve();
/** One after another, in the order they are written here. */
function scenario(name, fn) { if (!only || only.includes(name)) last = last.then(() => play(name, fn)); }
async function play(name, fn) {
  const dir = path.join(work, `s-${name}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  base ??= reuse && fs.existsSync(BASE) ? BASE : newPrefix(path.dirname(BASE));
  execFileSync('cp', ['-a', base, path.join(dir, 'prefix')]);
  fs.mkdirSync(path.join(dir, 'home'), { recursive: true });
  log(`--- ${name}`);
  try { await fn(machine(path.join(dir, 'prefix'))); } catch (e) { check(`${name}: ran`, false, e.message); }
  wineserver(path.join(dir, 'prefix'), '-k');
  if (!keep) fs.rmSync(dir, { recursive: true, force: true });
}

const OLD = buildInstaller(release025Project(), '0.2.5', { released: true });
const VERSION = require('../package.json').version;
const NEW = process.env.AHI_NEW_INSTALLER || buildInstaller(onboarding, VERSION); // AHI_NEW_INSTALLER: the same checks on another build
const EARLIER = process.env.AHI_EARLIER_INSTALLER;
log('installers:', path.basename(OLD), path.basename(NEW));

/** Uninstall as electron-builder and Windows do: from a copy outside the install folder (an uninstaller running from
 *  inside it would itself count as AHI still running), told the folder with _?=. */
function uninstall(m, folder, args = []) {
  const copy = path.join(m.linux(`${m.profile}\\AppData\\Local\\Temp`), 'old-uninstaller.exe');
  fs.copyFileSync(path.join(m.linux(folder), 'Uninstall AHI.exe'), copy);
  return m.run(copy, ['/S', ...args, `_?=${folder}`]);
}

function installs(m, label) { const code = m.run(NEW, ['/S']); check(`${label}: installs`, code === 0, `exit ${code}`); }

/** 0.2.5 installed into FOLDER (Windows path), a home at HOMEDIR inside, an old-only file, its login item. */
function legacy(m, folder, homeRel) {
  if (m.run(OLD, ['/S', `/D=${folder}`]) !== 0) throw Error('0.2.5 did not install');
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt'), 'old');
  const homeDir = path.join(m.linux(folder), ...homeRel.split('\\').filter(Boolean));
  const intact = makeHome(homeDir);
  wine(m.prefix, ['reg', 'add', RUN, '/v', 'electron.app.AHI', '/d', `"${folder}\\AHI.exe" --hidden`, '/f']);
  return intact;
}
/** The .env an owner made in the installed server's folder (up to 0.2.7 the only place for settings): is it in FOLDER? */
function ownSettings(m, folder, body = 'MADE_UP=\'א # b\'\r\n') {
  const file = (dir) => path.join(m.linux(dir), 'resources', 'ahi-server', '.env');
  fs.mkdirSync(path.dirname(file(folder)), { recursive: true });
  fs.writeFileSync(file(folder), body);
  return (dir) => fs.existsSync(file(dir)) && fs.readFileSync(file(dir), 'utf8') === body;
}
/** The folder in the owner's profile where the installer keeps their settings while it works. */
const keptFolder = (m) => path.join(m.linux(`${m.profile}\\AppData\\Local`), 'AHI kept settings');
const keptCopies = (m) => { try { return fs.readdirSync(keptFolder(m)).sort().map((n) => fs.readFileSync(path.join(keptFolder(m), n), 'utf8')); } catch { return []; } };
/** The installer keeps the owner's settings for the app to take in; it never writes them into an app folder, where everyone
 *  on the computer could read them. SETTINGS = ownSettings' check. */
function keptOnly(m, name, settings, folder) {
  check(`${name}: the owner's settings are kept, byte for byte, in their own profile`, keptCopies(m).length === 1 && keptCopies(m)[0] === 'MADE_UP=\'א # b\'\r\n', JSON.stringify(keptCopies(m)));
  check(`${name}: and were not written into the app's folder`, !settings(folder) && !fs.existsSync(path.join(m.linux(folder), 'resources', 'ahi-server', '.env')));
}
/** After this version installed over a LEGACY folder: nothing there deleted, this version in its own folder. */
function expectSetAside(m, name, folder, intact, newFolder = `${m.profile}\\AppData\\Local\\Programs\\AHI`) {
  check(`${name}: every file of the home is there`, intact().length === 0, intact().join(', '));
  check(`${name}: the old app's files are left, untouched`, fs.existsSync(path.join(m.linux(folder), 'AHI.exe')) && fs.existsSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt')));
  check(`${name}: the old uninstaller was set aside, not run`, fs.existsSync(path.join(m.linux(folder), 'Uninstall AHI.exe.set-aside-by-AHI')) && !fs.existsSync(path.join(m.linux(folder), 'Uninstall AHI.exe')));
  check(`${name}: this version is in its own folder`, fs.existsSync(path.join(m.linux(newFolder), 'AHI.exe')), newFolder);
  const entries = ahiEntries(m);
  check(`${name}: one uninstall registration, the new one`, entries.length === 1 && entries[0][1].UninstallString.includes(`${newFolder}\\`) && !(entries[0][1].QuietUninstallString || '').includes(`${folder}\\`), JSON.stringify(entries.map(([, v]) => v.UninstallString)));
  const key = installKey(m);
  check(`${name}: the install location is the new folder, the old one recorded`, !!key && key[1].InstallLocation === newFolder && key[1].OldAppFolder === folder, key && JSON.stringify(key[1]));
  check(`${name}: the login item starts the new app`, (m.reg(RUN)[RUN.replace('HKCU', 'HKEY_CURRENT_USER')] || {})['electron.app.AHI'] === `"${newFolder}\\AHI.exe" --hidden`);
}

scenario('control-0.2.5-over-legacy-deletes', (m) => {
  // Why this matters: 0.2.5 reinstalled over a folder holding a home deletes the home (its uninstaller's RMDir /r).
  const folder = 'C:\\apps\\My AI\\AHI';
  const intact = legacy(m, folder, '');
  m.run(OLD, ['/S']);
  check('control: 0.2.5 over 0.2.5 deletes the home (the danger is real)', intact().length > 0, `${intact().length} files gone`);
});

scenario('normal-update', (m) => {
  if (m.run(OLD, ['/S']) !== 0) throw Error('0.2.5 did not install');
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt'), 'old');
  const intact = makeHome(m.linux(`${m.profile}\\Desktop\\My AI\\AHI`));
  const settings = ownSettings(m, folder);
  installs(m, 'normal');
  keptOnly(m, 'normal', settings, folder);
  check('normal: home outside the app is untouched', intact().length === 0, intact().join(', '));
  check('normal: the old version was uninstalled as before (its files are gone)', !fs.existsSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt')));
  check('normal: the new version is in the same folder', fs.existsSync(path.join(m.linux(folder), 'AHI.exe')));
  check('normal: one registration', ahiEntries(m).length === 1);
});

scenario('settings-no-safe-copy-stops', (m) => {
  // The copy cannot be made (a file sits where its folder goes): the installer must stop before the old app is removed.
  if (m.run(OLD, ['/S']) !== 0) throw Error('0.2.5 did not install');
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt'), 'old');
  const settings = ownSettings(m, folder);
  fs.writeFileSync(keptFolder(m), 'in the way');
  const code = m.run(NEW, ['/S']);
  check('no safe copy: the installer stops', code === 2, `exit ${code}`);
  check('no safe copy: the old app and its settings are untouched', settings(folder) && fs.existsSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt')) && ahiEntries(m).length === 1);
});

scenario('settings-kept-inside-the-old-app-stops', (m) => {
  // The profile's Local folder was moved to inside the app's folder: a copy kept there would go with the old app.
  const folder = 'C:\\apps\\AHI', body = 'MADE_UP=1\r\n';
  if (m.run(OLD, ['/S', `/D=${folder}`]) !== 0) throw Error('0.2.5 did not install');
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt'), 'old');
  const settings = ownSettings(m, folder, body);
  const local = `${folder}\\data\\Local`;
  fs.mkdirSync(m.linux(local), { recursive: true });
  for (const k of ['Shell Folders', 'User Shell Folders']) wine(m.prefix, ['reg', 'add', `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\${k}`, '/v', 'Local AppData', '/d', local, '/f']);
  wineserver(m.prefix, '-w');
  const code = m.run(NEW, ['/S']);
  check('kept inside the old app: the installer stops', code === 2, `exit ${code}`);
  check('kept inside the old app: the old app and its settings are untouched', settings(folder) && fs.existsSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt')) && ahiEntries(m).length === 1);
  check('kept inside the old app: nothing of ours is left there', !fs.existsSync(path.join(m.linux(local), 'AHI kept settings')));
});

scenario('settings-of-one-person-never-reach-everyone', (m) => {
  // One person's own AHI with a token in its .env, and an install for everyone: the shared folder never gets the token.
  // Both installs' settings are kept, the person's own last, so theirs win when the app takes them in.
  const own = `${m.profile}\\AppData\\Local\\Programs\\AHI`, shared = 'C:\\Program Files\\AHI';
  if (m.run(OLD, ['/S', '/allusers', `/D=${shared}`]) !== 0) throw Error('0.2.5 did not install for everyone');
  if (m.run(OLD, ['/S', '/currentuser', `/D=${own}`]) !== 0) throw Error('0.2.5 did not install'); // second: an install for everyone removes the person's own
  if (![own, shared].every((f) => fs.existsSync(path.join(m.linux(f), 'AHI.exe')))) throw Error('both installs should be there');
  ownSettings(m, own, 'MY_TOKEN=mine\r\n');
  ownSettings(m, shared, 'SHARED=everyone\r\n');
  const code = m.run(NEW, ['/S', '/allusers']);
  check('for everyone: installs', code === 0, `exit ${code}`);
  const holding = [];
  const look = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) look(p); else if (e.name.endsWith('.env') && /MY_TOKEN/.test(fs.readFileSync(p, 'utf8'))) holding.push(p); } };
  for (const top of ['Program Files', 'Program Files (x86)', 'ProgramData', 'users/Public']) if (fs.existsSync(path.join(m.drive, top))) look(path.join(m.drive, top));
  check('for everyone: no shared folder holds one person\'s settings', holding.length === 0, holding.join(', '));
  check('for everyone: everyone\'s are kept first, the person\'s own last', JSON.stringify(keptCopies(m)) === JSON.stringify(['SHARED=everyone\r\n', 'MY_TOKEN=mine\r\n']), JSON.stringify(keptCopies(m)));
});

scenario('settings-installer-killed', (m) => {
  // Everything dies the moment the old app's settings are gone: the copy outside every temporary folder is whole.
  if (m.run(OLD, ['/S']) !== 0) throw Error('0.2.5 did not install');
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`, env = path.join(m.linux(folder), 'resources', 'ahi-server', '.env');
  ownSettings(m, folder);
  const body = fs.readFileSync(env);
  const going = wineStart(m.prefix, [NEW, '/S']), until = Date.now() + 120000;
  while (fs.existsSync(env) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  wineserver(m.prefix, '-k9');
  try { process.kill(-going.pid, 'SIGKILL'); } catch {}
  const copies = fs.existsSync(keptFolder(m)) ? fs.readdirSync(keptFolder(m)) : [];
  check('killed: the old settings file was already gone', !fs.existsSync(env));
  check('killed: the kept copy is byte for byte the owner\'s file', copies.length === 1 && fs.readFileSync(path.join(keptFolder(m), copies[0])).equals(body), copies.join(', '));
  installs(m, 'killed, then run again');
  check('killed, then run again: the kept copy is still there for the app to take in', fs.existsSync(path.join(keptFolder(m), copies[0] || 'none')));
});

/** 0.2.5 with a settings file so long that checking its copy takes seconds, and this version started over it: resolves to
 *  what is in the kept folder the moment a copy shows up there. */
function whileChecking(m) {
  if (m.run(OLD, ['/S']) !== 0) throw Error('0.2.5 did not install');
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`, body = `MADE_UP=1\r\n#${'x'.repeat(100000)}\r\n`;
  const settings = ownSettings(m, folder, body), names = () => { try { return fs.readdirSync(keptFolder(m)); } catch { return []; } };
  const going = wineStart(m.prefix, [NEW, '/S']), over = new Promise((r) => going.once('exit', r)), until = Date.now() + 120000;
  while (!names().length && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  return { folder, body, settings, names, over, going, seen: names() };
}
const READ_BY_THE_APP = /^server-\d+\.env$/; // home-update.cjs keptCopies

scenario('settings-copy-spoiled-stops', async (m) => {
  // The copy goes wrong (a failing disk): it is found out, removed, and the installer stops before the old app is touched.
  const w = whileChecking(m);
  check('spoiled copy: it has no name the app reads while it is being checked', w.seen.length === 1 && !w.seen.some((n) => READ_BY_THE_APP.test(n)), w.seen.join(', '));
  fs.truncateSync(path.join(keptFolder(m), w.seen[0]), 5);
  const code = await w.over;
  check('spoiled copy: the installer stops', code === 2, `exit ${code}`);
  check('spoiled copy: nothing of it is left for the app to take in', w.names().length === 0, w.names().join(', '));
  check('spoiled copy: the old app and its settings are untouched', w.settings(w.folder) && ahiEntries(m).length === 1);
});

scenario('settings-copy-killed-while-checked', async (m) => {
  const w = whileChecking(m);
  wineserver(m.prefix, '-k9');
  try { process.kill(-w.going.pid, 'SIGKILL'); } catch {}
  await w.over;
  check('killed while checking: the app finds no copy that was not checked', w.names().length === 1 && !w.names().some((n) => READ_BY_THE_APP.test(n)), w.names().join(', '));
  installs(m, 'killed while checking, then run again');
  check('killed while checking, then run again: one whole copy, and nothing of the first try', w.names().join() === 'server-1.env' && keptCopies(m)[0] === w.body, w.names().join(', '));
});

scenario('settings-kept-folder-unknown-stops', (m) => {
  // The folder that keeps settings is there (from an earlier try) but cannot be opened: where it really is cannot be known.
  if (m.run(OLD, ['/S']) !== 0) throw Error('0.2.5 did not install');
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt'), 'old');
  fs.mkdirSync(keptFolder(m)); fs.writeFileSync(path.join(keptFolder(m), 'server-1.env'), 'EARLIER=1\r\n'); fs.chmodSync(keptFolder(m), 0);
  const code = m.run(NEW, ['/S']);
  fs.chmodSync(keptFolder(m), 0o700);
  check('kept folder unknown: the installer stops', code === 2, `exit ${code}`);
  check('kept folder unknown: the old app is untouched, and the earlier copy is there', fs.existsSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt')) && keptCopies(m).join() === 'EARLIER=1\r\n');
});

scenario('where-a-folder-really-is', (m) => {
  // The installer's own function, alone (AHI_NEW_NSH: of another build): not there, and there but not known, are not the same.
  const nsh = fs.readFileSync(process.env.AHI_NEW_NSH || path.join(onboarding, 'build', 'installer.nsh'), 'utf8'), at = nsh.indexOf('!macro ahiRealPathFunction');
  const dir = path.dirname(m.prefix), exe = path.join(dir, 'where.exe'), places = { there: 'C:\\windows', absent: 'C:\\not-there\\x', unknown: 'C:\\locked' };
  fs.writeFileSync(path.join(dir, 'where.nsi'), ['Unicode true', 'SilentInstall silent', 'RequestExecutionLevel user', `OutFile "${exe}"`, '!include LogicLib.nsh', nsh.slice(at, nsh.indexOf('!macroend', at) + 9), '!insertmacro ahiRealPathFunction',
    'Section', 'FileOpen $0 "C:\\where.txt" w', ...Object.entries(places).flatMap(([name, p]) => [`Push "${p}"`, 'Call ahiRealPath', 'Pop $1', `FileWrite $0 "${name}=$1$\\n"`]), 'FileClose $0', 'SectionEnd', ''].join('\n'));
  makensis(path.join(dir, 'where.nsi'));
  fs.mkdirSync(path.join(m.drive, 'locked'), { mode: 0 });
  m.run(exe, []);
  const said = fs.readFileSync(path.join(m.drive, 'where.txt'), 'utf8').trim();
  check('where a folder is: found, not there, or not known', said === 'there=\\\\?\\C:\\windows\nabsent=\nunknown=?', JSON.stringify(said));
});

/** This version over EARLIER, installed with ARGS into FOLDER: same folder, one registration, no old file, home intact. */
function overEarlier(m, name, hive, folder, args) {
  if (m.run(EARLIER, ['/S', ...args]) !== 0) throw Error('the earlier version did not install');
  const entries = () => Object.entries(m.reg(`${hive}\\${UNINSTALL.slice(5)}`)).filter(([, v]) => /^AHI\b/.test(v.DisplayName || ''));
  const from = entries()[0]?.[1].DisplayVersion;
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-the-earlier.txt'), 'old');
  const intact = makeHome(m.linux(`${m.profile}\\Desktop\\My AI\\AHI`));
  installs(m, name);
  check(`${name}: the home is untouched`, intact().length === 0, intact().join(', '));
  check(`${name}: this version replaced it in the same folder`, fs.existsSync(path.join(m.linux(folder), 'AHI.exe')) && !fs.existsSync(path.join(m.linux(folder), 'resources', 'only-in-the-earlier.txt')), folder);
  check(`${name}: one registration, now ${VERSION}`, entries().length === 1 && entries()[0][1].DisplayVersion === VERSION && from !== VERSION, `was ${from}`);
}
if (EARLIER) {
  scenario('earlier-build-update', (m) => overEarlier(m, 'earlier build', 'HKCU', `${m.profile}\\AppData\\Local\\Programs\\AHI`, []));
  scenario('earlier-build-update-for-everyone', (m) => overEarlier(m, 'earlier build, for everyone', 'HKLM', 'C:\\Program Files\\AHI Setup', ['/allusers', '/D=C:\\Program Files\\AHI Setup']));
}

scenario('legacy-home-is-the-install-folder', (m) => {
  const folder = `${m.profile}\\Desktop\\My AI\\AHI`;
  const intact = legacy(m, folder, ''), settings = ownSettings(m, folder);
  installs(m, 'home=install');
  expectSetAside(m, 'home=install', folder, intact);
  keptOnly(m, 'home=install', settings, `${m.profile}\\AppData\\Local\\Programs\\AHI`);
});

scenario('legacy-home-8-deep', (m) => {
  const folder = 'C:\\apps\\AHI';
  const intact = legacy(m, folder, 'a\\b\\c\\d\\e\\f\\g\\AHI');
  installs(m, '8 deep');
  expectSetAside(m, '8 deep', folder, intact);
});

scenario('legacy-home-under-resources', (m) => {
  // 0.2.5 in the default per-user folder, a home under its resources\AHI: the fixed folder IS the legacy one, so
  // this version goes beside it.
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  if (m.run(OLD, ['/S']) !== 0) throw Error('0.2.5 did not install');
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt'), 'old');
  const intact = makeHome(path.join(m.linux(folder), 'resources', 'AHI'));
  wine(m.prefix, ['reg', 'add', RUN, '/v', 'electron.app.AHI', '/d', `"${folder}\\AHI.exe" --hidden`, '/f']);
  installs(m, 'resources\\AHI');
  expectSetAside(m, 'resources\\AHI', folder, intact, `${m.profile}\\AppData\\Local\\Programs\\AHI app`);
});

scenario('legacy-empty-install-location', (m) => {
  const folder = 'C:\\apps\\AHI';
  const intact = legacy(m, folder, 'Desktop\\My AI\\AHI');
  const key = installKey(m);
  wine(m.prefix, ['reg', 'delete', key[0], '/v', 'InstallLocation', '/f']);
  check('empty InstallLocation: it is empty', installKey(m)?.[1]?.InstallLocation === undefined);
  installs(m, 'empty InstallLocation');
  expectSetAside(m, 'empty InstallLocation', folder, intact);
});

scenario('upgrade-delete-app-data-home-in-appdata', (m) => {
  // 0.2.5 in its default folder, a home in AppData\Roaming\AHI, the update run with --delete-app-data: the old
  // uninstaller would delete that folder. It must never run; this version goes beside the old folder.
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  if (m.run(OLD, ['/S']) !== 0) throw Error('0.2.5 did not install');
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt'), 'old');
  const intact = makeHome(m.linux(`${m.profile}\\AppData\\Roaming\\AHI`));
  wine(m.prefix, ['reg', 'add', RUN, '/v', 'electron.app.AHI', '/d', `"${folder}\\AHI.exe" --hidden`, '/f']);
  const code = m.run(NEW, ['/S', '--delete-app-data']);
  check('--delete-app-data upgrade: installs', code === 0, `exit ${code}`);
  expectSetAside(m, '--delete-app-data upgrade', folder, intact, `${m.profile}\\AppData\\Local\\Programs\\AHI app`);
});

/** A link inside FOLDER to a home elsewhere (wine shows a unix symlink as a reparse point, as a junction is). */
function linkedHome(m, folder) {
  const target = m.linux('C:\\elsewhere\\My AI\\AHI');
  const intact = makeHome(target);
  fs.symlinkSync(target, path.join(m.linux(folder), 'resources', 'linked'));
  return intact;
}

scenario('control-0.2.5-follows-a-link', (m) => {
  // Why links count as homes: the old uninstaller deletes through them.
  const folder = 'C:\\apps\\AHI';
  if (m.run(OLD, ['/S', `/D=${folder}`]) !== 0) throw Error('0.2.5 did not install');
  const intact = linkedHome(m, folder);
  m.run(OLD, ['/S']);
  check('control: 0.2.5 over 0.2.5 deletes a home behind a link (the danger is real)', intact().length > 0, `${intact().length} files gone`);
});

scenario('legacy-link-under-the-old-folder', (m) => {
  const folder = 'C:\\apps\\AHI';
  if (m.run(OLD, ['/S', `/D=${folder}`]) !== 0) throw Error('0.2.5 did not install');
  fs.writeFileSync(path.join(m.linux(folder), 'resources', 'only-in-0.2.5.txt'), 'old');
  const intact = linkedHome(m, folder);
  wine(m.prefix, ['reg', 'add', RUN, '/v', 'electron.app.AHI', '/d', `"${folder}\\AHI.exe" --hidden`, '/f']);
  installs(m, 'link');
  expectSetAside(m, 'link', folder, intact);
});

scenario('fresh-install-d-into-a-home', (m) => {
  // /D= still sets the folder: pointed at a home, this version refuses and changes nothing.
  const folder = 'C:\\homes\\My AI\\AHI';
  const intact = makeHome(m.linux(folder));
  const code = m.run(NEW, ['/S', `/D=${folder}`]);
  check('/D= into a home: refused', code === 2, `exit ${code}`);
  check('/D= into a home: the home is intact and nothing was put there', intact().length === 0 && !fs.existsSync(path.join(m.linux(folder), 'AHI.exe')));
  check('/D= into a home: no registration', ahiEntries(m).length === 0);
});

scenario('machine-legacy-stops', (m) => {
  // An earlier install for everyone holding a home: not migrated; the installer stops and changes nothing.
  const folder = 'C:\\machine\\AHI';
  if (m.run(OLD, ['/S', '/allusers', `/D=${folder}`]) !== 0) throw Error('0.2.5 did not install for everyone');
  const intact = makeHome(path.join(m.linux(folder), 'Shared', 'AHI'));
  const before = JSON.stringify(m.reg('HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'));
  const code = m.run(NEW, ['/S']);
  check('machine legacy: stops', code === 2, `exit ${code}`);
  check('machine legacy: the home is intact', intact().length === 0, intact().join(', '));
  check('machine legacy: the old app and its uninstaller are as they were', fs.existsSync(path.join(m.linux(folder), 'AHI.exe')) && fs.existsSync(path.join(m.linux(folder), 'Uninstall AHI.exe')));
  check('machine legacy: its registration is as it was', JSON.stringify(m.reg('HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall')) === before);
  check('machine legacy: nothing installed for this user', !fs.existsSync(m.linux(`${m.profile}\\AppData\\Local\\Programs\\AHI\\AHI.exe`)) && ahiEntries(m).length === 0);
});

scenario('uninstall-refuses-a-link-inside', (m) => {
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  if (m.run(NEW, ['/S']) !== 0) throw Error('this version did not install');
  const intact = linkedHome(m, folder);
  const code = uninstall(m, folder);
  check('uninstall, link inside: refused', code === 2, `exit ${code}`);
  check('uninstall, link inside: the home behind it is intact, nothing removed', intact().length === 0 && fs.existsSync(path.join(m.linux(folder), 'AHI.exe')));
});

/** A stand-in for an old AHI left running in the tray: a tiny program that just waits, run as AHI.exe from FOLDER
 *  (electron-builder's running-app check goes by that name and folder; the real Electron app needs a display). */
function runOldApp(m, folder) {
  const exe = path.join(work, 'sleeper.exe');
  if (!fs.existsSync(exe)) {
    fs.writeFileSync(path.join(work, 'sleeper.nsi'), `Unicode true\nSilentInstall silent\nRequestExecutionLevel user\nOutFile "${exe}"\nSection\n  Sleep 600000\nSectionEnd\n`);
    makensis(path.join(work, 'sleeper.nsi'));
  }
  fs.copyFileSync(exe, path.join(m.linux(folder), 'AHI.exe'));
  const { spawn } = require('node:child_process');
  spawn(wrapper, [`${folder}\\AHI.exe`], { env: wineEnv(m.prefix), detached: true, stdio: 'ignore' }).unref(); // a Windows path, as Windows reports it
  execFileSync('sleep', ['4']);
}
const oldAppRunning = (m) => /^AHI\.exe\b/im.test(wine(m.prefix, ['tasklist']).stdout || '');

scenario('legacy-old-app-running', (m) => {
  // Owners keep AHI in the tray: the update must find and close the old AHI running from the OLD folder.
  const folder = `${m.profile}\\Desktop\\My AI\\AHI`;
  const intact = legacy(m, folder, '');
  runOldApp(m, folder);
  check('old app running: it is running before the update', oldAppRunning(m));
  installs(m, 'old app running');
  check('old app running: the update closed it', !oldAppRunning(m));
  expectSetAside(m, 'old app running', folder, intact);
});

scenario('uninstall-refuses-a-home-inside', (m) => {
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  if (m.run(NEW, ['/S']) !== 0) throw Error('this version did not install');
  const intact = makeHome(path.join(m.linux(folder), 'resources', 'x', 'y', 'z', 'AHI'));
  const code = uninstall(m, folder);
  check('uninstall, home inside: refused', code === 2, `exit ${code}`);
  check('uninstall, home inside: home intact', intact().length === 0, intact().join(', '));
  check('uninstall, home inside: nothing removed', fs.existsSync(path.join(m.linux(folder), 'AHI.exe')) && ahiEntries(m).length === 1);
});

scenario('uninstall-delete-app-data', (m) => {
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  if (m.run(NEW, ['/S']) !== 0) throw Error('this version did not install');
  const intact = makeHome(m.linux(`${m.profile}\\AppData\\Roaming\\AHI`)); // 0.2.5 setup could pick AppData\Roaming
  const code = uninstall(m, folder, ['--delete-app-data']);
  check('--delete-app-data, home in app data: refused', code === 2, `exit ${code}`);
  check('--delete-app-data: home intact', intact().length === 0, intact().join(', '));
  check('--delete-app-data: nothing removed', fs.existsSync(path.join(m.linux(folder), 'AHI.exe')));
  const plain = uninstall(m, folder);
  check('plain uninstall still works, app data untouched', plain === 0 && !fs.existsSync(path.join(m.linux(folder), 'AHI.exe')) && intact().length === 0, `exit ${plain}`);
});

scenario('uninstall-normal', (m) => {
  const folder = `${m.profile}\\AppData\\Local\\Programs\\AHI`;
  if (m.run(NEW, ['/S']) !== 0) throw Error('this version did not install');
  const code = uninstall(m, folder);
  check('normal uninstall: removes the app as before', code === 0 && !fs.existsSync(path.join(m.linux(folder), 'resources')) && ahiEntries(m).length === 0, `exit ${code}`);
});

last.then(() => {
  const failed = results.filter((r) => !r.ok);
  log(`${results.length - failed.length}/${results.length} checks passed`);
  if (!keep && !only) fs.rmSync(path.join(work, 'base'), { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
});
