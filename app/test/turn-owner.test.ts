/** A turn this process began is never taken for one that a restart cut, whatever start time it carries: a voice note picked up again keeps its own. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BOX = mkdtempSync(join(tmpdir(), "turn-owner-")), STATE = join(BOX, "state"), RUNS = join(BOX, "runs.txt"), GO = join(BOX, "go"), TOKEN = "test-owner-token-not-a-real-credential-0001";
Object.assign(process.env, {
  AHI_GATEWAY_STATE_DIR: STATE, AHI_GATEWAY_BUSINESS_DIR: join(BOX, "business"), AHI_USERS_FILE: join(BOX, "users.json"), AHI_TURN_LOG_DIR: join(BOX, "logs"), HOME: join(BOX, "home"),
  AHI_CLAUDE_BIN: join(BOX, "agent.mjs"), VOICE_NOTE_RECOVER_AFTER_MS: "20", VOICE_NOTE_RETRY_MS: "0", TURN_RESUME_USERS: "omer",
});
for (const d of ["state/sessions", "state/inflight-turns", "home"]) mkdirSync(join(BOX, d), { recursive: true });
writeFileSync(process.env.AHI_USERS_FILE!, JSON.stringify([{ token: TOKEN, name: "Omer", telegramChatId: null, agents: ["michael"], admin: true }]));
// The agent: writes down what it was asked, and answers once it may.
writeFileSync(process.env.AHI_CLAUDE_BIN!, `#!/usr/bin/env node
import { appendFileSync, existsSync } from "node:fs";
let asked = "";
process.stdin.on("data", (d) => (asked += d)).on("end", () => {
  appendFileSync(${JSON.stringify(RUNS)}, JSON.stringify(asked + process.argv.join(" ")) + "\\n");
  const wait = setInterval(() => {
    if (!existsSync(${JSON.stringify(GO)})) return;
    clearInterval(wait);
    process.stdout.write(JSON.stringify({ type: "result", subtype: "success", result: "ok", session_id: "s", total_cost_usd: 0, duration_ms: 5, usage: {} }) + "\\n");
  }, 10);
});
`);
chmodSync(process.env.AHI_CLAUDE_BIN!, 0o755);
let words = "";
const stt = createServer((req, res) => {
  req.resume().on("end", () => {
    const ok = req.url?.includes("/audio/transcriptions");
    res.writeHead(ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify(ok ? { text: words } : { error: { message: "stand-in" } }));
  });
}).listen(0, "127.0.0.1");
await once(stt, "listening");
Object.assign(process.env, { OPENAI_BASE_URL: `http://127.0.0.1:${(stt.address() as AddressInfo).port}/v1`, OPENAI_API_KEY: "test-stand-in-not-a-key" });
after(() => stt.close());

const { createDashboard, ingestVoiceNote } = await import("../src/dashboard.js");
(await import("./helpers/check.js")).withCheck();
const { findMessageByClientId, storeMessage } = await import("../src/message-store.js");
const { liveTurnsFor } = await import("../src/dashboard-turns.js");
const { SessionMap } = await import("../src/session-map.js");
const { TurnJournal, turnJournal } = await import("../src/turn-journal.js");
const { installTurnResume } = await import("../src/turn-resume-install.js");

const instance = { config: { name: "michael", model: "claude-test-model" }, sessionMap: new SessionMap(join(STATE, "sessions")), bot: { api: {} }, lastChatId: 0, lastMessageTime: "" } as never, config = { userIdentityMap: {} } as never;
const until = async (ok: () => boolean, ms = 15_000) => { for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await new Promise((r) => setTimeout(r, 20)); return ok(); };
/** How often the agent was asked with these words in it. */
const runs = (said: string) => (existsSync(RUNS) ? readFileSync(RUNS, "utf-8").split("\n").filter((l) => l.includes(said)).length : 0);
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

/** The gateway is started, with a voice note the last one had saved and got no words for. */
async function start(id: string) {
  rmSync(GO, { force: true });
  words = `the words of ${id}`;
  const { media } = await ingestVoiceNote({ userId: "omer", botName: "michael", audioBuffer: Buffer.from("OggS"), durationSec: 2, filename: `${id}.ogg` });
  storeMessage({ type: "message", bot: "michael", direction: "in", contentType: "voice", text: "", timestamp: minutesAgo(2), chatId: 0, userId: "omer", senderName: "Omer", source: "app", meta: { voiceDuration: 2, transcribing: true, clientMessageId: id }, media });
  const resumer = installTurnResume([instance], config)!;
  (resumer as any).deps.restriction = () => ({ restricted: false, reason: null, until: null }); // on whatever day this runs
  const pickUp = () => createDashboard([instance], config); // it looks for such notes by itself
  return { resumer, pickUp, words };
}
/** The turn of the picked up note runs, and carries the note's own time. */
async function running(id: string, said: string) {
  assert.ok(await until(() => runs(said) === 1), "it was picked up");
  assert.deepEqual(turnJournal().list().filter((t) => t.said === said).map((t) => t.startedAt), [findMessageByClientId("michael", "omer", id)!.timestamp]);
}
async function answered(tries: Array<Promise<unknown>>) {
  writeFileSync(GO, "");
  await Promise.all(tries);
  assert.ok(await until(() => !liveTurnsFor("omer").length && !turnJournal().list().length), "all of it is over");
}

test("an ordinary restart: a voice note is picked up before the cut turns are looked for, and is answered once", async () => {
  const { resumer, pickUp, words: said } = await start("note-1");
  pickUp();
  await running("note-1", said);
  const boot = resumer.boot();
  await answered([boot]);
  assert.equal(runs(said), 1);
  resumer.stop();
});

test("a turn of the last process is locked, and a voice note is picked up between two tries: each is answered once", async () => {
  const last = new TurnJournal(turnJournal().root), before = readdirSync(last.root);
  last.begin({ bot: "michael", userId: "omer", chatId: 0, surface: "app", inputWasVoice: false, messageId: "cut", prompt: "the cut one", said: "the cut one", startedAt: minutesAgo(3) });
  const file = join(last.root, readdirSync(last.root).find((f) => !before.includes(f))!);
  renameSync(file, `${file}.aside`), mkdirSync(file);
  const { resumer, pickUp, words: said } = await start("note-2");
  await resumer.boot();
  pickUp();
  await running("note-2", said);
  const next = resumer.drain(); // the try half a minute later: it looks at once, and the other is still locked
  rmSync(file, { recursive: true }), renameSync(`${file}.aside`, file);
  await answered([next.then(() => resumer.drain())]);
  assert.deepEqual([runs(said), runs("the cut one")], [1, 1]);
  resumer.stop();
});

test("left behind by this process, it is the next one's to take up, once, also with a start time ahead of its clock", async () => {
  const mine = new TurnJournal(join(BOX, "turns")), turn = (messageId: string, startedAt: string) => mine.begin({ bot: "michael", userId: "omer", chatId: 0, surface: "app", inputWasVoice: false, messageId, prompt: messageId, said: messageId, startedAt });
  turn("old", minutesAgo(5)), turn("ahead", minutesAgo(-5));
  const { TurnResumer } = await import("../src/turn-resume.js"), ran: string[] = [];
  const resumer = (journal: InstanceType<typeof TurnJournal>) => new TurnResumer({ journal, restriction: () => ({ restricted: false, reason: null, until: null }), timeZone: () => null, userName: () => "Omer", run: async (m) => (ran.push(m.said), "delivered"), notice: async () => {}, log() {}, error() {} });
  await resumer(mine).boot();
  assert.deepEqual(ran, []);
  const next = resumer(new TurnJournal(mine.root));
  await next.boot();
  await next.drain();
  assert.deepEqual(ran, ["old", "ahead"]);
});
