// The server lock (src/singleton.ts), taken by real processes at the same moment, together with AHI Setup's own way of
// taking it (onboarding/src/ahi-runtime.cjs own): one home never has two owners, whatever the last one left behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const APP = resolve(import.meta.dirname, "..");
/** Each takes the lock at `at`, says so, and keeps it until it is killed. */
const SERVER = `const {acquireSingletonLockOrExit}=await import(${JSON.stringify(join(APP, "src/singleton.ts"))});console.log("ready");process.stdin.once("data",(d)=>{while(Date.now()<Number(d));acquireSingletonLockOrExit();console.log("MINE");setInterval(()=>{},1000);});`;
const SETUP = `const {own}=(await import(${JSON.stringify(join(APP, "onboarding/src/ahi-runtime.cjs"))})).default;console.log("ready");process.stdin.once("data",async(d)=>{while(Date.now()<Number(d));try{await own({managed:process.env.HOME_UNDER_TEST,port:1,token:null,waitMs:0});console.log("MINE");setInterval(()=>{},1000);}catch{process.exit(1);}});`;

async function contend(dir: string, codes: string[]): Promise<number> {
  const env = { ...process.env, AHI_GATEWAY_LOCK_PATH: join(dir, "logs/gateway.pid"), HOME_UNDER_TEST: dir };
  const all = codes.map((code) => {
    const c = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: APP, env, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    const said = (word: string) => new Promise<boolean>((done) => {
      const look = () => { if (out.includes(word)) done(true); };
      c.stdout.on("data", (d) => { out += d; look(); });
      c.once("exit", () => done(false));
    });
    return { c, ready: said("ready"), mine: said("MINE") };
  });
  await Promise.all(all.map((x) => x.ready));
  const at = Date.now() + 150;
  for (const { c } of all) c.stdin.write(`${at}\n`);
  const late = new Promise<boolean>((r) => setTimeout(() => r(false), 4000));
  const won = (await Promise.all(all.map((x) => Promise.race([x.mine, late])))).filter(Boolean).length;
  await Promise.all(all.map(({ c }) => new Promise((r) => { if (c.exitCode !== null) return r(0); c.once("exit", r); c.kill("SIGKILL"); })));
  return won;
}
const lockDir = (t: { after: (fn: () => void) => void }) => {
  const dir = mkdtempSync(join(tmpdir(), "ahi-lock-"));
  mkdirSync(join(dir, "logs"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("many starting at once over a stale lock: exactly one gets the home", { timeout: 120_000 }, async (t) => {
  const dir = lockDir(t), file = join(dir, "logs/gateway.pid");
  writeFileSync(file, "4194303\n"); // above any process id here; from then on, what the killed winner left
  for (let round = 0; round < 6; round++) {
    assert.equal(await contend(dir, [SERVER, SERVER, SERVER, SETUP, SETUP, SETUP]), 1, `round ${round + 1}`);
    assert.match(readFileSync(file, "utf8"), /^\d+\n$/, "the format every version reads");
  }
  assert.deepEqual(readdirSync(join(dir, "logs")).filter((f) => f.startsWith("gateway.pid")), ["gateway.pid"], "nothing left lying around");
});

test("an empty lock is another server about to write its id, unless it stays empty", { timeout: 60_000 }, async (t) => {
  const dir = lockDir(t), file = join(dir, "logs/gateway.pid");
  writeFileSync(file, "");
  assert.equal(await contend(dir, [SERVER, SETUP]), 0);
  utimesSync(file, new Date(Date.now() - 20_000), new Date(Date.now() - 20_000));
  assert.equal(await contend(dir, [SERVER]), 1);
});
