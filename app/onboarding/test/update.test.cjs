// Updating a home in place (src/home-update.cjs) and what AHI Setup does with it (service.cjs ensureAhi): back up,
// migrate once, prove the new server, go back on any failure. Made-up data, a stand-in server; the same update on real
// earlier releases is scripts/update-rig.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { parseEnv } = require('node:util');
const { spawn } = require('node:child_process');
const U = require('../src/home-update.cjs');
const { serverEnv } = require('../src/ahi-runtime.cjs');

const { write, read, temp, snapshot, changed, current, lived, freePort, putServer, finishSetup, desk } = require('./update-home.cjs');

test('an update backs up, adds, and never edits; a second start does nothing', async (t) => {
  const h = await lived(t), before = await snapshot(h.managed);
  assert.ok((await U.prepare(h.args)).updating);
  const after = await snapshot(h.managed);
  assert.deepEqual(changed(before, after), [], 'nothing an older version wrote was touched');
  const name = U.projectName(U.turnFolder(h.managed)); // null on a very long temp path: nothing carried, and said so
  const carried = name ? [`${h.projects}/${name}/memory/MEMORY.md`, `${h.projects}/${name}/sess-1.jsonl`] : [];
  assert.deepEqual(Object.keys(after).filter((f) => !(f in before)).sort(), ['mission-control/schedule/week.json', 'state/server.env', ...carried].sort());
  if (name) assert.equal(read(h.managed, carried[0]), 'noted\n', 'only the server\'s own notes');
  const [backup] = await fs.readdir(path.join(h.managed, 'backups'));
  const { files } = JSON.parse(read(h.managed, 'backups', backup, 'manifest.json'));
  assert.ok(files.some((f) => f.path === 'state/business/dana/messages/michael/dana.json'));
  assert.ok(!files.some((f) => /^(tools|credentials|providers)\//.test(f.path)), 'sign-ins and keys are not copied around');
  await U.commit(current(h.args));
  assert.deepEqual(await U.prepare(h.args), { updating: false, held: null });
  assert.equal((await fs.readdir(path.join(h.managed, 'backups'))).length, 1);
  assert.deepEqual(await snapshot(h.managed), after, 'rerun: nothing changes');
});

test('settings: carried once, the owner\'s file wins, values never logged', async (t) => {
  const h = await lived(t);
  await write(U.settingsFile(h.managed), '# mine\nZALI_MODEL=claude-opus-4-8'); // no newline at the end
  await U.prepare(h.args);
  await U.commit(current(h.args));
  assert.match(read(U.settingsFile(h.managed)), /^# mine\nZALI_MODEL=claude-opus-4-8\n/);
  assert.deepEqual(await U.readSettings(h.managed), { ZALI_MODEL: 'claude-opus-4-8', MADE_UP_API_KEY: 'made-up-value-0000', QUOTED: 'it is # "fine"' });
  assert.match(h.lines.join('\n'), /MADE_UP_API_KEY, QUOTED/);
  assert.doesNotMatch(h.lines.join('\n'), /made-up-value|fine/);
  // The owner takes one out and the app is updated again: it is not copied back.
  await write(U.settingsFile(h.managed), 'ZALI_MODEL=claude-opus-4-8\n');
  await U.prepare({ ...h.args, version: '0.3.1' });
  await U.commit(current(h.args));
  assert.deepEqual(await U.readSettings(h.managed), { ZALI_MODEL: 'claude-opus-4-8' });
  assert.equal(JSON.parse(read(h.managed, 'state/home-version.json')).version, '0.3.1');
});

test('settings reach the server; what the app manages wins; what starts a process is refused; blank = off', async (t) => {
  const h = await lived(t);
  await write(U.settingsFile(h.managed), 'ZALI_MODEL=mine\nOPENAI_API_KEY=mine\nGATEWAY_PORT=1\nAHI_USERS_FILE=/elsewhere\nHOME=/elsewhere\nLD_PRELOAD=/x.so\nELECTRON_RUN_AS_NODE=1\nOFF=\n');
  const env = serverEnv({ managed: h.managed, root: h.dir, port: 5, claude: { home: '/h' }, extra: { OPENAI_API_KEY: 'saved-in-setup' }, settings: await U.readSettings(h.managed) });
  assert.equal(env.ZALI_MODEL, 'mine');
  assert.equal(env.OPENAI_API_KEY, 'saved-in-setup');
  assert.equal(env.GATEWAY_PORT, '5');
  assert.equal(env.AHI_USERS_FILE, path.join(h.managed, 'state', 'users.json'));
  assert.equal(env.HOME, '/h');
  assert.equal(env.OFF, '', 'an old .env in the app\'s folder cannot turn it back on');
  for (const k of ['LD_PRELOAD', 'ELECTRON_RUN_AS_NODE']) assert.ok(!(k in env), k);
});

test('any value survives being written down', () => {
  for (const v of ['plain', 'a b', 'a#b', '"quoted"', "it's", 'back`tick', 'a\\nb', 'עברית', '$HOME', '  spaces  ']) assert.equal(parseEnv(U.settingLine('K', v)).K, v, v);
  assert.equal(U.settingLine('K', '\'"`'), null, 'or it is refused, never guessed');
});

test('a migration that fails puts every file back and holds the update until it is released', async (t) => {
  const h = await lived(t), before = await snapshot(h.managed);
  const bad = { id: 'bad', run: async ({ managed, make }) => {
    await make('mission-control/schedule/new.json');
    await write(path.join(managed, 'mission-control/schedule/new.json'), 'half');
    await write(path.join(managed, 'agents/unsaid.md'), 'half');
    await fs.writeFile(path.join(managed, 'state/users.json'), 'spoiled');
    throw Error('boom');
  } };
  await assert.rejects(U.prepare({ ...h.args, migrations: [...U.MIGRATIONS, bad] }), (e) => e instanceof U.UpdateError && e.code === 'migration');
  assert.deepEqual(await snapshot(h.managed), before);
  const [backup] = await fs.readdir(path.join(h.managed, 'backups'));
  assert.equal(read(h.managed, 'backups', backup, 'replaced/state/users.json'), 'spoiled', 'nothing is destroyed');
  assert.equal((await U.prepare(h.args)).held.error, 'migration', 'the next start does not try again by itself');
  assert.deepEqual(await snapshot(h.managed), before);
  await U.release(h.args);
  assert.ok((await U.prepare(h.args)).updating);
});

test('no room for the backup: nothing is touched', async (t) => {
  const h = await lived(t), before = await snapshot(h.managed);
  await assert.rejects(U.prepare({ ...h.args, statfs: async () => ({ bavail: 10, bsize: 4096 }) }), (e) => e.code === 'no-space');
  assert.deepEqual(await snapshot(h.managed), before);
  assert.ok(!existsSync(path.join(h.managed, 'backups')));
});

test('a power cut in the middle of a migration: the next start undoes it and updates again', async (t) => {
  const h = await lived(t), before = await snapshot(h.managed);
  // A real process, killed in the middle of a migration's work.
  const code = `const U=require(${JSON.stringify(require.resolve('../src/home-update.cjs'))}),fs=require('fs');const [managed,serverDir]=process.argv.slice(1);
    const cut={id:'cut',run:async({make})=>{await make('state/server.env');fs.writeFileSync(managed+'/state/server.env','half');fs.writeFileSync(managed+'/state/half.json','{');fs.writeFileSync(managed+'/state/users.json','torn');process.kill(process.pid,'SIGKILL');await new Promise(()=>{});}};
    U.prepare({managed,serverDir,version:'0.3.0',migrations:[...U.MIGRATIONS,cut]});setInterval(()=>{},1000);`;
  await new Promise((r) => spawn(process.execPath, ['-e', code, h.managed, h.serverDir], { stdio: 'ignore' }).on('exit', r));
  assert.equal(read(h.managed, 'state/users.json'), 'torn');
  assert.ok((await U.prepare(h.args)).updating);
  assert.match(h.lines[0], /interrupted update/);
  const after = await snapshot(h.managed);
  assert.deepEqual(changed(before, after), []);
  assert.ok(!('state/half.json' in after));
  // …and a cut while the new server was starting: the same again, and the backups do not pile up.
  await fs.writeFile(path.join(h.managed, 'state/users.json'), 'torn');
  assert.ok((await U.prepare(h.args)).updating);
  assert.deepEqual(await snapshot(h.managed), after);
  assert.equal((await fs.readdir(path.join(h.managed, 'backups'))).filter((n) => existsSync(path.join(h.managed, 'backups', n, 'files'))).length, 2);
});

test('going back restores what the new server changed too, and keeps its version aside', async (t) => {
  const h = await lived(t), before = await snapshot(h.managed);
  await U.prepare(h.args);
  await fs.writeFile(path.join(h.managed, 'state/sessions.json'), 'the new format');
  await fs.rm(path.join(h.managed, 'state/clipboard/dana.json'));
  const held = await U.rollback({ ...current(h.args), reason: 'stopped' });
  assert.deepEqual([held.to, held.error], ['0.3.0', 'stopped']);
  assert.deepEqual(await snapshot(h.managed), before);
  assert.equal(read(h.managed, 'backups', held.backup, 'replaced/state/sessions.json'), 'the new format');
});

test('an older app never migrates a newer home, and backups do not pile up', async (t) => {
  const h = await lived(t);
  for (const version of ['0.3.0', '0.3.1', '0.3.2', '0.4.0']) { await U.prepare({ ...h.args, version }); await U.commit(current(h.args)); }
  assert.equal((await fs.readdir(path.join(h.managed, 'backups'))).length, 2);
  await assert.rejects(U.prepare({ ...h.args, version: '0.3.9' }), (e) => e.code === 'newer');
  assert.equal(JSON.parse(read(h.managed, 'state/home-version.json')).version, '0.4.0');
  assert.ok(U.compareVersions('0.10.0', '0.9.9') > 0);
  assert.equal(U.compareVersions('0.3.0-rc.1', '0.3.0'), 0);
});

// ── AHI Setup around it: a stand-in server that answers /health as the real one does.
test('a fresh install is on this version from the start: nothing to migrate, no backup', async (t) => {
  const d = await desk(t);
  await d.install('0.3.0');
  const s = await finishSetup(t, await temp(t, 'fresh'), { ...d.ahi, port: await freePort() }), managed = path.join(s.state.root, 'AHI_OS');
  await s.ensureAhi();
  assert.equal(JSON.parse(read(managed, 'state/home-version.json')).version, '0.3.0');
  assert.ok(!existsSync(path.join(managed, 'backups')) && !existsSync(path.join(managed, 'state/update.json')));
  assert.equal(JSON.parse(read(managed, 'logs/ran.json')).cwd, U.turnFolder(managed));
});

test('a new version that cannot start: the version before it opens, says so, and one retry updates', async (t) => {
  const d = await desk(t);
  await d.install('0.3.0', { broken: true });
  let s = await d.open();
  await s.ensureAhi();
  assert.deepEqual(s.snapshot().update, { to: '0.3.0', reason: 'stopped' });
  assert.deepEqual([d.ran().version, d.ran().cwd], ['0.2.7', await fs.realpath(d.serverDir)], 'it runs where it always did');
  await s.stopAhi();
  s = await d.open(); // the next day: still held, no second attempt
  await s.ensureAhi();
  assert.equal(d.ran().version, '0.2.7');
  assert.equal(s.snapshot().update.to, '0.3.0');
  await fs.rm(path.join(d.serverDir, 'dist/broken'));
  await s.invoke('retry-update');
  await s.ensureAhi();
  assert.equal(d.ran().version, '0.3.0');
  assert.equal(s.snapshot().update, null);
  assert.equal(JSON.parse(read(d.managed, 'state/home-version.json')).version, '0.3.0');
});

test('a server the old version left running is stopped before the home is touched', async (t) => {
  const d = await desk(t);
  await d.s.ensureAhi(); // 0.2.7, still running when the new app starts
  const old = d.s.ahiChild;
  await putServer(d.serverDir, '0.3.0'); // over it: Windows cannot delete a folder a program runs from
  const s = await d.open();
  await s.ensureAhi();
  assert.ok(old.exitCode !== null || old.signalCode !== null, 'the old server is gone');
  assert.equal(d.ran().version, '0.3.0');
});

test('a busy port is this computer\'s doing: the update is not undone for it', async (t) => {
  const d = await desk(t);
  await d.install('0.3.0');
  const s = await d.open();
  const other = net.createServer((c) => { c.on('error', () => {}); c.once('data', () => { c.end('HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: 2\r\n\r\n{}'); c.destroySoon(); }); }).listen(d.ahi.port, '127.0.0.1');
  t.after(() => other.close());
  await new Promise((r) => other.once('listening', r));
  await assert.rejects(s.ensureAhi());
  assert.equal(s.snapshot().update, null);
  await new Promise((r) => other.close(r));
  await s.ensureAhi();
  assert.equal(d.ran().version, '0.3.0');
});

test('without a version to go back to, the home is still put back and every start tries again', async (t) => {
  const d = await desk(t);
  await d.install('0.3.0', { broken: true, previous: false });
  const before = await snapshot(d.managed), s = await d.open();
  for (let i = 0; i < 2; i++) await assert.rejects(s.ensureAhi(), /0\.3\.0/);
  assert.deepEqual(changed(before, await snapshot(d.managed)), []);
  await fs.rm(path.join(d.serverDir, 'dist/broken'));
  await s.ensureAhi();
  assert.equal(d.ran().version, '0.3.0');
});

test('a setting changed in the owner\'s file reaches the server at the next open, with no reinstall', async (t) => {
  const d = await desk(t);
  await d.install('0.3.0');
  const s = await d.open();
  await s.ensureAhi();
  await write(U.settingsFile(d.managed), 'A_SETTING=on\n');
  await s.ensureAhi();
  assert.equal(d.ran().setting, 'on');
});

test('settings an installer kept: into the owner\'s file, never into the app\'s folder, and the copies go only after the update', async (t) => {
  const f = await lived(t), kept = path.join(f.dir, 'AHI kept settings'), args = { ...f.args, kept };
  await fs.rm(path.join(f.serverDir, '.env')); // the old uninstaller took it
  await write(path.join(kept, 'server-2.env'), 'ZALI_MODEL=an-older-one\nONLY_IN_THE_OLDER=1\n');
  await write(path.join(kept, 'server-10.env'), 'ZALI_MODEL=mine\nMADE_UP_API_KEY=made-up-value-0000\n');
  const all = { ZALI_MODEL: 'mine', ONLY_IN_THE_OLDER: '1', MADE_UP_API_KEY: 'made-up-value-0000' };
  assert.deepEqual(await U.readSettings(f.managed, args), all, 'before anything is carried: the highest number wins');
  await U.prepare(args);
  assert.deepEqual(await U.readSettings(f.managed), all, 'the same rule for what is carried');
  assert.equal((await fs.readdir(kept)).length, 2, 'the update is not done yet');
  await U.rollback({ ...current(args), reason: 'stopped' });
  assert.deepEqual(await U.readSettings(f.managed), {});
  assert.deepEqual(await U.readSettings(f.managed, args), all, 'the older server still gets them');
  await U.release(args);
  await U.prepare(args);
  await U.commit(current(args));
  assert.ok(!existsSync(kept), 'nothing left behind');
  assert.deepEqual(await U.readSettings(f.managed), all);
  assert.ok(!existsSync(path.join(f.serverDir, '.env')), 'never written into the app\'s folder');
  // A later update, and the same version installed again: what the owner put in the app's folder since is not lost either.
  for (const [n, version] of ['0.3.1', '0.3.1'].entries()) {
    await write(path.join(kept, 'server-1.env'), `LATER_${n}=1\nZALI_MODEL=not-this\n`);
    if ((await U.prepare({ ...args, version })).updating) await U.commit(current(args));
    assert.deepEqual(await U.readSettings(f.managed), Object.assign(all, { [`LATER_${n}`]: '1' }));
    assert.ok(!existsSync(kept));
  }
});

test('the version an update goes back to still has the settings from the app\'s own folder', async (t) => {
  const d = await desk(t);
  await d.install('0.3.0', { broken: true });
  await write(path.join(d.serverDir, '.env'), 'A_SETTING=mine\n');
  const s = await d.open();
  await s.ensureAhi();
  assert.deepEqual([d.ran().version, d.ran().setting], ['0.2.7', 'mine']);
});

test('a settings file cannot make Node write the other settings into the log', async (t) => {
  const f = await lived(t);
  await write(U.settingsFile(f.managed), 'NODE_DEBUG=child_process\nNODE_V8_COVERAGE=/tmp/x\nNODE_EXTRA_CA_CERTS=/x\nDEBUG=*\nBASH_ENV=/x\nGIT_TRACE=1\nBOT_MAX_BUDGET_USD=3\nZALI_MODEL=m\n');
  assert.deepEqual(await U.readSettings(f.managed), { BOT_MAX_BUDGET_USD: '3', ZALI_MODEL: 'm' });
});

test('a voice key saved in Setup: a budget changed by hand still reaches the server at the next open', async (t) => {
  const d = await desk(t), file = U.settingsFile(d.managed), told = () => read(d.managed, 'logs/told.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  await write(file, 'A_SETTING=1\n');
  await d.s.ensureAhi();
  const first = d.s.ahiChild.pid;
  d.s.voiceEnv = async () => ({ OPENAI_API_KEY: 'made-up-key-0000', VOICE_MODE_ENABLED: 'true' });
  await d.s.tellServer();
  assert.deepEqual(told()[0].env, { OPENAI_API_KEY: 'made-up-key-0000', VOICE_MODE_ENABLED: 'true' });
  assert.equal(told()[0].signedIn, undefined, 'a voice key says nothing about Claude');
  await d.s.ensureAhi();
  assert.equal(d.s.ahiChild.pid, first, 'it has the key: nothing to restart for');
  await write(file, 'A_SETTING=2\n');
  d.s.voiceEnv = async () => ({ OPENAI_API_KEY: 'made-up-key-1111', VOICE_MODE_ENABLED: 'true' });
  await d.s.tellServer();
  await d.s.ensureAhi();
  assert.notEqual(d.s.ahiChild.pid, first);
  assert.equal(d.ran().setting, '2');
  // A server that never says it took the change is started again with it.
  const second = d.s.ahiChild.pid;
  await write(path.join(d.managed, 'logs/deaf'), ''); d.ahi.tellWait = 200;
  d.s.voiceEnv = async () => ({});
  await d.s.tellServer();
  await d.s.ensureAhi();
  assert.notEqual(d.s.ahiChild.pid, second);
  await d.s.verifyProvider('claude');
  assert.equal(told().at(-1).signedIn, 'claude');
});
