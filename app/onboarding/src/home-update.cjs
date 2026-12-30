// Updating an AHI home in place. The app itself is replaced by its installer; this is what then happens to the owner's
// data in <home>/AHI_OS, before the new server opens it for the first time:
//
//   prepare()   finish anything a cut left open → back up what an update could change → run the migrations this home has
//               not had → "starting": the new server may start, but takes nothing from the owner yet (src/update-gate.ts)
//   commit()    it answered, and the home is recorded as on the new version. Only now is the server let go. So a home
//               at "starting" never holds work done since. Found like that later, it is put back and updated afresh: what
//               the first new server left half done is never kept
//   rollback()  the new version failed: every file is put back as it was, and the update is held until the owner retries
//
// The caller holds this home's server lock around all of it (ahi-runtime.cjs own): nothing else has the home open.
// The rules that keep the owner's data safe wherever this is cut off (test/update-cuts.test.cjs cuts it at every step):
//   - a migration only ADDS (a file, a key that was missing). It never edits or removes what an older version wrote;
//   - the journal says what is about to happen before it does. Putting back is a phase of its own ("rolling-back"): once
//     begun, every later start finishes it before any server opens the home;
//   - a backup counts only once every byte of it is on the disk, and a saved file is checked again before it replaces one;
//   - nothing is destroyed: what is replaced moves to the backup's own "replaced" folder, a new one for every attempt;
//   - putting back means exactly the old files. Anything else in the covered folders was made since, and is set aside: a
//     database's log (-wal, -shm, -journal) from a newer version must never meet the older database;
//   - "cannot read" is never taken for "not there". Only a missing file is missing.
// An error with .blocked = the home is not whole yet: no server may start on it. Nothing here logs a value.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReadStream, constants: { COPYFILE_FICLONE_FORCE } } = require('node:fs');
const { parseEnv } = require('node:util');
const { atomic, exists, flush, flushDir } = require('./system.cjs');

/** What an update can change, inside AHI_OS. Sign-ins, keys, tools and skills are never touched by one. */
const COVERED = ['state', 'agents', 'mission-control', 'soul', 'setup-handoff.json'];
const VERSION_FILE = 'state/home-version.json';
const JOURNAL_FILE = 'state/update.json';
/** Our own two records, and what a cut can leave of writing one. */
const OURS = /^state\/(home-version|update)\.json(\.[0-9a-f-]+\.tmp)?$/;
const KEEP_BACKUPS = 2;
const BACKUP_NAME = /^update-[\w.-]+-to-[\w.-]+-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)$/;
/** The only places a migration makes a file: all a journal may name as made by one. */
const MADE = /^(state\/server\.env$|mission-control\/schedule\/|providers\/claude\/\.claude\/projects\/[^/]+-state-turn-folder\/)/;
/** Finished pictures, sound and video: written once under a name of their own, never edited in place by the server.
 * Doubling them would double a big home. They are cloned where the disk can (a copy that takes no space until one side
 * changes), else they share their bytes with the backup (a hard link). Everything else is copied. */
const LINK_OVER = 4 * 1024 * 1024;
const MEDIA = /\.(jpe?g|png|gif|webp|heic|mp4|m4v|mov|webm|mp3|m4a|ogg|opus|wav)$/i;
const SPARE_BYTES = 200 * 1024 * 1024;

class UpdateError extends Error {
  constructor(code, detail) { super(detail || code); this.code = code; }
}
const blocked = (e) => Object.assign(e instanceof UpdateError ? e : new UpdateError(e.code === 'ENOSPC' ? 'no-space' : 'put-back', e.message), { blocked: true });
/** For .catch(): a missing file is this value; anything else that went wrong still did. (ENOTDIR: a file is where its
 * folder was, so it is not there either.) */
const ifMissing = (value) => (e) => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return value; throw e; };

const slash = (p) => p.split(path.sep).join('/');
const sha256 = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
});
/** A JSON file's object or list; null = there is none. One that is damaged is an error, not "none". */
async function readJson(file) {
  const text = await fs.readFile(file, 'utf8').catch(ifMissing(null));
  if (text === null) return null;
  let v = null;
  try { v = JSON.parse(text); } catch {}
  if (!v || typeof v !== 'object') throw new UpdateError('unreadable', `${path.basename(file)} is damaged`);
  return v;
}
const versionOf = async (serverDir) => (await readJson(path.join(serverDir, 'package.json')))?.version ?? null;

/** <0 when a is older than b. Only the three numbers count. */
function compareVersions(a, b) {
  const n = (v) => String(v).split('-')[0].split('.').map(Number);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

/** The place a recorded path names, below base. Records can be damaged or edited: one that is not a plain path further
 * down, or that a link on the way would lead elsewhere, is refused before anything is written or moved. */
async function below(base, rel) {
  const parts = typeof rel === 'string' ? rel.split('/') : [];
  const odd = process.platform === 'win32' ? /[\\:\0]/ : /\0/;
  if (!parts.length || parts.some((p) => !p || p === '.' || p === '..' || odd.test(p))) throw new UpdateError('records', 'a recorded path is not inside this home');
  let at = base;
  for (const part of parts.slice(0, -1)) {
    at = path.join(at, part);
    const st = await fs.lstat(at).catch(ifMissing(null));
    if (!st) break;
    if (st.isSymbolicLink()) throw new UpdateError('records', `${slash(path.relative(base, at))} leads out of this home`);
  }
  return path.join(base, ...parts);
}

async function filesUnder(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await filesUnder(p));
    else if (e.isFile()) out.push(p); // links are the owner's own arrangement: an update never follows them
  }
  return out;
}
/** Every file an update could change, as paths inside AHI_OS. */
async function coveredFiles(managed) {
  const out = [];
  for (const name of COVERED) {
    const p = path.join(managed, name), st = await fs.lstat(p).catch(ifMissing(null));
    if (st?.isDirectory()) out.push(...await filesUnder(p));
    else if (st?.isFile()) out.push(p);
  }
  return out.map((p) => slash(path.relative(managed, p))).filter((rel) => !OURS.test(rel));
}
/** A whole copy, on the disk, with the file's own date (the app shows it, and sorts by it). */
async function copyInto(from, to, how = 0) {
  await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
  await fs.copyFile(from, to, how);
  const { atime, mtime } = await fs.stat(from);
  await fs.utimes(to, atime, mtime);
  await flush(to);
}
/** fn over items, a few at a time. The first failure ends it, after the ones under way. */
async function each(items, lanes, fn) {
  const queue = [...items];
  let failed = null;
  await Promise.all(Array.from({ length: lanes }, async () => { while (queue.length && !failed) await fn(queue.shift()).catch((e) => { failed ??= e; }); }));
  if (failed) throw failed;
}
/** Flush every folder from these files up to base, so that their names are on the disk too. */
async function flushFolders(files, base) {
  const dirs = new Set([base]);
  for (const f of files) for (let d = path.dirname(f); d.length > base.length && !dirs.has(d); d = path.dirname(d)) dirs.add(d);
  for (const d of dirs) await flushDir(d);
}

/** AHI_OS/backups, a folder of the home's own. A link there could lead anywhere: nothing is listed, written or removed
 * through one. */
async function backupsRoot(managed) {
  const root = path.join(managed, 'backups'), st = await fs.lstat(root).catch(ifMissing(null));
  if (st && !st.isDirectory()) throw new UpdateError('records', 'AHI_OS/backups is not a folder of this home');
  return root;
}
/** Our own backup folders, newest first. Anything else in there is not ours to touch. */
async function listBackups(managed) {
  const root = await backupsRoot(managed), at = (n) => BACKUP_NAME.exec(n)[1];
  const names = (await fs.readdir(root, { withFileTypes: true }).catch(ifMissing([]))).filter((e) => e.isDirectory() && BACKUP_NAME.test(e.name)).map((e) => e.name);
  return names.sort((a, b) => at(b).localeCompare(at(a))).map((n) => path.join(root, n));
}
const sameFile = async (a, b) => {
  const [x, y] = await Promise.all([a, b].map((p) => fs.lstat(p).catch(ifMissing(null))));
  return !!x?.isFile() && !!y?.isFile() && x.size === y.size && await sha256(a) === await sha256(b);
};
/** What a way back set aside in a backup. A link of that name is not ours: nothing behind it is read or removed. */
const asideFolders = async (dir) => (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && /^replaced(-\d+)?$/.test(e.name)).map((e) => path.join(dir, e.name));
/** Everything backUp and putBack write in a backup's folder themselves. The rest was put there by the owner. */
const COPIES = /^(files|setup\.json|half|manifest\.json(\.[0-9a-f-]+\.tmp)?)$/;
async function dropEmpty(dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await dropEmpty(path.join(dir, e.name));
  await fs.rmdir(dir).catch((e) => { if (!['ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e; });
}
/** Keep the newest `whole` backups. An older one, or one that was cut off, loses its copies; what a way back set aside
 * in it stays, but for what the home or a newer backup holds too. However often an update fails, no more than that. */
async function trimBackups(managed, whole) {
  const newer = [];
  for (const dir of await listBackups(managed)) {
    if (whole > 0 && await exists(path.join(dir, 'manifest.json'))) whole--;
    else {
      await fs.rm(path.join(dir, 'manifest.json'), { force: true }); // first: with one, a backup counts as whole
      for (const n of await fs.readdir(dir)) if (COPIES.test(n)) await fs.rm(path.join(dir, n), { recursive: true, force: true });
      for (const aside of await asideFolders(dir)) {
        for (const f of await filesUnder(aside)) {
          const rel = path.relative(aside, f);
          for (const place of [managed, ...newer]) if (await sameFile(f, path.join(place, rel))) { await fs.rm(f); break; }
        }
        await dropEmpty(aside);
      }
      if (!(await fs.readdir(dir)).length) await fs.rmdir(dir);
    }
    if (await exists(dir)) newer.push(...await asideFolders(dir));
  }
}

/**
 * Copy every covered file into AHI_OS/backups/<name>. The manifest is written last, once everything it names is on the
 * disk: a backup with one is whole. A file that changes while it is being copied is copied again, so that all of them
 * (a database and its log above all) are from one moment; if it never settles, something else is using this home.
 * Resolves to its name and the manifest's own sha256, which the journal keeps.
 */
async function backUp({ managed, from, to, setupFile, statfs = fs.statfs, lanes = 8 }) {
  await trimBackups(managed, KEEP_BACKUPS - 1);
  const name = `update-${from || 'earlier'}-to-${to}-${new Date().toISOString()}`.replace(/[^\w.-]/g, '-').replace(/\.(?=\d+Z$)/, '-');
  const dir = await below(managed, `backups/${name}`), saved = new Map();
  const now = async () => {
    const out = new Map();
    for (const rel of await coveredFiles(managed)) { const st = await fs.stat(path.join(managed, rel)).catch(ifMissing(null)); if (st) out.set(rel, { size: st.size, mark: `${st.ino} ${st.size} ${st.mtimeMs}` }); }
    return out;
  };
  const linked = ([rel, f]) => f.size > LINK_OVER && MEDIA.test(rel);
  for (let round = 0; ; round++) {
    const files = await now(), todo = [...files].filter(([rel, f]) => saved.get(rel)?.mark !== f.mark), gone = [...saved.keys()].filter((rel) => !files.has(rel));
    if (round && !todo.length && !gone.length) break;
    if (round > 3) throw new UpdateError('in-use', 'files keep changing');
    if (!round) {
      // Room for the copies, and for what a way back would set aside.
      const need = 2 * todo.filter((x) => !linked(x)).reduce((n, [, f]) => n + f.size, 0) + SPARE_BYTES, disk = await statfs(managed);
      if (Number(disk.bavail) * Number(disk.bsize) < need) throw new UpdateError('no-space', `${Math.ceil(need / 1048576)} MB needed`);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    }
    for (const rel of gone) { await fs.rm(path.join(dir, 'files', rel), { force: true }); saved.delete(rel); }
    await each(todo, lanes, async ([rel, f]) => {
      const live = path.join(managed, rel), copy = path.join(dir, 'files', rel);
      if (saved.has(rel)) await fs.rm(copy, { force: true }); // never write into a link
      let cloned = false, shared = false;
      if (linked([rel, f])) {
        cloned = await copyInto(live, copy, COPYFILE_FICLONE_FORCE).then(() => true, () => false);
        if (!cloned) { await fs.rm(copy, { force: true }); shared = await fs.link(live, copy).then(() => true, () => false); }
      }
      if (!cloned && !shared) { try { await copyInto(live, copy); } catch (e) { if (e.code === 'ENOENT') return; throw e; } } // gone since: the next round sees it
      saved.set(rel, { ...f, sha256: await sha256(copy), ...(shared ? { shared } : {}) });
    });
  }
  if (setupFile && await exists(setupFile)) await copyInto(setupFile, path.join(dir, 'setup.json'));
  await flushFolders([...saved.keys()].map((rel) => path.join(dir, 'files', rel)), managed);
  const files = [...saved].map(([rel, { mark, ...f }]) => ({ path: rel, ...f }));
  await atomic(path.join(dir, 'manifest.json'), { from, to, at: new Date().toISOString(), files });
  return { backup: name, sum: await sha256(path.join(dir, 'manifest.json')) };
}

/** Put the covered folders back exactly as the backup has them. Checks everything first, then moves; can be cut off and
 * run again any number of times. What was there goes to <backup>/replaced (replaced-2… for a further attempt). */
async function putBack({ managed, backup, sum, created = [], log }) {
  const dir = (await listBackups(managed)).find((d) => path.basename(d) === backup), list = dir && path.join(dir, 'manifest.json');
  if (!dir || !await exists(list)) throw new UpdateError('no-backup', `${backup} is not there`);
  if (await sha256(list) !== sum) throw new UpdateError('damaged', 'the backup\'s own list is not the one that was written');
  if (!Array.isArray(created) || created.some((rel) => !MADE.test(rel))) throw new UpdateError('records', 'the journal names a file no update makes');
  const manifest = await readJson(list);
  const same = async (file, sum) => !!(await fs.lstat(file).catch(ifMissing(null)))?.isFile() && await sha256(file) === sum;
  const todo = [], old = new Set();
  for (const f of manifest.files) {
    const live = await below(managed, f.path), saved = await below(path.join(dir, 'files'), f.path);
    if (!COVERED.includes(f.path.split('/')[0])) throw new UpdateError('records', 'the backup names a file no update touches');
    old.add(f.path);
    if (await same(live, f.sha256)) continue;
    if (!await same(saved, f.sha256)) {
      const [a, b] = await Promise.all([live, saved].map((p) => fs.lstat(p, { bigint: true }).catch(ifMissing(null))));
      if (f.shared && a && b && a.ino === b.ino && a.dev === b.dev) { await log(`${f.path} was edited after the backup and shares its bytes with it: left as it is.`); continue; }
      throw new UpdateError('damaged', `the backup's copy of ${f.path} is damaged`);
    }
    todo.push({ rel: f.path, live, saved });
  }
  const since = (await coveredFiles(managed)).filter((rel) => !old.has(rel));
  for (const rel of created) if (await exists(await below(managed, rel)) && !old.has(rel) && !since.includes(rel)) since.push(rel);

  let kept = null;
  const moved = [];
  const aside = async (rel) => {
    const live = path.join(managed, rel), st = await fs.lstat(live).catch(ifMissing(null));
    if (!st) return;
    if (!kept) for (let n = 1; ; n++) { kept = path.join(dir, n === 1 ? 'replaced' : `replaced-${n}`); if (!await exists(kept)) break; }
    const to = path.join(kept, st.isDirectory() ? `${rel}.folder` : rel);
    await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    await fs.rename(live, to);
    moved.push(live, to);
  };
  for (const rel of since) await aside(rel);
  // Made whole in the backup's own folder (the same disk), then moved in: a cut never leaves half a file in the home.
  const half = path.join(dir, 'half');
  for (const { rel, live, saved } of todo) {
    await fs.rm(half, { force: true });
    await copyInto(saved, half);
    await aside(rel);
    await fs.mkdir(path.dirname(live), { recursive: true, mode: 0o700 });
    await fs.rename(half, live);
    moved.push(live);
  }
  await flushFolders(moved.filter((p) => path.dirname(p).startsWith(managed)), managed);
}

// ── The owner's own server settings ─────────────────────────────────────────────────────────────────────────────
// Budgets, model choices, a Telegram token…: AHI_OS/state/server.env, plain KEY=value lines. Up to 0.2.7 they had to go
// into a .env inside the app's install folder, which every update deletes.
const settingsFile = (managed) => path.join(managed, 'state', 'server.env');
/** Never taken from a settings file: they would change how the server process itself, or a program it starts, runs, or
 * make it write other settings down (NODE_DEBUG=child_process puts every child's whole environment in the log). */
const REFUSED = /^(PATH|HOME|USERPROFILE|(NODE|LD|DYLD|ELECTRON|NPM_CONFIG|UV|GLIBC|MALLOC|V8)_.*|NODE|DEBUG|BASH_ENV|ENV|SHELLOPTS|PS4|IFS|COMSPEC|PATHEXT|SSLKEYLOGFILE|OPENSSL_(CONF|MODULES)|GIT_(TRACE.*|SSH.*|EXEC_PATH|CONFIG.*))$/i;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The copies build/installer.nsh kept of a .env it was about to lose with the app's old folder, the newest last. */
async function keptCopies(kept) {
  const names = kept ? await fs.readdir(kept).catch(ifMissing([])) : [];
  return names.map((n) => /^server-(\d+)\.env$/.exec(n)).filter(Boolean).sort((a, b) => a[1] - b[1]).map((m) => path.join(kept, m[0]));
}
/** Settings from these files. One order everywhere, the last one wins: the installer's copies from old to new, the .env
 * in the app's folder, the owner's own server.env. A key left blank counts: it switches that setting off. */
async function settingsIn(files) {
  const all = {};
  for (const f of files) for (const [k, v] of Object.entries(parseEnv(await fs.readFile(f, 'utf8').catch(ifMissing(''))))) if (NAME.test(k) && !REFUSED.test(k)) all[k] = v;
  return all;
}
const appEnv = (serverDir) => (serverDir ? [path.join(serverDir, '.env')] : []);
/** The settings a server starts with, wherever they still are: the version an update goes back to gets them too. */
const readSettings = async (managed, { serverDir, kept } = {}) => settingsIn([...await keptCopies(kept), ...appEnv(serverDir), settingsFile(managed)]);

/** KEY=value in a quoting that reads back as exactly this value, or null when none does. */
function settingLine(key, value) {
  return ["'", '"', '`'].map((q) => `${key}=${q}${value}${q}`).find((line) => parseEnv(line)[key] === value) ?? null;
}

// ── Migrations ──────────────────────────────────────────────────────────────────────────────────────────────────
// Each runs once per home, in order. ctx.make(rel) must be called before a file is created: a rollback takes it out.

/** Bring settings from these files into the owner's settings file. A key already there wins. Names logged, never values. */
async function addSettings({ managed, files, make = async () => {}, log }) {
  const file = settingsFile(managed), had = await fs.readFile(file, 'utf8').catch(ifMissing(null)), mine = parseEnv(had ?? '');
  const lines = [], names = [];
  for (const [key, value] of Object.entries(await settingsIn(files))) {
    if (value === '' || key in mine) continue;
    const line = settingLine(key, value);
    if (!line) { await log(`Setting ${key} could not be carried over: add it to AHI_OS/state/server.env by hand.`); continue; }
    lines.push(line); names.push(key);
  }
  if (!lines.length) return;
  if (had === null) await make('state/server.env');
  const head = had === null ? '# Your own AHI settings, one KEY=value per line. Updates never change this file.\n' : had.endsWith('\n') || !had ? had : `${had}\n`;
  await atomic(file, `${head}${lines.join('\n')}\n`);
  await log(`Settings carried over from the app's folder: ${names.join(', ')}.`);
}
const carrySettings = async ({ managed, serverDir, kept, make, log }) => addSettings({ managed, files: [...await keptCopies(kept), ...appEnv(serverDir)], make, log });
/** The installer's copies go once the home is on its version and the owner's file has every setting in them. */
async function dropKept({ managed, kept }) {
  const copies = await keptCopies(kept), mine = await settingsIn([settingsFile(managed)]);
  if (!copies.length || Object.entries(await settingsIn(copies)).some(([k, v]) => v !== '' && !(k in mine))) return;
  for (const f of copies.reverse()) await fs.rm(f); // newest first: the next one kept is numbered after what is left
  await fs.rmdir(kept).catch(() => {}); // only when empty
}

/** The folder every agent turn runs in. Claude files a conversation's working memory under the folder it ran in, so
 * it must be the same folder after an update (the app's own folder moves: on Linux it is a new one at every start). */
const turnFolder = (managed) => path.join(managed, 'state', 'turn-folder');
/** Claude's name for a folder's sessions. It shortens names over 200 characters its own way: null, not a guess. */
const projectName = (dir) => { const n = dir.replace(/[^A-Za-z0-9]/g, '-'); return n.length <= 200 ? n : null; };

/** Copy each running conversation (sessions.json), and what Michael noted to himself, to where the turn folder looks. */
async function carryConversations({ managed, make, log }) {
  // { "<agent>:<chat>": { claudeSessionId? } } in every version so far. Anything else is not guessed at.
  const store = await readJson(path.join(managed, 'state', 'sessions.json')) ?? {};
  if (Array.isArray(store) || Object.values(store).some((s) => !s || typeof s !== 'object' || Array.isArray(s) || !['string', 'undefined'].includes(typeof (s.claudeSessionId ?? undefined)))) throw new UpdateError('unreadable', 'sessions.json is not a list of conversations');
  const projects = path.join(managed, 'providers', 'claude', '.claude', 'projects');
  const name = projectName(turnFolder(managed));
  const dirs = (await fs.readdir(projects, { withFileTypes: true }).catch(ifMissing([]))).filter((e) => e.isDirectory() && e.name !== name).map((e) => e.name);
  if (!dirs.length) return;
  if (!name) return log('Conversations start fresh once: this AHI folder\'s path is too long to carry their working memory.');
  const rel = (...p) => slash(path.relative(managed, path.join(projects, name, ...p)));
  const copy = async (from, ...to) => {
    const dest = path.join(projects, name, ...to);
    if (await exists(dest)) return false;
    await make(rel(...to));
    await copyInto(from, dest);
    return true;
  };
  const ids = new Set(Object.values(store).map((s) => s.claudeSessionId).filter((id) => id && /^[\w-]{1,80}$/.test(id)));
  let carried = 0;
  for (const id of ids) for (const d of dirs) {
    const file = path.join(projects, d, `${id}.jsonl`);
    if (!await exists(file)) continue;
    if (await copy(file, `${id}.jsonl`)) carried++;
    const extra = path.join(projects, d, id);
    if (await exists(extra)) for (const p of await filesUnder(extra)) await copy(p, id, path.relative(extra, p));
    break;
  }
  // The server's own folders only (…/ahi-server), newest notes first: an older folder never replaces a newer note.
  const notes = [];
  for (const d of dirs.filter((x) => x.endsWith('-ahi-server'))) {
    const dir = path.join(projects, d, 'memory');
    const files = await filesUnder(dir).catch(ifMissing([]));
    if (files.length) notes.push({ dir, files, at: Math.max(...await Promise.all(files.map(async (f) => (await fs.stat(f)).mtimeMs))) });
  }
  for (const { dir, files } of notes.sort((a, b) => b.at - a.at)) for (const f of files) await copy(f, 'memory', path.relative(dir, f));
  if (carried || notes.length) await log(`Working memory carried over for ${carried} conversation(s).`);
}

/** The calendar's week and decisions were looked for inside Claude's sign-in folder; they belong in mission control. */
async function carryCalendar({ managed, make }) {
  const old = path.join(managed, 'providers', 'claude', 'AHI', 'AHI_OS', 'mission-control', 'schedule');
  for (const p of await filesUnder(old).catch(ifMissing([]))) {
    const rel = slash(path.join('mission-control', 'schedule', path.relative(old, p)));
    const dest = path.join(managed, rel);
    if (await exists(dest)) continue;
    await make(rel);
    await copyInto(p, dest);
  }
}

const SETTINGS = '0.3.0-settings';
const MIGRATIONS = [
  { id: SETTINGS, run: carrySettings },
  { id: '0.3.0-conversations', run: carryConversations },
  { id: '0.3.0-calendar', run: carryCalendar },
];

// ── The update itself ───────────────────────────────────────────────────────────────────────────────────────────
const record = (managed, file) => readJson(path.join(managed, file)).catch((e) => { throw blocked(e); });
const saveJournal = (managed, j) => atomic(path.join(managed, JOURNAL_FILE), { ...j, at: new Date().toISOString() });
const dropJournal = (managed) => fs.rm(path.join(managed, JOURNAL_FILE), { force: true });
const stamp = (managed, version, migrations) => atomic(path.join(managed, VERSION_FILE), { version, migrations, at: new Date().toISOString() });

/** A note cut off while it was written: the one before it still stands. */
async function sweepNotes(managed) {
  for (const n of await fs.readdir(path.join(managed, 'state')).catch(ifMissing([]))) if (n.endsWith('.tmp') && OURS.test(`state/${n}`)) await fs.rm(path.join(managed, 'state', n), { force: true });
}

/** A home made by this version: nothing to migrate. */
const markFresh = (managed, version) => stamp(managed, version, MIGRATIONS.map((m) => m.id));
/** Does this folder look as if no AHI ever ran here? Before the owner's key is there, setup itself writes only the language
 * into state, the AI every agent starts on, and the key under a passing name. A home that lost its state folder looks the same: ask setup too. */
const neverUsed = async (managed) => {
  const names = await fs.readdir(path.join(managed, 'state')).catch(ifMissing([]));
  if (await exists(path.join(managed, 'backups')) || !names.every((n) => /^(ui-prefs\.json|bot-settings\.json|(users|bot-settings)\.json\.[0-9a-f-]+\.tmp)$/.test(n))) return false;
  return !names.includes('bot-settings.json') || firstChoice(await readJson(path.join(managed, 'state', 'bot-settings.json')).catch(() => null));
};
/** Only what setup writes there first: one AI for every agent, and nothing else. A setting somebody made later says the home was used. */
const firstChoice = (s) => !!s && Object.values(s).length > 0 && Object.values(s).every((a) => a && Object.keys(a).join() === 'brain' && a.brain === Object.values(s)[0].brain);

/**
 * Where this home stands for `version` of the app. Only reads.
 *   recover   an update is under way, or was cut off: whoever owns the home puts it back first
 *   update    it is older: back up and migrate   · held   this update failed here and waits for a retry
 *   newer     a later version has had this home: this one must not open it   · none   nothing to do
 * src/update-gate.ts reads the same two records before a server opens the home.
 */
async function stage({ managed, version }) {
  const have = await record(managed, VERSION_FILE), j = await record(managed, JOURNAL_FILE);
  // The version is written before the journal's last line: a home that has it proved itself, whatever the journal says.
  if (j && have?.version !== j.to && ['migrating', 'starting', 'rolling-back'].includes(j.phase)) return { at: 'recover', have, j };
  const ahead = version && have ? compareVersions(have.version, version) : -1;
  if (ahead > 0) return { at: 'newer', have, j };
  if (!version || ahead === 0) return { at: 'none', have, j };
  if (j?.to === version && j.phase === 'rolled-back') return { at: 'held', have, j };
  return { at: 'update', have, j };
}

/** Put the home back and finish the journal: held with `error`, or as if the update never began (error null). Said
 * first, done second: from the first line on, every start comes back here until it is done. */
async function goBack({ managed, j, error, log }) {
  const back = { from: j.from, to: j.to, attempt: j.attempt, backup: j.backup, sum: j.sum, created: j.created, error };
  try {
    if (j.phase !== 'rolling-back') await saveJournal(managed, { ...back, phase: 'rolling-back' });
    await putBack({ managed, backup: j.backup, sum: j.sum, created: j.created, log });
    if (!error) { await dropJournal(managed); return null; }
    const held = { from: j.from, to: j.to, phase: 'rolled-back', backup: j.backup, error };
    await saveJournal(managed, held);
    return held;
  } catch (e) {
    const stop = blocked(e);
    await log(`Putting everything back after the update to ${j.to} is not finished (${stop.message}). The backup is AHI_OS/backups/${j.backup}. AHI starts once it is.`);
    throw stop;
  }
}

/** Finish what a cut left open, so that the home is as the version before left it. Resolves to its stage then. The caller
 * owns the home, so no server is waiting on an update of it. */
async function recover({ managed, version, log = async () => {} }) {
  await sweepNotes(managed);
  const s = await stage({ managed, version });
  if (s.at !== 'recover') return s;
  await goBack({ managed, j: s.j, error: s.j.phase === 'rolling-back' ? s.j.error : null, log });
  await log(`An interrupted update to ${s.j.to} was undone.`);
  return stage({ managed, version });
}

/**
 * Bring the home up to `version`. Resolves to { updating, held }: updating = this attempt's own id: the new server must
 * now prove itself (then commit() or rollback(), which take that id and no other: another AHI may have begun again since);
 * held = this update already failed here and waits for the owner's retry.
 * Throws UpdateError after putting everything back when the backup or a migration fails. The caller owns the home.
 */
async function prepare({ managed, serverDir, kept, version, setupFile, log = async () => {}, migrations = MIGRATIONS, statfs, lanes }) {
  const s = await recover({ managed, version, log });
  if (s.at === 'newer') throw new UpdateError('newer', `this home is on ${s.have.version}`);
  if (s.at === 'none') { // this version was installed again: what that kept. Until it works, readSettings reads the copies
    await (async () => { await addSettings({ managed, files: await keptCopies(kept), log }); await dropKept({ managed, kept }); })().catch((e) => log(`Settings kept by the installer are not in your own file yet (${e.message}).`));
  }
  if (s.at !== 'update') return { updating: false, held: s.at === 'held' ? s.j : null };
  const from = s.have?.version ?? null, attempt = crypto.randomUUID(), created = [];
  let j = null;
  try {
    const saved = await backUp({ managed, from, to: version, setupFile, statfs, lanes });
    const note = async (phase, more) => { const next = { from, to: version, phase, attempt, ...saved, created, ...more }; await saveJournal(managed, next); j = next; };
    await note('migrating');
    const done = new Set(s.have?.migrations ?? []);
    const make = async (rel) => {
      if (!MADE.test(rel)) throw new UpdateError('migration', `${rel} is not a place an update makes files`);
      await below(managed, rel); created.push(rel); await note('migrating');
    };
    for (const m of migrations) if (!done.has(m.id)) await m.run({ managed, serverDir, kept, log, make });
    if (done.has(SETTINGS)) await addSettings({ managed, files: await keptCopies(kept), make, log });
    await flushFolders(created.map((rel) => path.join(managed, rel)), managed);
    await note('starting', { migrations: [...new Set([...done, ...migrations.map((m) => m.id)])] });
    await log(`Updating from ${from || 'an earlier version'} to ${version}. Backup: AHI_OS/backups/${saved.backup}.`);
    return { updating: attempt, held: null };
  } catch (e) {
    const error = e instanceof UpdateError ? e : new UpdateError(e.code === 'ENOSPC' ? 'no-space' : 'migration', e.message);
    if (j) await goBack({ managed, j, error: error.code, log });
    // Nothing was touched yet. Another program using the home is this moment's trouble, not this version's: not held.
    else if (error.code !== 'in-use') await saveJournal(managed, { from, to: version, phase: 'rolled-back', backup: null, error: error.code }).catch(() => {}); // no room for a note either: the next start tries again
    await log(`The update to ${version} could not finish (${error.message}). ${j ? 'Everything was put back.' : 'Nothing was changed.'}`);
    throw error;
  }
}

/** The new server answered: from here on the home is on its version. Throws unless that is on the disk; the tidying
 * after it can wait for another day. */
async function commit({ managed, attempt, kept, log = async () => {} }) {
  const j = await record(managed, JOURNAL_FILE);
  if (j?.phase !== 'starting' || j.attempt !== attempt) throw new UpdateError('records', 'this update is not the one waiting to be finished');
  await stamp(managed, j.to, j.migrations);
  try {
    await saveJournal(managed, { from: j.from, to: j.to, phase: 'done', backup: j.backup });
    await trimBackups(managed, KEEP_BACKUPS);
    await dropKept({ managed, kept });
  } catch (e) { await log(`Tidying up after the update to ${j.to} is not finished (${e.message}). Nothing depends on it.`); }
}

/** The new server never came up: the home goes back to exactly what the old version left. */
async function rollback({ managed, attempt, reason, log = async () => {} }) {
  const { have, j } = await stage({ managed, version: null });
  if (!j || have?.version === j.to || j.attempt !== attempt || !['starting', 'rolling-back'].includes(j.phase)) return null;
  const held = await goBack({ managed, j, error: reason, log });
  await log(`AHI ${j.to} did not start, so the update was undone. Everything is as it was.`);
  return held;
}

/** The owner asked to try again. */
async function release({ managed }) {
  if ((await record(managed, JOURNAL_FILE))?.phase === 'rolled-back') await dropJournal(managed);
}

module.exports = { prepare, commit, rollback, recover, release, stage, markFresh, neverUsed, versionOf, compareVersions, keptCopies, readSettings, settingsFile, settingLine, turnFolder, projectName, UpdateError, MIGRATIONS };
