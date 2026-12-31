// The AHI runtime, installed and started by AHI Setup: the step from "setup saved" to "AHI is open in your browser".
// install() fills the hidden OS folder (<home>/AHI_OS) from the bundled seed: the agents' souls with the owner's name,
// the neshama and foundation, mission control's templates, empty documents / state / logs folders and, on Linux, the
// foreman (supervised build sessions); it creates the owner's sign-in once (a random token, shown to the owner once
// and never logged). start() runs the bundled AHI server with every path inside that folder and waits until it
// answers. Nothing here leaves the machine.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { publicSkills } = require('./public-skills.cjs');
const { markFresh, neverUsed, turnFolder, versionOf } = require('./home-update.cjs');
const { atomic, move } = require('./system.cjs');
const { t } = require('../ui/i18n.js');

const AGENTS = ['michael', 'zali', 'avi', 'miriam'];
const DEFAULT_PORT = 18789;

async function exists(p) { try { await fs.access(p); return true; } catch { return false; } }
async function copyTree(from, to, transform) {
  await fs.mkdir(to, { recursive: true, mode: 0o700 });
  for (const e of await fs.readdir(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) await copyTree(a, b, transform);
    else if (e.isFile() && !(await exists(b))) {
      const buf = await fs.readFile(a);
      const mode = (await fs.stat(a)).mode & 0o111 ? 0o700 : 0o600; // skill scripts stay runnable
      await fs.writeFile(b, transform && /\.md$/i.test(e.name) ? transform(buf.toString('utf8')) : buf, { mode });
    }
  }
}

/**
 * Fill <managed> (the hidden OS folder) from the seed. Never overwrites a file the owner or their agents changed.
 * Returns { token } the first time the owner's sign-in is made, else { token: null }. That is only for a home that is
 * really new: one that was used and has no sign-in file is missing it, and a new key would hide that. usedBefore = the
 * caller knows it was, whatever this folder still shows.
 */
async function install({ managed, seed, owner, language, timezone, serverDir, port, platform = process.platform, finished, usedBefore = false, main }) {
  const usersFile = path.join(managed, 'state', 'users.json'), fresh = !(await exists(usersFile));
  if (fresh && (usedBefore || !await neverUsed(managed))) throw Error(t(language || 'en', 'err.keyMissing'));
  const name = String(owner || '').trim() || 'Owner';
  const tz = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  // Template placeholders in the agent files. Anything the owner sets later, the agent asks for and records.
  const fill = {
    '{{USER_NAME}}': name,
    '{{AHI_OS}}': managed,
    '{{USER_TIMEZONE}}': tz,
    '{{USER_PRIORITIES}}': `not set yet: ask ${name} for their order of priorities and record it here`,
    '{{NODE_SETUP}}': 'the Node runtime bundled with AHI Setup',
    '{{SERVICE_SETUP}}': 'the AHI server that AHI Setup starts (its log is AHI_OS/logs/ahi-server.log)',
  };
  const tailor = (text) => Object.entries(fill).reduce((t, [k, v]) => t.split(k).join(v), text);
  await copyTree(path.join(seed, 'agents'), path.join(managed, 'agents'), tailor);
  await copyTree(path.join(seed, 'mission-control'), path.join(managed, 'mission-control'), tailor);
  // The runtime reads the neshama and the foundation from their own places (src/claude-invoke.ts).
  const soul = path.join(managed, 'agents', 'soul');
  for (const [file, dest] of [['NESHAMA.md', path.join(managed, 'mission-control', 'AHI_NESHAMA.md')], ['AHI-FOUNDATION.md', path.join(managed, 'soul', 'AHI-FOUNDATION.md')]]) {
    if (await exists(path.join(soul, file)) && !(await exists(dest))) {
      await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
      await fs.copyFile(path.join(soul, file), dest);
    }
  }
  if (await exists(path.join(seed, 'torah'))) await copyTree(path.join(seed, 'torah'), path.join(managed, 'torah'));
  // The skills shelf (skills/<category>/<name>, plus MANIFEST.json the Updates page compares against): ONLY the
  // public skills (listed in the manifest and marked private: false), whatever else the seed folder holds.
  const seedSkills = path.join(seed, 'skills');
  if (await exists(path.join(seedSkills, 'MANIFEST.json'))) {
    const { manifest, skills } = publicSkills(seedSkills);
    for (const s of skills) await copyTree(path.join(seedSkills, s.category, s.name), path.join(managed, 'skills', s.category, s.name));
    const dest = path.join(managed, 'skills', 'MANIFEST.json');
    if (!(await exists(dest))) await fs.writeFile(dest, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
    const readme = path.join(seedSkills, 'README.md');
    if ((await exists(readme)) && !(await exists(path.join(managed, 'skills', 'README.md')))) await fs.copyFile(readme, path.join(managed, 'skills', 'README.md'));
  }
  for (const dir of ['documents', 'state', 'logs', 'skills']) await fs.mkdir(path.join(managed, dir), { recursive: true, mode: 0o700 });
  // The foreman (supervised build sessions) needs Linux with a systemd user session; elsewhere it is not installed.
  if (platform === 'linux' && (await exists(path.join(seed, 'foreman', 'bin', 'fm_setup.sh')))) {
    await copyTree(path.join(seed, 'foreman'), path.join(managed, 'foreman'));
    setupForeman({ managed, serverDir, port });
  }

  // The language chosen in setup is the owner's first Settings → Language (the server's ui-prefs.json, keyed by
  // user id = the lowercased name). A choice already there (made in AHI's Settings) is never overwritten.
  if (language) {
    const prefsFile = path.join(managed, 'state', 'ui-prefs.json');
    let prefs = {};
    try { prefs = JSON.parse(await fs.readFile(prefsFile, 'utf8')) || {}; } catch {}
    const id = name.toLowerCase();
    if (!prefs[id]?.language) await fs.writeFile(prefsFile, JSON.stringify({ ...prefs, [id]: { ...prefs[id], language } }, null, 2) + '\n', { mode: 0o600 });
  }

  let token = null;
  if (fresh) {
    token = crypto.randomBytes(32).toString('hex');
    const users = [{ token, name, telegramChatId: null, timezone: tz, agents: AGENTS, admin: true, jewishCalendar: false }];
    // A home that starts on another AI than Claude: each agent's own default, as Settings writes it (src/bot-settings.ts).
    if (main && main !== 'claude') await atomic(path.join(managed, 'state', 'bot-settings.json'), Object.fromEntries(AGENTS.map((id) => [id, { brain: main }])));
    await atomic(usersFile, users); // whole or not at all: half a file would count as the owner's
    // Made by this version: there is nothing an update would have to bring along.
    const version = serverDir && await versionOf(serverDir);
    if (version) await markFresh(managed, version);
  }
  // The last step, only after everything above succeeded: the record that this setup's finish is complete
  // (SetupService.repairFinished trusts nothing less). Written whole or not at all.
  if (finished) {
    const file = finishedFile(managed), temp = `${file}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify({ ...finished, at: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await move(temp, file);
  }
  return { token, usersFile };
}

/** Where install() records a complete finish: <AHI_OS>/state/setup-finished.json. */
const finishedFile = (managed) => path.join(managed, 'state', 'setup-finished.json');

/** The foreman's own paths. AHI_HOME is the owner's folder for the server; the foreman lives in AHI_OS. */
function foremanEnv({ managed, serverDir, port }) {
  return {
    FM_AHI_HOME: managed,
    FOREMAN_ROOT: path.join(managed, 'foreman'),
    FM_USERS_JSON: path.join(managed, 'state', 'users.json'),
    GATEWAY_URL: `http://127.0.0.1:${port || DEFAULT_PORT}`,
    FOREMAN_ANSWERED_SCRIPT: path.join(managed, 'foreman', 'bin', 'build_answered.sh'),
    ...(serverDir ? { FM_GATEWAY_DIR: serverDir } : {}),
  };
}

/** Prepare the foreman: runtime folders, the owner's QUEUE.md and ACTIVE-GATES.md if absent. Never fatal: rerun
 * AHI_OS/foreman/bin/fm_setup.sh by hand to see what it reports. */
function setupForeman({ managed, serverDir, port }) {
  spawnSync('bash', [path.join(managed, 'foreman', 'bin', 'fm_setup.sh')], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...foremanEnv({ managed, serverDir, port }) },
    stdio: 'ignore', timeout: 60000,
  });
}

// Operating-system context the server's own child processes need (Windows cannot start programs or find its temp
// folder without these). Copied when present; nothing else from Setup's environment is inherited.
const OS_ENV = ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL'];

/** The environment the AHI server runs with: every path inside the hidden OS folder; the brain's own sign-in home. */
function serverEnv({ managed, root, port, claude, extra, serverDir, settings, window, pending, vaultKey, here }) {
  return {
    ...(settings || {}), // the owner's own (home-update.cjs readSettings): everything the app manages wins over it
    ...Object.fromEntries(OS_ENV.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    PATH: [claude?.binDir, path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter),
    HOME: claude?.home || process.env.HOME || process.env.USERPROFILE || managed,
    USERPROFILE: claude?.home || process.env.USERPROFILE || managed,
    NODE_ENV: 'production',
    GATEWAY_PORT: String(port || DEFAULT_PORT),
    GATEWAY_MODE: 'polling',
    AHI_APP_URL: extra?.AHI_APP_URL || `http://localhost:${port || DEFAULT_PORT}`,
    AHI_AI_ROOT: managed,
    AHI_HOME: root,
    AHI_WORK_ROOT: root,
    AHI_USERS_FILE: path.join(managed, 'state', 'users.json'),
    AHI_GATEWAY_STATE_DIR: path.join(managed, 'state'),
    AHI_GATEWAY_BUSINESS_DIR: path.join(managed, 'state', 'business'),
    AHI_GATEWAY_LOCK_PATH: lockPath(managed),
    // The app's own folder is read-only (Program Files, an AppImage, a signed Mac bundle): Claude's settings live here.
    AHI_CLAUDE_SETTINGS: path.join(managed, 'state', 'claude-settings.json'),
    AHI_TURN_LOG_DIR: path.join(managed, 'logs'),
    AHI_UPDATE_PENDING: pending || '', // the first start after an update: it takes nothing until letGo() (src/update-gate.ts)
    AHI_SETUP_WINDOW: window ? '1' : '', // AHI's Settings can ask this app to open a setup screen (src/setup/)
    ...(claude?.bin ? { AHI_CLAUDE_BIN: claude.bin } : {}),
    ...(claude?.codex ? { AHI_CODEX_BIN: claude.codex } : {}), // the computer's own Codex, where AHI has no copy of it
    ...(existsSync(path.join(managed, 'foreman', 'bin', 'lib.sh'))
      ? { ...foremanEnv({ managed, serverDir, port }), ...(claude?.bin ? { AHI_FM_CLAUDE_BIN: claude.bin } : {}) } : {}),
    ...(vaultKey && !settings?.VAULT_KEY_FILE ? { VAULT_KEY_FILE: vaultKey } : {}), // the one Setup made; an owner's own setting wins
    ...(here || {}), // what this place gives the server: the browser's parts, on a server Setup made
    ...(extra || {}),
  };
}

/** Which AHI home a server belongs to, as its /health reports it (src/index.ts): a hash, never the path itself. */
const homeId = (managed) => crypto.createHash('sha256').update(managed).digest('hex').slice(0, 16);

/** The /health body of whatever answers on the port ({} if it is not an AHI server), or null if nothing answers. */
async function health(port, query = '') {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health${query}`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    return r.ok ? await r.json().catch(() => ({})) : {};
  } catch { return null; }
}

const PROOF_LABEL = 'ahi-desktop-proof:'; // src/desktop-proof.ts
/** Is the server on the port THIS home's AHI? The home id is a public path hash, so it must also answer a fresh
 * challenge with an HMAC keyed by the owner's key, which only a server that can read this home's users file has.
 * null = nothing answers; false = something else does; ours = its /health. Nothing secret is sent. */
async function serves({ port, home, token }) {
  const challenge = crypto.randomBytes(32).toString('hex');
  const h = await health(port, `?challenge=${challenge}`);
  if (h === null) return null;
  const want = crypto.createHmac('sha256', token).update(PROOF_LABEL + challenge).digest('hex');
  return h.home === home && typeof h.proof === 'string' && h.proof.length === want.length && crypto.timingSafeEqual(Buffer.from(h.proof), Buffer.from(want)) && h;
}

const lockPath = (managed) => path.join(managed, 'logs', 'gateway.pid');
const serverLog = (managed) => path.join(managed, 'logs', 'ahi-server.log');

/** Is the process holding the server lock still an AHI? Process ids are used again, soonest after a restart of the
 * computer, so a live id only counts if it is Node or AHI itself. */
function lockHolderAlive(pid, { platform = process.platform, run = spawnSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  if (platform !== 'win32') {
    const r = run('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8', timeout: 10000 });
    return r.status !== 0 || !r.stdout?.trim() || /node|electron|ahi/i.test(r.stdout); // can't tell → assume it is
  }
  const r = run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  const row = new RegExp(`^"([^"]*)","${pid}"`, 'm').exec(r.stdout || '');
  return r.status !== 0 || !row || /^(node|AHI.*|electron)(\.exe)?$/i.test(row[1]); // it answered, so a list without it can't tell either
}

// The lock is a file with a process id, in every version. src/singleton.ts takes and clears it by these same rules.
const WRITING_MS = 10000; // up to 0.2.7 a server made the file first and wrote its id a moment later: an empty one is new, not stale
/** Who has the lock and which file it is, or null when it is free. */
async function lockNow(file) {
  try {
    const { ino, mtimeNs, mtimeMs } = await fs.stat(file, { bigint: true }), text = await fs.readFile(file, 'utf8');
    return { text, pid: parseInt(text, 10), mark: `${ino}-${mtimeNs}`, age: Date.now() - Number(mtimeMs) };
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
/** Take a lock, complete from the first moment anyone can see it. False if someone has it. */
async function takeLock(file, text = `${process.pid}\n`) {
  const whole = `${file}.${process.pid}.${crypto.randomUUID()}`;
  try {
    await fs.writeFile(whole, text, { flag: 'wx' });
    try { await fs.link(whole, file); } catch (e) { if (e.code === 'EEXIST') throw e; await fs.writeFile(file, text, { flag: 'wx' }); } // a disk without links (exFAT)
    return true;
  } catch (e) { if (e.code === 'EEXIST') return false; throw e; } finally { await fs.rm(whole, { force: true }); }
}

/** Remove the server lock if its holder is gone (a server killed without its exit handlers). True if removed. Two may
 * find it stale at once, and the slower must not remove the lock the faster then took: the one that takes the guard,
 * named after this very lock file, looks again and removes it. A guard whose own maker died gives way to the next. */
async function clearStaleLock(managed, opts) {
  const file = lockPath(managed), l = await lockNow(file).catch(() => null);
  if (!l || (Number.isInteger(l.pid) ? lockHolderAlive(l.pid, opts) : l.age < WRITING_MS)) return false;
  const guard = (n) => `${file}.stale-${l.mark}-${n}`;
  let n = 1;
  for (; !await takeLock(guard(n)); n++) { const g = await lockNow(guard(n)); if (!g || (g.age < 60000 && lockHolderAlive(g.pid))) return false; }
  try {
    const now = await lockNow(file);
    if (now?.mark !== l.mark || now.text !== l.text) return false;
    await fs.rm(file, { force: true });
    return true;
  } finally { for (; n; n--) await fs.rm(guard(n), { force: true }); }
}

/** Stop a server of THIS home that this app did not start: one the previous version left running (its app crashed or
 * was replaced while AHI was up). The caller has just proven it is ours; the lock names its process. True once gone. */
async function retire({ managed, home, port, token }, waitMs = 15000) {
  let pid;
  try { pid = parseInt(await fs.readFile(lockPath(managed), 'utf8'), 10); } catch { return false; }
  if (!lockHolderAlive(pid)) return false;
  try { process.kill(pid); } catch { return false; }
  for (const until = Date.now() + waitMs; Date.now() < until; await new Promise((r) => setTimeout(r, 200))) {
    if (!lockHolderAlive(pid) && await serves({ port, home, token }) === null) { await clearStaleLock(managed); return true; }
  }
  return false;
}

/**
 * Take this home for ourselves: the lock every AHI server, of any version and on any port, takes before it opens a
 * home. While we hold it, no server can start on it. One that has it is stopped first if it can be proven ours; if it
 * does not answer (still starting, stuck, on another port), we wait a little and then refuse. A server still waiting to
 * be let go belongs to another AHI in the middle of the update: never stopped. Resolves to the release, or to null once
 * settled() says that other one has done what we wanted the home for.
 */
async function own({ managed, port, token, lang = 'en', waitMs = 15000, settled }) {
  const file = lockPath(managed), home = homeId(managed), mine = `${process.pid}\n`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  for (const until = Date.now() + waitMs; ; await new Promise((r) => setTimeout(r, 300))) {
    if (await takeLock(file, mine)) return async () => { if (await fs.readFile(file, 'utf8').catch(() => null) === mine) await fs.rm(file, { force: true }); };
    if (await clearStaleLock(managed)) continue;
    const running = token && await serves({ port, home, token });
    if (await settled?.()) return null; // asked after: a server that is let go was recorded before that
    if (running && !running.waiting && await retire({ managed, home, port, token })) continue;
    if (Date.now() >= until) throw failure('computer', t(lang, 'start.olderCopy'));
  }
}

/** One plain-English line in the server's log, so a failed start is on record even when the server never ran. */
async function logLine(managed, line) {
  try { await fs.mkdir(path.dirname(serverLog(managed)), { recursive: true }); await fs.appendFile(serverLog(managed), `[desktop] ${new Date().toISOString()} ${line}\n`); } catch {}
}

/** An error whose code says what kind of failure it was. "computer" = this computer's doing (a busy port, another copy
 * running), not this version's: an update is never undone for it. */
const failure = (code, message) => Object.assign(Error(message), { code });
/** The home is not as it was when this server was chosen: another AHI is at it. .moved = look again from the start. */
const moved = (lang) => Object.assign(failure('computer', t(lang, 'start.olderCopy')), { moved: true });

/** Why a server that exited while starting gave up, in words the owner can act on (from its own log lines). */
function exitReason(logged, lang = 'en') {
  if (/THIS HOME IS NOT READY/.test(logged)) return moved(lang); // src/update-gate.ts
  if (/ANOTHER GATEWAY RUNNING/.test(logged)) return failure('computer', t(lang, 'start.olderCopy'));
  if (/THIS FOLDER CANNOT BE USED/.test(logged)) return failure('folder', t(lang, 'start.folderName')); // src/index.ts
  if (/EADDRINUSE/.test(logged)) return failure('computer', t(lang, 'start.portInUse'));
  return failure('stopped', t(lang, 'start.stoppedStarting'));
}

/**
 * Start the AHI server (unless THIS home's server already answers on the port, proven by serves()) and wait for it.
 * token = the owner's key (proof only, never sent). onSpawn(child) runs the moment a server is spawned, so whoever
 * quits can stop it even mid-start. An aborted signal stops the spawned server and rejects. pending = the id of the update
 * this is the first start of (prepare()), else false: the server takes nothing from the owner until letGo().
 * unchanged() = is the home still as it was when this server was chosen? Asked at the last moment, for the release before
 * 0.3.0, which cannot look itself. Returns { url, child|null }: null = another AHI's server for this home, also when that
 * one took the home while ours was starting.
 */
async function start({ node, serverDir, managed, cwd = turnFolder(managed), root, window = false, pending = false, port = DEFAULT_PORT, claude, extra, settings, log, token, signal, onSpawn, unchanged, lang = 'en', vaultKey, here }) {
  if (!token) throw Error(t(lang, 'signin.noKey'));
  const url = `http://localhost:${port}/`;
  const ours = { port, home: homeId(managed), token };
  const cancelled = () => failure('cancelled', t(lang, 'start.cancelled'));
  /** What answers here, once the update another AHI may be finishing with it is done. */
  const settledAnswer = async (going) => {
    let h = await serves(ours);
    for (let i = 0; i < 60 && !signal?.aborted && (h?.waiting || (h === null && await going?.())); i++) { await new Promise((r) => setTimeout(r, 250)); h = await serves(ours); }
    if (h?.waiting) throw failure('computer', t(lang, 'start.olderCopy'));
    return h;
  };
  const running = await settledAnswer();
  if (running) return { url, child: null };
  if (running === false) throw failure('computer', t(lang, 'start.portBusy', { port }));
  if (signal?.aborted) throw cancelled();
  const cannotStart = (e) => failure('cannot-start', t(lang, 'start.cannotStart', { code: e.code || e.name }));
  const logFile = serverLog(managed);
  const before = await fs.stat(logFile).then((s) => s.size, () => 0);
  const out = await fs.open(logFile, 'a');
  const closeLog = () => out.close().catch(() => {}); // a second close is a no-op rejection
  let child, spawnError = null;
  try {
    // The same folder in every version from 0.3.0: Claude keys its working memory on it.
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
    if (unchanged && !await unchanged().catch(() => false)) throw moved(lang);
    // The IPC channel is how stop() asks for a clean exit (Windows has no SIGTERM).
    child = spawn(node, [path.join(serverDir, 'dist', 'index.js')], {
      cwd, env: serverEnv({ managed, root, port, claude, extra, serverDir, settings, window, pending, vaultKey, here }), stdio: ['ignore', out.fd, out.fd, 'ipc'], windowsHide: true,
    });
  } catch (e) { closeLog(); throw e.moved ? e : cannotStart(e); }
  // A missing or unlaunchable Node arrives as 'error', not as an exception: report it instead of crashing the app.
  child.once('error', (e) => { spawnError = e; closeLog(); });
  child.once('exit', closeLog);
  onSpawn?.(child);
  const holder = async () => (await lockNow(lockPath(managed)).catch(() => null))?.pid;
  for (let i = 0; i < 120; i++) {
    if (spawnError) throw cannotStart(spawnError);
    if (child.exitCode !== null || child.signalCode !== null) { // ended, or killed
      const logged = await fs.readFile(logFile).then((b) => b.subarray(before).toString('utf8'), () => ''); // before counts bytes, not letters
      const why = exitReason(logged, lang);
      if (why.code === 'computer' && (await settledAnswer(async () => lockHolderAlive(await holder())))?.version === await versionOf(serverDir)) return { url, child: null };
      throw why;
    }
    if (signal?.aborted) { await stop(child); throw cancelled(); }
    // Ours, not one another AHI started at the same moment: the home's lock names the process that has it.
    if (await serves(ours) && await holder() === child.pid) { log?.(`AHI is running on ${url}`); return { url, child }; }
    await new Promise((r) => setTimeout(r, 500));
  }
  await stop(child);
  throw failure('no-answer', t(lang, 'start.noAnswer'));
}

/** The update is on record: tell the server it may open to the owner, and wait until it has. */
async function letGo(child, { managed, port, token }) {
  child.send('ahi:go', () => {}); // a server that cannot hear it has lost us, and stops by itself
  for (let i = 0; i < 200; i++) {
    const h = await serves({ port, home: homeId(managed), token });
    if (h && !h.waiting) return;
    if (child.exitCode !== null || child.signalCode !== null) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw Error('the new server did not open');
}

/** Stop a server this app started: ask it to exit cleanly (it removes its lock), and kill it if it has not within
 * the grace period. Resolves once it has exited. */
async function stop(child, graceMs = 10000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  try { if (child.connected) child.send('ahi:stop'); else child.kill(); } catch { child.kill(); }
  const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
  await exited;
  clearTimeout(timer);
}

module.exports = { install, finishedFile, start, letGo, stop, serves, own, clearStaleLock, lockHolderAlive, logLine, serverEnv, foremanEnv, homeId, AGENTS, DEFAULT_PORT };
