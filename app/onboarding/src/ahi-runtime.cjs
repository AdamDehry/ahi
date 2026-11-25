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
 * Returns { token } the first time the owner's sign-in is made, else { token: null }.
 */
async function install({ managed, seed, owner, language, timezone, serverDir, port, platform = process.platform, finished }) {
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

  const usersFile = path.join(managed, 'state', 'users.json');
  let token = null;
  if (!(await exists(usersFile))) {
    token = crypto.randomBytes(32).toString('hex');
    const users = [{ token, name, telegramChatId: null, timezone: tz, agents: AGENTS, admin: true, jewishCalendar: false }];
    await fs.writeFile(usersFile, JSON.stringify(users, null, 2) + '\n', { mode: 0o600 });
  }
  // The last step, only after everything above succeeded: the record that this setup's finish is complete
  // (SetupService.repairFinished trusts nothing less). Written whole or not at all.
  if (finished) {
    const file = finishedFile(managed), temp = `${file}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify({ ...finished, at: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, file);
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
function serverEnv({ managed, root, port, claude, extra, serverDir }) {
  return {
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
    ...(claude?.bin ? { AHI_CLAUDE_BIN: claude.bin } : {}),
    ...(existsSync(path.join(managed, 'foreman', 'bin', 'lib.sh'))
      ? { ...foremanEnv({ managed, serverDir, port }), ...(claude?.bin ? { AHI_FM_CLAUDE_BIN: claude.bin } : {}) } : {}),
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
 * null = nothing answers; false = something else does. Nothing secret is sent. */
async function serves({ port, home, token }) {
  const challenge = crypto.randomBytes(32).toString('hex');
  const h = await health(port, `?challenge=${challenge}`);
  if (h === null) return null;
  const want = crypto.createHmac('sha256', token).update(PROOF_LABEL + challenge).digest('hex');
  return h.home === home && typeof h.proof === 'string' && h.proof.length === want.length && crypto.timingSafeEqual(Buffer.from(h.proof), Buffer.from(want));
}

const lockPath = (managed) => path.join(managed, 'logs', 'gateway.pid');
const serverLog = (managed) => path.join(managed, 'logs', 'ahi-server.log');

/** Is the process holding the server lock still an AHI server? Windows reuses process ids quickly, so there a live
 * id only counts if it is still a Node process. */
function lockHolderAlive(pid, { platform = process.platform, run = spawnSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  if (platform !== 'win32') return true;
  const r = run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return r.status !== 0 || /^"node(\.exe)?"/im.test(r.stdout || ''); // can't tell → assume it is
}

/** Remove the server lock if its holder is gone (a server killed without its exit handlers). True if removed. */
async function clearStaleLock(managed, opts) {
  const file = lockPath(managed);
  let pid;
  try { pid = parseInt(await fs.readFile(file, 'utf8'), 10); } catch { return false; }
  if (lockHolderAlive(pid, opts)) return false;
  await fs.rm(file, { force: true });
  return true;
}

/** One plain-English line in the server's log, so a failed start is on record even when the server never ran. */
async function logLine(managed, line) {
  try { await fs.mkdir(path.dirname(serverLog(managed)), { recursive: true }); await fs.appendFile(serverLog(managed), `[desktop] ${new Date().toISOString()} ${line}\n`); } catch {}
}

/** Why a server that exited while starting gave up, in words the owner can act on (from its own log lines). */
function exitReason(logged, lang = 'en') {
  if (/ANOTHER GATEWAY RUNNING/.test(logged)) return t(lang, 'start.olderCopy');
  if (/EADDRINUSE/.test(logged)) return t(lang, 'start.portInUse');
  return t(lang, 'start.stoppedStarting');
}

/**
 * Start the AHI server (unless THIS home's server already answers on the port, proven by serves()) and wait for it.
 * token = the owner's key (proof only, never sent). onSpawn(child) runs the moment a server is spawned, so whoever
 * quits can stop it even mid-start. An aborted signal stops the spawned server and rejects. Returns { url, child|null }.
 */
async function start({ node, serverDir, managed, root, port = DEFAULT_PORT, claude, extra, log, token, signal, onSpawn, lang = 'en' }) {
  if (!token) throw Error(t(lang, 'signin.noKey'));
  const url = `http://localhost:${port}/`;
  const ours = { port, home: homeId(managed), token };
  const cancelled = () => Error(t(lang, 'start.cancelled'));
  const running = await serves(ours);
  if (running) return { url, child: null };
  if (running === false) throw Error(t(lang, 'start.portBusy', { port }));
  if (signal?.aborted) throw cancelled();
  const cannotStart = (e) => Error(t(lang, 'start.cannotStart', { code: e.code || e.name }));
  const logFile = serverLog(managed);
  const before = await fs.stat(logFile).then((s) => s.size, () => 0);
  const out = await fs.open(logFile, 'a');
  const closeLog = () => out.close().catch(() => {}); // a second close is a no-op rejection
  let child, failure = null;
  try {
    // The IPC channel is how stop() asks for a clean exit (Windows has no SIGTERM).
    child = spawn(node, [path.join(serverDir, 'dist', 'index.js')], {
      cwd: serverDir, env: serverEnv({ managed, root, port, claude, extra, serverDir }), stdio: ['ignore', out.fd, out.fd, 'ipc'], windowsHide: true,
    });
  } catch (e) { closeLog(); throw cannotStart(e); }
  // A missing or unlaunchable Node arrives as 'error', not as an exception: report it instead of crashing the app.
  child.once('error', (e) => { failure = e; closeLog(); });
  child.once('exit', closeLog);
  onSpawn?.(child);
  for (let i = 0; i < 120; i++) {
    if (failure) throw cannotStart(failure);
    if (child.exitCode !== null) {
      const logged = await fs.readFile(logFile, 'utf8').then((t) => t.slice(before), () => '');
      throw Error(exitReason(logged, lang));
    }
    if (signal?.aborted) { await stop(child); throw cancelled(); }
    if (await serves(ours)) { log?.(`AHI is running on ${url}`); return { url, child }; }
    await new Promise((r) => setTimeout(r, 500));
  }
  await stop(child);
  throw Error(t(lang, 'start.noAnswer'));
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

module.exports = { install, finishedFile, start, stop, clearStaleLock, lockHolderAlive, logLine, serverEnv, foremanEnv, homeId, AGENTS, DEFAULT_PORT };
