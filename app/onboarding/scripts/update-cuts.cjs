// Cut an update at one exact step: run it in a real process and, at its n-th change to the disk, pull the plug.
//   phase "prepare" | "rollback" | "finish" (Setup's own Finish: finish = { script, dir, ahi })
//   mode "before"  killed before the step · "torn" killed halfway through writing · "full" the disk is full from here on
// Used by test/update-cuts.test.cjs (a made-up home, every step) and scripts/update-rig.cjs (real releases' homes).
const path = require('node:path');
const { spawn } = require('node:child_process');

/** How a process that ended itself is known on Windows, which has no signal to tell of. */
const CUT = 137;
/** Resolves to { done } (the update ended by itself: there is no n-th step), { killed } or { error }. */
function cut({ src, phase, n, mode, managed, serverDir, finish, version = '0.3.0', reason = 'stopped' }) {
  return new Promise((resolve) => {
    let out = '';
    const c = spawn(process.execPath, [__filename, JSON.stringify({ src, phase, n, mode, managed, serverDir, finish, version, reason })], { stdio: ['ignore', 'pipe', 'inherit'] });
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', (code, signal) => resolve(signal || code === CUT ? { killed: true } : JSON.parse(out || `{"error":"exit ${code}"}`)));
  });
}
/** The id of the update that is open in this home. */
const attemptAt = (managed) => JSON.parse(require('node:fs').readFileSync(path.join(managed, 'state/update.json'), 'utf8')).attempt;
module.exports = { cut, attemptAt };

if (require.main === module) {
  const o = JSON.parse(process.argv[2]), fs = require('node:fs/promises'), real = { ...fs };
  let step = 0, full = false;
  const die = async () => { if (process.platform === 'win32') process.reallyExit(CUT); process.kill(process.pid, 'SIGKILL'); await new Promise(() => {}); };
  const noRoom = () => Object.assign(Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  /** Run a change unless it is the n-th; half = leave it half written. */
  const at = async (go, half) => {
    if (full && half) throw noRoom();
    if (++step !== o.n) return go();
    if (o.mode === 'full') { full = true; if (!half) return go(); await half(); throw noRoom(); }
    if (o.mode === 'torn' && half) await half();
    return die();
  };
  const bytes = (b) => Buffer.from(typeof b === 'string' ? b : b ?? '');
  fs.copyFile = (a, b, ...r) => at(() => real.copyFile(a, b, ...r), async () => { const data = await real.readFile(a); await real.writeFile(b, data.subarray(0, data.length >> 1)); });
  fs.writeFile = (f, data, ...r) => at(() => real.writeFile(f, data, ...r), () => real.writeFile(f, bytes(data).subarray(0, bytes(data).length >> 1), ...r));
  for (const name of ['rename', 'link', 'rm', 'unlink', 'mkdir']) fs[name] = (...a) => at(() => real[name](...a));
  fs.open = async (f, flags, ...r) => {
    const h = await (/[wa]/.test(flags) ? at(() => real.open(f, flags, ...r)) : real.open(f, flags, ...r));
    const write = h.writeFile.bind(h);
    h.writeFile = (data, ...w) => at(() => write(data, ...w), () => write(bytes(data).subarray(0, bytes(data).length >> 1), ...w));
    return h;
  };
  const U = require(path.join(o.src, 'home-update.cjs'));
  // One file at a time, so that "the n-th step" is the same step in every run.
  const run = o.phase === 'finish' ? require(o.finish.script).finishSetup({ after() {} }, o.finish.dir, o.finish.ahi) : o.phase === 'prepare' ? U.prepare({ managed: o.managed, serverDir: o.serverDir, version: o.version, lanes: 1 }) : U.rollback({ managed: o.managed, attempt: attemptAt(o.managed), reason: o.reason });
  run.then(() => ({ done: true }), (e) => ({ error: e.code || e.message, blocked: !!e.blocked })).then((r) => { process.stdout.write(JSON.stringify({ ...r, steps: step, reached: step >= o.n })); });
}
