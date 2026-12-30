// The update, on real releases: each earlier public version is built from its own tag, sets up a home with its own
// setup code, runs its own server and fills the home through its own API (a chat, clips, files, categories, costs,
// settings, a language). Then this version is installed over it. Checked, for every version and folder shape:
//   1. the update, and the way back, killed at steps spread over all of them, and with the disk full from there on, on
//      copies of that home: the next start always ends with every file as the old version left it;
//   2. a new version that damages the home (its users file, a database and its log) and dies → the home goes back byte
//      for byte and the last release's server opens it; on mac the way back itself is killed first, users file away, and
//      the owner finishes Setup once more on that home → the same key;
//   3. a retry in the middle of an open; the power gone after the first new server damaged the databases and before AHI
//      noticed → a server started by hand refuses the home, the next open starts from the old files; the disk full at the
//      moment the update is recorded → the new server stops, having taken nothing; then a version newer still, opened by two
//      AHIs at once → one update, one server;
//   4. everything is read back the same through the new server, and the chat still remembers.
// The brain is a stand-in that keeps conversations the way Claude does: filed under the folder a turn runs in.
// Usage: node scripts/update-rig.cjs [--versions 0.2.4,0.2.5,0.2.7] [--shapes windows,mac,linux]
// Needs this version built (npm run build in app/, npm run stage:previous here) and the release tags. About two minutes.
const fs = require('node:fs/promises');
const { existsSync, readFileSync, rmSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { cut } = require('./update-cuts.cjs');
const homeUpdate = require('../src/home-update.cjs');
const { serverEnv } = require('../src/ahi-runtime.cjs');

const onboarding = path.resolve(__dirname, '..'), app = path.resolve(onboarding, '..'), repo = path.resolve(app, '..');
const work = path.join(onboarding, '.tmp', 'update-rig');
const arg = (name, all) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1].split(',') : all; };
const versions = arg('versions', ['0.2.4', '0.2.5', '0.2.7']), shapes = arg('shapes', ['windows', 'mac', 'linux']);
/** Where the home and the app live, as each system has them. Linux: an AppImage is a new folder at every start. */
const SHAPES = {
  windows: { user: 'Users/דנה', home: 'Desktop/My AI', data: 'AppData/Roaming/AHI Setup', app: 'AppData/Local/Programs/AHI/resources/ahi-server' },
  mac: { user: 'Users/dana', home: 'Documents/My AI', data: 'Library/Application Support/AHI Setup', app: 'Applications/AHI.app/Contents/Resources/ahi-server' },
  linux: { user: 'home/dana', home: 'My AI', data: '.config/AHI Setup', app: 'tmp/.mount_AHI-{n}/resources/ahi-server' },
};

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const write = async (file, body) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, body); };

/** Claude, as far as AHI can tell: signed in, one file per conversation under the turn's folder, --resume needs it. */
const BRAIN = `const fs=require('fs'),path=require('path'),crypto=require('crypto');const a=process.argv.slice(2);
if(a[0]==='--version'){console.log('2.1.0 (stand-in)');process.exit(0);}
if(a[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai'}));process.exit(0);}
let said='';process.stdin.on('data',d=>said+=d).on('end',()=>{
 if(a.some(x=>/AHI_READY/.test(x)&&/Reply with only/.test(x))){console.log('AHI_READY');return;}
 const dir=path.join(process.env.HOME,'.claude','projects',process.cwd().replace(/[^A-Za-z0-9]/g,'-'));
 const r=a.indexOf('--resume'),id=r>=0?a[r+1]:crypto.randomUUID(),file=path.join(dir,id+'.jsonl');
 const out=o=>console.log(JSON.stringify({session_id:id,...o}));
 if(fs.existsSync(path.join(__dirname,'refuse'))){out({type:'result',subtype:'success',is_error:true,result:'Not logged in · Please run /login'});process.exitCode=1;return;}
 if(r>=0&&!fs.existsSync(file)){console.error('No conversation found with session ID: '+id);out({type:'result',subtype:'error_during_execution',is_error:true,result:'No conversation found with session ID: '+id});process.exitCode=1;return;}
 fs.mkdirSync(dir,{recursive:true});const line=said.match(/REMEMBER-[A-Z]+/);if(line)fs.appendFileSync(file,JSON.stringify({said:line[0]})+'\\n');else if(!fs.existsSync(file))fs.writeFileSync(file,'');
 const known=fs.readFileSync(file,'utf8').split('\\n').filter(Boolean).map(l=>JSON.parse(l).said);
 const text='I remember: '+(known.join(', ')||'nothing');
 out({type:'system',subtype:'init'});out({type:'assistant',message:{role:'assistant',content:[{type:'text',text}]}});
 out({type:'result',subtype:'success',is_error:false,result:text,total_cost_usd:0.001,num_turns:1,usage:{input_tokens:1,output_tokens:1}});
});`;

/** A release's whole app, built once from its tag. */
function buildRelease(version) {
  const dir = path.join(work, `v${version}`);
  if (existsSync(path.join(dir, 'built'))) return dir;
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['-C', repo, 'archive', `v${version}`, 'app'], { maxBuffer: 1 << 28 }) });
  execFileSync('ln', ['-s', path.join(app, 'node_modules'), path.join(dir, 'app', 'node_modules')]);
  execFileSync(process.execPath, [path.join(app, 'node_modules/typescript/bin/tsc')], { cwd: path.join(dir, 'app'), stdio: 'inherit' });
  execFileSync('touch', [path.join(dir, 'built')]);
  return dir;
}

/** What an installer puts on disk: the server, its packages, and (from 0.3.0) the version before it. */
async function installServer(from, to, { broken = false, hangs = false, version } = {}) {
  await fs.rm(to, { recursive: true, force: true });
  await fs.mkdir(to, { recursive: true });
  for (const part of ['dist', 'config', 'public', 'hooks', 'scripts', 'package.json']) if (existsSync(path.join(from, part))) await fs.cp(path.join(from, part), path.join(to, part), { recursive: true });
  await fs.symlink(path.join(app, 'node_modules'), path.join(to, 'node_modules'));
  if (from === app) { await fs.cp(path.join(app, 'previous'), path.join(to, 'previous'), { recursive: true }); }
  if (version) await fs.writeFile(path.join(to, 'package.json'), JSON.stringify({ ...JSON.parse(readFileSync(path.join(from, 'package.json'), 'utf8')), version }));
  if (broken) await fs.writeFile(path.join(to, 'dist', 'index.js'), `(${newVersionRan})(process.env.AHI_AI_ROOT);console.error("this build cannot start");process.exit(1);\n`);
  if (hangs) await fs.writeFile(path.join(to, 'dist', 'index.js'), `(${newVersionRan})(process.env.AHI_AI_ROOT);process.on('disconnect',()=>process.kill(process.pid,'SIGKILL'));setInterval(()=>{},1000);\n`);
}

/** What a new version can do to a home before it dies: its users file cut in half, the database's log rewritten in place
 * and folded in, a log of its own beside another database, a new file, a changed one, a deleted one. */
function newVersionRan(managed) {
  const fs = process.getBuiltinModule('node:fs'), s = (f) => managed + '/state/' + f;
  fs.writeFileSync(s('users.json'), '[{"tok');
  const log = fs.openSync(s('notes.db-wal'), 'r+');
  fs.writeSync(log, Buffer.alloc(65536), 0, 65536, 0); fs.ftruncateSync(log, 131072); fs.closeSync(log);
  fs.writeFileSync(s('notes.db'), 'pages of the new version');
  fs.writeFileSync(s('quiet.db-wal'), 'a log only the new version made'); fs.writeFileSync(s('quiet.db-shm'), 'x');
  fs.writeFileSync(s('new-format.json'), '{"v":2}'); fs.appendFileSync(s('sessions.json'), ' ');
  fs.rmSync(managed + '/agents/memory/michael/MEMORY.md');
}
const KEEP = { recursive: true, preserveTimestamps: true };
/** The owner's part of an AHI_OS: without the update's own records and what every start writes. */
const owned = async (managed) => Object.fromEntries(Object.entries(await snapshot(managed)).filter(([f]) => !/^(backups|logs)\/|^state\/(update|home-version)\.json$/.test(f)));

/** Copies of this home, each cut off at one step. `turn` moves the steps along, so nine homes cover nine different sets. */
async function cutEverywhere({ managed, serverDir, dir, version, turn, check }) {
  const src = path.join(onboarding, 'src'), before = await owned(managed), wrong = [];
  const copy = async (from, name) => { const to = path.join(dir, 'cuts', name, 'AHI_OS'); await fs.cp(from, to, KEEP); return to; };
  const args = (m) => ({ managed: m, serverDir, version }), whole = async (m) => JSON.stringify(await owned(m)) === JSON.stringify(before);
  const ran = await copy(managed, 'ran');
  const total = { prepare: (await cut({ src, phase: 'prepare', n: 1e9, mode: 'before', ...args(ran) })).steps };
  newVersionRan(ran);
  total.rollback = (await cut({ src, phase: 'rollback', n: 1e9, mode: 'before', ...args(await copy(ran, 'count')) })).steps;
  const jobs = [];
  for (const phase of ['prepare', 'rollback']) for (const [k, mode] of ['before', 'torn', 'full'].entries()) {
    const every = total[phase] / 12;
    for (let i = 0; i < 12; i++) jobs.push({ phase, mode, n: 1 + Math.floor((i * every + (turn * 3 + k) * every / 27) % total[phase]) });
  }
  const count = jobs.length;
  const lane = async () => { for (let j; (j = jobs.shift());) {
    const m = await copy(j.phase === 'prepare' ? managed : ran, `${j.phase}-${j.mode}-${j.n}`);
    try {
      const r = await cut({ src, ...j, ...args(m) });
      if (!r.killed && !r.error && !(j.mode === 'full' && r.done)) throw Error(`not cut: ${JSON.stringify(r)}`);
      let next = await homeUpdate.prepare(args(m));
      // The new version may try again (nobody had noticed that it failed): on the old files, not on what it left itself.
      if (next.updating) { const now = await owned(m), off = Object.keys(before).filter((f) => now[f] !== before[f]); if (off.length || now['state/quiet.db-wal']) throw Error(`a new server would open what the failed one left: ${off}`); }
      if (next.updating) await homeUpdate.rollback({ managed: m, attempt: next.updating, reason: 'stopped' });
      if (!await whole(m)) throw Error('a file is not as the old version left it');
    } catch (e) { wrong.push(`${j.phase} ${j.mode} at ${j.n}: ${e.message}`); }
    await fs.rm(path.dirname(m), { recursive: true, force: true });
  } };
  await Promise.all([lane(), lane()]);
  check(`cut off at ${count} of its ${total.prepare} + ${total.rollback} steps (killed, half written, disk full): every file as the old version left it`, !wrong.length, wrong.join('; '));
}
/** The way back, killed the moment the users file is away. */
async function killedOnTheWayBack({ managed, serverDir, dir, version }) {
  const src = path.join(onboarding, 'src'), saved = path.join(dir, 'saved'), users = path.join(managed, 'state/users.json');
  await cut({ src, phase: 'prepare', n: 1e9, mode: 'before', managed, serverDir, version });
  newVersionRan(managed);
  await fs.cp(managed, saved, KEEP);
  for (let n = 1; existsSync(users); n++) {
    await fs.rm(managed, { recursive: true }); await fs.cp(saved, managed, KEEP);
    if (!(await cut({ src, phase: 'rollback', n, mode: 'before', managed, serverDir, version })).killed) throw Error('the users file was never away');
  }
}

async function snapshot(dir) {
  const out = {};
  const walk = async (d) => { for (const e of await fs.readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else if (e.isFile()) out[path.relative(dir, p)] = crypto.createHash('sha256').update(await fs.readFile(p)).digest('hex'); } };
  await walk(dir);
  return out;
}

async function client(url, token) {
  const base = new URL(url); base.hostname = '127.0.0.1';
  const login = await fetch(new URL('ui/login', base), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  if (login.status !== 200) throw Error(`sign-in: ${login.status}`);
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const call = async (method, p, body) => {
    const form = body instanceof FormData;
    const r = await fetch(new URL(p, base), { method, headers: { cookie, origin: base.origin, 'X-AHI-Review': '1', ...(form || !body ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    if (!r.ok) throw Error(`${method} ${p}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  const said = async () => (await call('GET', 'ui/messages?bot=michael&limit=100')).messages ?? await call('GET', 'ui/messages?bot=michael&limit=100');
  return {
    get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), said,
    /** Say something to Michael; resolves to his answer. */
    async ask(text) {
      const before = (await said()).filter((m) => m.direction === 'out').length;
      await call('POST', 'ui/send', { bot: 'michael', text });
      for (let i = 0; i < 150; i++) { const outs = (await said()).filter((m) => m.direction === 'out'); if (outs.length > before) return outs.at(-1).text; await new Promise((r) => setTimeout(r, 100)); }
      throw Error('no answer');
    },
  };
}

/** Everything the owner would look for after an update, as the running server gives it. */
async function readBack(c) {
  const session = (await c.get('ui/session')).user;
  return {
    name: session.name, language: session.language ?? null,
    messages: (await c.said()).map((m) => [m.direction, m.text, m.timestamp]),
    clips: await c.get('ui/clips'), files: await c.get('ui/files'), categories: await c.get('ui/file-categories'),
    // from_copy: newer versions say when the list had to be read from a copy. Null here, or its own file was not taken as good.
    costs: { from_copy: null, ...await c.get('ui/costs') }, costCategories: (await c.get('ui/cost-categories')).categories,
    settings: (await c.get('ui/settings')).bots?.map((b) => [b.name, b.model, b.voice]) ?? null,
  };
}

const serviceAt = (Service, { dataDir, folder, ahi }) => new Service({ dataDir, chooseFolder: async () => folder, openExternal: async () => {}, fetcher: async () => ({ ok: true, status: 200 }), ahi });
/** An AHI of its own, in its own process: opens the home at the given moment, keeps it until its input ends. */
async function launcher(o) {
  const service = serviceAt(require('../src/service.cjs').SetupService, o);
  await service.init();
  while (Date.now() < o.at);
  const r = await service.ensureAhi().then(() => ({ opened: true, mine: service.ahiChild?.pid ?? null }), (e) => ({ code: e.code ?? null, error: e.message }));
  console.log(JSON.stringify(r));
  process.stdin.resume().once('end', async () => { await service.stopAhi(); process.exit(0); });
}
function launch(o) {
  const c = spawn(process.execPath, [__filename, '--launch', JSON.stringify(o)], { stdio: ['pipe', 'pipe', 'inherit'] });
  const gone = new Promise((r) => c.once('exit', r));
  return { said: new Promise((r) => { c.stdout.once('data', (d) => r(JSON.parse(d))); gone.then(() => r({ error: 'exited' })); }), close: async () => { c.stdin.end(); await gone; }, kill: async () => { c.kill('SIGKILL'); await gone; await new Promise((r) => setTimeout(r, 500)); } };
}
/** While run() runs, every write of FILE finds the disk full. */
async function diskFullFor(file, run) {
  const open = fs.open;
  fs.open = async (f, ...a) => { if (String(f).startsWith(file)) throw Object.assign(Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); return open(f, ...a); };
  try { return await run(); } finally { fs.open = open; }
}

async function one(version, shape) {
  const checks = [];
  const check = (name, ok, detail = '') => { checks.push(ok); if (!ok || process.env.RIG_VERBOSE) console.log(`${ok ? 'PASS' : 'FAIL'} ${version} ${shape}: ${name}${ok ? '' : ` ${detail}`}`); };
  const same = (name, a, b) => { const [x, y] = [JSON.stringify(a), JSON.stringify(b)]; check(name, x === y, `\n  before ${String(x).slice(0, 600)}\n  after  ${String(y).slice(0, 600)}`); };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `ahi-rig-${version}-${shape}-`));
  const S = SHAPES[shape], user = path.join(dir, S.user), dataDir = path.join(user, S.data), folder = path.join(user, S.home);
  let mounts = 0;
  const appDir = () => path.join(shape === 'windows' ? user : dir, S.app.replace('{n}', () => String(++mounts)));
  const old = path.join(work, `v${version}`, 'app');
  const seed = path.join(dir, 'seed');
  for (const [f, b] of [['agents/soul/MICHAEL.md', '# Michael\n'], ['agents/soul/NESHAMA.md', 'N\n'], ['agents/soul/AHI-FOUNDATION.md', 'F\n'], ['mission-control/TODO.md', '# Todo\n']]) await write(path.join(seed, f), b);
  await fs.mkdir(folder, { recursive: true });
  const port = await freePort();
  const kept = path.join(user, 'AppData/Local/AHI kept settings'); // build/installer.nsh keeps a .env there; nothing is ever put back
  const placeAt = (serverDir) => ({ dataDir, folder, ahi: { serverDir, seed, port, ...(shape === 'windows' ? { kept } : {}) } });
  const make = (Service, serverDir) => serviceAt(Service, placeAt(serverDir));
  let service;
  try {
    // ── The earlier version: setup, then a life on it.
    let serverDir = appDir();
    await installServer(old, serverDir);
    service = make(require(path.join(old, 'onboarding/src/service.cjs')).SetupService, serverDir);
    await service.init();
    await service.patch({ owner: process.env.RIG_OWNER || 'Dana', workspace: 'My AHI', selected: ['claude'], connections: ['gmail'] });
    await service.prepareFolder();
    const home = service.state.root, managed = path.join(home, 'AHI_OS');
    const cli = path.join(managed, 'tools/node_modules/@anthropic-ai/claude-code');
    await write(path.join(cli, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', version: '2.1.0', bin: { claude: 'cli.js' } }));
    await write(path.join(cli, 'cli.js'), BRAIN);
    await service.verifyProvider('claude');
    await service.saveVoice({ id: 'openai', key: 'made-up-voice-key-000000', allowEnv: true });
    await service.complete();
    if (shape !== 'linux') await fs.writeFile(path.join(serverDir, '.env'), "ZALI_MODEL=claude-haiku-4-5\nMADE_UP_TOKEN='made up # value'\n"); // added by hand, the only way up to 0.2.7
    let c = await client(await service.ensureAhi(), await service.ownerToken());
    check('the chat works on the old version', (await c.ask('REMEMBER-PELICAN')) === 'I remember: REMEMBER-PELICAN');
    await c.post('ui/clips', { text: 'a clip worth keeping' });
    await c.post('ui/file-categories', { name: 'Garden' });
    const form = new FormData(); form.set('file', new File(['%PDF-1.4 made up'], 'trees.pdf', { type: 'application/pdf' })); form.set('category', 'Garden');
    await c.post('ui/upload', form);
    await c.post('ui/cost-categories', { label: 'Tools' });
    await c.post('ui/costs', { bucket: 'tools', service: 'Made-up hosting', category: 'Hosting', monthly_cost_fixed: 5 }).catch((e) => check('a cost entry', false, e.message));
    const settings = await c.get('ui/settings'), models = settings.models ?? settings.availableModels ?? [];
    const pick = models.map((m) => m.id ?? m).find((m) => /haiku/.test(m));
    if (pick) await c.post('ui/settings', { bot: 'avi', model: pick });
    await c.post('ui/prefs', { language: 'he' }).catch(() => {}); // newer than 0.2.4
    // …and what owners add by hand, and what linked services leave.
    const own = {
      'AHI_OS/agents/soul/OWN.md': '# My own agent\n', 'AHI_OS/agents/memory/michael/MEMORY.md': '- Dana likes short answers\n', 'AHI_OS/mission-control/PEOPLE.md': '- Noa, a friend\n',
      'AHI_OS/providers/claude/.claude.json': '{"mcpServers":{"files":{"command":"npx"}}}', 'AHI_OS/providers/claude/.claude/settings.json': '{"permissions":{"allow":["WebSearch"]}}',
      'AHI_OS/providers/claude/AHI/AHI_OS/mission-control/schedule/week.json': '{"made":"up"}', 'AHI_OS/state/gmail/accounts.json': '[{"made":"up"}]', 'AHI_OS/state/phone/passphrase.json': '{"made":"up"}',
      'AHI_OS/secrets/own.ps1': 'made up\r\n', 'Personal/עצים.txt': 'trees', 'Work/plan.md': '# plan\n',
    };
    for (const [rel, body] of Object.entries(own)) await write(path.join(home, rel), body);
    await fs.appendFile(path.join(managed, 'agents/soul/MICHAEL.md'), 'Answer me briefly.\n');
    // A database an agent keeps, with a live log beside it over 4 MB, and one with none.
    for (const [f, size] of [['notes.db', 20480], ['notes.db-wal', 5 << 20], ['notes.db-shm', 32768], ['quiet.db', 4096]]) await fs.writeFile(path.join(managed, 'state', f), crypto.randomBytes(size));
    if (shape !== 'linux') same('the old install folder\'s setting is in use', (await c.get('ui/settings')).bots?.find((b) => b.name === 'zali')?.model.includes('haiku'), true);
    const lived = await readBack(c);
    check('the made-up life is there to compare', lived.messages.length === 2 && lived.clips.length === 1 && lived.files.length === 1, JSON.stringify(lived).slice(0, 500));
    await service.stopAhi();
    const before = await snapshot(home), setup = readFileSync(path.join(dataDir, 'setup.json'), 'utf8');

    // What any server writes at every start; everything else must be byte for byte what the old version left.
    let LIVE = /^AHI_OS\/(logs\/|state\/(claude-settings|update|gateway_degraded|polling-offset)[^/]*\.json$|state\/temporal\/|state\/turn-folder\/)/;

    // ── The new version is installed, and cannot start.
    const { SetupService } = require('../src/service.cjs');
    if (shape === 'windows') await fs.cp(path.join(serverDir, '.env'), path.join(kept, 'server-1.env'));
    const mine = shape === 'mac' ? await fs.readFile(path.join(serverDir, '.env')) : null;
    serverDir = appDir();
    await installServer(app, serverDir, { broken: true });
    const now = require(path.join(app, 'package.json')).version, place = { managed, serverDir, dir, version: now };
    await cutEverywhere({ ...place, turn: Math.max(0, versions.indexOf(version)) * 3 + shapes.indexOf(shape), check });
    if (mine) await fs.writeFile(path.join(serverDir, '.env'), mine);
    if (shape === 'mac') await killedOnTheWayBack(place);
    service = make(SetupService, serverDir);
    await service.init();
    if (shape === 'mac') { // AHI does not start, so the owner opens Setup and finishes it once more
      await service.complete();
      same('Setup finished again on a home half put back: no new key, no version it did not reach', [service.snapshot().token ?? null, (await snapshot(home))['AHI_OS/state/users.json'], existsSync(path.join(managed, 'state/home-version.json'))], [null, before['AHI_OS/state/users.json'], false]);
      // What finishing Setup itself writes: its own two records, and the language where the old version kept none (0.2.4).
      LIVE = new RegExp(`${LIVE.source}|^AHI_OS/(setup-handoff|state/setup-finished${lived.language ? '' : '|state/ui-prefs'})\\.json$`);
      lived.language ??= service.language;
    }
    check('setup never comes back', service.state.completed === true);
    c = await client(await service.ensureAhi(), await service.ownerToken());
    same('a version that cannot start: held, and said so', service.snapshot().update, { to: require(path.join(app, 'package.json')).version, reason: 'stopped' });
    const back = await snapshot(home);
    same('…every file is as it was', Object.keys(before).filter((f) => !LIVE.test(f) && back[f] !== before[f]), []);
    same('…and nothing of the update is left in the way', Object.keys(back).filter((f) => !(f in before) && !LIVE.test(f) && !f.startsWith('AHI_OS/backups/')), []);
    same('…everything reads back on the version before it', await readBack(c), lived);
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    same('…which is the one running', health.version ?? null, null); // 0.2.7 has no version in /health
    if (shape !== 'linux') same('…its chat still remembers', await c.ask('what do you remember?'), 'I remember: REMEMBER-PELICAN'); // an AppImage's folder moves: 0.2.7 itself forgot at every start
    const lived2 = await readBack(c);

    // ── The owner tries again. Not in the middle of an open…
    await service.stopAhi();
    const opening = service.ensureAhi();
    same('a retry while AHI is opening waits its turn', await service.retryUpdate().then(() => 'went ahead', () => 'refused'), 'refused');
    await opening;
    same('…and changes nothing: still held', service.snapshot().update?.to, now);
    await service.stopAhi();
    if (shape === 'linux') serverDir = appDir();
    await installServer(app, serverDir);
    if (mine) await fs.writeFile(path.join(serverDir, '.env'), mine);
    service = make(SetupService, serverDir);
    await service.init();
    await service.retryUpdate();
    const beforeUpdate = await snapshot(home), quiet = async () => { const files = await snapshot(home); return Object.keys(beforeUpdate).filter((f) => !LIVE.test(f) && !f.startsWith('AHI_OS/backups/') && files[f] !== beforeUpdate[f]); };
    const answers = () => fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false);
    // …then the power goes, just after the new server's first work on the databases.
    await installServer(app, serverDir, { hangs: true });
    const doomed = launch({ ...placeAt(serverDir), at: 0 });
    for (let i = 0; i < 300 && !existsSync(path.join(managed, 'state/new-format.json')); i++) await new Promise((r) => setTimeout(r, 100));
    await doomed.kill();
    same('the power is gone with the databases damaged, and nobody has noticed', [JSON.parse(readFileSync(path.join(managed, 'state/update.json'), 'utf8')).phase, (await quiet()).includes('AHI_OS/state/notes.db')], ['starting', true]);
    await installServer(app, serverDir);
    if (mine) await fs.writeFile(path.join(serverDir, '.env'), mine);
    const damaged = await snapshot(home), byHand = spawn(process.execPath, [path.join(serverDir, 'dist/index.js')], { cwd: serverDir, env: { ...serverEnv({ managed, root: home, port }), HOME: user }, stdio: 'ignore' });
    const stopped = await Promise.race([new Promise((r) => byHand.once('exit', r)), new Promise((r) => setTimeout(() => r('still running'), 20000))]);
    byHand.kill('SIGKILL');
    const seen = await snapshot(home);
    same('a server started by hand on that home refuses it, and changes nothing', [stopped, [...new Set([...Object.keys(damaged), ...Object.keys(seen)])].filter((f) => !f.startsWith('AHI_OS/logs/') && seen[f] !== damaged[f])], [1, []]);
    // …then with a version that starts, on a disk that is full just when that is written down.
    same('it works but cannot be recorded: said so', await diskFullFor(path.join(managed, 'state/home-version.json'), () => service.ensureAhi()).then(() => 'opened', (e) => /Nothing is lost/.test(e.message)), true);
    same('…its server is stopped', [await answers(), service.ahiChild], [false, null]);
    same('…no file of the owner changed, and nothing of the server that was cut off is there', [await quiet(), existsSync(path.join(managed, 'state/quiet.db-wal'))], [[], false]);

    // ── Then a version newer still, opened twice at the same moment.
    const next = now.replace(/\d+$/, (n) => Number(n) + 1);
    if (shape === 'linux') serverDir = appDir();
    await installServer(app, serverDir, { version: next });
    if (mine) await fs.writeFile(path.join(serverDir, '.env'), mine);
    const at = Date.now() + 1500, two = [0, 1].map(() => launch({ ...placeAt(serverDir), at })), saidBoth = await Promise.all(two.map((x) => x.said));
    check('two AHIs at once: one opens, the other joins it or says another is running', saidBoth.some((r) => r.opened) && saidBoth.every((r) => r.opened || r.code === 'computer') && saidBoth.filter((r) => r.mine).length === 1, JSON.stringify(saidBoth));
    same('…on the newer version', (await (await fetch(`http://127.0.0.1:${port}/health`)).json()).version, next);
    same('…and no file of the owner changed', await quiet(), []);
    await Promise.all(two.map((x) => x.close()));
    same('…and both gone, so is the server', await answers(), false);
    service = make(SetupService, serverDir);
    await service.init();
    c = await client(await service.ensureAhi(), await service.ownerToken());
    same('the next open: on the new version, nothing held', [(await (await fetch(`http://127.0.0.1:${port}/health`)).json()).version, service.snapshot().update], [next, null]);
    same('…everything reads back the same', await readBack(c), lived2);
    const ed = await c.get('app/edition'), days = (Date.parse(ed.classicUntil) - Date.now()) / 864e5;
    same('…the new app opens, says what is new, and the old view is there for two weeks', [ed.edition, ed.whatsNew, days > 13.9 && days <= 14], ['new', true, true]);
    await c.post('app/edition', { edition: 'classic' });
    same('…the old view opens with everything in it', [(await c.get('app/edition')).edition, await readBack(c)], ['classic', lived2]);
    await c.post('app/edition', { edition: 'new' });
    const after = await snapshot(home);
    same('…no file of the owner changed', Object.keys(beforeUpdate).filter((f) => !LIVE.test(f) && !f.startsWith('AHI_OS/backups/') && after[f] !== beforeUpdate[f] && f !== 'AHI_OS/state/sessions.json'), []);
    const answer = await c.ask('what do you remember?');
    same('…the chat still remembers', answer, 'I remember: REMEMBER-PELICAN');
    check('…the calendar is where the new version looks', existsSync(path.join(managed, 'mission-control/schedule/week.json')));
    const envFile = path.join(managed, 'state/server.env');
    if (shape === 'windows') check('…the installer\'s copy of the settings is gone, and none went into the app\'s folder', !existsSync(kept) && !existsSync(path.join(serverDir, '.env')));
    if (shape !== 'linux') {
      check('…the hand-made settings moved to the owner\'s file', /ZALI_MODEL/.test(readFileSync(envFile, 'utf8')) && /MADE_UP_TOKEN='made up # value'/.test(readFileSync(envFile, 'utf8')));
      check('…and the log names them without a value', /MADE_UP_TOKEN/.test(readFileSync(path.join(managed, 'logs/ahi-server.log'), 'utf8')) && !/made up # value/.test(readFileSync(path.join(managed, 'logs/ahi-server.log'), 'utf8')));
    } else check('no settings file is invented', !existsSync(envFile));
    const [a, b] = [JSON.parse(setup), JSON.parse(readFileSync(path.join(dataDir, 'setup.json'), 'utf8'))];
    for (const k of ['id', 'root', 'owner', 'workspace', 'language', 'completed', 'voice', 'connections']) same(`…setup keeps ${k}`, b[k], a[k]);
    // ── And every later start is an ordinary one, from a moved app folder too.
    await service.stopAhi();
    if (shape === 'linux') { serverDir = appDir(); await installServer(app, serverDir, { version: next }); }
    if (shape === 'mac') await fs.rm(path.join(serverDir, '.env'));
    service = make(SetupService, serverDir);
    await service.init();
    c = await client(await service.ensureAhi(), await service.ownerToken());
    same('the next start remembers too', await c.ask('and now?'), 'I remember: REMEMBER-PELICAN');
    if (shape === 'mac') same('…and the settings no longer need the app\'s folder', (await c.get('ui/settings')).bots.find((x) => x.name === 'zali').model.includes('haiku'), true);
    // ── A key saved in Setup while AHI runs: in use at once, by the same running server.
    const running = service.ahiChild.pid, voices = async () => (await c.get('app/setup')).links.voices.filter((v) => v.state === 'ready').map((v) => v.id);
    same('the voice key saved on the old version is still in use', await voices(), ['openai']);
    await service.saveVoice({ id: 'cartesia', key: 'made-up-voice-key-111111', allowEnv: true });
    await new Promise((r) => setTimeout(r, 300));
    same('a new voice key works without a restart', await voices(), ['openai', 'cartesia']);
    await service.ensureAhi();
    same('…and opening AHI again does not restart it either', service.ahiChild.pid, running);
    same('the menus offer Claude and nothing that is not linked', (await c.get('app/setup')).brains.map((b) => [b.id, b.ready]), [['claude', true]]);
    // ── Claude refuses a turn: only Claude working again, or a new sign-in in Setup, takes that back. A voice key does not.
    const claudeReady = async () => (await c.get('app/setup')).brains[0]?.ready;
    await fs.writeFile(path.join(cli, 'refuse'), '');
    await c.ask('are you there?');
    same('a refused turn shows in the menus', await claudeReady(), false);
    await service.saveVoice({ id: 'gemini', key: 'made-up-voice-key-222222', allowEnv: true });
    await new Promise((r) => setTimeout(r, 1500));
    same('…and saving a voice key does not hide it', [await claudeReady(), (await voices()).includes('gemini')], [false, true]);
    await fs.rm(path.join(cli, 'refuse'));
    await service.verifyProvider('claude');
    for (let i = 0; i < 50 && !await claudeReady(); i++) await new Promise((r) => setTimeout(r, 100));
    same('…signing in again in Setup does', await claudeReady(), true);
    const whole = (await fs.readdir(path.join(managed, 'backups'))).filter((n) => existsSync(path.join(managed, 'backups', n, 'manifest.json'))).length;
    same('two whole backups at the most, however many attempts there were', whole, 2);
  } catch (e) { check('ran to the end', false, e.stack); } finally { await service?.stopAhi().catch(() => {}); if (!process.env.RIG_KEEP) await fs.rm(dir, { recursive: true, force: true }); }
  const failed = checks.filter((x) => !x).length;
  console.log(`${failed ? 'FAIL' : 'PASS'} ${version} on ${shape}: ${checks.length - failed}/${checks.length} checks`);
  return !failed;
}

(async () => {
  if (process.argv.includes('--launch')) return launcher(JSON.parse(process.argv.at(-1)));
  if (process.argv.includes('--one')) { const [v, s] = arg('one'); process.exit(await one(v, s) ? 0 : 1); }
  for (const need of ['dist/index.js', 'previous/dist/index.js']) if (!existsSync(path.join(app, need))) { console.error(`Not built: app/${need}`); process.exit(2); }
  await fs.mkdir(work, { recursive: true });
  for (const v of versions) buildRelease(v);
  // Three at a time: each runs one real server.
  const jobs = versions.flatMap((v) => shapes.map((s) => [v, s])), results = [];
  const lane = async () => { for (let j; (j = jobs.shift());) results.push(await new Promise((r) => spawn(process.execPath, [__filename, '--one', j.join(',')], { stdio: 'inherit' }).on('exit', (code) => r(code === 0)))); };
  await Promise.all([lane(), lane(), lane()]);
  console.log(`[update-rig] ${results.filter(Boolean).length}/${results.length} updates passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
