// Made-up homes and a stand-in server for the update tests (update.test.cjs, update-cuts.test.cjs).
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const { SetupService } = require('../src/service.cjs');
const { attemptAt } = require('../scripts/update-cuts.cjs');

const write = async (file, body) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, body); };
const read = (...p) => readFileSync(path.join(...p), 'utf8');
/** Kill a program and wait until it is gone. */
const end = (c) => (c.exitCode !== null || c.signalCode !== null ? null : new Promise((r) => { c.once('exit', r); c.kill('SIGKILL'); }));
/** What must have ended before the folder goes: Windows removes none that a program still stands in, and a test's own hooks run in the order they were set. */
const ends = new WeakMap(), before = (t, fn) => { ends.set(t, [...(ends.get(t) ?? []), fn]); };
async function temp(t, name) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `ahi-${name}-`)));
  t.after(async () => {
    for (const fn of (ends.get(t) ?? []).splice(0)) await fn();
    // What still holds a folder there for a moment (a virus scanner) is no fault of the update.
    // Tried again as a whole: maxRetries would try again at every level of the tree.
    for (let n = 1; ; n++) {
      try { return await fs.rm(dir, { recursive: true, force: true }); } catch (e) { if (n === 5) { if (process.platform !== 'win32') throw e; return; } }
      await new Promise((r) => setTimeout(r, 200));
    }
  });
  return dir;
}
/** Every file under an AHI_OS by its sha256, without the update's own records. */
async function snapshot(dir, skip = /^(backups|logs)\/|^state\/(update|home-version)\.json$/) {
  const out = {};
  const walk = async (d) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name), rel = path.relative(dir, p).split(path.sep).join('/');
      if (e.isDirectory()) await walk(p);
      else if (!skip.test(rel)) out[rel] = crypto.createHash('sha256').update(await fs.readFile(p)).digest('hex');
    }
  };
  await walk(dir);
  return out;
}
/** The arguments of commit() and rollback() for the update that is open in this home. */
const current = (args) => ({ ...args, attempt: attemptAt(args.managed) });
const changed = (before, after) => Object.keys(before).filter((f) => after[f] !== before[f]);

/** An AHI_OS an older version left, and the new version's server folder with an .env the owner made in it. */
async function lived(t) {
  const dir = await temp(t, 'update'), managed = path.join(dir, 'AHI_OS'), serverDir = path.join(dir, 'app', 'ahi-server');
  const projects = 'providers/claude/.claude/projects';
  for (const [rel, body] of Object.entries({
    'state/users.json': '[]',
    'state/sessions.json': JSON.stringify({ 'michael:1': { claudeSessionId: 'sess-1' }, 'avi:1': { claudeSessionId: '../../../evil' } }),
    'state/clipboard/dana.json': '["clip"]',
    'state/business/dana/messages/michael/dana.json': '[{"text":"שלום"}]',
    'agents/soul/MICHAEL.md': '# M\n', 'mission-control/TODO.md': '# T\n', 'tools/big.js': 'x', 'credentials/openai.env': 'made up\n',
    [`${projects}/C--old-ahi-server/sess-1.jsonl`]: '{"a":1}\n',
    [`${projects}/C--old-ahi-server/memory/MEMORY.md`]: 'noted\n',
    [`${projects}/C--someone-elses/memory/MEMORY.md`]: 'not this\n',
    'providers/claude/AHI/AHI_OS/mission-control/schedule/week.json': '{}',
  })) await write(path.join(managed, rel), body);
  await write(path.join(serverDir, 'package.json'), '{"version":"0.3.0"}');
  await write(path.join(serverDir, '.env'), "ZALI_MODEL=claude-haiku-4-5\nMADE_UP_API_KEY=made-up-value-0000\nQUOTED='it is # \"fine\"'\nBLANK=\nPATH=/nowhere\nNODE_OPTIONS=--inspect\n");
  const lines = [];
  return { dir, managed, serverDir, lines, projects, args: { managed, serverDir, version: '0.3.0', log: async (l) => { lines.push(l); } } };
}

// ── AHI Setup around it: a stand-in server that answers /health as the real one does.
const SERVER = `const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),e=process.env;
if(fs.existsSync(path.join(__dirname,'broken'))){eval(fs.readFileSync(path.join(__dirname,'broken'),'utf8'));process.exit(1);}
const token=JSON.parse(fs.readFileSync(e.AHI_USERS_FILE,'utf8'))[0].token,version=require('../package.json').version;
const home=crypto.createHash('sha256').update(e.AHI_AI_ROOT).digest('hex').slice(0,16);
fs.mkdirSync(path.dirname(e.AHI_GATEWAY_LOCK_PATH),{recursive:true});
try{const pid=Number(fs.readFileSync(e.AHI_GATEWAY_LOCK_PATH,'utf8'));process.kill(pid,0);if(fs.existsSync(path.join(e.AHI_AI_ROOT,'logs','slow')))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);console.error('ANOTHER GATEWAY RUNNING');process.exit(1);}catch{}
fs.writeFileSync(e.AHI_GATEWAY_LOCK_PATH,String(process.pid));
if(fs.existsSync(path.join(e.AHI_AI_ROOT,'logs','slow')))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500); // has the home, does not answer yet
fs.writeFileSync(path.join(e.AHI_AI_ROOT,'logs','ran.json'),JSON.stringify({version,cwd:process.cwd(),setting:e.A_SETTING}));
const bye=()=>{try{fs.unlinkSync(e.AHI_GATEWAY_LOCK_PATH);}catch{}process.exit(0);};
let waiting=!!e.AHI_UPDATE_PENDING;fs.appendFileSync(path.join(e.AHI_AI_ROOT,'logs','starts.log'),version+(waiting?' waiting':'')+'\\n');
// The owner's work, taken as the real server does (app/src/update-gate.ts): not while waiting. Each is kept with whether the update was on record by then.
const onRecord=()=>{try{return JSON.parse(fs.readFileSync(path.join(e.AHI_AI_ROOT,'state','home-version.json'),'utf8')).version===version;}catch{return false;}};
http.createServer((q,r)=>{if(q.method==='POST'){if(waiting){r.statusCode=503;return r.end();}fs.appendFileSync(path.join(e.AHI_AI_ROOT,'state','written.jsonl'),JSON.stringify({id:q.url.slice(1),version,pid:process.pid,onRecord:onRecord()})+'\\n');return r.end('taken');}
const c=new URL(q.url,'http://x').searchParams.get('challenge')||'';r.end(JSON.stringify({version,home,waiting,proof:crypto.createHmac('sha256',token).update('ahi-desktop-proof:'+c).digest('hex')}));}).listen(e.GATEWAY_PORT,'127.0.0.1');
process.on('SIGTERM',bye);
process.on('disconnect',()=>{if(waiting)bye();});
process.on('message',m=>{if(m==='ahi:stop')return bye();if(m==='ahi:go'){waiting=false;return;}fs.appendFileSync(path.join(e.AHI_AI_ROOT,'logs','told.jsonl'),JSON.stringify(m)+'\\n');if(!fs.existsSync(path.join(e.AHI_AI_ROOT,'logs','deaf')))process.send({type:'ahi:setup-applied',id:m.id});});`;
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const runner = async (_c, args) => ({ code: 0, out: args.includes('status') ? '{"loggedIn":true}' : 'AHI_READY' });

async function putServer(where, version, broken) {
  await write(path.join(where, 'package.json'), JSON.stringify({ version }));
  await write(path.join(where, 'dist/index.js'), SERVER);
  if (broken) await write(path.join(where, 'dist/broken'), typeof broken === 'string' ? broken : '');
}
/** The backups an update made that are whole: every file they list is there as it was listed, and is the owner's own from BEFORE. */
async function usable(managed, before) {
  const out = [];
  for (const name of await fs.readdir(path.join(managed, 'backups')).catch(() => [])) {
    const dir = path.join(managed, 'backups', name), list = await fs.readFile(path.join(dir, 'manifest.json'), 'utf8').then(JSON.parse, () => null);
    if (!list) continue;
    const sums = Object.fromEntries(await Promise.all(list.files.map(async (f) => [f.path, await fs.readFile(path.join(dir, 'files', f.path)).then((b) => crypto.createHash('sha256').update(b).digest('hex'), () => null)])));
    const owners = Object.keys(before).filter((f) => /^(?:state|agents|mission-control)\//.test(f));
    if (list.files.every((f) => sums[f.path] === f.sha256) && owners.length && owners.every((f) => sums[f] === before[f])) out.push(name);
  }
  return out;
}
/** Setup from the start, or from where it stands, to its Finish (press = false: up to it). */
async function finishSetup(t, dir, ahi, press = true) {
  await fs.mkdir(path.join(dir, 'My AI'), { recursive: true });
  const s = new SetupService({ dataDir: path.join(dir, 'data'), chooseFolder: async () => path.join(dir, 'My AI'), openExternal: async () => {}, runner, ahi });
  before(t, () => s.stopAhi());
  await s.init();
  if (s.state.completed) return s;
  await s.patch({ owner: 'Dana', workspace: 'My AHI' });
  await s.prepareFolder();
  await s.verifyProvider('claude');
  if (press) await s.complete();
  return s;
}
/** A finished 0.2.7, and install(version) = its app folder replaced, as an installer does. */
async function desk(t) {
  const dir = await temp(t, 'desk'), serverDir = path.join(dir, 'app', 'ahi-server'), seed = path.join(dir, 'seed');
  for (const f of ['agents/soul/MICHAEL.md', 'agents/soul/NESHAMA.md', 'agents/soul/AHI-FOUNDATION.md', 'mission-control/TODO.md']) await write(path.join(seed, f), 'x\n');
  const ahi = { serverDir, seed, port: await freePort() };
  await putServer(serverDir, '0.2.7');
  const s = await finishSetup(t, dir, ahi), managed = path.join(s.state.root, 'AHI_OS');
  await fs.rm(path.join(managed, 'state/home-version.json')); // 0.2.7 did not write one
  return {
    s, managed, serverDir, ahi, open: () => finishSetup(t, dir, ahi), ran: () => JSON.parse(read(managed, 'logs/ran.json')),
    async install(version, { broken, previous = true } = {}) {
      await fs.rm(serverDir, { recursive: true, force: true, maxRetries: 5 });
      await putServer(serverDir, version, broken);
      if (previous) await putServer(path.join(serverDir, 'previous'), '0.2.7');
    },
  };
}

module.exports = { write, read, temp, before, end, snapshot, changed, current, lived, freePort, putServer, finishSetup, desk, usable };
