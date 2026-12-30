/* ============================================================
   app-send-once.test.ts — a message from the app is stored once, however
   many times it arrives, and the app is told where it stands.

   The cases the app meets on a bad connection: the gateway got the message
   but its answer was lost, so the app sends it again; the app was closed
   mid-send and sends again when it reopens; a voice note is uploaded twice;
   the gateway stopped while a note was being transcribed.

   Routes run in-process on a sandbox (own users file, own state, a stand-in
   agent binary, a loopback stand-in for transcription). No provider is called.
   ============================================================ */
import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "ahi-send-once-test-"));
process.env.AHI_GATEWAY_STATE_DIR = join(SANDBOX, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(SANDBOX, "business");
process.env.AHI_USERS_FILE = join(SANDBOX, "users.json");
process.env.AHI_TURN_LOG_DIR = join(SANDBOX, "logs");
process.env.AHI_CLAUDE_BIN = resolve(import.meta.dirname, "helpers/fake-claude.mjs");
process.env.HOME = join(SANDBOX, "home");
process.env.VOICE_NOTE_RETRY_MS = "0,30,30"; // the gateway's own retries, without the real waits
process.env.VOICE_NOTE_RECOVER_AFTER_MS = "50";
mkdirSync(join(SANDBOX, "state", "sessions"), { recursive: true });
mkdirSync(join(SANDBOX, "home"), { recursive: true });
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([{ token: "test-owner-token-not-a-real-credential-0001", name: "Omer", telegramChatId: null, agents: ["michael"], admin: true }, { token: "test-second-token-not-a-real-credential-0002", name: "Second", telegramChatId: null, agents: ["michael"] }, { token: "test-third-token-not-a-real-credential-0003", name: "Third", telegramChatId: null, agents: ["michael"] }, { token: "test-fourth-token-not-a-real-credential-0004", name: "Fourth", telegramChatId: null, agents: ["michael"] }]));

// Transcription stand-in: counts calls, can be told to fail, to take its time, or to wait for a release.
let sttCalls = 0;
let sttFail = false;
let sttDelayMs = 0;
let sttEmpty = false;
let sttNow = 0;
let sttPeak = 0;
const stt: Server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    // Only transcription counts: a spoken reply asks this same stand-in for speech, and is refused.
    if (!req.url?.includes("/audio/transcriptions")) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stand-in: not available" } }));
      return;
    }
    const n = ++sttCalls;
    if (sttFail) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stand-in failure" } }));
      return;
    }
    sttPeak = Math.max(sttPeak, ++sttNow);
    setTimeout(() => {
      sttNow--;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ text: sttEmpty ? "  " : `words ${n}` }));
    }, sttDelayMs);
  });
});
stt.listen(0, "127.0.0.1");
await once(stt, "listening");
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(stt.address() as AddressInfo).port}/v1`;
process.env.OPENAI_API_KEY = "test-stand-in-not-a-key";

const { createDashboard } = await import("../src/dashboard.js");
(await import("./helpers/check.js")).withCheck();
const { findMessageByClientId, getArchivedMessagesForUser, getFullThreadForUser, getMessagesForUser, removeMessage, restoreMessage, storeMessage, upsertMessageById, LIVE_THREAD_CAP } = await import("../src/message-store.js");
const { multiUserPaths } = await import("../src/multi-user-paths.js");
const { liveTurnsFor, runDashboardTurn, stopDashboardTurn } = await import("../src/dashboard-turns.js");
const { planCuts, toStoredVoice, transcribeVoiceNote } = await import("../src/voice-note-audio.js");
const { SessionMap } = await import("../src/session-map.js");

// Threads as files, for the last checks on the store. This user's cannot be read from the very start.
const threadAt = (userId: string, bot = "zali") => join(multiUserPaths(userId).messageThreadsDir, bot, `${userId}.json`);
const line = (userId: string, text: string) => ({ type: "message" as const, bot: "zali", direction: "in" as const, contentType: "text" as const, text, timestamp: new Date().toISOString(), chatId: 0, userId, senderName: "Disk", source: "app" as const, meta: { messageId: `id-${text}`, clientMessageId: `c-${text}` } });
const texts = (userId: string) => getMessagesForUser("zali", userId, 10).map((m) => m.text);
/** A thread this process has not read yet, as after a restart. */
function onDisk(userId: string, content: string, bot = "zali"): string {
  mkdirSync(join(threadAt(userId, bot), ".."), { recursive: true });
  writeFileSync(threadAt(userId, bot), content);
  return threadAt(userId, bot);
}
/** Reading `file` fails until the returned function is called. */
function unreadable(file: string): () => void {
  renameSync(file, `${file}.away`);
  mkdirSync(file);
  return () => {
    rmSync(file, { recursive: true });
    renameSync(`${file}.away`, file);
  };
}
const secondFile = onDisk("second", JSON.stringify([{ ...line("second", "before"), bot: "michael" }]), "michael"), secondBack = unreadable(secondFile);
const fourthFile = onDisk("fourth", '[{"text":"torn', "michael");
const thirdBack = unreadable(onDisk("third", "[]", "michael"));

const instance = { config: { name: "michael", model: "claude-test-model" }, sessionMap: new SessionMap(join(SANDBOX, "state", "sessions")), bot: { api: {} }, lastChatId: 0, lastMessageTime: "" };
const dash = createDashboard([instance as never], { userIdentityMap: {} } as never);
const AUTH = { "X-AHI-Token": "test-owner-token-not-a-real-credential-0001" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stored = (pred: (m: any) => boolean) => getMessagesForUser("michael", "omer", 500).filter(pred);
/** Wait until no turn is held for the user (the stand-in agent has answered). */
async function settled(): Promise<void> {
  for (let i = 0; i < 200 && liveTurnsFor("omer").length; i++) await sleep(50);
}

/** Poll until `pred` holds (a spoken reply lands a few seconds after its turn ends: speech is tried first). */
async function until(pred: () => boolean, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (pred()) return true;
    await sleep(50);
  }
  return pred();
}
/** The replies that name one of these messages as the one they answer, in thread (time) order. */
const repliesTo = (...ids: string[]) => stored((m) => m.direction === "out" && ids.includes(m.meta?.replyTo?.clientMessageId)).sort((a, b) => a.timestamp.localeCompare(b.timestamp)).map((m) => m.meta.replyTo.clientMessageId);

const FFMPEG = "/usr/bin/ffmpeg";
/** A test tone in a browser's recording format. `pauses`: 1.5 s of silence at the start of every 30 s, like breaths between sentences. */
function recording(seconds: number, codec: "opus" | "aac", pauses = false): Buffer {
  const file = join(SANDBOX, `tone-${seconds}-${codec}-${pauses}.${codec === "opus" ? "webm" : "m4a"}`);
  const breaths = pauses ? ["-af", "volume='if(lt(mod(t,30),1.5),0,1)':eval=frame"] : [];
  execFileSync(FFMPEG, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, ...breaths, "-c:a", codec === "opus" ? "libopus" : "aac", "-b:a", "32k", file]);
  return readFileSync(file);
}

after(() => stt.close());

describe("a typed message is stored once per id", () => {
  it("the same send again stores nothing new and starts no second turn", async () => {
    const send = () => dash.request("/app/send", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text: "once only", clientMessageId: "local-1" }) });
    const first = await (await send()).json();
    assert.equal(first.ok, true);
    assert.ok(first.messageId, "the answer names the stored message");
    await settled();
    const repliesBefore = stored((m) => m.direction === "out").length;

    const again = await (await send()).json();
    assert.deepEqual({ ok: again.ok, duplicate: again.duplicate, messageId: again.messageId }, { ok: true, duplicate: true, messageId: first.messageId });
    await settled();
    assert.equal(stored((m) => m.direction === "in" && m.text === "once only").length, 1);
    assert.equal(stored((m) => m.direction === "out").length, repliesBefore, "no second answer");
  });

  it("a send without an id is never treated as a repeat", async () => {
    const send = () => dash.request("/app/send", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text: "no id" }) });
    await send();
    await send();
    await settled();
    assert.equal(stored((m) => m.direction === "in" && m.text === "no id").length, 2);
  });

  it("finds a stored message by the id its sender gave it, per user and agent", () => {
    storeMessage({ type: "message", bot: "michael", direction: "in", contentType: "text", text: "hello", timestamp: new Date().toISOString(), chatId: 0, userId: "omer", senderName: "Omer", source: "app", meta: { clientMessageId: "local-find" } });
    assert.equal(findMessageByClientId("michael", "omer", "local-find")?.text, "hello");
    assert.equal(findMessageByClientId("michael", "dana", "local-find"), null);
    assert.equal(findMessageByClientId("zali", "omer", "local-find"), null);
    assert.equal(findMessageByClientId("michael", "omer", "local-other"), null);
  });
});

describe("a voice note is stored once per id", () => {
  const upload = (id: string, audio: Buffer) => {
    const form = new FormData();
    form.append("audio", new Blob([audio], { type: "audio/webm" }), "voice-note.webm");
    form.append("bot", "michael");
    form.append("durationSec", "2");
    form.append("clientMessageId", id);
    return dash.request("/ui/voice-send", { method: "POST", headers: AUTH, body: form });
  };
  let audio: Buffer;
  before(() => {
    audio = recording(2, "opus");
  });

  it("the same upload again is the same note: one message, one transcription, one turn", async () => {
    const calls = sttCalls;
    const first = await (await upload("voice-1", audio)).json();
    assert.equal(first.ok, true);
    await settled();
    const again = await (await upload("voice-1", audio)).json();
    assert.equal(again.duplicate, true);
    assert.equal(again.transcript, first.transcript);
    assert.deepEqual(stored((m) => m.meta?.clientMessageId === "voice-1").map((m) => `${m.direction}:${m.contentType}:${m.text}`), [`in:voice:${first.transcript}`]);
    assert.equal(sttCalls, calls + 1, "transcribed once");
  });

  it("two uploads of one note at the same moment share one take-in", async () => {
    const calls = sttCalls;
    const [a, b] = await Promise.all([upload("voice-2", audio), upload("voice-2", audio)]);
    assert.equal((await a.json()).ok, true);
    assert.equal((await b.json()).ok, true);
    await settled();
    assert.equal(stored((m) => m.meta?.clientMessageId === "voice-2").length, 1);
    assert.equal(sttCalls, calls + 1);
  });

  it("the note is saved and shown before its words; the gateway retries a failed transcription itself, then says so honestly; a later try picks the note up", async () => {
    sttFail = true;
    const calls = sttCalls;
    const failed = await upload("voice-3", audio);
    assert.equal(failed.status, 400, "the app keeps its copy and offers Retry");
    assert.ok(sttCalls - calls >= 3, "three tries of its own before giving up");
    const kept = findMessageByClientId("michael", "omer", "voice-3");
    assert.ok(kept?.media, "the audio is saved and in the thread");
    assert.deepEqual([kept?.meta?.transcribing, kept?.meta?.transcriptFailed], [false, true], "marked as not transcribed, not left 'transcribing' for ever");
    assert.match(stored((m) => m.direction === "out").at(-1)!.text, /couldn't transcribe that voice note/i, "and the thread says so, for an app that has no copy left");

    sttFail = false;
    const retried = await (await upload("voice-3", audio)).json();
    assert.equal(retried.ok, true);
    assert.match(retried.transcript, /^words /);
    await settled();
    const done = stored((m) => m.meta?.clientMessageId === "voice-3");
    assert.equal(done.length, 1, "still one note");
    assert.deepEqual([done[0].meta.transcribing, done[0].meta.transcriptFailed], [false, false]);
    assert.equal(done[0].text, retried.transcript);
    assert.equal(done[0].media.transcript, retried.transcript);
  });

  it("a note the gateway stopped on mid-transcription is picked up at start-up, with nobody resending it", async () => {
    // What a stop leaves behind: the note saved, in the thread, still marked transcribing.
    const first = findMessageByClientId("michael", "omer", "voice-1")!;
    storeMessage({ ...first, text: "", timestamp: new Date().toISOString(), meta: { voiceDuration: 2, transcribing: true, clientMessageId: "voice-stopped" }, media: { ...first.media!, transcript: undefined } });
    const stale = { ...first, text: "", timestamp: new Date(Date.now() - 2 * 86_400_000).toISOString(), meta: { voiceDuration: 2, transcribing: true, clientMessageId: "voice-two-days-old" } };
    storeMessage(stale);
    createDashboard([instance as never], { userIdentityMap: {} } as never); // the gateway, started again
    assert.ok(await until(() => repliesTo("voice-stopped").length > 0), "answered, and the reply names the note it answers");
    await settled();

    const picked = findMessageByClientId("michael", "omer", "voice-stopped")!;
    assert.equal(picked.meta?.transcribing, false);
    assert.match(picked.text, /^words /);
    assert.deepEqual(repliesTo("voice-stopped"), ["voice-stopped"], "answered once");
    assert.deepEqual(repliesTo("voice-two-days-old"), []);
    const old = findMessageByClientId("michael", "omer", "voice-two-days-old")!;
    assert.deepEqual([old.meta?.transcribing, old.meta?.transcriptFailed], [false, true], "a note older than a day is closed honestly, not answered days late");
  });

  it("a note takes its place in line when it is stored: a line typed right after it is answered after it", async () => {
    sttDelayMs = 400;
    const voice = upload("voice-order", audio);
    for (let i = 0; i < 100 && !findMessageByClientId("michael", "omer", "voice-order"); i++) await sleep(10);
    await dash.request("/app/send", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text: "ignore that last one", clientMessageId: "local-after-voice" }) });
    assert.deepEqual(liveTurnsFor("omer").map((t) => `${t.clientMessageId}:${t.state}`), ["voice-order:running", "local-after-voice:queued"]);
    await voice;
    sttDelayMs = 0;
    await until(() => repliesTo("voice-order", "local-after-voice").length === 2);
    assert.deepEqual(repliesTo("voice-order", "local-after-voice"), ["voice-order", "local-after-voice"]);
  });

  it("Stop reaches a note that is still being transcribed: no answer, and its words still arrive", async () => {
    sttDelayMs = 400;
    const errorLines = () => stored((m) => m.direction === "out" && /Error processing voice note/.test(m.text)).length;
    const errorsBefore = errorLines();
    const voice = upload("voice-stopped-by-him", audio);
    for (let i = 0; i < 100 && !findMessageByClientId("michael", "omer", "voice-stopped-by-him"); i++) await sleep(10);
    const stop = await (await dash.request("/app/stop", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael" }) })).json();
    assert.equal(stop.stopped, true);
    assert.equal((await (await voice).json()).ok, true);
    sttDelayMs = 0;
    await settled();
    await sleep(1500);
    assert.match(findMessageByClientId("michael", "omer", "voice-stopped-by-him")!.text, /^words /);
    assert.deepEqual(repliesTo("voice-stopped-by-him"), [], "no answer");
    assert.equal(errorLines(), errorsBefore, "and no error line either");
  });

  /** Turns the journal still holds open (what a restart would run again). */
  const journaled = () => (existsSync(join(SANDBOX, "state", "inflight-turns")) ? readdirSync(join(SANDBOX, "state", "inflight-turns")).filter((f) => f.endsWith(".json")).length : 0);

  it("a note he stopped stays stopped: nothing left in the journal, marked on the note, never answered by a restart or a repeat", async () => {
    await settled();
    await until(() => journaled() === 0);
    sttDelayMs = 400;
    const voice = upload("voice-stop-2", audio);
    for (let i = 0; i < 100 && !findMessageByClientId("michael", "omer", "voice-stop-2"); i++) await sleep(10);
    await dash.request("/app/stop", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael" }) });
    await voice;
    sttDelayMs = 0;
    await sleep(300);
    assert.equal(journaled(), 0, "its words came in after the stop: no journal entry for a restart to answer");
    assert.equal(findMessageByClientId("michael", "omer", "voice-stop-2")!.meta?.turnCancelled, true, "the stop is written on the note");

    // He stopped it and the gateway restarted before its words were in: still marked transcribing on disk.
    const first = findMessageByClientId("michael", "omer", "voice-1")!;
    storeMessage({ ...first, text: "", timestamp: new Date().toISOString(), meta: { voiceDuration: 2, transcribing: true, turnCancelled: true, clientMessageId: "voice-stopped-then-restart" }, media: { ...first.media!, transcript: undefined } });
    storeMessage({ ...first, text: "", timestamp: new Date().toISOString(), meta: { voiceDuration: 2, transcribing: true, turnCancelled: true, clientMessageId: "voice-stopped-then-resent" }, media: { ...first.media!, transcript: undefined } });
    createDashboard([instance as never], { userIdentityMap: {} } as never); // the gateway, started again
    assert.equal((await (await upload("voice-stopped-then-resent", audio)).json()).ok, true); // and the phone sends its copy again
    await until(() => !findMessageByClientId("michael", "omer", "voice-stopped-then-restart")!.meta?.transcribing);
    await settled();
    await sleep(2500);
    for (const id of ["voice-stopped-then-restart", "voice-stopped-then-resent"]) {
      assert.match(findMessageByClientId("michael", "omer", id)!.text, /^words /, "its words are finished");
      assert.deepEqual(repliesTo(id), [], "and it is not answered");
    }
    assert.equal(journaled(), 0);
  });

  it("Steer does nothing to a note whose words are not in yet: both are answered, in order", async () => {
    sttDelayMs = 500;
    const voice = upload("voice-steer", audio);
    for (let i = 0; i < 100 && !findMessageByClientId("michael", "omer", "voice-steer"); i++) await sleep(10);
    await dash.request("/app/send", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text: "and this after it", clientMessageId: "local-steer" }) });
    const steer = await (await dash.request("/app/steer", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael" }) })).json();
    assert.equal(steer.steered, false, "not steered, and nothing cut");
    await voice;
    sttDelayMs = 0;
    await until(() => repliesTo("voice-steer", "local-steer").length === 2);
    assert.deepEqual(repliesTo("voice-steer", "local-steer"), ["voice-steer", "local-steer"]);
  });

  it("a note with nothing heard in it is not a failure, and not silence: the thread says so", async () => {
    sttEmpty = true;
    const res = await upload("voice-empty", audio);
    sttEmpty = false;
    assert.equal(res.status, 200, "the phone lets go of it (a silent note must not sit there asking for a retry)");
    const note = findMessageByClientId("michael", "omer", "voice-empty")!;
    assert.deepEqual([note.meta?.transcribing, note.meta?.transcriptFailed], [false, false]);
    const said = stored((m) => m.direction === "out" && m.meta?.replyTo?.clientMessageId === "voice-empty").map((m) => m.text);
    assert.deepEqual(said, ["I didn't hear anything in that voice note."]);
  });

  it("a send made in the name of someone who is no longer the one signed in is refused before anything is stored", async () => {
    const typed = (as?: string) => dash.request("/app/send", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text: "whose is this", clientMessageId: `local-as-${as}`, ...(as ? { as } : {}) }) });
    const spoken = (as: string) => {
      const form = new FormData();
      form.append("audio", new Blob([audio], { type: "audio/webm" }), "voice-note.webm");
      form.append("bot", "michael"); form.append("clientMessageId", `voice-as-${as}`); form.append("as", as);
      return dash.request("/ui/voice-send", { method: "POST", headers: AUTH, body: form });
    };
    // The tab still thinks Dana is signed in; the browser's sign-in is Omer's.
    const refused = await typed("dana");
    assert.equal(refused.status, 412);
    assert.equal((await refused.json()).code, "wrong-user");
    assert.equal((await spoken("dana")).status, 412);
    assert.equal(stored((m) => m.meta?.clientMessageId === "local-as-dana" || m.meta?.clientMessageId === "voice-as-dana").length, 0, "nothing stored under the wrong account");
    assert.equal((await typed("omer")).status, 200);
    assert.equal((await spoken("omer")).status, 200);
    assert.equal((await typed()).status, 200, "an app from before this (no name sent) works as it always did");
    await settled();
  });

  it("an id already used for a different message is refused, never answered as a repeat", async () => {
    const send = (text: string, id: string) => dash.request("/app/send", { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text, clientMessageId: id }) });
    assert.equal((await send("other words", "local-1")).status, 409, "same id, different words");
    assert.equal((await send("typed over a voice note", "voice-1")).status, 409, "a typed message with a voice note's id");
    assert.equal((await upload("local-1", audio)).status, 409, "a voice note with a typed message's id");
    await settled();
    assert.equal(stored((m) => m.text === "other words" || m.text === "typed over a voice note").length, 0);
  });

  it("an upload that declares itself too large is refused before it is read", async () => {
    const res = await dash.request("/ui/voice-send", { method: "POST", headers: { ...AUTH, "content-length": String(40 * 1024 * 1024), "content-type": "multipart/form-data; boundary=x" }, body: "--x--" });
    assert.equal(res.status, 413);
  });
});

describe("a message counts as stored only once it is on disk", () => {
  const msg = (text: string, id: string) => ({ type: "message" as const, bot: "zali", direction: "in" as const, contentType: "text" as const, text, timestamp: new Date().toISOString(), chatId: 0, userId: "disk", senderName: "Disk", source: "app" as const, meta: { clientMessageId: id } });

  it("a write the disk refuses leaves no copy in memory for a retry to find", () => {
    storeMessage(msg("first", "d-1"));
    const file = join(multiUserPaths("disk").messageThreadsDir, "zali", "disk.json");
    const saved = readFileSync(file);
    rmSync(file);
    mkdirSync(file); // the write can no longer land (as on a full disk)
    assert.throws(() => storeMessage(msg("second", "d-2")));
    assert.equal(findMessageByClientId("zali", "disk", "d-2"), null, "not stored, so not a 'duplicate' on the retry");
    assert.deepEqual(getMessagesForUser("zali", "disk", 10).map((m) => m.text), ["first"]);
    rmSync(file, { recursive: true });
    writeFileSync(file, saved);
    storeMessage(msg("second", "d-2")); // the retry, once the disk is back
    assert.deepEqual(getMessagesForUser("zali", "disk", 10).map((m) => m.text), ["first", "second"]);
  });

  it("a repeat is still recognised after its message has aged out of the live thread", () => {
    storeMessage({ ...msg("long ago", "d-old"), userId: "aged" });
    for (let i = 0; i < LIVE_THREAD_CAP + 5; i++) storeMessage({ ...msg(`filler ${i}`, `d-fill-${i}`), userId: "aged" });
    assert.equal(getMessagesForUser("zali", "aged", LIVE_THREAD_CAP).some((m) => m.text === "long ago"), false, "no longer in the live window");
    assert.equal(findMessageByClientId("zali", "aged", "d-old")?.text, "long ago");
  });
});

describe("a thread that is there but cannot be read is not an empty one", () => {
  it("the read fails for a while: nothing is shown, every write says so, and afterwards all of it is there", () => {
    const file = onDisk("reads", JSON.stringify([line("reads", "one"), line("reads", "two")])), back = unreadable(file);
    assert.deepEqual(texts("reads"), []);
    assert.throws(() => storeMessage(line("reads", "three")));
    assert.throws(() => upsertMessageById({ ...line("reads", "one"), text: "changed" }));
    assert.throws(() => removeMessage("zali", "reads", "id-one"));
    assert.throws(() => restoreMessage(line("reads", "zero")));
    back();
    storeMessage(line("reads", "three"));
    assert.deepEqual(texts("reads"), ["one", "two", "three"]);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).map((m: { text: string }) => m.text), ["one", "two", "three"]);
  });

  it("it reads but makes no sense: kept beside under a dated name, a new one starts, and the log says so without its words", () => {
    for (const [userId, torn] of [["torn", '[{"text":"private words'], ["odd", '{"text":"private words"}']]) {
      const file = onDisk(userId, torn), lines: string[] = [], was = console.error;
      assert.deepEqual(texts(userId), []);
      assert.equal(readFileSync(file, "utf8"), torn, "reading changes nothing");
      console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
      try {
        assert.equal(findMessageByClientId("zali", userId, "c-new"), null, "a send asks this first, and must get past it");
        storeMessage(line(userId, "new"));
        storeMessage(line(userId, "newer"));
      } finally {
        console.error = was;
      }
      assert.deepEqual(texts(userId), ["new", "newer"]);
      const beside = readdirSync(join(file, "..")).filter((f) => f.startsWith(`${userId}.json.`));
      assert.equal(beside.length, 1);
      assert.match(beside[0], /\.unreadable-\d{4}-\d\d-\d\dT/);
      assert.equal(readFileSync(join(file, "..", beside[0]), "utf8"), torn);
      assert.equal(lines.length, 1);
      assert.ok(!lines[0].includes("private"));
    }
  });

  it("an archive that cannot be looked at is not one that is missing", () => {
    const dir = join(onDisk("shelf", "[]"), "..");
    assert.deepEqual(getArchivedMessagesForUser("zali", "shelf"), []);
    renameSync(dir, `${dir}.away`);
    writeFileSync(dir, "a file where the folder was"); // looking into it fails, and not with "missing"
    try {
      assert.throws(() => getArchivedMessagesForUser("zali", "shelf"));
    } finally {
      rmSync(dir);
      renameSync(`${dir}.away`, dir);
    }
  });

  it("sending meanwhile fails as it does on a full disk: not taken, no turn, and the same send works afterwards", async () => {
    const auth = { "X-AHI-Token": "test-second-token-not-a-real-credential-0002" };
    const send = (id: string) => dash.request("/app/send", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text: id, clientMessageId: id }) });
    const speak = (id: string) => {
      const form = new FormData();
      form.append("audio", new Blob([recording(2, "opus")], { type: "audio/webm" }), "voice-note.webm");
      for (const [k, v] of Object.entries({ bot: "michael", durationSec: "2", clientMessageId: id })) form.append(k, v);
      return dash.request("/ui/voice-send", { method: "POST", headers: auth, body: form });
    };
    const both = async (n: string) => {
      const [typed, spoken] = [await send(`typed-${n}`), await speak(`spoken-${n}`)];
      return { typed: typed.status, spoken: spoken.status, taken: !!(await spoken.json()).taken, turns: liveTurnsFor("second").length };
    };
    const failed = await both("a");
    secondBack();
    assert.deepEqual(failed, { typed: 503, spoken: 503, taken: false, turns: 0 }, "a 5xx is what the app tries again by itself");
    assert.equal((await send("typed-a")).status, 200);
    assert.equal((await speak("spoken-a")).status, 200);
    for (let i = 0; i < 200 && liveTurnsFor("second").length; i++) await sleep(50);
    const mine = getMessagesForUser("michael", "second", 50).filter((m) => m.direction === "in").map((m) => m.meta?.clientMessageId);
    assert.deepEqual(mine, ["c-before", "typed-a", "spoken-a"]);
    // The thread is in memory now, so this is the write that fails: a full disk.
    const back = unreadable(secondFile);
    assert.deepEqual(await both("b"), { typed: 500, spoken: 400, taken: false, turns: 0 }, "as before");
    assert.equal((await send("typed-a")).status, 200, "a repeat of what is stored needs no write");
    back();
  });

  it("a recording sent while it was made is told the same, and once it is stored a store that cannot be looked at does not undo that", async () => {
    const auth = { "X-AHI-Token": "test-third-token-not-a-real-credential-0003" }, bytes = recording(2, "opus");
    const commit = async () => {
      const r = await dash.request(`/ui/voice-live/commit?${new URLSearchParams({ bot: "michael", id: "live-1", offset: "0", total: String(bytes.length), durationSec: "2" })}`, { method: "POST", headers: { ...auth, "Content-Type": "audio/webm" }, body: bytes });
      return { status: r.status, taken: (await r.json()).taken };
    };
    const refused = await commit();
    thirdBack();
    assert.deepEqual(refused, { status: 503, taken: undefined });
    assert.deepEqual(await commit(), { status: 200, taken: true });
    for (let i = 0; i < 200 && liveTurnsFor("third").length; i++) await sleep(50);
    assert.equal(getMessagesForUser("michael", "third", 50).filter((m) => m.meta?.clientMessageId === "live-1").length, 1);
    // The same note again when it is long archived. Its answer is ready; then the archive cannot be looked at.
    const old = getMessagesForUser("michael", "third", 1)[0], at = (n: number) => new Date(Date.now() + n).toISOString();
    for (let i = 0; i < LIVE_THREAD_CAP; i++) storeMessage({ ...old, text: `filler ${i}`, timestamp: at(i), meta: {} });
    const file = threadAt("third", "michael").replace(/\.json$/, ".archive.jsonl"), note = getArchivedMessagesForUser("michael", "third").find((m) => m.meta?.clientMessageId === "live-1")!;
    let archiveBack: (() => void) | null = null;
    Object.defineProperty(note.media, "transcript", { get: () => ((archiveBack ??= unreadable(file)), "words") }); // the first thing read once the note is found
    try {
      assert.deepEqual(await commit(), { status: 200, taken: true });
      assert.throws(() => findMessageByClientId("michael", "third", "live-1"));
    } finally {
      archiveBack!();
    }
  });
});

describe("a thread that makes no sense and cannot be put aside", () => {
  it("is a 'try again' for a voice note and for a typed message, and both go through once it can", async () => {
    const auth = { "X-AHI-Token": "test-fourth-token-not-a-real-credential-0004" }, dir = join(fourthFile, "..");
    const speak = () => {
      const form = new FormData();
      form.append("audio", new Blob([recording(2, "opus")], { type: "audio/webm" }), "voice-note.webm");
      for (const [k, v] of Object.entries({ bot: "michael", durationSec: "2", clientMessageId: "aside-spoken" })) form.append(k, v);
      return dash.request("/ui/voice-send", { method: "POST", headers: auth, body: form });
    };
    const send = () => dash.request("/app/send", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text: "aside", clientMessageId: "aside-typed" }) });
    chmodSync(dir, 0o555); // nothing in it can be renamed
    try {
      assert.deepEqual([(await speak()).status, (await send()).status], [503, 503]);
      assert.equal(readFileSync(fourthFile, "utf8"), '[{"text":"torn');
    } finally {
      chmodSync(dir, 0o755);
    }
    assert.deepEqual([(await speak()).status, (await send()).status], [200, 200]);
    for (let i = 0; i < 200 && liveTurnsFor("fourth").length; i++) await sleep(50);
    assert.deepEqual(getMessagesForUser("michael", "fourth", 50).filter((m) => m.direction === "in").map((m) => m.meta?.clientMessageId), ["aside-spoken", "aside-typed"]);
  });
});

describe("the archive loses nothing and repeats nothing", () => {
  const FULL = LIVE_THREAD_CAP;
  const archive = (userId: string) => threadAt(userId).replace(/\.json$/, ".archive.jsonl");
  const said = (userId: string) => getFullThreadForUser("zali", userId).map((m) => m.text);
  const archived = (userId: string) => getArchivedMessagesForUser("zali", userId).map((m) => m.text);
  /** A live thread that is full: the next message sends the oldest to the archive. */
  const full = (userId: string, n = FULL) => {
    const start = Date.now() - 1_000_000;
    onDisk(userId, JSON.stringify(Array.from({ length: n }, (_, i) => ({ ...line(userId, `m${i}`), timestamp: new Date(start + i * 1000).toISOString() }))));
    return archive(userId);
  };
  const quietly = (run: () => void): string[] => {
    const was = console.error, lines: string[] = [];
    console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      run();
    } finally {
      console.error = was;
    }
    return lines;
  };

  it("an archive that cannot be written: what would have gone there stays in the live thread, and goes there once it can", () => {
    const file = full("keep");
    mkdirSync(file);
    const lines = quietly(() => ["a", "b", "c"].forEach((t) => storeMessage(line("keep", t))));
    assert.equal(lines.filter((l) => l.includes("archive")).length, 3, "said once for each time it failed");
    assert.equal(getMessagesForUser("zali", "keep", 9999).length, FULL + 3);
    assert.equal(JSON.parse(readFileSync(threadAt("keep"), "utf8")).length, FULL + 3, "on disk too");
    rmSync(file, { recursive: true });
    storeMessage(line("keep", "d"));
    assert.deepEqual(archived("keep"), ["m0", "m1", "m2", "m3"]);
    assert.equal(getMessagesForUser("zali", "keep", 9999).length, FULL);
    assert.deepEqual([said("keep").length, new Set(said("keep")).size], [FULL + 4, FULL + 4]);
  });

  it("archived, but the live thread could not be written: the next try does not archive it again", () => {
    full("twice");
    storeMessage(line("twice", "a"));
    const back = unreadable(threadAt("twice")); // in memory by now, so only the write fails
    for (const t of ["b", "c"]) assert.throws(() => storeMessage(line("twice", t)));
    back();
    storeMessage(line("twice", "b"));
    storeMessage(line("twice", "c"));
    assert.deepEqual(archived("twice"), ["m0", "m1", "m2"]);
    assert.equal(said("twice").length, FULL + 3);
  });

  it("archived, not taken out of the live thread, then changed there: the archive ends up with the changed one, once", () => {
    const file = full("changed");
    storeMessage(line("changed", "a"));
    const back = unreadable(threadAt("changed"));
    assert.throws(() => storeMessage(line("changed", "b"))); // m1 is archived now, and still live
    back();
    upsertMessageById({ ...line("changed", "m1"), text: "m1, whole" });
    // While the archive cannot take the change, the message stays live.
    const folder = join(file, "..", `${file.split("/").pop()}.tmp-${process.pid}`);
    mkdirSync(folder); // where the archive is written anew
    const lines = quietly(() => storeMessage(line("changed", "b")));
    assert.equal(lines.filter((l) => l.includes("archive")).length, 1);
    assert.equal(getMessagesForUser("zali", "changed", 9999)[0].text, "m1, whole");
    assert.equal(said("changed").length, FULL + 2);
    rmSync(folder, { recursive: true });
    storeMessage(line("changed", "c"));
    assert.deepEqual(archived("changed"), ["m0", "m1, whole", "m2"]);
    assert.equal(getMessagesForUser("zali", "changed", 9999)[0].text, "m3");
    assert.deepEqual([said("changed").length, new Set(said("changed")).size], [FULL + 3, FULL + 3]);
  });

  it("so too when many were waiting, only some of them got there, and the last of those was torn", () => {
    const file = full("many", FULL + 200), long = "x".repeat(2000);
    const waiting = JSON.parse(readFileSync(threadAt("many"), "utf8")).slice(0, 150).map((m: object) => JSON.stringify({ ...m, long }));
    writeFileSync(file, `${waiting.join("\n")}\n{"text":"m150","meta":{"messa`);
    storeMessage(line("many", "new"));
    assert.deepEqual(archived("many"), Array.from({ length: 201 }, (_, i) => `m${i}`));
  });

  it("a torn last line costs that line only: the next message starts on its own", () => {
    const file = full("torn-end"), torn = '{"type":"message","text":"half a li';
    writeFileSync(file, `${JSON.stringify(line("torn-end", "old"))}\n${torn}`);
    storeMessage(line("torn-end", "a"));
    assert.deepEqual(archived("torn-end"), ["old", "m0"]);
    assert.equal(readFileSync(file, "utf8").split("\n")[1], torn, "left as it is");
  });

  it("putting an old message back says so when the archive cannot take it", () => {
    const file = full("put-back"), old = { ...line("put-back", "old"), timestamp: "2026-01-01T00:00:00.000Z" };
    mkdirSync(file);
    assert.throws(() => restoreMessage(old));
    rmSync(file, { recursive: true });
    restoreMessage(old);
    assert.deepEqual(archived("put-back"), ["old"]);
  });

  it("putting back an old message twice leaves what the archive got in between", () => {
    full("again");
    const old = { ...line("again", "old"), timestamp: "2026-01-01T00:00:00.000Z" };
    restoreMessage(old);
    upsertMessageById({ ...old, text: "old, whole" });
    restoreMessage(old);
    assert.deepEqual(archived("again"), ["old, whole"]);
  });

  it("an archive that cannot be read: the live thread is still shown, a repeat is never taken for new", () => {
    const file = full("shown");
    storeMessage(line("shown", "a"));
    const back = unreadable(file);
    assert.equal(said("shown").length, FULL);
    assert.throws(() => findMessageByClientId("zali", "shown", "c-m0"));
    assert.equal(findMessageByClientId("zali", "shown", "c-a")?.text, "a", "one that is in the live thread is found without it");
    back();
    assert.equal(findMessageByClientId("zali", "shown", "c-m0")?.text, "m0");
  });
});

describe("the gateway knows which turns it holds", () => {
  it("lists a turn as running, the one behind it as queued, and neither once they end", async () => {
    const states: string[] = [];
    let release!: () => void;
    const first = runDashboardTurn("lanes", "michael", () => new Promise<void>((r) => (release = r)), { messageId: "m1", clientMessageId: "c1", onState: (t) => states.push(`c1:${t.state}`) });
    const second = runDashboardTurn("lanes", "michael", async () => "ok", { messageId: "m2", clientMessageId: "c2", onState: (t) => states.push(`c2:${t.state}`) });
    assert.deepEqual(liveTurnsFor("lanes").map((t) => `${t.clientMessageId}:${t.state}`), ["c1:running", "c2:queued"]);
    assert.deepEqual(liveTurnsFor("someone-else"), []);
    release();
    await first;
    await second;
    assert.deepEqual(states, ["c1:running", "c2:queued", "c2:running"], "a turn that starts at once is never announced as queued");
    assert.deepEqual(liveTurnsFor("lanes"), []);
  });

  it("forgets a queued turn that Stop cancelled", async () => {
    const active = runDashboardTurn("lanes", "zali", (s) => new Promise<void>((_, reject) => s.addEventListener("abort", () => reject(new Error("AbortError: stopped")))), { messageId: "a", clientMessageId: null });
    const queued = runDashboardTurn("lanes", "zali", async () => "never", { messageId: "b", clientMessageId: null });
    stopDashboardTurn("lanes", "zali");
    await assert.rejects(active);
    await assert.rejects(queued);
    assert.deepEqual(liveTurnsFor("lanes"), []);
  });
});

describe("voice note audio", () => {
  it("cuts a long note about every 30 seconds, only at a pause, the longest one nearby", () => {
    assert.deepEqual(planCuts(40, []), [], "too short to cut");
    assert.deepEqual(planCuts(95, []), [], "no pauses: no cuts, so no word is ever split");
    assert.deepEqual(planCuts(95, [{ at: 27, len: 0.3 }, { at: 33, len: 0.9 }, { at: 71, len: 2 }]), [33], "the longer pause wins; with no pause near 60 that piece simply runs on");
  });

  it("repackages an Opus recording as it is, and encodes anything else", async () => {
    const opus = recording(3, "opus");
    const a = await toStoredVoice(opus, "audio/webm;codecs=opus");
    assert.equal(a.audioBuffer.subarray(0, 4).toString("latin1"), "OggS");
    assert.ok(Math.abs((a.durationSec ?? 0) - 3) < 0.3);
    assert.ok(a.audioBuffer.includes("OpusHead"));
    const b = await toStoredVoice(recording(3, "aac"), "audio/mp4");
    assert.equal(b.audioBuffer.subarray(0, 4).toString("latin1"), "OggS");
    assert.ok(b.audioBuffer.includes("OpusHead"), "an iPhone's AAC ends up Opus too");
    await assert.rejects(toStoredVoice(Buffer.from("not audio at all"), "audio/webm"), /Couldn't process that recording/);
  });

  it("transcribes a long note in pieces, in order, and a short one in one pass", async () => {
    const long = (await toStoredVoice(recording(70, "opus", true), "audio/webm")).audioBuffer;
    const sizes: number[] = [];
    const text = await transcribeVoiceNote(long, 70, async (audio) => {
      sizes.push(audio.length);
      // The pieces are cut side by side, so either can be asked for first. The first (30 s) is the smaller: it answers last.
      for (let i = 0; i < 200 && sizes.length < 2; i++) await sleep(10);
      await sleep(audio.length === Math.min(...sizes) ? 60 : 5);
      return { text: ` part-${audio.length} ` };
    });
    assert.equal(sizes.length, 2, "70 seconds with a breath every 30 = one cut, two pieces (no sliver at the end)");
    assert.deepEqual(text.split(" "), sizes.sort((x, y) => x - y).map((s) => `part-${s}`), "joined in the note's order, not the order the answers came back");

    let passes = 0;
    assert.equal(await transcribeVoiceNote(long, 20, async () => ({ text: `one ${++passes}` })), "one 1");
  });

  it("a note with no pause in it is transcribed whole", async () => {
    const steady = (await toStoredVoice(recording(70, "opus"), "audio/webm")).audioBuffer;
    let calls = 0;
    await transcribeVoiceNote(steady, 70, async () => ({ text: `pass ${++calls}` }));
    assert.equal(calls, 1);
  });

  it("at most eight transcription calls run at once, across notes", async () => {
    const long = (await toStoredVoice(recording(160, "opus", true), "audio/webm")).audioBuffer;
    let now = 0, peak = 0, calls = 0;
    const slow = async () => {
      calls++;
      peak = Math.max(peak, ++now);
      await sleep(40);
      now--;
      return { text: "x" };
    };
    await Promise.all([transcribeVoiceNote(long, 160, slow), transcribeVoiceNote(long, 160, slow), transcribeVoiceNote(long, 160, slow)]);
    assert.ok(calls >= 15, `three notes of about six pieces each (${calls} calls)`);
    assert.ok(peak <= 8, `never more than eight at once (peak ${peak})`);
  });

  it("falls back to one pass when a piece cannot be transcribed", async () => {
    const long = (await toStoredVoice(recording(70, "opus", true), "audio/webm")).audioBuffer;
    let calls = 0;
    const text = await transcribeVoiceNote(long, 70, async (audio) => {
      calls++;
      if (audio.length < long.length * 0.9) throw new Error("piece refused");
      return { text: "whole note" };
    });
    assert.equal(text, "whole note");
    assert.ok(calls >= 3, "each piece was tried twice before giving up on pieces");
  });
});
