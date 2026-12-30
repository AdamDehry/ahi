// What must hold around an update whoever else is there: a version that cannot be recorded as working, two AHIs on one
// home, a retry in the middle of an open, a lock two find stale at once, records and folders that are not what they were.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync, readFileSync, readdirSync, writeFileSync, rmSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const U = require('../src/home-update.cjs');
const runtime = require('../src/ahi-runtime.cjs');
const { cut } = require('../scripts/update-cuts.cjs');
const { write, read, temp, before, end, snapshot, changed, current, lived, freePort, putServer, finishSetup, desk, usable } = require('./update-home.cjs');

const backups = (managed) => { try { return readdirSync(path.join(managed, 'backups')).map((n) => path.join(managed, 'backups', n)); } catch { return []; } };
const underneath = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? underneath(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const setAside = (managed) => backups(managed).flatMap((b) => readdirSync(b).filter((n) => n.startsWith('replaced')).flatMap((n) => underneath(path.join(b, n))));
const lockOf = (managed) => path.join(managed, 'logs/gateway.pid');
const starts = (d) => { try { return read(d.managed, 'logs/starts.log').trim().split('\n'); } catch { return []; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const health = async (d) => (await fetch(`http://127.0.0.1:${d.ahi.port}/health`)).json();
const edit = async (file, fn) => { const v = JSON.parse(read(file)); fn(v); await fs.writeFile(file, JSON.stringify(v)); };
/** Make every write of FILE fail as on a full disk, until the returned function is called. */
function fullFor(t, file) {
  const open = fs.open, back = () => { fs.open = open; };
  fs.open = async (f, ...a) => { if (String(f).startsWith(file)) throw Object.assign(Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); return open(f, ...a); };
  t.after(back);
  return back;
}

test('1. an update that cannot be recorded: the new server stops, having taken nothing, and a later version may still go back', async (t) => {
  const d = await desk(t);
  await d.s.stopAhi();
  await d.install('0.3.0');
  const before = await snapshot(d.managed), room = fullFor(t, path.join(d.managed, 'state/home-version.json'));
  let s = await d.open();
  await assert.rejects(s.ensureAhi(), /Nothing is lost/);
  assert.ok(!existsSync(lockOf(d.managed)) || !alive(Number(read(lockOf(d.managed)))), 'its server is not left running');
  assert.equal(s.ahiChild, null);
  assert.deepEqual(starts(d).slice(-1), ['0.3.0 waiting'], 'and it never was open to the owner');
  room();
  await d.install('0.3.1');
  s = await d.open();
  await s.ensureAhi();
  assert.equal(d.ran().version, '0.3.1');
  assert.deepEqual(changed(before, await snapshot(d.managed)), []);
  assert.equal((await health(d)).waiting, false);
});

test('1. the server is open to the owner only once the update is on record, and stops if nobody is there to say so', async (t) => {
  const d = await desk(t), commit = U.commit;
  t.after(() => { U.commit = commit; });
  await d.s.stopAhi();
  await d.install('0.3.0');
  let seen;
  U.commit = async (a) => { seen = [(await health(d)).waiting, existsSync(path.join(d.managed, 'state/home-version.json'))]; return commit(a); };
  const s = await d.open();
  await s.ensureAhi();
  assert.deepEqual(seen, [true, false]);
  assert.equal((await health(d)).waiting, false);
  assert.equal(JSON.parse(read(d.managed, 'state/home-version.json')).version, '0.3.0');
  await assert.rejects(commit({ managed: d.managed }), (e) => e instanceof U.UpdateError, 'nothing is recorded twice, or without an update');
});

test('2. two AHIs opened at once on one home: one update, one server, nothing of the owner\'s touched, and neither takes the other\'s away', async (t) => {
  const d = await desk(t);
  await d.s.stopAhi();
  await d.install('0.3.0');
  const before = await snapshot(d.managed), taken = [];
  // All the while the owner's app is sending: whatever a server says it took must be there in the end.
  let over = false, sent = 0;
  const send = async () => { const id = `w${sent++}`; if (await fetch(`http://127.0.0.1:${d.ahi.port}/${id}`, { method: 'POST' }).then((x) => x.ok, () => false)) taken.push(id); };
  const owner = Promise.all([0, 1].map(async () => { while (!over) { await send(); await new Promise((ok) => setTimeout(ok, 5)); } }));
  t.after(() => { over = true; });
  await write(path.join(d.managed, 'logs/slow'), '');
  const [a, b] = [await d.open(), await d.open()];
  const r = await Promise.allSettled([a.ensureAhi(), b.ensureAhi()]);
  for (const x of r) assert.ok(x.status === 'fulfilled' || x.reason.code === 'computer', x.reason?.stack);
  // On a very slow computer one may look just as the other's server is starting: it takes that update for a cut-off one,
  // undoes it and does it again, and the other's server then opens to nobody. At worst both say so, and Retry opens.
  if (!r.some((x) => x.status === 'fulfilled')) await a.ensureAhi();
  assert.equal([a, b].filter((x) => x.ahiChild).length, 1, 'the other one knows the server is not its own');
  const undone = (read(d.managed, 'logs/ahi-server.log').match(/An interrupted update to 0\.3\.0 was undone/g) || []).length;
  t.diagnostic(`undone and done again: ${undone}`);
  over = true;
  await owner;
  const n = backups(d.managed).length;
  assert.ok(n >= 1 && n <= Math.min(1 + undone, 2), `${n}: one, and a second only where the update was done again`);
  assert.deepEqual((await usable(d.managed, before)).sort(), backups(d.managed).map((b) => path.basename(b)).sort(), 'and every one of them holds everything the owner had, whole');
  await send();
  const kept = read(d.managed, 'state/written.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(taken.includes(`w${sent - 1}`), 'it takes the owner\'s work now');
  assert.deepEqual(kept.filter((w) => !w.onRecord), [], 'and no server took any before its update was on record');
  assert.deepEqual(taken.filter((id) => !kept.some((w) => w.id === id)), [], 'nothing it took was lost');
  assert.deepEqual(changed(before, await snapshot(d.managed)), []);
  assert.ok(alive(Number(read(lockOf(d.managed)))));
  assert.equal((await health(d)).waiting, false);
  assert.equal(JSON.parse(read(d.managed, 'state/home-version.json')).version, '0.3.0');
});

test('2. two servers started at once: only the one that has the home counts as started, and the other AHI joins it', async (t) => {
  const d = await desk(t);
  await d.s.stopAhi();
  await d.install('0.3.0');
  await write(path.join(d.managed, 'logs/slow'), ''); // the one that lost the home is still alive when the other answers
  const s = await d.open(), at = { managed: d.managed, port: d.ahi.port, token: await s.ownerToken() }, mine = [];
  const start = () => runtime.start({ node: process.execPath, serverDir: d.serverDir, root: path.dirname(d.managed), pending: true, ...at, onSpawn: (c) => mine.push(c) });
  before(t, () => Promise.all(mine.map(end)));
  const all = [start()];
  while (!existsSync(lockOf(d.managed))) await new Promise((r) => setTimeout(r, 5));
  all.push(start());
  const first = await Promise.race(all);
  assert.equal(first.child?.pid, Number(read(lockOf(d.managed))));
  await runtime.letGo(first.child, at);
  assert.equal((await Promise.all(all)).filter((r) => r.child).length, 1);
});

test('2. a server let go while another AHI waits for the home is not stopped by it', async (t) => {
  const d = await desk(t), fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  await d.s.stopAhi();
  await d.install('0.3.0');
  const s = await d.open(), at = { managed: d.managed, port: d.ahi.port, token: await s.ownerToken() };
  const { child } = await runtime.start({ node: process.execPath, serverDir: d.serverDir, root: path.dirname(d.managed), pending: true, ...at });
  before(t, () => end(child));
  // The update is recorded and the server let go in the moment before the waiting one looks at it.
  let done = false;
  globalThis.fetch = async (...a) => { globalThis.fetch = fetch; await runtime.letGo(child, at); done = true; return fetch(...a); };
  assert.equal(await runtime.own({ ...at, waitMs: 3000, settled: async () => done }), null);
  assert.ok(alive(child.pid) && child.exitCode === null);
});

test('2. a retry never lands in the middle of an open, nor on a home another program has', async (t) => {
  const d = await desk(t), journal = path.join(d.managed, 'state/update.json');
  await d.s.stopAhi();
  await d.install('0.3.0', { broken: true });
  const s = await d.open();
  const opening = s.ensureAhi();
  await assert.rejects(s.retryUpdate(), /already|busy|finish|wait/i);
  await opening;
  await s.stopAhi();
  assert.equal(JSON.parse(read(journal)).phase, 'rolled-back');
  const other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', 'ahi-server'], { stdio: 'ignore' });
  t.after(() => other.kill());
  await write(lockOf(d.managed), `${other.pid}\n`);
  d.ahi.ownWait = 300;
  await assert.rejects(s.retryUpdate(), (e) => e.code === 'computer');
  assert.equal(JSON.parse(read(journal)).phase, 'rolled-back', 'not released from under it');
});

test('2. nothing is changed on what was seen before the home was ours', async (t) => {
  const real = { own: runtime.own, serves: runtime.serves }, prepare = U.prepare;
  t.after(() => { Object.assign(runtime, real); U.prepare = prepare; });
  // It looks like nothing is to be done (the update is held here); a moment later another AHI has released it.
  const d = await desk(t);
  await d.s.stopAhi();
  await d.install('0.3.0', { broken: true });
  let s = await d.open();
  await s.ensureAhi();
  await s.stopAhi();
  await fs.rm(path.join(d.serverDir, 'dist/broken'));
  let owned = false;
  runtime.own = async (o) => { const free = await real.own(o); owned = !!free; return free && (async () => { owned = false; await free(); }); };
  runtime.serves = async (o) => { runtime.serves = real.serves; await U.release({ managed: d.managed }); return real.serves(o); };
  U.prepare = async (a) => { const before = await snapshot(d.managed, /^logs\//), r = await prepare(a); assert.ok(owned || JSON.stringify(await snapshot(d.managed, /^logs\//)) === JSON.stringify(before), 'changed while the home was not ours'); return r; };
  s = await d.open();
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, s.snapshot().update], ['0.3.0', null]);
  assert.equal(JSON.parse(read(d.managed, 'state/home-version.json')).version, '0.3.0');
  // It waits for the home to update it; meanwhile another AHI finished that very update, was worked in, and closed.
  await s.stopAhi();
  await d.install('0.3.1');
  runtime.own = async (o) => {
    runtime.own = real.own;
    const args = { managed: d.managed, serverDir: d.serverDir, version: '0.3.1' };
    await prepare(args); await U.commit(current(args));
    await write(path.join(d.managed, 'state/work.json'), 'since');
    return real.own(o);
  };
  U.prepare = prepare;
  s = await d.open();
  await s.ensureAhi();
  assert.deepEqual(starts(d).slice(-1), ['0.3.1'], 'an ordinary start');
  assert.equal(read(d.managed, 'state/work.json'), 'since');
});

test('3. a lock is complete from the first moment, and an empty one an older server just made is not stale', async (t) => {
  const dir = await temp(t, 'lock'), file = lockOf(dir), writeFile = fs.writeFile;
  t.after(() => { fs.writeFile = writeFile; });
  fs.writeFile = async (f, ...a) => { assert.notEqual(String(f), file, 'written under another name, then linked'); return writeFile(f, ...a); };
  const free = await runtime.own({ managed: dir, port: 1, token: null });
  assert.equal(read(file), `${process.pid}\n`, 'the format every version reads');
  assert.deepEqual(readdirSync(path.dirname(file)), ['gateway.pid']);
  await free();
  fs.writeFile = writeFile;
  await write(file, '');
  assert.equal(await runtime.clearStaleLock(dir), false);
  await assert.rejects(runtime.own({ managed: dir, port: 1, token: null, waitMs: 0 }), (e) => e.code === 'computer');
  const old = new Date(Date.now() - 20000);
  await fs.utimes(file, old, old);
  assert.equal(await runtime.clearStaleLock(dir), true, 'one that stays empty is what a crash left');
});

test('3. of two that find a lock stale, the slower never removes the one the faster just took', { skip: process.platform === 'win32' && 'uses ps' }, async (t) => {
  const dir = await temp(t, 'lock'), file = lockOf(dir);
  await write(file, `${process.pid}\n`);
  // Between "it is stale" and its removal, another process cleared it and took it.
  const run = () => { rmSync(file); writeFileSync(file, '4242\n'); return { status: 0, stdout: 'something else\n' }; };
  assert.equal(await runtime.clearStaleLock(dir, { run }), false);
  assert.equal(read(file), '4242\n');
  assert.deepEqual(readdirSync(path.dirname(file)), ['gateway.pid']);
  // One that died while it was removing a stale lock does not stand in the way for ever.
  const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise((r) => gone.once('exit', r));
  await write(file, `${gone.pid}\n`);
  const st = await fs.stat(file, { bigint: true });
  await write(`${file}.stale-${st.ino}-${st.mtimeNs}-1`, `${gone.pid}\n`);
  assert.equal(await runtime.clearStaleLock(dir), true);
  assert.deepEqual(readdirSync(path.dirname(file)), []);
});

test('4. putting back uses no name of its own inside the home', async (t) => {
  const h = await lived(t);
  await U.prepare(h.args);
  await write(path.join(h.managed, 'state/users.json'), 'the new format');
  await write(path.join(h.managed, 'state/notes.ahi-restore'), 'not ours');
  const rename = fs.rename, copy = fs.copyFile, inHome = [];
  t.after(() => Object.assign(fs, { rename, copyFile: copy }));
  fs.copyFile = async (a, b, ...r) => { if (!path.relative(h.managed, b).startsWith('backups')) inHome.push(b); return copy(a, b, ...r); };
  await U.rollback({ ...current(h.args), reason: 'stopped' });
  assert.deepEqual(inHome, []);
  assert.ok(setAside(h.managed).some((f) => read(f) === 'not ours'));
});

test('5. a backups folder that is a link, or holds folders of the owner\'s, is not ours to clean', async (t) => {
  const h = await lived(t), outside = path.join(h.dir, 'outside'), name = 'update-0.1.0-to-0.2.0-2026-01-01T00-00-00-000Z';
  await write(path.join(outside, name, 'files/mine.txt'), 'mine');
  await fs.symlink(outside, path.join(h.managed, 'backups'), 'junction');
  await assert.rejects(U.prepare(h.args), (e) => e instanceof U.UpdateError);
  assert.deepEqual([readdirSync(outside), read(outside, name, 'files/mine.txt')], [[name], 'mine']);
  await fs.rm(path.join(h.managed, 'backups'));
  await U.release(h.args);
  await write(path.join(h.managed, 'backups/update-notes/mine.txt'), 'mine');
  await fs.symlink(outside, path.join(h.managed, 'backups', name), 'junction');
  await U.prepare(h.args);
  await U.commit(current(h.args));
  assert.deepEqual([read(h.managed, 'backups/update-notes/mine.txt'), read(outside, name, 'files/mine.txt')], ['mine', 'mine']);
});

test('6. a backup\'s list that is not the one written, or a journal that names other files: nothing is moved', async (t) => {
  for (const spoil of ['list', 'created']) {
    const h = await lived(t);
    await write(path.join(h.managed, 'providers/claude/.claude.json'), 'connected');
    await U.prepare(h.args);
    if (spoil === 'list') await edit(path.join(backups(h.managed)[0], 'manifest.json'), (m) => { m.files = m.files.filter((f) => !f.path.startsWith('agents/')); });
    else await edit(path.join(h.managed, 'state/update.json'), (j) => j.created.push('providers/claude/.claude.json'));
    const after = await snapshot(h.managed);
    await assert.rejects(U.rollback({ ...current(h.args), reason: 'stopped' }), (e) => e.blocked, spoil);
    assert.deepEqual(await snapshot(h.managed), after, spoil);
  }
});

test('7. large media is cloned where the disk can, and linked only where it cannot', async (t) => {
  const copy = fs.copyFile, { COPYFILE_FICLONE_FORCE: clone } = fs.constants;
  t.after(() => { fs.copyFile = copy; });
  for (const can of [true, false]) {
    const h = await lived(t), tried = [];
    await write(path.join(h.managed, 'state/media/trip.mp4'), Buffer.alloc(5 << 20, 7));
    fs.copyFile = async (a, b, how) => { if (how !== clone) return copy(a, b, how); tried.push(path.basename(a)); if (!can) throw Object.assign(Error('no clones here'), { code: 'ENOTSUP' }); return copy(a, b); };
    await U.prepare(h.args);
    const [a, b] = await Promise.all([path.join(h.managed, 'state/media/trip.mp4'), path.join(backups(h.managed)[0], 'files/state/media/trip.mp4')].map((f) => fs.stat(f)));
    assert.deepEqual([tried, a.ino === b.ino], [['trip.mp4'], !can]);
  }
});

test('11. a folder the new version replaced by a file does not block the way back', async (t) => {
  const h = await lived(t), before = await snapshot(h.managed);
  await U.prepare(h.args);
  for (const d of ['state/business/dana', 'agents']) { await fs.rm(path.join(h.managed, d), { recursive: true }); await write(path.join(h.managed, d), `a file at ${d}`); }
  await U.rollback({ ...current(h.args), reason: 'stopped' });
  assert.deepEqual(await snapshot(h.managed), before);
  assert.equal(setAside(h.managed).filter((f) => read(f).startsWith('a file at ')).length, 2);
});

test('12. what a migration made is on the disk, folders too, before the journal says the server may start', { skip: process.platform === 'win32' && 'no folder flush there: a stated limit' }, async (t) => {
  const h = await lived(t), real = { open: fs.open, rename: fs.rename }, done = [];
  t.after(() => Object.assign(fs, real));
  fs.open = async (f, ...a) => { const x = await real.open(f, ...a), sync = x.sync.bind(x); x.sync = async () => { await sync(); done.push(path.relative(h.managed, String(f))); }; return x; };
  fs.rename = async (a, b) => { await real.rename(a, b); if (String(b).endsWith('update.json') && JSON.parse(read(b)).phase === 'starting') done.push('starting'); };
  await U.prepare(h.args);
  const at = done.indexOf('starting'), { created } = JSON.parse(read(h.managed, 'state/update.json'));
  assert.ok(at > 0 && created.length >= 2);
  const made = created.map((f) => path.dirname(f)).flatMap((d) => d.split('/').map((_, i, all) => all.slice(0, i + 1).join('/')));
  // After the last file was made there: a flush of the folder before that says nothing about its name.
  for (const d of new Set(made)) assert.ok(done.slice(0, at).lastIndexOf(d) > done.slice(0, at).findLastIndex((f) => created.includes(f) && path.dirname(f) === d), d);
});

test('13. a server that did not say it took a change is started again, even when the change is taken back', async (t) => {
  const d = await desk(t);
  await d.s.ensureAhi();
  const first = d.s.ahiChild.pid, voice = d.s.voiceEnv;
  await write(path.join(d.managed, 'logs/deaf'), ''); d.ahi.tellWait = 200;
  d.s.voiceEnv = async () => ({ OPENAI_API_KEY: 'made-up-key-0000' });
  await d.s.tellServer();
  d.s.voiceEnv = voice;
  await d.s.ensureAhi();
  assert.notEqual(d.s.ahiChild.pid, first, 'it may be running with the key');
});

test('14. a home a newer AHI has used: this one does not start, and says to install the newer one', async (t) => {
  const d = await desk(t);
  await d.s.stopAhi();
  await d.install('0.3.1');
  let s = await d.open();
  await s.ensureAhi();
  await s.stopAhi();
  const before = await snapshot(d.managed), ran = starts(d).length;
  await d.install('0.3.0');
  s = await d.open();
  await assert.rejects(s.ensureAhi(), /newer version of AHI[^]*Install the newest/);
  assert.equal(starts(d).length, ran);
  assert.deepEqual([await snapshot(d.managed), s.snapshot().update], [before, null]);
  // The newer one is open right now: it is left alone.
  await d.install('0.3.1');
  const newer = await d.open();
  await newer.ensureAhi();
  await d.install('0.3.0');
  await assert.rejects(s.ensureAhi(), /newer version of AHI/);
  assert.ok(alive(newer.ahiChild.pid) && newer.ahiChild.exitCode === null);
});

test('15. a version that keeps failing with no older one to go back to: backups do not pile up, what it left does not vanish', async (t) => {
  const d = await desk(t);
  await d.s.stopAhi();
  await d.install('0.3.0', { previous: false, broken: `const s=e.AHI_AI_ROOT+'/state/';fs.writeFileSync(s+'same.txt','the same every time');fs.writeFileSync(s+'tried.txt','try '+fs.readFileSync(e.AHI_AI_ROOT+'/logs/tries','utf8'));` });
  const before = await snapshot(d.managed), s = await d.open();
  for (let i = 1; i <= 5; i++) { await write(path.join(d.managed, 'logs/tries'), String(i)); await assert.rejects(s.ensureAhi(), /0\.3\.0/); }
  assert.deepEqual(await snapshot(d.managed), before);
  assert.ok(backups(d.managed).filter((b) => existsSync(path.join(b, 'files'))).length <= 2);
  const left = setAside(d.managed).map((f) => read(f));
  for (let i = 1; i <= 5; i++) assert.ok(left.includes(`try ${i}`), `what try ${i} left`);
  assert.ok(left.filter((x) => x === 'the same every time').length <= 2, 'one copy of the same is enough');
});

test('16. a sessions store that is not a list of conversations holds the update', async (t) => {
  for (const body of ['[]', 'null', '5', '{"michael:1":"sess-1"}', '{"michael:1":null}', '{"michael:1":{"claudeSessionId":7}}']) {
    const h = await lived(t);
    await write(path.join(h.managed, 'state/sessions.json'), body);
    const before = await snapshot(h.managed);
    await assert.rejects(U.prepare(h.args), (e) => e instanceof U.UpdateError && !e.blocked, body);
    assert.deepEqual(await snapshot(h.managed), before, body);
    assert.equal((await U.prepare(h.args)).held?.error, 'unreadable', body);
  }
  const h = await lived(t);
  await write(path.join(h.managed, 'state/sessions.json'), '{"michael:1":{"chatId":1,"botName":"michael","lastActive":"x"}}'); // one that has not begun
  assert.ok((await U.prepare(h.args)).updating);
});

// ── After an update's first server, or its way back, was cut off.
test('A. the power goes after the first new server damaged a database: the next open puts the backup back and updates afresh', async (t) => {
  const d = await desk(t), users = path.join(d.managed, 'state/users.json'), db = path.join(d.managed, 'state/notes.db');
  await d.s.stopAhi();
  await write(db, 'pages');
  await d.install('0.3.0');
  const before = await snapshot(d.managed);
  await U.prepare({ managed: d.managed, serverDir: d.serverDir, version: '0.3.0' });
  await write(db, 'half conv'); await write(`${db}-wal`, 'its own log'); await write(users, '[{"tok');
  const s = await d.open();
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, s.snapshot().update], ['0.3.0', null]);
  assert.deepEqual(changed(before, await snapshot(d.managed)), []);
  assert.ok(!existsSync(`${db}-wal`));
  for (const left of ['half conv', 'its own log', '[{"tok']) assert.ok(setAside(d.managed).some((f) => read(f) === left), `kept aside: ${left}`);
});

test('A. a first new server that crashes is not started again on what it left', async (t) => {
  const d = await desk(t), work = path.join(d.managed, 'state/work.json');
  await d.s.stopAhi();
  await write(work, 'the old format');
  // It dies without freeing its lock; the next start of it would work.
  await d.install('0.3.0', { broken: `fs.rmSync(path.join(__dirname,'broken'));fs.writeFileSync(e.AHI_GATEWAY_LOCK_PATH,String(process.pid));fs.writeFileSync(e.AHI_AI_ROOT+'/state/work.json','half');process.kill(process.pid,'SIGKILL');for(;;);` });
  const s = await d.open();
  await s.ensureAhi();
  assert.equal(read(work), 'the old format');
  assert.deepEqual([d.ran().version, s.snapshot().update?.to], ['0.2.7', '0.3.0']);
});

test('C. finishing Setup while a way back is unfinished finishes it first: the same key, and no version it did not reach', async (t) => {
  const d = await desk(t), users = path.join(d.managed, 'state/users.json'), good = read(users), args = { managed: d.managed, serverDir: d.serverDir, version: '0.3.0' };
  await d.s.stopAhi();
  await d.install('0.3.0');
  const before = await snapshot(d.managed, /^(backups|logs)\/|^setup-handoff\.json$|^state\/(update|home-version|setup-finished)\.json$/);
  await U.prepare(args);
  await write(users, '[{"tok');
  const whole = path.join(path.dirname(d.managed), 'whole');
  await fs.cp(d.managed, whole, { recursive: true });
  for (let n = 1; existsSync(users); n++) { // up to the cut that falls while the users file is away
    await fs.rm(d.managed, { recursive: true });
    await fs.cp(whole, d.managed, { recursive: true });
    assert.ok((await cut({ src: path.resolve(__dirname, '../src'), phase: 'rollback', n, mode: 'before', managed: d.managed })).killed);
  }
  const s = await d.open();
  await s.complete();
  assert.equal(read(users), good);
  assert.equal(s.snapshot().token, undefined, 'no new key');
  assert.ok(!existsSync(path.join(d.managed, 'state/home-version.json')));
  assert.deepEqual(await snapshot(d.managed, /^(backups|logs)\/|^setup-handoff\.json$|^state\/(update|home-version|setup-finished)\.json$/), before);
  await s.ensureAhi();
  assert.equal(d.ran().version, '0.2.7', 'held, as the way back said');
});

test('C. Setup is finished only on a home of its own: not during an open, nor while another program has it', async (t) => {
  const d = await desk(t);
  let s = await d.open();
  const opening = s.ensureAhi();
  await assert.rejects(s.complete(), /already|wait/i);
  await opening;
  const { pid } = s.ahiChild;
  await s.complete();
  assert.ok(alive(pid) && s.ahiChild.pid === pid, 'our own running server has the home for us: it is not stopped');
  await s.stopAhi();
  const other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', 'ahi-server'], { stdio: 'ignore' });
  t.after(() => other.kill());
  await write(lockOf(d.managed), `${other.pid}\n`);
  d.ahi.ownWait = 300;
  const before = await snapshot(d.managed);
  await assert.rejects(s.complete(), (e) => e.code === 'computer');
  assert.deepEqual(await snapshot(d.managed), before);
});

test('C. a home that was used and lost its sign-in file gets no new key, and is not called new', async (t) => {
  const d = await desk(t), users = path.join(d.managed, 'state/users.json');
  await d.s.stopAhi();
  await fs.rm(users);
  const as = await snapshot(d.managed);
  await assert.rejects(d.s.ensureAhi(), (e) => /sign-in file/.test(e.message) && !/setup/i.test(e.message)); // Finish cannot mend it: never sent there
  assert.deepEqual(await snapshot(d.managed), as, 'and no update was begun on it');
  await assert.rejects(d.s.complete(), /sign-in file is missing/);
  assert.ok(!existsSync(users) && !existsSync(path.join(d.managed, 'state/home-version.json')));
  assert.ok(!existsSync(lockOf(d.managed)), 'and the home is free again');
});

test('D. a home that moved on after a server was chosen for it: that server is not started, it looks again', async (t) => {
  const d = await desk(t), args = { managed: d.managed, serverDir: d.serverDir, version: '0.3.0' };
  await d.s.stopAhi();
  await d.install('0.3.0', { broken: true });
  let s = await d.open();
  await s.ensureAhi();
  await s.stopAhi();
  await fs.rm(path.join(d.serverDir, 'dist/broken'));
  // Held: 0.2.7 is chosen. While this AHI reads its settings, another one releases the update and gets to "starting".
  const before = await snapshot(d.managed), ran = starts(d).length, voice = s.voiceEnv;
  s.voiceEnv = async () => { s.voiceEnv = voice; await U.release(args); assert.ok((await U.prepare(args)).updating); return voice.call(s); };
  await s.ensureAhi();
  assert.deepEqual(starts(d).slice(ran), ['0.3.0 waiting'], 'the older server never opened it');
  assert.deepEqual([changed(before, await snapshot(d.managed)), s.snapshot().update], [[], null]);
});

test('D. a version that failed is not blamed on an update another AHI has begun since', async (t) => {
  const d = await desk(t), args = { managed: d.managed, serverDir: d.serverDir, version: '0.3.0' }, own = runtime.own;
  t.after(() => { runtime.own = own; });
  await d.s.stopAhi();
  await d.install('0.3.0', { broken: true });
  const s = await d.open();
  let asked = 0;
  runtime.own = async (o) => { // the second time it is to put everything back; the other one was faster, with a version that works
    if (++asked === 2) { await fs.rm(path.join(d.serverDir, 'dist/broken')); assert.ok((await U.prepare(args)).updating); }
    return own(o);
  };
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, s.snapshot().update], ['0.3.0', null]);
});

test('D. a server that finds the home is not for it is no failed version: AHI looks again', async (t) => {
  const d = await desk(t);
  await d.s.stopAhi();
  await d.install('0.3.0', { broken: `fs.rmSync(path.join(__dirname,'broken'));console.error('[update] THIS HOME IS NOT READY: made up');` });
  const s = await d.open();
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, s.snapshot().update], ['0.3.0', null]);
});

test('D. a folder this version cannot work from: the owner is told to move AHI, and an update goes back to the version before', async (t) => {
  const d = await desk(t), no = `console.error('[start] THIS FOLDER CANNOT BE USED: made up');process.exit(1);`;
  await d.s.stopAhi();
  await d.install('0.3.0', { broken: no });
  const s = await d.open();
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, s.snapshot().update.to, s.snapshot().update.reason], ['0.2.7', '0.3.0', 'folder']);
  // With no version before it to go back to, the start screen says so.
  const { STRINGS } = require('../ui/i18n.js');
  for (const lang of ['en', 'he']) for (const k of ['start.folderName', 'update.heldFolder']) assert.match(STRINGS[lang][k], /\$/, `${lang} ${k}`);
});

test('E. cleaning an old backup: what lies behind a link there is not ours', async (t) => {
  const h = await lived(t), outside = path.join(h.dir, 'outside'), old = path.join(h.managed, 'backups/update-0.1.0-to-0.2.0-2026-01-01T00-00-00-000Z');
  await write(path.join(outside, 'state/users.json'), read(h.managed, 'state/users.json')); // the same as the live one
  await write(path.join(old, 'replaced-2/state/users.json'), read(h.managed, 'state/users.json'));
  await fs.symlink(outside, path.join(old, 'replaced'), 'junction');
  await U.prepare(h.args);
  await U.commit(current(h.args));
  assert.equal(read(outside, 'state/users.json'), read(h.managed, 'state/users.json'));
  assert.deepEqual(readdirSync(old), ['replaced'], 'the real one was cleaned');
});

test('F. cleaning an old backup: only what a backup writes itself goes, never what the owner put there', async (t) => {
  const h = await lived(t), old = path.join(h.managed, 'backups/update-0.1.0-to-0.2.0-2026-01-01T00-00-00-000Z');
  for (const [f, body] of [['files/state/users.json', 'x'], ['setup.json', '{}'], ['half', 'x'], ['manifest.json.0a-1b.tmp', '{'], ['notes.txt', 'mine'], ['rescued/letter.txt', 'mine']]) await write(path.join(old, f), body);
  await fs.mkdir(path.join(old, 'empty'));
  await U.prepare(h.args);
  await U.commit(current(h.args));
  assert.deepEqual(readdirSync(old).sort(), ['empty', 'notes.txt', 'rescued']);
  assert.equal(read(old, 'rescued/letter.txt'), 'mine');
});

test('I. an answer to an earlier change does not make a later, unanswered one known', async (t) => {
  const d = await desk(t);
  await d.s.ensureAhi();
  const real = d.s.ahiChild, sent = [], child = Object.assign(new (require('node:events'))(), { connected: true, exitCode: null, signalCode: null, send: (m) => { sent.push(m.id); } });
  d.s.ahiChild = child; d.ahi.tellWait = 300;
  const until = async (n) => { while (sent.length < n) await new Promise((r) => setTimeout(r, 5)); };
  const first = d.s.tellServer(); await until(1);
  const second = d.s.tellServer(); await until(2);
  child.emit('message', { type: 'ahi:setup-applied', id: sent[0] });
  await Promise.all([first, second]);
  d.s.ahiChild = real;
  assert.equal(d.s.ahiEnvId, null, 'the next open starts it again');
});

test('J. on Windows, a list without the process that just answered cannot tell: it counts as alive', () => {
  const said = (stdout, status = 0) => runtime.lockHolderAlive(process.pid, { platform: 'win32', run: () => ({ status, stdout }) });
  assert.equal(said('INFO: No tasks are running which match the specified criteria.\r\n'), true);
  assert.equal(said(''), true);
  assert.equal(said(`"AHI.exe","${process.pid}","Console","1","50,000 K"\r\n`), true);
  assert.equal(said(`"svchost.exe","${process.pid}","Services","0","9,000 K"\r\n`), false, 'its number was given to something else');
});

test('5A. the same update begun twice: the first attempt\'s AHI records nothing and undoes nothing', async (t) => {
  const h = await lived(t), one = (await U.prepare(h.args)).updating, two = (await U.prepare(h.args)).updating;
  const all = () => snapshot(h.managed, /^logs\//), before = await all();
  await assert.rejects(U.commit({ ...h.args, attempt: one }), (e) => e instanceof U.UpdateError);
  assert.equal(await U.rollback({ ...h.args, attempt: one, reason: 'stopped' }), null);
  assert.deepEqual(await all(), before);
  await U.commit({ ...h.args, attempt: two });
  assert.equal(JSON.parse(read(h.managed, 'state/home-version.json')).version, '0.3.0');
});

test('5A. a way back that was cut off is still that attempt\'s, and only that attempt\'s, to finish', async (t) => {
  const h = await lived(t), before = await snapshot(h.managed), one = (await U.prepare(h.args)).updating;
  await write(path.join(h.managed, 'state/users.json'), 'what the new server left');
  assert.ok((await cut({ src: path.resolve(__dirname, '../src'), phase: 'rollback', n: 6, mode: 'before', managed: h.managed })).killed);
  assert.equal(JSON.parse(read(h.managed, 'state/update.json')).phase, 'rolling-back');
  assert.equal(await U.rollback({ ...h.args, attempt: 'another', reason: 'stopped' }), null);
  assert.equal((await U.rollback({ ...h.args, attempt: one, reason: 'stopped' })).to, '0.3.0');
  assert.deepEqual(await snapshot(h.managed), before);
});

test('5A. another AHI begins the same update again after ours answered: ours does not record it as done', async (t) => {
  const d = await desk(t), start = runtime.start, args = { managed: d.managed, serverDir: d.serverDir, version: '0.3.0' }, journal = () => JSON.parse(read(d.managed, 'state/update.json'));
  t.after(() => { runtime.start = start; });
  await d.s.stopAhi();
  await d.install('0.3.0');
  const before = await snapshot(d.managed);
  let second;
  runtime.start = async (o) => { const r = await start(o); runtime.start = start; await runtime.stop(r.child); await U.prepare(args); second = journal(); return r; };
  let s = await d.open();
  await assert.rejects(s.ensureAhi(), (e) => e.code === 'computer');
  assert.deepEqual(journal(), second, 'the other one\'s update stands as it was');
  assert.ok(!existsSync(path.join(d.managed, 'state/home-version.json')));
  s = await d.open();
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, changed(before, await snapshot(d.managed))], ['0.3.0', []]);
});

for (const [name, lose] of [
  ['setup.json says it was finished', (d) => fs.rm(path.join(d.managed, 'setup-handoff.json'))],
  ['an answer was changed since, and the handoff is there', (d) => d.s.patch({ workspace: 'Another name' })],
]) test(`5B. a finished home that lost its state folder gets no new key and stays as it is: ${name}`, async (t) => {
  const d = await desk(t);
  await d.s.stopAhi();
  await d.install('0.3.0');
  await fs.rm(path.join(d.managed, 'state'), { recursive: true });
  await lose(d);
  const before = await snapshot(d.managed, /^$/), s = await d.open().catch((e) => e);
  if (s.state) await assert.rejects(s.complete(), /sign-in file is missing/); // it opens as finished: Finish pressed again
  else assert.match(s.message, /sign-in file is missing/);
  assert.deepEqual(await snapshot(d.managed, /^$/), before);
  assert.ok(!existsSync(path.join(d.managed, 'state')));
});

test('5B. a first Finish cut off at any step can be finished: one whole key, and AHI starts with it', async (t) => {
  const root = await temp(t, 'first'), serverDir = path.join(root, 'app'), seed = path.join(root, 'seed'), script = require.resolve('./update-home.cjs');
  for (const f of ['agents/soul/MICHAEL.md', 'agents/soul/NESHAMA.md', 'mission-control/TODO.md']) await write(path.join(seed, f), 'x\n');
  await putServer(serverDir, '0.3.0');
  let cuts = 0;
  const jobs = { before: { n: 0, end: false }, torn: { n: 0, end: false } };
  const lane = async (mode) => {
    for (const j = jobs[mode]; !j.end;) {
      const n = ++j.n, dir = path.join(root, `${mode}-${n}`), ahi = { serverDir, seed, port: await freePort() };
      await finishSetup(t, dir, ahi, false);
      const r = await cut({ src: path.resolve(__dirname, '../src'), phase: 'finish', n, mode, finish: { script, dir, ahi } });
      if (r.done) { j.end = true; return; }
      assert.ok(r.killed, `${mode} ${n}: ${JSON.stringify(r)}`);
      cuts++;
      const s = await finishSetup(t, dir, ahi).catch((e) => assert.fail(`${mode} ${n}: ${e.message}`)), managed = path.join(s.state.root, 'AHI_OS');
      const users = read(managed, 'state/users.json');
      assert.match(JSON.parse(users || '[{}]')[0].token ?? '', /^[0-9a-f]{64}$/, `${mode} ${n}: the key is whole`);
      assert.ok(s.state.completed && existsSync(path.join(managed, 'setup-handoff.json')) && existsSync(runtime.finishedFile(managed)), `${mode} ${n}`);
      if (n % 5 === 0) { await s.ensureAhi(); assert.equal((await health({ ahi })).version, '0.3.0'); await s.stopAhi(); }
    }
  };
  await Promise.all(['before', 'before', 'torn', 'torn'].map(lane));
  assert.ok(cuts > 40, `${cuts} cuts`);
  t.diagnostic(`${cuts} cuts`);
});

test('5C. "not ready" is found in a log whose earlier lines are Hebrew', async (t) => {
  const d = await desk(t);
  await d.s.stopAhi();
  await write(path.join(d.managed, 'logs/ahi-server.log'), '[desktop] שלום, הכול בסדר\n'.repeat(500));
  await d.install('0.3.0', { broken: `fs.rmSync(path.join(__dirname,'broken'));console.error('[update] THIS HOME IS NOT READY: made up');` });
  const s = await d.open();
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, s.snapshot().update], ['0.3.0', null], 'it looked again: the update is not undone');
});

test('6. a finished 0.2.7 home without its state folder and handoff gets no new key, also after an answer was changed', async (t) => {
  const d = await desk(t), setup = d.s.file;
  await d.s.stopAhi();
  await edit(setup, (v) => { delete v.everCompleted; }); // 0.2.7 did not write it
  await d.install('0.3.0');
  await fs.rm(path.join(d.managed, 'state'), { recursive: true });
  await fs.rm(path.join(d.managed, 'setup-handoff.json'));
  const before = await snapshot(d.managed, /^$/);
  await (await d.open()).patch({ workspace: 'Another name' });
  assert.equal(JSON.parse(read(setup)).completed, false);
  for (let i = 0; i < 2; i++) await assert.rejects(d.open(), /sign-in file is missing/); // closed, opened again, Finish; and once more
  assert.deepEqual(await snapshot(d.managed, /^$/), before);
  assert.ok(!existsSync(path.join(d.managed, 'state')));
});

test('6. answers changed before the first Finish do not stop it; changed on a finished home, Finish keeps the key', async (t) => {
  const root = await temp(t, 'first'), ahi = { serverDir: path.join(root, 'app'), seed: path.join(root, 'seed'), port: await freePort() };
  for (const f of ['agents/soul/MICHAEL.md', 'mission-control/TODO.md']) await write(path.join(ahi.seed, f), 'x\n');
  await putServer(ahi.serverDir, '0.3.0');
  let s = await finishSetup(t, root, ahi, false);
  await s.patch({ workspace: 'One' });
  await s.patch({ workspace: 'Two', connections: ['gmail'] });
  assert.ok(!s.state.everCompleted);
  s = await finishSetup(t, root, ahi);
  assert.match(s.snapshot().token, /^[0-9a-f]{64}$/);
  assert.equal(JSON.parse(read(s.file)).everCompleted, true);
  const users = path.join(s.state.root, 'AHI_OS/state/users.json'), key = read(users);
  await s.patch({ workspace: 'Three' });
  s = await finishSetup(t, root, ahi);
  assert.ok(s.state.completed && s.snapshot().token === undefined);
  assert.equal(read(users), key);
  // Marked unfinished though it is finished (up to 0.2.5): putting that right is on record too.
  await edit(s.file, (v) => { v.completed = false; delete v.everCompleted; });
  await finishSetup(t, root, ahi, false);
  assert.deepEqual([JSON.parse(read(s.file)).completed, JSON.parse(read(s.file)).everCompleted], [true, true]);
});

test('6. a first Finish that 0.2.7 cut off before the key: no new key until its handoff is taken away, then it finishes', async (t) => {
  const root = await temp(t, 'first'), ahi = { serverDir: path.join(root, 'app'), seed: path.join(root, 'seed'), port: await freePort() };
  for (const f of ['agents/soul/MICHAEL.md', 'mission-control/TODO.md']) await write(path.join(ahi.seed, f), 'x\n');
  await putServer(ahi.serverDir, '0.3.0');
  const handoff = path.join((await finishSetup(t, root, ahi, false)).state.root, 'AHI_OS/setup-handoff.json');
  await write(handoff, '{"schemaVersion":1}'); // 0.2.7 wrote it first
  await assert.rejects(finishSetup(t, root, ahi), /sign-in file is missing/);
  await fs.rm(handoff);
  const s = await finishSetup(t, root, ahi); // CHANGELOG.md, 0.3.0: the way out
  assert.match(s.snapshot().token, /^[0-9a-f]{64}$/);
  await s.ensureAhi();
  assert.equal((await health({ ahi })).version, '0.3.0');
});
