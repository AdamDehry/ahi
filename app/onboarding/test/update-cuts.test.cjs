// Nothing an update does may cost the owner anything, wherever it is cut off: killed at every single step of the backup,
// the migrations and the way back, a disk that fills up, a database with a live log beside it, records and files that
// were damaged, another server on the same home. Every case ends with the old data exactly as it was.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const U = require('../src/home-update.cjs');
const { cut } = require('../scripts/update-cuts.cjs');
const { write, read, temp, snapshot, changed, current, lived, desk } = require('./update-home.cjs');

const src = path.resolve(__dirname, '../src');
const backups = (managed) => { try { return readdirSync(path.join(managed, 'backups')).map((n) => path.join(managed, 'backups', n)); } catch { return []; } };
const underneath = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? underneath(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []);
/** Everything put aside by any way back, by content. */
const setAside = (managed) => backups(managed).flatMap((b) => readdirSync(b).filter((n) => n.startsWith('replaced')).flatMap((n) => underneath(path.join(b, n)))).map((f) => readFileSync(f, 'utf8'));

/** What a new version does to a home before it dies: new formats, a deleted file, new files, a damaged users file, and a
 * database with writes in a log the old version never had. */
async function newServerRan(managed) {
  const s = (rel) => path.join(managed, 'state', rel);
  await fs.writeFile(s('sessions.json'), 'the new format');
  await fs.writeFile(s('users.json'), '[{"tok');
  await fs.rm(s('clipboard/dana.json'));
  await fs.writeFile(s('notes.db'), 'pages of the new version');
  await fs.writeFile(s('notes.db-wal'), 'writes of the new version');
  await write(s('brand-new/index.json'), '{"v":2}');
}
const withDatabase = async (t) => { const h = await lived(t); await write(path.join(h.managed, 'state/notes.db'), 'pages'); return h; };

/** The next start after a cut, on code that is allowed to finish. The home must be whole when a new server would open it. */
async function nextStart(h, before) {
  let r = await U.prepare(h.args);
  if (r.held) { assert.deepEqual(await snapshot(h.managed), before, 'held: as the old version left it'); await U.release(h.args); r = await U.prepare(h.args); }
  if (r.updating) {
    assert.deepEqual(changed(before, await snapshot(h.managed)), [], 'the old data is untouched when the new server opens it');
    r = { held: await U.rollback({ ...current(h.args), reason: 'stopped' }) };
  }
  assert.equal(r.held?.to, '0.3.0');
  assert.deepEqual(await snapshot(h.managed), before, 'back exactly as it was');
}
/** Cut a copy of the home at step 1, 2, 3… until the update gets to its end, several at a time. */
async function everyStep(t, h, phase, modes, check) {
  const jobs = [], root = await temp(t, 'cuts');
  let n = 0, end = false, ran = 0;
  const lane = async () => {
    while (!end) {
      const at = ++n;
      for (const mode of modes) {
        const dir = path.join(root, `${phase}-${at}-${mode}`), managed = path.join(dir, 'AHI_OS');
        await fs.cp(h.dir, dir, { recursive: true });
        const serverDir = path.join(dir, 'app', 'ahi-server');
        const r = await cut({ src, phase, n: at, mode, managed, serverDir });
        if (r.done && !r.reached) { end = true; continue; }
        ran++;
        try { await check({ dir, managed, serverDir, args: { managed, serverDir, version: '0.3.0' } }, r); }
        catch (e) { e.message = `${phase} cut at step ${at} (${mode}): ${e.message}`; throw e; }
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  };
  for (let i = 0; i < Math.min(6, os.cpus().length); i++) jobs.push(lane());
  await Promise.all(jobs);
  assert.ok(ran > 20, `only ${ran} cuts: the harness is not reaching the update`);
  t.diagnostic(`${ran} cuts`);
}

test('killed at any step of the backup and the migrations: the old data is untouched and the next start updates', async (t) => {
  const h = await withDatabase(t), before = await snapshot(h.managed);
  await everyStep(t, h, 'prepare', ['before', 'torn'], (c) => nextStart(c, before));
});

test('killed at any step of the way back: the next start finishes it before any server opens the home', async (t) => {
  const h = await withDatabase(t), before = await snapshot(h.managed);
  await U.prepare(h.args);
  await newServerRan(h.managed);
  await everyStep(t, h, 'rollback', ['before', 'torn'], async (c) => {
    await nextStart(c, before);
    const kept = setAside(c.managed);
    for (const text of ['the new format', '[{"tok', 'pages of the new version', 'writes of the new version', '{"v":2}']) assert.ok(kept.includes(text), `what the new version wrote is kept: ${text}`);
  });
});

test('the disk fills up at any step of an update, or of the way back: said, and nothing is lost', async (t) => {
  const h = await withDatabase(t), before = await snapshot(h.managed);
  await everyStep(t, h, 'prepare', ['full'], (c) => nextStart(c, before));
  await U.prepare(h.args);
  await newServerRan(h.managed);
  await everyStep(t, h, 'rollback', ['full'], async (c, r) => {
    if (r.error) assert.ok(r.blocked, 'no server may start on it'); // only a cut in the very last note can end well
    await nextStart(c, before);
  });
});

test('a database log is never shared with its backup, however big: the new server rewriting it changes nothing', async (t) => {
  const h = await lived(t), big = Buffer.alloc(5 * 1024 * 1024, 7);
  for (const f of ['notes.db', 'notes.db-wal', 'notes.db-shm', 'notes.db-journal', 'old.sqlite3', 'old.sqlite3-wal', 'odd-name']) await write(path.join(h.managed, 'state', f), big);
  await write(path.join(h.managed, 'state/media/trip.mp4'), big);
  const before = await snapshot(h.managed);
  await U.prepare(h.args);
  for (const f of await fs.readdir(path.join(h.managed, 'state'))) {
    if (!/^(notes|old|odd)/.test(f)) continue;
    const w = await fs.open(path.join(h.managed, 'state', f), 'r+'); // in place, as SQLite writes
    await w.write(Buffer.alloc(4096), 0, 4096, 0); await w.truncate(8192); await w.close();
  }
  await U.rollback({ ...current(h.args), reason: 'stopped' });
  assert.deepEqual(changed(before, await snapshot(h.managed)), []);
});

const python = spawnSync('python3', ['-c', 'import sqlite3']).status === 0;
test('real SQLite: what only the log holds survives, and what the failed version wrote does not come back', { skip: !python && 'no python3 with sqlite3 here' }, async (t) => {
  const h = await lived(t), db = path.join(h.managed, 'state/notes.db');
  // The writer is killed, so its log stays: the rows are in the log only.
  const sql = (code) => spawnSync('python3', ['-c', `import sqlite3,os,sys\nc=sqlite3.connect(sys.argv[1])\n${code}`, db], { encoding: 'utf8' });
  const add = (text, rows) => sql(`c.execute('pragma journal_mode=wal');c.execute('pragma wal_autocheckpoint=0');c.execute('create table if not exists n(t text, pad blob)')\nfor i in range(${rows}): c.execute('insert into n values(?,?)',('${text}',os.urandom(4000)))\nc.commit();os.kill(os.getpid(),9)`);
  const rows = () => sql("print(sorted(c.execute('select t,count(*) from n group by t').fetchall()), c.execute('pragma integrity_check').fetchone()[0])").stdout.trim();
  add('old', 1200);
  assert.ok((await fs.stat(`${db}-wal`)).size > 4 * 1024 * 1024, 'a live log over 4 MB');
  await U.prepare(h.args);
  sql("c.execute('pragma wal_checkpoint(truncate)')"); // the new version folds the log in…
  add('new', 30); // …and starts another, then dies
  await U.rollback({ ...current(h.args), reason: 'stopped' });
  assert.equal(rows(), "[('old', 1200)] ok");
});

test('a log the new version made beside an old database is taken away with it', async (t) => {
  const h = await withDatabase(t), before = await snapshot(h.managed);
  await U.prepare(h.args);
  for (const s of ['-wal', '-shm', '-journal']) await write(path.join(h.managed, `state/notes.db${s}`), 'of the new version');
  await U.rollback({ ...current(h.args), reason: 'stopped' });
  assert.deepEqual(await snapshot(h.managed), before);
});

test('a damaged backup never replaces good data: the way back stops before it touches anything', async (t) => {
  const h = await withDatabase(t);
  await U.prepare(h.args);
  await newServerRan(h.managed);
  const after = await snapshot(h.managed), [dir] = backups(h.managed);
  await fs.writeFile(path.join(dir, 'files/state/sessions.json'), 'rotten');
  await assert.rejects(U.rollback({ ...current(h.args), reason: 'stopped' }), (e) => e.blocked && e.code === 'damaged');
  assert.deepEqual(await snapshot(h.managed), after);
  await assert.rejects(U.prepare(h.args), (e) => e.blocked, 'and no start gets past it');
});

test('a backup is on the disk before anything says it is', async (t) => {
  const h = await lived(t), real = { open: fs.open, rename: fs.rename }, done = [];
  t.after(() => Object.assign(fs, real));
  fs.open = async (f, ...a) => { const x = await real.open(f, ...a), sync = x.sync.bind(x); x.sync = async () => { await sync(); done.push(`sync ${f}`); }; return x; };
  fs.rename = async (a, b) => { await real.rename(a, b); done.push(`rename ${b}`); };
  await U.prepare(h.args);
  const [dir] = backups(h.managed), published = done.indexOf(`rename ${path.join(dir, 'manifest.json')}`);
  const { files } = JSON.parse(read(dir, 'manifest.json'));
  assert.ok(published > 0 && files.length > 4);
  for (const f of files) { const i = done.indexOf(`sync ${path.join(dir, 'files', ...f.path.split('/'))}`); assert.ok(i >= 0 && i < published, `${f.path} is flushed first`); }
  if (process.platform !== 'win32') assert.ok(done.slice(0, published).includes(`sync ${path.join(dir, 'files/state')}`), 'and the folders that name them');
});

test('records that point outside the home are refused, and nothing is written there', async (t) => {
  for (const spoil of ['manifest', 'created', 'backup', 'link']) {
    const h = await withDatabase(t), outside = path.join(h.dir, 'outside');
    await write(path.join(outside, 'mine.txt'), 'mine');
    await U.prepare(h.args);
    const [dir] = backups(h.managed), journal = path.join(h.managed, 'state/update.json'), manifest = path.join(dir, 'manifest.json');
    const edit = async (file, fn) => { const v = JSON.parse(read(file)); fn(v); await fs.writeFile(file, JSON.stringify(v)); };
    if (spoil === 'manifest') { await write(path.join(dir, 'outside/mine.txt'), 'theirs'); await edit(manifest, (m) => m.files.push({ path: '../outside/mine.txt', size: 6, sha256: require('node:crypto').createHash('sha256').update('theirs').digest('hex') })); }
    if (spoil === 'created') await edit(journal, (j) => j.created.push('../outside/mine.txt'));
    if (spoil === 'backup') { await fs.cp(dir, path.join(h.dir, 'elsewhere'), { recursive: true }); await edit(journal, (j) => { j.backup = '../../elsewhere'; }); }
    if (spoil === 'link') { await fs.rename(path.join(h.managed, 'state/clipboard'), path.join(h.dir, 'moved')); await fs.symlink(outside, path.join(h.managed, 'state/clipboard'), 'junction'); }
    await assert.rejects(U.rollback({ ...current(h.args), reason: 'stopped' }), (e) => e.blocked, spoil);
    assert.deepEqual((await fs.readdir(outside)), ['mine.txt'], spoil);
    assert.equal(read(outside, 'mine.txt'), 'mine', spoil);
  }
});

test('what cannot be read is not "not there": the update is held, not half done', { skip: (process.platform === 'win32' || process.getuid() === 0) && 'needs a user file permissions apply to' }, async (t) => {
  for (const rel of ['app/ahi-server/.env', 'AHI_OS/state/sessions.json', 'AHI_OS/providers/claude/AHI/AHI_OS/mission-control/schedule', 'AHI_OS/state/clipboard']) {
    const h = await lived(t), p = path.join(h.dir, rel), before = await snapshot(h.managed);
    await fs.chmod(p, 0);
    try { await assert.rejects(U.prepare(h.args), (e) => e instanceof U.UpdateError && !e.blocked, rel); }
    finally { await fs.chmod(p, 0o700); }
    assert.deepEqual(await snapshot(h.managed), before, rel);
    assert.ok((await U.prepare(h.args)).held, rel);
  }
  const h = await lived(t);
  await write(path.join(h.managed, 'state/sessions.json'), '{"michael:1":{"clau'); // torn long ago
  await assert.rejects(U.prepare(h.args), (e) => e instanceof U.UpdateError);
});

test('an update that already proved itself is never undone, and a newer one starts from the version that worked', async (t) => {
  const h = await lived(t), before = await snapshot(h.managed);
  await U.prepare(h.args); // 0.3.0 migrated, then the computer went off before its server ever answered
  await fs.writeFile(path.join(h.managed, 'state/sessions.json'), 'the new format');
  const newer = { ...h.args, version: '0.3.1' };
  assert.ok((await U.prepare(newer)).updating);
  assert.deepEqual(changed(before, await snapshot(h.managed)), [], '0.3.1 updates the old data, not what 0.3.0 left');
  await U.commit(current(newer));
  // Cut between "0.3.1 works" and the last note about it.
  const file = path.join(h.managed, 'state/update.json');
  await fs.writeFile(file, JSON.stringify({ ...JSON.parse(read(file)), phase: 'starting' }));
  await fs.writeFile(path.join(h.managed, 'state/sessions.json'), 'weeks of work');
  assert.deepEqual(await U.prepare(newer), { updating: false, held: null });
  await U.prepare({ ...h.args, version: '0.3.2' });
  assert.equal(read(h.managed, 'state/sessions.json'), 'weeks of work');
});

// ── The same through AHI Setup: what the owner's next click does.
test('a damaged users file does not stand in the way of putting it back', async (t) => {
  for (const cutAt of ['starting', 'rolling back']) {
    const d = await desk(t), users = path.join(d.managed, 'state/users.json'), good = read(users);
    await d.install('0.3.0', { broken: true });
    const args = { managed: d.managed, serverDir: d.serverDir, version: '0.3.0' };
    await U.prepare(args);
    await fs.writeFile(users, '[{"tok');
    if (cutAt === 'rolling back') {
      const whole = path.join(path.dirname(d.managed), 'whole');
      await fs.cp(d.managed, whole, { recursive: true });
      for (let n = 1; existsSync(users); n++) { // up to the cut that falls while the users file is away
        await fs.rm(d.managed, { recursive: true });
        await fs.cp(whole, d.managed, { recursive: true });
        assert.ok((await cut({ src, phase: 'rollback', n, mode: 'before', managed: d.managed })).killed);
      }
      await fs.rm(whole, { recursive: true });
    }
    const s = await d.open();
    await s.ensureAhi();
    assert.equal(read(users), good, cutAt);
    assert.equal(d.ran().version, '0.2.7', cutAt);
    assert.equal(s.snapshot().update?.to, '0.3.0');
    await s.stopAhi();
  }
});

test('no server starts while the way back is unfinished, and the owner is told', async (t) => {
  const d = await desk(t);
  await d.install('0.3.0', { broken: true });
  const args = { managed: d.managed, serverDir: d.serverDir, version: '0.3.0' }, state = path.join(d.managed, 'state/setup-finished.json');
  await U.prepare(args);
  await fs.writeFile(state, 'spoiled');
  const [dir] = backups(d.managed), saved = path.join(dir, 'files/state/setup-finished.json'), good = read(saved);
  await fs.writeFile(saved, 'rotten');
  const s = await d.open();
  for (let i = 0; i < 2; i++) await assert.rejects(s.ensureAhi(), /backup/i);
  assert.ok(!existsSync(path.join(d.managed, 'logs/ran.json')));
  await fs.writeFile(saved, good);
  await s.ensureAhi();
  assert.equal(d.ran().version, '0.2.7');
});

test('a server that is still using this home, on another port or not answering, is never copied from under', async (t) => {
  const d = await desk(t), before = await snapshot(d.managed);
  // Alive, holds this home's lock, answers nobody on AHI's port.
  const other = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', 'ahi-server'], { stdio: 'ignore' });
  t.after(() => other.kill());
  await write(path.join(d.managed, 'logs/gateway.pid'), `${other.pid}\n`);
  await d.install('0.3.0');
  d.ahi.ownWait = 700;
  const s = await d.open();
  await assert.rejects(s.ensureAhi(), /older copy/i);
  assert.deepEqual(await snapshot(d.managed), before);
  assert.deepEqual(backups(d.managed), []);
  const gone = new Promise((r) => other.once('exit', r));
  other.kill(); await gone;
  await s.ensureAhi(); // its lock is stale now
  assert.equal(d.ran().version, '0.3.0');
});

test('while the home is being changed, no other server can take it', async (t) => {
  const h = await lived(t), runtime = require('../src/ahi-runtime.cjs');
  const free = await runtime.own({ managed: h.managed, port: 1, token: null });
  assert.equal(read(h.managed, 'logs/gateway.pid').trim(), String(process.pid));
  await assert.rejects(runtime.own({ managed: h.managed, port: 1, token: null, waitMs: 0 }), (e) => e.code === 'computer');
  await free();
  assert.ok(!existsSync(path.join(h.managed, 'logs/gateway.pid')));
});

test('the version that worked starts with the settings it had, not the ones the failed update left', async (t) => {
  const d = await desk(t);
  await write(U.settingsFile(d.managed), 'A_SETTING=before\n');
  await d.install('0.3.0', { broken: "require('fs').writeFileSync(process.env.AHI_AI_ROOT+'/state/server.env','A_SETTING=after\\n');" });
  await d.s.stopAhi();
  await write(path.join(d.managed, 'state/server.env'), 'A_SETTING=before\n');
  const s = await d.open(), prepare = U.prepare;
  t.after(() => { U.prepare = prepare; });
  U.prepare = async (a) => { const r = await prepare(a); await write(U.settingsFile(d.managed), 'A_SETTING=after\n'); return r; }; // a migration changed it
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, d.ran().setting], ['0.2.7', 'before']);
});
