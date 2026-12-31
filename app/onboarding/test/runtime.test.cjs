const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { install, serverEnv, foremanEnv, start, stop, homeId, clearStaleLock, lockHolderAlive } = require('../src/ahi-runtime.cjs');
const { stagePublicSkills } = require('../src/public-skills.cjs');

async function seed() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-seed-'));
  await fs.mkdir(path.join(dir, 'agents', 'soul'), { recursive: true });
  await fs.mkdir(path.join(dir, 'mission-control'), { recursive: true });
  await fs.writeFile(path.join(dir, 'agents', 'soul', 'MICHAEL.md'), '# Michael\n- **{{USER_NAME}}** — your human\n- Mission control: `{{AHI_OS}}/mission-control/`\n');
  await fs.writeFile(path.join(dir, 'agents', 'soul', 'NESHAMA.md'), 'Learning with {{USER_NAME}}.\n');
  await fs.writeFile(path.join(dir, 'agents', 'soul', 'AHI-FOUNDATION.md'), 'Foundation.\n');
  await fs.writeFile(path.join(dir, 'mission-control', 'TODO.md'), '# Todo\n');
  return dir;
}

test('install makes the owner key once, keeps it private, tailors the souls and places the neshama', async (t) => {
  const s = await seed(), managed = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-os-'));
  t.after(() => Promise.all([fs.rm(s, { recursive: true, force: true }), fs.rm(managed, { recursive: true, force: true })]));
  const first = await install({ managed, seed: s, owner: 'Dana', timezone: 'Europe/London' });
  assert.match(first.token, /^[0-9a-f]{64}$/);
  const users = JSON.parse(await fs.readFile(first.usersFile, 'utf8'));
  assert.equal(users.length, 1);
  assert.deepEqual({ name: users[0].name, admin: users[0].admin, agents: users[0].agents, jewishCalendar: users[0].jewishCalendar, timezone: users[0].timezone }, { name: 'Dana', admin: true, agents: ['michael', 'zali', 'avi', 'miriam'], jewishCalendar: false, timezone: 'Europe/London' });
  if (process.platform !== 'win32') assert.equal((await fs.stat(first.usersFile)).mode & 0o077, 0);
  assert.equal(await fs.readFile(path.join(managed, 'agents', 'soul', 'MICHAEL.md'), 'utf8'), `# Michael\n- **Dana** — your human\n- Mission control: \`${managed}/mission-control/\`\n`);
  assert.equal(await fs.readFile(path.join(managed, 'mission-control', 'AHI_NESHAMA.md'), 'utf8'), 'Learning with Dana.\n');
  assert.equal(await fs.readFile(path.join(managed, 'soul', 'AHI-FOUNDATION.md'), 'utf8'), 'Foundation.\n');
  // A second run makes no new key and never overwrites what the owner or their agents changed.
  await fs.writeFile(path.join(managed, 'agents', 'soul', 'MICHAEL.md'), 'edited by Michael\n');
  const again = await install({ managed, seed: s, owner: 'Dana' });
  assert.equal(again.token, null);
  assert.equal(await fs.readFile(path.join(managed, 'agents', 'soul', 'MICHAEL.md'), 'utf8'), 'edited by Michael\n');
});

test('a first start on another AI that was cut off before the key was made can be finished; a home with a setting of its own is not taken for a new one', async (t) => {
  const s = await seed();
  t.after(() => fs.rm(s, { recursive: true, force: true }));
  const cut = async (settings) => {
    const managed = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-os-'));
    t.after(() => fs.rm(managed, { recursive: true, force: true }));
    await fs.mkdir(path.join(managed, 'state'), { recursive: true });
    await fs.writeFile(path.join(managed, 'state', 'bot-settings.json'), settings);
    return install({ managed, seed: s, owner: 'Dana', main: 'codex' });
  };
  const first = Object.fromEntries(['michael', 'zali', 'avi', 'miriam'].map((id) => [id, { brain: 'codex' }]));
  assert.match((await cut(JSON.stringify(first))).token, /^[0-9a-f]{64}$/);
  await assert.rejects(cut(JSON.stringify({ ...first, avi: { brain: 'claude' } })));
  await assert.rejects(cut(JSON.stringify({ ...first, avi: { brain: 'codex', effort: 'high' } })));
  await assert.rejects(cut('{'));
});

test('the server runs with every path inside the hidden OS folder and the brain\'s own sign-in home', () => {
  const env = serverEnv({ managed: '/h/AHI/AHI_OS', root: '/h/AHI', port: 18789, claude: { home: '/h/AHI/AHI_OS/providers/claude', bin: '/h/AHI/AHI_OS/tools/claude' } });
  assert.equal(env.AHI_AI_ROOT, '/h/AHI/AHI_OS');
  assert.equal(env.AHI_USERS_FILE, path.join('/h/AHI/AHI_OS', 'state', 'users.json'));
  assert.equal(env.HOME, '/h/AHI/AHI_OS/providers/claude');
  assert.equal(env.AHI_CLAUDE_BIN, '/h/AHI/AHI_OS/tools/claude');
  assert.equal(env.AHI_APP_URL, 'http://localhost:18789');
  // Paths are built with the platform's own separator (backslashes on Windows), so compare against path.join.
  const os_ = (...p) => path.join('/h/AHI/AHI_OS', ...p);
  assert.equal(env.AHI_GATEWAY_STATE_DIR, os_('state'));
  assert.equal(env.AHI_GATEWAY_BUSINESS_DIR, os_('state', 'business'));
  assert.equal(env.AHI_GATEWAY_LOCK_PATH, os_('logs', 'gateway.pid'));
  assert.equal(env.AHI_TURN_LOG_DIR, os_('logs'));
  assert.ok(!Object.keys(env).some((k) => /API_KEY|TOKEN|SECRET/.test(k)), 'no provider secrets are passed by setup');
});

test('on Linux, install places the foreman in AHI_OS and seeds the owner\'s queue and gates; elsewhere it does not', { skip: process.platform !== 'linux' }, async (t) => {
  const s = await seed(), managed = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-os-')), other = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-os-'));
  t.after(() => Promise.all([s, managed, other].map((d) => fs.rm(d, { recursive: true, force: true }))));
  await fs.cp(path.resolve(__dirname, '../../../foreman'), path.join(s, 'foreman'), { recursive: true });
  await install({ managed, seed: s, owner: 'Dana', serverDir: '/opt/ahi-server', platform: 'linux' });
  const fm = path.join(managed, 'foreman');
  for (const f of ['bin/lib.sh', 'bin/fm_setup.sh', 'FOREMAN.md', 'QUEUE.md', 'ACTIVE-GATES.md']) assert.ok(await fs.stat(path.join(fm, f)), f);
  assert.equal((await fs.stat(path.join(fm, 'bin', 'build_start.sh'))).mode & 0o100, 0o100, 'engine scripts stay runnable');
  // An upgrade never overwrites the owner's rulings.
  await fs.writeFile(path.join(fm, 'QUEUE.md'), 'the owner\'s queue\n');
  await install({ managed, seed: s, owner: 'Dana', platform: 'linux' });
  assert.equal(await fs.readFile(path.join(fm, 'QUEUE.md'), 'utf8'), 'the owner\'s queue\n');
  await install({ managed: other, seed: s, owner: 'Dana', platform: 'darwin' });
  await assert.rejects(fs.stat(path.join(other, 'foreman')));
});

test('the server tells the foreman where it lives only when the foreman is installed', async (t) => {
  const managed = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-os-'));
  t.after(() => fs.rm(managed, { recursive: true, force: true }));
  const args = { managed, root: path.dirname(managed), port: 18790, serverDir: '/opt/ahi-server', claude: { bin: '/x/claude' } };
  assert.ok(!Object.keys(serverEnv(args)).some((k) => k.startsWith('FM_') || k === 'FOREMAN_ROOT'));
  await fs.mkdir(path.join(managed, 'foreman', 'bin'), { recursive: true });
  await fs.writeFile(path.join(managed, 'foreman', 'bin', 'lib.sh'), '');
  const env = serverEnv(args);
  assert.equal(env.AHI_HOME, path.dirname(managed), 'the server keeps the owner\'s folder as AHI_HOME');
  assert.equal(env.FM_AHI_HOME, managed);
  assert.equal(env.FOREMAN_ROOT, path.join(managed, 'foreman'));
  assert.equal(env.FM_USERS_JSON, path.join(managed, 'state', 'users.json'));
  assert.equal(env.FM_GATEWAY_DIR, '/opt/ahi-server');
  assert.equal(env.GATEWAY_URL, 'http://127.0.0.1:18790');
  assert.equal(env.AHI_FM_CLAUDE_BIN, '/x/claude');
  assert.deepEqual(Object.keys(foremanEnv({ managed })).sort(), ['FM_AHI_HOME', 'FM_USERS_JSON', 'FOREMAN_ANSWERED_SCRIPT', 'FOREMAN_ROOT', 'GATEWAY_URL']);
  assert.ok(!Object.keys(env).some((k) => /API_KEY|TOKEN|SECRET/.test(k)), 'no secrets are passed');
});

test('voice keys go only to the server, with the voice turned on when it can both speak and hear', async (t) => {
  const { SetupService } = require('../src/service.cjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-voice-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fallback = path.join(dir, 'cartesia.env');
  await fs.writeFile(fallback, 'CARTESIA_API_KEY="ck-test-0000000000"\n', { mode: 0o600 });
  const svc = new SetupService({ dataDir: dir, keyring: { get: async (ref) => (ref === 'setup-1:openai' ? 'sk-test-0000000000' : null) } });
  svc.state = { voice: {
    openai: { storage: 'keychain', reference: 'setup-1:openai', status: 'key-verified' },
    cartesia: { storage: 'env', reference: fallback, status: 'key-verified' },
  } };
  const env = await svc.voiceEnv();
  assert.equal(env.OPENAI_API_KEY, 'sk-test-0000000000');
  assert.equal(env.CARTESIA_API_KEY, 'ck-test-0000000000');
  assert.equal(env.MICHAEL_TTS_PROVIDER, 'openai');
  assert.equal(env.MIRIAM_TTS_PROVIDER, 'openai');
  assert.equal(env.VOICE_STT_PROVIDER, 'cartesia');
  assert.equal(env.VOICE_MODE_ENABLED, 'true');
  // Only a speaking voice (no transcription): replies can be spoken, but calls stay off.
  svc.state = { voice: { elevenlabs: { storage: 'keychain', reference: 'setup-1:elevenlabs', status: 'key-verified' } } };
  svc.keyring = { get: async () => 'el-test-0000000000' };
  const speakOnly = await svc.voiceEnv();
  assert.equal(speakOnly.ZALI_TTS_PROVIDER, 'elevenlabs');
  assert.equal(speakOnly.VOICE_STT_PROVIDER, undefined);
  assert.equal(speakOnly.VOICE_MODE_ENABLED, undefined);
  // An unreadable key is skipped, never thrown.
  svc.keyring = { get: async () => { throw new Error('locked'); } };
  assert.deepEqual(await svc.voiceEnv(), {});
});

// A seed shelf with one public skill, one private skill listed in the manifest, and one folder the manifest omits.
async function shelf(s) {
  const skill = (cat, name, priv) => fs.mkdir(path.join(s, 'skills', cat, name, 'scripts'), { recursive: true })
    .then(() => fs.writeFile(path.join(s, 'skills', cat, name, 'SKILL.md'), `---\nname: ${name}\nversion: 1.0.0\nprivate: ${priv}\n---\n`));
  await skill('code-quality', 'oom-safe-runs', false);
  await skill('ops-infra', 'house-secrets', true);
  await skill('ops-infra', 'unlisted', false);
  await fs.writeFile(path.join(s, 'skills', 'code-quality', 'oom-safe-runs', 'scripts', 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
  const entry = (category, name) => ({ name, category, version: '1.0.0' });
  await fs.writeFile(path.join(s, 'skills', 'MANIFEST.json'), JSON.stringify({ release: '0.2.0', skills: [entry('code-quality', 'oom-safe-runs'), entry('ops-infra', 'house-secrets')] }));
}

test('install places only public skills (listed AND private: false), with a manifest of just those, scripts runnable', async (t) => {
  const s = await seed(), managed = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-os-'));
  t.after(() => Promise.all([fs.rm(s, { recursive: true, force: true }), fs.rm(managed, { recursive: true, force: true })]));
  await shelf(s);
  await install({ managed, seed: s, owner: 'Dana' });
  assert.match(await fs.readFile(path.join(managed, 'skills', 'code-quality', 'oom-safe-runs', 'SKILL.md'), 'utf8'), /version: 1.0.0/);
  const manifest = JSON.parse(await fs.readFile(path.join(managed, 'skills', 'MANIFEST.json'), 'utf8'));
  assert.equal(manifest.release, '0.2.0');
  assert.deepEqual(manifest.skills.map((x) => x.name), ['oom-safe-runs']);
  await assert.rejects(fs.access(path.join(managed, 'skills', 'ops-infra')), 'neither the private nor the unlisted skill is installed');
  if (process.platform !== 'win32') {
    assert.ok((await fs.stat(path.join(managed, 'skills', 'code-quality', 'oom-safe-runs', 'scripts', 'run.sh'))).mode & 0o100);
    assert.equal((await fs.stat(path.join(managed, 'skills', 'code-quality', 'oom-safe-runs', 'SKILL.md'))).mode & 0o111, 0);
  }
});

test('the installer build stages only public skills and refuses a manifest that lists a private one', async (t) => {
  const s = await seed(), out = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-staged-'));
  t.after(() => Promise.all([fs.rm(s, { recursive: true, force: true }), fs.rm(out, { recursive: true, force: true })]));
  await shelf(s);
  assert.throws(() => stagePublicSkills(path.join(s, 'skills'), out), /house-secrets/);
  const m = JSON.parse(await fs.readFile(path.join(s, 'skills', 'MANIFEST.json'), 'utf8'));
  m.skills = m.skills.filter((x) => x.name !== 'house-secrets');
  await fs.writeFile(path.join(s, 'skills', 'MANIFEST.json'), JSON.stringify(m));
  assert.equal(stagePublicSkills(path.join(s, 'skills'), out), 1);
  assert.deepEqual((await fs.readdir(out)).sort(), ['MANIFEST.json', 'code-quality']);
});

test('the server keeps the operating system context Windows needs, and nothing else from Setup', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { SystemRoot: 'C:\\Windows', COMSPEC: 'C:\\Windows\\cmd.exe', TEMP: 'C:\\Temp', OPENAI_API_KEY: 'synthetic' });
    const env = serverEnv({ managed: '/h/AHI/AHI_OS', root: '/h/AHI', port: 18789 });
    assert.equal(env.SystemRoot, 'C:\\Windows');
    assert.equal(env.COMSPEC, 'C:\\Windows\\cmd.exe');
    assert.equal(env.TEMP, 'C:\\Temp');
    assert.equal(env.OPENAI_API_KEY, undefined);
  } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
});

// A server that answers /health with `body`; given a `key`, it also answers the challenge as a real AHI server does
// (src/desktop-proof.ts).
async function fakeServer(body, key) {
  const server = http.createServer((req, res) => {
    const challenge = new URL(req.url, 'http://x').searchParams.get('challenge');
    const proof = key && challenge ? { proof: require('node:crypto').createHmac('sha256', key).update('ahi-desktop-proof:' + challenge).digest('hex') } : {};
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ...body, ...proof }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

test('start adopts a server already on the port only when it serves this same AHI home', async (t) => {
  const managed = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-os-'));
  await fs.mkdir(path.join(managed, 'logs'));
  const key = 'owner-key-fixture';
  const mine = await fakeServer({ ok: true, home: homeId(managed) }, key), other = await fakeServer({ ok: true, home: homeId('/another/AHI_OS') }, key);
  // An impostor: it knows the (public) home id, but not the owner's key, so its proof is wrong or missing.
  const impostor = await fakeServer({ ok: true, home: homeId(managed) }, 'not-the-key'), bare = await fakeServer({ ok: true, home: homeId(managed) });
  const servers = [mine, other, impostor, bare];
  t.after(() => Promise.all([...servers.map((s) => new Promise((r) => s.close(r))), fs.rm(managed, { recursive: true, force: true })]));
  const opts = { node: process.execPath, serverDir: managed, managed, root: managed, token: key };
  assert.deepEqual(await start({ ...opts, port: mine.address().port }), { url: `http://localhost:${mine.address().port}/`, child: null });
  for (const s of [other, impostor, bare]) await assert.rejects(start({ ...opts, port: s.address().port }), /already using port/);
  await assert.rejects(start({ ...opts, token: null, port: mine.address().port }), /sign-in file/);
});

test('a Node that cannot be launched is reported as a setup error, not a crash', async (t) => {
  const managed = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi-os-'));
  await fs.mkdir(path.join(managed, 'logs'));
  t.after(() => fs.rm(managed, { recursive: true, force: true }));
  const probe = await fakeServer({}); const port = probe.address().port; await new Promise((r) => probe.close(r)); // a free port
  await assert.rejects(start({ node: path.join(managed, 'no-such-node'), serverDir: managed, managed, root: managed, port, token: 'k' }), /could not start \(ENOENT\)/);
});

// A stand-in server: a Node script in <serverDir>/dist/index.js, run by the real start().
async function stubServer(body) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahi os-')); // a space, like "My AI"
  await fs.mkdir(path.join(dir, 'dist')); await fs.mkdir(path.join(dir, 'logs'));
  await fs.writeFile(path.join(dir, 'dist', 'index.js'), body);
  return dir;
}
const freePort = async () => { const p = await fakeServer({}); const port = p.address().port; await new Promise((r) => p.close(r)); return port; };

test('the server is told where Claude\'s settings live, inside the hidden OS folder', () => {
  assert.equal(serverEnv({ managed: '/h/My AI/AHI_OS', root: '/h/My AI' }).AHI_CLAUDE_SETTINGS, path.join('/h/My AI/AHI_OS', 'state', 'claude-settings.json'));
});

test('a server that gives up while starting is reported in plain words from its own log', async (t) => {
  const dir = await stubServer('console.error("[singleton] ANOTHER GATEWAY RUNNING (pid=4242, ours=1), exiting"); process.exit(1);');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await assert.rejects(start({ node: process.execPath, serverDir: dir, managed: dir, root: dir, port: await freePort(), token: 'k' }), /older copy of AHI is still running/);
});

test('stop asks the server to exit cleanly over IPC, and kills one that ignores it', async (t) => {
  const { spawn } = require('node:child_process');
  const polite = spawn(process.execPath, ['-e', 'process.on("message",m=>{if(m==="ahi:stop"){require("fs").writeFileSync(process.argv[1],"clean");process.exit(0);}});setInterval(()=>{},1000);', path.join(os.tmpdir(), `ahi-stop-${process.pid}`)], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(() => fs.rm(path.join(os.tmpdir(), `ahi-stop-${process.pid}`), { force: true }));
  t.after(() => polite.kill());
  await stop(polite);
  assert.equal(polite.exitCode, 0);
  assert.equal(await fs.readFile(path.join(os.tmpdir(), `ahi-stop-${process.pid}`), 'utf8'), 'clean');
  const stubborn = spawn(process.execPath, ['-e', 'process.on("message",()=>{});setInterval(()=>{},1000);'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(() => stubborn.kill());
  await stop(stubborn, 300);
  assert.ok(stubborn.signalCode || stubborn.exitCode !== null);
});

test('a lock left by a dead server is cleared; a live one is kept; on Windows a reused id that is not Node is stale', async (t) => {
  const dir = await stubServer('');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'logs', 'gateway.pid');
  const { spawnSync } = require('node:child_process');
  const dead = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim();
  await fs.writeFile(lock, `${dead}\n`);
  assert.equal(await clearStaleLock(dir), true);
  await assert.rejects(fs.access(lock));
  await fs.writeFile(lock, `${process.pid}\n`);
  assert.equal(await clearStaleLock(dir), false);
  assert.equal(await clearStaleLock(dir, { platform: 'win32', run: () => ({ status: 0, stdout: '"svchost.exe","' + process.pid + '","Services","0","9,000 K"\r\n' }) }), true);
  assert.equal(lockHolderAlive(process.pid, { platform: 'win32', run: () => ({ status: 0, stdout: '"node.exe","1","Console","1","50,000 K"\r\n' }) }), true);
  assert.equal(await clearStaleLock(dir), false, 'no lock left to clear');
});

test('a start cancelled mid-way stops the server it spawned, which was owned from the moment it spawned', async (t) => {
  const dir = await stubServer('process.on("message",m=>{if(m==="ahi:stop")process.exit(0);});setInterval(()=>{},1000);'); // never answers
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const abort = new AbortController();
  let owned = null;
  t.after(() => owned?.kill());
  const pending = start({ node: process.execPath, serverDir: dir, managed: dir, root: dir, port: await freePort(), token: 'k', signal: abort.signal, onSpawn: (c) => { owned = c; abort.abort(); } });
  await assert.rejects(pending, /cancelled/);
  assert.ok(owned, 'ownership was handed over at spawn');
  assert.equal(owned.exitCode, 0, 'the spawned server was stopped cleanly');
});
