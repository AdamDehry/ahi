// The first start after an update, on the real server (src/update-gate.ts): it answers AHI Setup's check, takes nothing
// from the owner until the update is on record, and stops when Setup is gone before that. And no server, however it is
// started, opens a home whose update is still open, or one a newer AHI has used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { serverEnv } = require("../onboarding/src/ahi-runtime.cjs");
const { prepare } = require("../onboarding/src/home-update.cjs");
const APP = resolve(import.meta.dirname, "..");

const VERSION: string = JSON.parse(readFileSync(join(APP, "package.json"), "utf8")).version;
const starting = (to = VERSION) => ({ from: null, to, phase: "starting", attempt: "this one", backup: "x", sum: "x", created: [] });
type Ctx = { after: (fn: () => void | Promise<void>) => void };

/** The real server on a made-up home with these update records. begin = really begin one there; resolves to its `pending`. */
async function serverOn(t: Ctx, { pending = false, journal, have, begin }: { pending?: string | false; journal?: object | string; have?: string; begin?: (managed: string) => Promise<string> }) {
  const root = mkdtempSync(join(tmpdir(), "ahi-gate-")), managed = join(root, "AHI_OS"), token = randomBytes(32).toString("hex");
  for (const d of ["state", "logs", "skills", "documents"]) mkdirSync(join(managed, d), { recursive: true });
  writeFileSync(join(managed, "state", "users.json"), JSON.stringify([{ token, name: "Owner", telegramChatId: null, timezone: "UTC", agents: ["michael"], admin: true }]));
  if (journal) writeFileSync(join(managed, "state", "update.json"), typeof journal === "string" ? journal : JSON.stringify(journal));
  if (have) writeFileSync(join(managed, "state", "home-version.json"), JSON.stringify({ version: have, migrations: [] }));
  if (begin) pending = await begin(managed);
  const port = await new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port: p } = s.address() as { port: number }; s.close(() => done(p)); }); });
  const env = { ...serverEnv({ managed, root, port, pending }), HOME: root };
  const server = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: APP, env, stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let said = "";
  server.stderr!.on("data", (d) => { said += d; });
  const gone = new Promise((done) => server.once("exit", done));
  t.after(async () => {
    server.kill("SIGKILL");
    await gone;
    // What the server had started may still be writing here for a moment: clear until it stays clear.
    for (let i = 0; ; i++) try { return rmSync(root, { recursive: true, force: true }); } catch (err) { if (i > 50) throw err; await new Promise((r) => setTimeout(r, 100)); }
  });
  const base = `http://127.0.0.1:${port}`;
  const health = async () => (await fetch(`${base}/health`)).json();
  /** Resolves to true once it answers, false once it has stopped. */
  const up = async () => {
    for (let i = 0; i < 300; i++) {
      if (server.exitCode !== null) return false;
      try { await health(); return true; } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    return assert.fail("no answer");
  };
  const login = async () => (await fetch(`${base}/ui/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) })).status;
  return { server, port, base, managed, health, login, up, said: () => said };
}
async function pendingServer(t: Ctx) {
  const s = await serverOn(t, { pending: "this one", journal: starting() });
  assert.ok(await s.up(), `it starts: ${s.said()}`);
  return s;
}


test("until it is let go, the server answers /health and nothing else", { timeout: 120_000 }, async (t) => {
  const s = await pendingServer(t);
  assert.equal((await s.health()).waiting, true);
  assert.equal(await s.login(), 503);
  for (const p of ["/", "/ui", "/api/health", "/ui/send"]) assert.equal((await fetch(s.base + p)).status, 503, p);
  const answer = await new Promise<string>((done) => {
    let got = "";
    const c = connect(s.port, "127.0.0.1", () => c.write("GET /ui/ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n"));
    c.on("data", (d) => { got += d; }).on("close", () => done(got)).on("error", () => done(got));
  });
  assert.doesNotMatch(answer, /101/, "no live connection either");
  s.server.send("ahi:go");
  for (let i = 0; i < 50 && (await s.health()).waiting; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await s.health()).waiting, undefined);
  assert.equal(await s.login(), 200);
});

test("Setup gone before it let the server go: the server stops and frees the home", { timeout: 120_000 }, async (t) => {
  const s = await pendingServer(t), exited = new Promise((done) => s.server.once("exit", done));
  s.server.disconnect();
  await Promise.race([exited, new Promise((done) => setTimeout(done, 10_000))]);
  assert.ok(s.server.exitCode !== null, "it stopped");
  assert.ok(!existsSync(join(s.managed, "logs", "gateway.pid")));
});

test("chats are read, and cut-off work resumed, only once the server is let go", () => {
  const index = readFileSync(join(APP, "src/index.ts"), "utf8");
  assert.match(index, /updateOpened\(\)\.then\(\(\) => \{\s+for \(const instance of instances\) \{\s+if \(instance\.config\.token\) startPolling\(instance\);/);
  assert.equal(index.match(/\bstartPolling\(instance/g)?.length, 1);
  assert.match(index, /updateOpened\(\)\.then\(resumeWork\)/);
});

test("the same picture sent again never writes into the file an update's backup may share", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ahi-media-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.AHI_GATEWAY_BUSINESS_DIR = dir;
  const { saveTelegramMediaFile } = await import("../src/media-store.js");
  const file = await saveTelegramMediaFile("dana", "same.jpg", Buffer.from("first"));
  assert.ok(file.startsWith(dir), file);
  linkSync(file, join(dir, "backup.jpg"));
  assert.equal(await saveTelegramMediaFile("dana", "same.jpg", Buffer.from("again")), file);
  assert.deepEqual([readFileSync(file, "utf8"), readFileSync(join(dir, "backup.jpg"), "utf8")], ["again", "first"]);
});

const next = VERSION.replace(/\d+$/, (n) => String(Number(n) + 1));
const refused: [string, Parameters<typeof serverOn>[1]][] = [
  ["started by hand while the first start is open", { journal: starting() }],
  ["started by hand in the middle of the migrations", { journal: { ...starting(), phase: "migrating" } }],
  ["started by hand with the way back unfinished", { journal: { ...starting(), phase: "rolling-back" } }],
  ["started for one update, and the home is in another", { pending: "this one", journal: starting(next) }],
  ["started for one attempt, and the home is in another at the same version", { pending: "an earlier one", journal: starting() }],
  ["started for an update that was undone meanwhile", { pending: "this one", journal: { ...starting(), phase: "rolled-back" } }],
  ["records it cannot read", { journal: '{"phase":"star' }],
  ["a home a newer AHI has used", { have: next }],
];
for (const [name, home] of refused) test(`B. it does not open this home: ${name}`, { timeout: 120_000 }, async (t) => {
  const s = await serverOn(t, home), state = join(s.managed, "state"), before = readdirSync(state).sort();
  assert.equal(await s.up(), false);
  assert.equal(s.server.exitCode, 1);
  assert.match(s.said(), /THIS HOME IS NOT READY.*Open the AHI app/);
  assert.deepEqual(readdirSync(state).sort(), before, "nothing was opened");
  assert.deepEqual(readdirSync(s.managed).sort(), ["documents", "logs", "skills", "state"]);
  assert.ok(!existsSync(join(s.managed, "logs", "gateway.pid")), "the home is free again");
});
for (const [name, home] of [
  ["a held update: this is the version before it", { journal: { ...starting(next), phase: "rolled-back" }, have: VERSION }],
  ["an update that is on record, whatever its journal says", { journal: starting(), have: VERSION }],
] as typeof refused) test(`B. it opens this home: ${name}`, { timeout: 120_000 }, async (t) => {
  const s = await serverOn(t, home);
  assert.ok(await s.up(), s.said());
  assert.equal(await s.login(), 200);
});

test("5A. the same update begun twice: the first attempt's late server is refused, the second one's opens", { timeout: 120_000 }, async (t) => {
  const begin = async (managed: string) => (await prepare({ managed, serverDir: join(managed, "../app"), version: VERSION })).updating;
  const late = await serverOn(t, { begin: async (managed) => { const first = await begin(managed); await begin(managed); return first; } });
  assert.equal(await late.up(), false);
  assert.match(late.said(), /THIS HOME IS NOT READY/);
  assert.deepEqual(readdirSync(join(late.managed, "state")).sort(), ["update.json", "users.json"], "nothing was opened");
  const right = await serverOn(t, { begin: async (managed) => { await begin(managed); return begin(managed); } });
  assert.ok(await right.up(), right.said());
  assert.equal((await right.health()).waiting, true);
});
