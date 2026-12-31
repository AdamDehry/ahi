/* ============================================================
   aloud.test.ts — a voice note sent by holding a key on a computer.

   What must hold: the computer's key opens the talk calls and nothing
   else, and nothing at all once it is signed out; its note goes the one
   way every voice note goes; no alert when the computer says the answer
   was really heard; the normal alert when it does not say so in time,
   says it could not play it, or never had anything to play.

   Routes run in-process on a sandbox (own users file, own state, stand-ins
   for the agent, the transcriber, the voice and the push service).
   ============================================================ */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import webpush from "web-push";
import { FakeVoice } from "./helpers/fake-live-voice.js";

const SANDBOX = mkdtempSync(join(tmpdir(), "ahi-aloud-test-"));
Object.assign(process.env, {
  AHI_GATEWAY_STATE_DIR: join(SANDBOX, "state"),
  AHI_GATEWAY_BUSINESS_DIR: join(SANDBOX, "business"),
  AHI_USERS_FILE: join(SANDBOX, "users.json"),
  AHI_TURN_LOG_DIR: join(SANDBOX, "logs"),
  AHI_CLAUDE_BIN: join(SANDBOX, "agent.mjs"),
  HOME: join(SANDBOX, "home"),
  VOICE_NOTE_RETRY_MS: "0",
  APP_SHABBAT: "off",
});
for (const k of ["CARTESIA_API_KEY", "ELEVENLABS_API_KEY", "GEMINI_API_KEY", "GOOGLE_TTS_API_KEY"]) delete process.env[k]; // of the computer the test runs on
mkdirSync(join(SANDBOX, "state", "sessions"), { recursive: true });
mkdirSync(join(SANDBOX, "home"), { recursive: true });
/** What the stand-in agent answers. */
const SAYS = join(SANDBOX, "says.txt");
writeFileSync(SAYS, "ok");
/** What it writes before that, piece by piece, if anything. */
const WRITES = join(SANDBOX, "writes.json");
writeFileSync(process.env.AHI_CLAUDE_BIN!, `#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
const line = (x) => console.log(JSON.stringify(x)), writes = ${JSON.stringify(WRITES)};
process.stdin.resume().on("end", async () => {
  // As the real one: pieces as they are written, then each message whole.
  for (const m of existsSync(writes) ? JSON.parse(readFileSync(writes, "utf8")) : []) {
    for (const text of m.text.match(/[^]{1,12}/g)) line({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } });
    if (m.tool) await new Promise((r) => setTimeout(r, 300)); // the call to it takes a moment to write
    line({ type: "assistant", uuid: m.text.slice(0, 9), message: { content: [{ type: "text", text: m.text }, ...(m.tool ? [{ type: "tool_use", id: "t", name: m.tool, input: {} }] : [])] } });
    await new Promise((r) => setTimeout(r, m.then ?? 0));
  }
  console.log(JSON.stringify({ type: "result", subtype: "success", result: readFileSync(${JSON.stringify(SAYS)}, "utf8"), session_id: "s", total_cost_usd: 0, duration_ms: 5, usage: {} }));
});
`, { mode: 0o755 });
const TOKEN = "test-owner-token-not-a-real-credential-0001";
writeFileSync(process.env.AHI_USERS_FILE!, JSON.stringify([{ token: TOKEN, name: "Omer", telegramChatId: 4242, agents: ["michael", "zali"], admin: true }]));

let heard: string | null = "what is on today";
const stt = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(heard === null ? 500 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(heard === null ? { error: { message: "stand-in failure" } } : { text: heard }));
  });
});
stt.listen(0, "127.0.0.1");
await once(stt, "listening");
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(stt.address() as AddressInfo).port}/v1`;
process.env.OPENAI_API_KEY = "test-stand-in-not-a-key";
const vapid = webpush.generateVAPIDKeys();
Object.assign(process.env, { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "https://ahi.example" });
const pushed: Array<{ title: string; body: string }> = [];
(webpush as any).sendNotification = async (_s: unknown, p: string) => {
  const alert = JSON.parse(p);
  if (alert.title !== "A new device is signed in") pushed.push(alert); // pairing a computer says so by itself
};

const audio = (seconds: number, ext: string, codec: string[]): Buffer => {
  const file = join(SANDBOX, `tone-${seconds}.${ext}`);
  execFileSync("/usr/bin/ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, ...codec, file]);
  return readFileSync(file);
};
// What the Mac helper records: AAC in a plain stream.
const NOTE = audio(2, "aac", ["-c:a", "aac", "-b:a", "48k", "-f", "adts"]), REPLY = audio(3, "ogg", ["-c:a", "libopus"]);
const { __setChunkSynthesizerForTests } = await import("../src/voice-out.js");
let voiceFails = false, noteTakes = 0;
__setChunkSynthesizerForTests(async () => {
  await sleep(noteTakes);
  if (voiceFails) throw new Error("stand-in: no voice");
  return { audioBuffer: REPLY, mimeType: "audio/ogg" };
});

const { alertAfterAll, createDashboard, resolveUser } = await import("../src/dashboard.js");
const { getArchivedMessagesForUser, getMessagesForUser, removeMessage, storeMessage } = await import("../src/message-store.js");
const { multiUserPaths } = await import("../src/multi-user-paths.js");
const { liveTurnsFor } = await import("../src/dashboard-turns.js");
const { setSentinelDeps } = await import("../src/chat-files/sentinel.js");
const { broadcast } = await import("../src/websocket.js");
const { appendLiveNote } = await import("../src/voice-live.js");
const { SessionMap } = await import("../src/session-map.js");
const { deviceRoutes } = await import("../src/app-next/devices.js");
const { router } = await import("../src/app-next/kit.js");
const { addSubscription, deliverHeld, setCalling } = await import("../src/push.js");
const { devicesOf, newCode, signOut } = await import("../src/devices.js");
const { Aloud, WAIT } = await import("../src/aloud.js");
const { __setLiveVoiceForTests } = await import("../src/aloud-voice.js");
let voice = new FakeVoice(), voices = 0;
const callVoice = () => (voices++, voice);
// Until the tests of it below, no answer is said as it is made.
__setLiveVoiceForTests(() => null);
const { installTurnResume } = await import("../src/turn-resume-install.js");
const { TurnJournal, turnJournal } = await import("../src/turn-journal.js");
const { restrictionAt } = await import("../src/review/sacred-time.js");
const { scheduleConfigFromEnv } = await import("../src/review/schedule.js");
Object.assign(WAIT, { claim: 400, margin: 300, most: 1500 });

// No turn runs without the permission check; what it lets through has tests of its own.
(await import("../src/app-next/turn.js")).setAskGate({ open: () => ({ settings: {}, childEnv: {}, hook: "", close: () => {} }), offerRerun: () => {} } as never);

const telegram: string[] = [];
const bot = (name: string) => ({ config: { name, model: "claude-test-model", ttsProvider: "openai", voice: "onyx" }, sessionMap: new SessionMap(join(SANDBOX, "state", "sessions")), bot: { api: { sendVoice: async () => void telegram.push("voice"), sendMessage: async () => void telegram.push("text") } }, lastChatId: 0, lastMessageTime: "" });
const bots = [bot("michael"), bot("zali")];
const dash = createDashboard(bots as never, { userIdentityMap: {} } as never);
deviceRoutes(dash, router(dash, resolveUser), null, () => {});
await addSubscription("omer", { endpoint: "https://push.example/phone", keys: { p256dh: "a", auth: "b" } });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 10_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (pred()) return true;
  return pred();
}
const UA = "AHI-Talk/0.3.0 (Mac OS X)";
async function pair(): Promise<{ key: string; id: string }> {
  const { code } = newCode("omer");
  const r = await dash.request("/app/session/code", { method: "POST", headers: { "x-ahi-review": "1", "user-agent": UA }, body: JSON.stringify({ code, for: "talk" }) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.headers.getSetCookie(), [], "the key is handed to the helper, not to a browser");
  const { key, device } = await r.json();
  return { key, id: device };
}
const headers = (key: string) => ({ "X-AHI-Token": key, "user-agent": UA });
async function say(key: string, id: string, more: Record<string, string> = {}): Promise<Response> {
  const form = new FormData();
  form.append("audio", new Blob([NOTE], { type: "audio/aac" }), "note.aac");
  for (const [k, v] of Object.entries({ bot: "michael", durationSec: "2", clientMessageId: id, as: "omer", ...more })) form.append(k, v);
  return dash.request("/ui/voice-send", { method: "POST", headers: headers(key), body: form });
}
const answers = async (key: string, wait = 5) => (await (await dash.request(`/ui/aloud?wait=${wait}`, { headers: headers(key) })).json()) as { answers: Array<{ id: string; note: string; sec: number }>; waiting: string[] };
async function answerTo(key: string, note: string) {
  for (let i = 0; i < 20; i++) {
    const v = await answers(key);
    const a = v.answers.find((x) => x.note === note);
    if (a) return a;
    if (!v.waiting.includes(note)) return null;
    await sleep(50);
  }
  return null;
}
const post = (key: string, path: string, body: object = {}) => dash.request(`/ui/aloud/${path}`, { method: "POST", headers: headers(key), body: JSON.stringify(body) });
const thread = () => getMessagesForUser("michael", "omer", 500);
const settled = () => until(() => !liveTurnsFor("omer").length);
/** A voice note from the app itself. */
const fromApp = (id: string, to = "michael") => {
  const form = new FormData();
  form.append("audio", new Blob([NOTE], { type: "audio/aac" }), "note.aac");
  form.append("bot", to);
  form.append("clientMessageId", id);
  return dash.request("/ui/voice-send", { method: "POST", headers: { "X-AHI-Token": TOKEN }, body: form });
};
/** 510 more messages, so what was said before is only in the archive. */
const bury = () => {
  for (let i = 0; i < 510; i++) storeMessage({ type: "message", bot: "michael", direction: "in", contentType: "text", text: `filler ${i}`, timestamp: new Date().toISOString(), chatId: 1, userId: "omer", senderName: "Omer", source: "app" });
};
/** While this runs, who should hear what cannot be written down. */
async function unsaved<T>(run: () => T | Promise<T>): Promise<T> {
  const away = `${KEPT}.away`;
  renameSync(KEPT, away);
  mkdirSync(KEPT);
  try {
    return await run();
  } finally {
    rmdirSync(KEPT);
    renameSync(away, KEPT);
  }
}
const mac = await pair(), KEPT = join(SANDBOX, "state", "app", "aloud.json");
/** Long enough for an answer nobody confirmed to have been told. */
const pastEveryDeadline = () => sleep(WAIT.claim + WAIT.margin + 400);

after(() => stt.close());
beforeEach(async () => {
  await settled();
  // What the test before left open would otherwise alert in this one.
  assert.ok(await until(() => !/"state":\s*"(ready|playing|file|due)"/.test(existsSync(KEPT) ? readFileSync(KEPT, "utf8") : "")));
  await sleep(50);
  pushed.length = telegram.length = 0;
  heard = "what is on today";
  voiceFails = false;
  setCalling({ on: () => false, settled: () => false });
});

describe("the computer's own key", () => {
  it("opens the talk calls and nothing else in the app", async () => {
    assert.equal((await dash.request("/ui/aloud?wait=0", { headers: headers(mac.key) })).status, 200);
    for (const path of ["/ui/session", "/ui/media", "/ui/messages/michael", "/app/devices", "/ui/aloudx"]) assert.equal((await dash.request(path, { headers: headers(mac.key) })).status, 401, path);
    for (const path of ["/ui/send", "/ui/voice-live?bot=michael&id=x&offset=0", "/app/devices/code", "/app/devices/out"]) assert.equal((await dash.request(path, { method: "POST", headers: { ...headers(mac.key), "x-ahi-review": "1" }, body: "{}" })).status, 401, path);
    assert.equal((await dash.request(`/ui/session?token=${mac.key}`)).status, 401);
    assert.equal((await dash.request("/ui/session", { headers: { cookie: `ahi_token=${mac.key}` } })).status, 401);
  });
  it("says who a note goes to, and what this AHI has no voice service for", async () => {
    const about = async () => (await dash.request("/ui/aloud/about", { headers: headers(mac.key) })).json();
    assert.deepEqual(await about(), { user: { id: "omer", name: "Omer" }, agent: { id: "michael", name: "Michael" }, speak: true, listen: true });
    const held = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      assert.deepEqual(await about().then(({ speak, listen }) => [speak, listen]), [false, false]);
    } finally {
      process.env.OPENAI_API_KEY = held;
    }
  });
  it("is listed by name among his devices, and is kept only as a hash", () => {
    assert.equal(devicesOf("omer").find((d) => d.id === mac.id)?.name, "Mac, hold to talk");
    assert.ok(!readFileSync(join(SANDBOX, "state", "app", "devices.json"), "utf8").includes(mac.key));
  });
  it("is not a key to a gateway from before it: that one reads `key`, and this has none", () => {
    const list = JSON.parse(readFileSync(join(SANDBOX, "state", "app", "devices.json"), "utf8")).list as Array<{ id: string; key?: string }>;
    assert.equal(list.find((d) => d.id === mac.id)!.key, undefined);
  });
  it("his own sign-in does not reach the talk calls", async () => {
    assert.equal((await dash.request("/ui/aloud?wait=0", { headers: { "X-AHI-Token": TOKEN } })).status, 403);
  });
  it("signed out: refused everywhere, and nothing of the note is stored", async () => {
    const other = await pair(), before = thread().length;
    signOut("omer", other.id);
    assert.equal((await say(other.key, "talk-revoked")).status, 401);
    assert.equal((await dash.request("/ui/aloud?wait=0", { headers: headers(other.key) })).status, 401);
    assert.equal(thread().length, before);
  });
  it("signed out while its call waits for an answer: that call is refused too", async () => {
    const other = await pair();
    await say(other.key, "talk-gone");
    const waiting = dash.request("/ui/aloud?wait=5", { headers: headers(other.key) });
    signOut("omer", other.id);
    assert.equal((await waiting).status, 401);
    assert.ok(await until(() => pushed.length === 1, 3000), "and the answer goes to the phone");
  });
  it("can sign itself out", async () => {
    const other = await pair();
    assert.equal((await post(other.key, "out")).status, 200);
    assert.equal((await say(other.key, "talk-out")).status, 401);
    assert.ok(!devicesOf("omer").some((d) => d.id === other.id));
  });
});

describe("a note from the key", () => {
  it("one note and one spoken answer, in the thread like any other; heard on the computer: no alert, no Telegram", async () => {
    const r = await say(mac.key, "talk-1");
    assert.equal(r.status, 200);
    assert.equal((await r.json()).taken, true);
    const a = await answerTo(mac.key, "talk-1");
    assert.ok(a, "the answer is offered to the computer");
    assert.equal(a.sec, 3);
    const sound = await dash.request(`/ui/aloud/audio/${a.id}`, { headers: headers(mac.key) });
    assert.equal(sound.headers.get("content-type"), "audio/ogg");
    assert.deepEqual(Buffer.from(await sound.arrayBuffer()), REPLY, "as it is kept: no other program is needed to hear it");
    assert.equal((await post(mac.key, "playing", { id: a.id })).status, 200);
    assert.equal((await post(mac.key, "played", { id: a.id, heard: true })).status, 200);
    await pastEveryDeadline();
    assert.deepEqual(pushed, []);
    assert.deepEqual(telegram, []);
    const mine = thread().filter((m) => m.meta?.clientMessageId === "talk-1"), his = thread().filter((m) => m.meta?.replyTo?.clientMessageId === "talk-1");
    assert.deepEqual([mine.length, mine[0].contentType, mine[0].media?.transcript, mine[0].source], [1, "voice", "what is on today", "app"]);
    assert.deepEqual([his.length, his[0].contentType, !!his[0].media?.transcript, his[0].meta?.aloud], [1, "voice", true, true]);
  });
  it("sent again when it is long archived, and the archive cannot be looked at once its answer is ready: still taken", async () => {
    const file = join(multiUserPaths("omer").messageThreadsDir, "michael", "omer.archive.jsonl");
    const old = { type: "message", bot: "michael", direction: "in", contentType: "voice", text: "long ago", timestamp: "2026-01-01T00:00:00.000Z", userId: "omer", source: "app", media: { type: "voice" }, meta: { messageId: "m-old", clientMessageId: "talk-old" } };
    writeFileSync(file, `${JSON.stringify(old)}\n`);
    let hidden = false;
    const hide = () => {
      if (hidden) return;
      hidden = true;
      rmSync(file);
      mkdirSync(file);
    };
    // The first thing read once the note is found.
    Object.defineProperty(getArchivedMessagesForUser("michael", "omer")[0].media, "transcript", { get: () => (hide(), "words") });
    try {
      const r = await say(mac.key, "talk-old");
      assert.deepEqual([hidden, r.status, (await r.json()).taken], [true, 200, true]);
    } finally {
      rmSync(file, { recursive: true });
    }
  });
  it("sent twice (a retry): stored once, answered once", async () => {
    await Promise.all([say(mac.key, "talk-twice"), say(mac.key, "talk-twice")]);
    const again = await (await say(mac.key, "talk-twice")).json();
    assert.equal(again.taken, true);
    const a = await answerTo(mac.key, "talk-twice");
    await post(mac.key, "playing", { id: a!.id });
    await post(mac.key, "played", { id: a!.id, heard: true });
    await settled();
    assert.equal(thread().filter((m) => m.meta?.clientMessageId === "talk-twice").length, 1);
    assert.equal(thread().filter((m) => m.meta?.replyTo?.clientMessageId === "talk-twice").length, 1);
  });
  it("without an id it is refused: it could not be retried safely, nor its answer found", async () => {
    assert.equal((await say(mac.key, "")).status, 400);
  });
  it("the computer never says anything: the phone gets the normal alert, once, and the computer may no longer play it", async () => {
    await say(mac.key, "talk-silent");
    const a = await answerTo(mac.key, "talk-silent");
    assert.deepEqual(pushed, [], "not before its time is up");
    assert.ok(await until(() => pushed.length > 0, 3000));
    assert.equal(pushed[0].title, "Michael");
    assert.match(pushed[0].body, /^🎙️/);
    assert.equal((await post(mac.key, "playing", { id: a!.id })).status, 409);
    await pastEveryDeadline();
    assert.equal(pushed.length, 1);
  });
  it("it started but never finished: the alert comes after the length of the answer", async () => {
    await say(mac.key, "talk-cut");
    const a = await answerTo(mac.key, "talk-cut");
    await post(mac.key, "playing", { id: a!.id });
    await sleep(WAIT.claim + 300);
    assert.deepEqual(pushed, [], "it is still playing");
    assert.ok(await until(() => pushed.length === 1, 5000));
  });
  it("it says it could not be heard: the alert comes at once", async () => {
    await say(mac.key, "talk-mute");
    const a = await answerTo(mac.key, "talk-mute");
    await post(mac.key, "playing", { id: a!.id });
    await post(mac.key, "played", { id: a!.id, heard: false });
    assert.ok(await until(() => pushed.length === 1, 200));
  });
  it("the answer has no sound (the voice failed): the normal alert at once, and the computer is told not to wait", async () => {
    voiceFails = true;
    await say(mac.key, "talk-text");
    assert.equal(await answerTo(mac.key, "talk-text"), null);
    assert.ok(await until(() => pushed.length === 1, 1000));
  });
  it("on a call in the app nothing plays over it: it waits with the other alerts", async () => {
    setCalling({ on: () => true, settled: () => false });
    await say(mac.key, "talk-call");
    assert.equal(await answerTo(mac.key, "talk-call"), null);
    assert.deepEqual(pushed, []);
  });
  it("said long ago (the computer was offline): stored and answered, but not out loud", async () => {
    await say(mac.key, "talk-late", { agoMs: String(45 * 60_000) });
    assert.equal(await answerTo(mac.key, "talk-late"), null);
    assert.ok(await until(() => pushed.length === 1, 2000));
  });
  it("nothing was said: the thread says so without an alert", async () => {
    heard = "";
    const r = await (await say(mac.key, "talk-nothing")).json();
    assert.equal(r.warning, "No transcript detected");
    assert.equal(await answerTo(mac.key, "talk-nothing"), null);
    await pastEveryDeadline();
    assert.deepEqual(pushed, []);
  });
  it("the words could not be had: the note is here, so the computer does not send it again; the phone is told", async () => {
    heard = null;
    const r = await say(mac.key, "talk-unheard");
    assert.equal(r.status, 400);
    assert.equal((await r.json()).taken, true);
    assert.ok(await until(() => pushed.length === 1, 1000));
  });
  it("an ordinary voice note from the app alerts as it always did", async () => {
    await fromApp("app-1");
    assert.ok(await until(() => pushed.length === 1));
    assert.ok(await until(() => telegram.length === 1, 1000));
  });
  it("another computer of his neither hears it nor can answer for it", async () => {
    const other = await pair();
    await say(mac.key, "talk-mine");
    const a = await answerTo(mac.key, "talk-mine");
    assert.deepEqual(await answers(other.key, 0), { answers: [], waiting: [] });
    assert.equal((await dash.request(`/ui/aloud/audio/${a!.id}`, { headers: headers(other.key) })).status, 404);
    assert.equal((await post(other.key, "played", { id: a!.id, heard: true })).status, 409);
    assert.ok(await until(() => pushed.length === 1, 3000));
  });
});

describe("the desktop app's own client", () => {
  it("signs in with a code, sends a note as it records them, hears the answer and signs out", async () => {
    const { Gateway, signIn } = createRequire(import.meta.url)("../onboarding/src/talk/gateway.cjs");
    const fetcher = (url: string, o: RequestInit) => dash.request(url, o), url = "https://ahi.example";
    const a = await signIn({ url, code: newCode("omer").code, ua: UA, fetcher }), g = new Gateway({ url, key: a.key, ua: UA, fetcher });
    assert.deepEqual([a.userId, a.name, (await g.about()).agent.id], ["omer", "Omer", "michael"]);
    const note = { id: "talk-client", owner: { userId: "omer", url }, saidAt: Date.now(), seconds: 2 };
    assert.deepEqual(await g.send(note, audio(2, "webm", ["-c:a", "libopus"]), "michael"), { is: "taken", heard: true });
    let answer: { id: string } | undefined;
    for (let i = 0; i < 20 && !answer; i++) answer = (await g.answers(1)).answers.find((x: { note: string }) => x.note === note.id);
    assert.ok(answer);
    assert.equal(await g.playing(answer.id, 0), true);
    assert.deepEqual((await g.audio(answer.id, 0, new AbortController().signal)).bytes, REPLY);
    await g.played(answer.id, true);
    assert.equal(await g.playing(answer.id, 0), false, "heard once");
    assert.equal(await g.signOut(), true);
    await assert.rejects(g.about());
    await pastEveryDeadline();
    assert.deepEqual(pushed, []);
  });
});

describe("signed out in the middle", () => {
  /** A request whose body arrives slowly; `before` runs once it is let in and before its last bytes. */
  async function slowly(path: string, key: string, body: Buffer, type: string, before: () => void): Promise<Response> {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const stream = new ReadableStream({
      async start(c) {
        c.enqueue(body.subarray(0, 10));
        await gate;
        c.enqueue(body.subarray(10));
        c.close();
      },
    });
    const answer = dash.request(path, { method: "POST", headers: { ...headers(key), "content-type": type }, body: stream, duplex: "half" } as RequestInit);
    await sleep(50);
    before();
    go();
    return answer;
  }
  it("while it is still sending the note: refused, and nothing is stored", async () => {
    const other = await pair(), before = thread().length;
    const form = new FormData();
    form.append("audio", new Blob([NOTE], { type: "audio/aac" }), "note.aac");
    for (const [k, v] of Object.entries({ bot: "michael", clientMessageId: "talk-slow", as: "omer" })) form.append(k, v);
    const whole = new Request("http://x/", { method: "POST", body: form });
    const r = await slowly("/ui/voice-send", other.key, Buffer.from(await whole.arrayBuffer()), whole.headers.get("content-type")!, () => signOut("omer", other.id));
    assert.equal(r.status, 401);
    assert.equal(thread().length, before);
  });
  it("while it is saying an answer was heard: that does not count, and the phone is told", async () => {
    const other = await pair();
    await say(other.key, "talk-lastword");
    const a = await answerTo(other.key, "talk-lastword");
    await post(other.key, "playing", { id: a!.id });
    const r = await slowly("/ui/aloud/played", other.key, Buffer.from(JSON.stringify({ id: a!.id, heard: true })), "application/json", () => signOut("omer", other.id));
    assert.equal(r.status, 401);
    assert.ok(await until(() => pushed.length === 1, 6000));
  });
});

describe("what the computer may claim", () => {
  it("heard without ever having started: refused, and the phone is told", async () => {
    await say(mac.key, "talk-lie");
    const a = await answerTo(mac.key, "talk-lie");
    assert.equal((await post(mac.key, "played", { id: a!.id, heard: true })).status, 409);
    assert.ok(await until(() => pushed.length === 1, 3000));
  });
  it("playing, said over and over, does not put the alert off for ever", async () => {
    await say(mac.key, "talk-forever");
    const a = await answerTo(mac.key, "talk-forever");
    let last = 200;
    for (const end = Date.now() + WAIT.most + 3000 + 1500; Date.now() < end && last === 200; await sleep(100)) last = (await post(mac.key, "playing", { id: a!.id, ahead: 3600 })).status;
    assert.equal(last, 409);
    assert.ok(await until(() => pushed.length === 1, 500));
  });
  it("too many calls open at once: the extra ones are turned away, and one that hangs up makes room", async () => {
    const other = await pair();
    await say(other.key, "talk-polls");
    const one = new Aloud(async () => {});
    one.take({ id: "waits", userId: "omer", bot: "michael", device: "d", saidAt: Date.now() });
    const gone = new AbortController();
    const open = [one.next("d", 5000, gone.signal), one.next("d", 300), one.next("d", 300)];
    assert.equal(await one.next("d", 300), null);
    gone.abort();
    await open[0];
    assert.ok(await one.next("d", 10));
    await Promise.all(open);
  });
  it("a body that never ends is cut off while it is read", async () => {
    let sent = 0;
    const stream = new ReadableStream({ pull(c) { if (sent > 5_000_000) return c.close(); sent += 65536; c.enqueue(new Uint8Array(65536)); } });
    const r = await dash.request("/ui/aloud/played", { method: "POST", headers: headers(mac.key), body: stream, duplex: "half" } as RequestInit);
    assert.equal(r.status, 413);
    assert.ok(sent < 1_000_000, `read ${sent}`);
  });
});

describe("files with the answer", () => {
  const sheet = join(SANDBOX, "sheet.txt");
  before(() => {
    writeFileSync(sheet, "a made-up sheet");
    setSentinelDeps({ user: () => ({ userId: "omer", name: "Omer", agents: ["michael"], telegramChatId: null }), bots: () => ["michael"], broadcast });
  });
  after(() => {
    setSentinelDeps(null);
    writeFileSync(SAYS, "ok");
  });
  const fileCame = () => until(() => thread().some((m) => m.meta?.agentFiles), 3000);

  it("only a file, nothing to play: the phone gets the normal alert for it", async () => {
    writeFileSync(SAYS, `[[send_file: ${sheet}]]`);
    await say(mac.key, "talk-file");
    assert.equal(await answerTo(mac.key, "talk-file"), null);
    assert.ok(await fileCame());
    assert.ok(await until(() => pushed.length === 1, 2000));
    await pastEveryDeadline();
    assert.equal(pushed.length, 1);
    assert.match(pushed[0].body, /sheet\.txt/);
  });
  it("a file beside an answer that was heard: no alert for either", async () => {
    writeFileSync(SAYS, `Here is the sheet.\n[[send_file: ${sheet}]]`);
    await say(mac.key, "talk-file-heard");
    const a = await answerTo(mac.key, "talk-file-heard");
    await post(mac.key, "playing", { id: a!.id });
    await post(mac.key, "played", { id: a!.id, heard: true });
    await pastEveryDeadline();
    assert.deepEqual(pushed, []);
  });
});

describe("whose note it is", () => {
  it("what the key hears back about a note is what became of it, never its words or its recording: not of one the app sent, stored or on its way, nor of its own", async () => {
    heard = "words for the app only";
    const [app, joined] = await Promise.all([fromApp("app-own"), say(mac.key, "app-own")]);
    assert.equal((await app.json()).transcript, "words for the app only", "the app hears them as before");
    const stored = await say(mac.key, "app-own"), own = await say(mac.key, "talk-own");
    for (const r of [joined, stored, own]) assert.deepEqual([r.status, await r.json()], [200, { ok: true, taken: true }]);
    assert.equal((await (await fromApp("app-own")).json()).transcript, "words for the app only", "and when it sends it again");
    assert.equal(thread().filter((m) => m.meta?.clientMessageId === "app-own").length, 1);
  });
  it("the same id with another agent is another note: that answer alerts as usual", async () => {
    await say(mac.key, "talk-same");
    const a = await answerTo(mac.key, "talk-same");
    await post(mac.key, "playing", { id: a!.id });
    await post(mac.key, "played", { id: a!.id, heard: true });
    await fromApp("talk-same", "zali");
    assert.ok(await until(() => pushed.length === 1));
    assert.ok(await until(() => telegram.length === 1, 1000));
  });
  it("a note from the key never wipes a recording the app is still making", async () => {
    appendLiveNote({ userId: "omer", bot: "michael", id: "talk-live", mime: "audio/webm", offset: 0, bytes: NOTE, maxBytes: 1e7, transcribe: async () => "" });
    await say(mac.key, "talk-live");
    const more = appendLiveNote({ userId: "omer", bot: "michael", id: "talk-live", mime: "audio/webm", offset: NOTE.length, bytes: NOTE, maxBytes: 1e7, transcribe: async () => "" });
    assert.deepEqual(more, { status: "ok", have: 2 * NOTE.length }, "it goes on where it was");
  });
  it("an answer that has aged out of the open conversation still alerts", async () => {
    writeFileSync(SAYS, "words that aged out");
    await say(mac.key, "talk-old");
    const a = await answerTo(mac.key, "talk-old");
    writeFileSync(SAYS, "ok");
    await post(mac.key, "playing", { id: a!.id });
    bury();
    await post(mac.key, "played", { id: a!.id, heard: false });
    assert.ok(await until(() => pushed.some((p) => p.body.includes("words that aged out")), 1000));
  });
});

/** A made-up answer to a note, as the thread would hand it over. */
const reply = (note: string, id: string, over: object = {}, meta: object = {}) =>
  ({ type: "message", bot: "michael", direction: "out", contentType: "voice", text: `words of ${id}`, media: { id: "m" }, timestamp: new Date().toISOString(), userId: "omer", ...over, meta: { messageId: id, voiceDuration: 1, replyTo: { clientMessageId: note }, ...meta } }) as never;
const kept = () => JSON.parse(readFileSync(KEPT, "utf8")) as { notes: Array<{ id: string; answers: Array<{ id: string; state: string; by: number; end: number }> }> };
const stateOf = (id: string) => kept().notes.flatMap((n) => n.answers).find((a) => a.id === id)?.state;

describe("telling the phone after all", () => {
  /** What the gateway wrote to its log while this ran. */
  async function logged(run: () => Promise<unknown>): Promise<string[]> {
    const lines: string[] = [], was = { log: console.log, warn: console.warn, error: console.error };
    for (const k of ["log", "warn", "error"] as const) console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      await run();
    } finally {
      Object.assign(console, was);
    }
    return lines.filter((l) => l.includes("[aloud]"));
  }
  it("the message is gone: there is nothing to alert, it is settled, and the log says so without its words", async () => {
    writeFileSync(SAYS, "words nobody should log");
    await say(mac.key, "talk-deleted");
    const a = await answerTo(mac.key, "talk-deleted");
    writeFileSync(SAYS, "ok");
    await post(mac.key, "playing", { id: a!.id });
    removeMessage("michael", "omer", a!.id);
    const lines = await logged(async () => {
      await post(mac.key, "played", { id: a!.id, heard: false });
      assert.ok(await until(() => stateOf(a!.id) === "told", 1000));
      await sleep(WAIT.claim + 200);
    });
    assert.deepEqual(pushed, []);
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes("words nobody"));
  });
  it("the thread cannot be read: that is not a message that is gone, so it is tried again", async () => {
    // A thread this process has not read yet, as after a restart.
    const file = join(multiUserPaths("omer").messageThreadsDir, "third", "omer.json");
    mkdirSync(file, { recursive: true }); // reading it fails
    const one = new Aloud(alertAfterAll);
    one.take({ id: "unread", userId: "omer", bot: "third", device: "d", saidAt: Date.now() });
    const said = reply("unread", "a-unread", { bot: "third" }, { aloud: true });
    one.hold(said);
    one.playing("d", "a-unread", 0);
    const lines = await logged(async () => {
      one.played("d", "a-unread", false);
      await sleep(WAIT.claim / 2);
    });
    assert.deepEqual([pushed.length, stateOf("a-unread"), lines.length], [0, "due", 1]);
    // It can be read again, and something else is said before the alert is tried again.
    rmSync(file, { recursive: true });
    const earlier = { ...(said as object), text: "said before", meta: { messageId: "earlier" } };
    writeFileSync(file, JSON.stringify([earlier, said]));
    storeMessage({ ...(said as object), direction: "in", contentType: "text", text: "said since", meta: { messageId: "since" } } as never);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).map((m: { meta: { messageId: string } }) => m.meta.messageId), ["earlier", "a-unread", "since"]);
    assert.ok(await until(() => pushed.length === 1, 3000));
    assert.match(pushed[0].body, /words of a-unread/);
    await sleep(WAIT.claim + 200);
    assert.equal(pushed.length, 1);
  });
  it("the same when it is the archive that cannot be read", async () => {
    const dir = join(multiUserPaths("omer").messageThreadsDir, "fourth");
    mkdirSync(join(dir, "omer.archive.jsonl"), { recursive: true });
    writeFileSync(join(dir, "omer.json"), "[]");
    await assert.rejects(alertAfterAll("a-shelved", "omer", "fourth"));
    rmSync(join(dir, "omer.archive.jsonl"), { recursive: true });
    writeFileSync(join(dir, "omer.archive.jsonl"), JSON.stringify(reply("shelved", "a-shelved", { bot: "fourth" })) + "\n");
    await alertAfterAll("a-shelved", "omer", "fourth");
    assert.match(pushed[0].body, /words of a-shelved/);
  });
  it("not found, and the archive has a line that does not parse: the log says that, once, and nothing is tried again", async () => {
    const dir = join(multiUserPaths("omer").messageThreadsDir, "fifth");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "omer.json"), "[]");
    writeFileSync(join(dir, "omer.archive.jsonl"), `${JSON.stringify(reply("torn", "a-torn", { bot: "fifth" })).slice(0, -20)}\n`);
    const lines = await logged(() => alertAfterAll("a-torn", "omer", "fifth"));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /archive has lines that cannot be read/);
    assert.ok(!lines[0].includes("words of"));
    assert.equal(pushed.length, 0);
  });
});

describe("who should hear it could not be written down", () => {
  it("a whole note, through the gateway: the phone is told at once, and nothing is left to be told twice", async () => {
    const claim = WAIT.claim;
    WAIT.claim = 60_000; // told now, not when the computer's time is up: a restart before that would lose it
    try {
      await unsaved(async () => {
        assert.equal((await (await say(mac.key, "talk-unsaved")).json()).taken, true);
        assert.ok(await until(() => pushed.length === 1, 3000));
        await settled();
      });
    } finally {
      WAIT.claim = claim;
    }
    assert.equal(await answerTo(mac.key, "talk-unsaved"), null);
    await pastEveryDeadline();
    assert.equal(pushed.length, 1);
  });
  it("only its answer: not held, not offered, and a file that waited for it is told as well", async () => {
    const told: string[] = [], one = new Aloud(async (id) => void told.push(id));
    one.take({ id: "n-ans", userId: "omer", bot: "michael", device: "d", saidAt: Date.now() });
    assert.equal(one.hold(reply("n-ans", "f-ans", { contentType: "file" }, { agentFiles: { by: "michael", note: "n-ans" } })), true);
    await unsaved(async () => {
      assert.equal(one.hold(reply("n-ans", "a-ans")), false);
      assert.deepEqual(one.view("d"), { answers: [], waiting: [] });
      assert.ok(await until(() => told.length === 1, 1000));
    });
    assert.deepEqual(told, ["f-ans"]);
    one.over("omer", "michael", "n-ans"); // the next thing that is written down brings the disk up to date
  });
  it("only a file: not held, and the answer after it still plays", async () => {
    const one = new Aloud(async () => {}), file = reply("n-file", "f-file", { contentType: "file" }, { agentFiles: { by: "michael", note: "n-file" } });
    one.take({ id: "n-file", userId: "omer", bot: "michael", device: "d", saidAt: Date.now() });
    assert.equal(await unsaved(() => one.hold(file)), false);
    assert.equal(one.hold(reply("n-file", "a-file")), true);
    one.over("omer", "michael", "n-file");
    assert.deepEqual(one.view("d").answers.map((a) => a.id), ["a-file"]);
    one.playing("d", "a-file", 0);
    one.played("d", "a-file", true);
  });
  it("only the note itself: its answer is written down with it, and is still there after a restart", async () => {
    const one = new Aloud(async () => {});
    await unsaved(() => one.take({ id: "n-take", userId: "omer", bot: "michael", device: "d", saidAt: Date.now() }));
    assert.equal(one.hold(reply("n-take", "a-take")), true);
    const next = new Aloud(async () => {});
    next.start();
    assert.deepEqual(next.view("d").answers.map((a) => a.id), ["a-take"]);
    next.playing("d", "a-take", 0);
    next.played("d", "a-take", true);
  });
});

describe("across a restart of the gateway", () => {
  // The turns wait for nightfall on Shabbat, and so would this.
  it("a turn picked up again, its note already in the archive: the answer is still the computer's, and stays off Telegram", { skip: restrictionAt(new Date(), scheduleConfigFromEnv().place).restricted }, async () => {
    await say(mac.key, "talk-resumed");
    const a = await answerTo(mac.key, "talk-resumed"), note = thread().find((m) => m.meta?.clientMessageId === "talk-resumed")!;
    await post(mac.key, "playing", { id: a!.id });
    await post(mac.key, "played", { id: a!.id, heard: true });
    await settled();
    bury();
    assert.ok(!thread().some((m) => m.meta?.clientMessageId === "talk-resumed"));
    // By the process before this one.
    new TurnJournal(turnJournal().root).begin({ bot: "michael", userId: "omer", chatId: 4242, surface: "app-reply", inputWasVoice: true, messageId: note.meta!.messageId!, prompt: "what is on today", said: "what is on today", startedAt: new Date(Date.now() - 5000).toISOString() });
    const resumer = installTurnResume(bots as never, { userIdentityMap: {} } as never)!;
    try {
      assert.equal((await resumer.boot()).resumed, 1);
    } finally {
      resumer.stop();
    }
    const again = thread().findLast((m) => m.direction === "out")!;
    assert.deepEqual([again.meta?.replyTo?.clientMessageId, again.meta?.aloud, telegram], ["talk-resumed", true, []]);
  });
  /** The next start, with what was on disk changed first. */
  function restarted(id: string, change: (a: { by: number; end: number }) => void) {
    const v = kept(), told: string[] = [];
    change(v.notes.flatMap((n) => n.answers).find((a) => a.id === id)!);
    writeFileSync(KEPT, JSON.stringify(v));
    const next = new Aloud(async (x) => void told.push(x));
    next.start();
    return { next, told };
  }
  it("down until after the last moment of one that was playing: too late to call it heard, and the phone is told", async () => {
    await say(mac.key, "talk-toolate");
    const a = await answerTo(mac.key, "talk-toolate");
    await post(mac.key, "playing", { id: a!.id });
    const { next, told } = restarted(a!.id, (x) => (x.by = x.end = Date.now() - 1));
    assert.equal(next.played(mac.id, a!.id, true), false);
    assert.equal(next.playing(mac.id, a!.id, 0), false);
    assert.ok(await until(() => told.length === 1, 200));
  });
  it("started again and again: the time to come back never goes past the last moment", async () => {
    await say(mac.key, "talk-again");
    const a = await answerTo(mac.key, "talk-again"), end = Date.now() + 200;
    const { told, next } = restarted(a!.id, (x) => (x.end = end));
    assert.deepEqual(next.view(mac.id).answers.map((x) => x.id), [a!.id], "still offered");
    next.start();
    assert.ok(await until(() => told.includes(a!.id), end + 100 - Date.now()));
  });
  it("a file that came before the spoken answer: heard is heard, also when the turn never closed", async () => {
    const fresh = WAIT.fresh;
    WAIT.fresh = 700;
    try {
      const one = new Aloud(async () => {});
      one.take({ id: "both", userId: "omer", bot: "michael", device: "d", saidAt: Date.now() });
      assert.ok(one.hold(reply("both", "f-both", { contentType: "file" }, { agentFiles: { by: "michael", note: "both" } })));
      assert.ok(one.hold(reply("both", "a-both")));
      const told: string[] = [], next = new Aloud(async (id) => void told.push(id));
      next.start();
      assert.ok(next.playing("d", "a-both", 0));
      assert.ok(next.played("d", "a-both", true));
      await sleep(WAIT.fresh + 300);
      assert.deepEqual(told, []);
    } finally {
      WAIT.fresh = fresh;
    }
  });
  it("an answer that was waiting is offered again, and told if nobody plays it", async () => {
    await say(mac.key, "talk-restart");
    const a = await answerTo(mac.key, "talk-restart");
    const told: string[] = [];
    const next = new Aloud(async (id) => void told.push(id));
    next.start();
    assert.deepEqual(next.view(mac.id).answers.map((x) => x.id), [a!.id]);
    assert.ok(await until(() => told.length === 1, 3000));
    assert.deepEqual(told, [a!.id]);
  });
  it("stopped between deciding to tell the phone and telling it: the next start tells it", async () => {
    await say(mac.key, "talk-crash");
    const a = await answerTo(mac.key, "talk-crash");
    // This one never gets the alert out of the door.
    const dying = new Aloud(() => new Promise(() => {}));
    dying.playing(mac.id, a!.id, 0);
    dying.played(mac.id, a!.id, false);
    await sleep(50);
    const told: string[] = [];
    const next = new Aloud(async (id) => void told.push(id));
    next.start();
    assert.ok(await until(() => told.includes(a!.id), 3000));
    await sleep(100);
    assert.deepEqual(told, [a!.id], "once");
    assert.deepEqual(new Aloud(async () => {}).view(mac.id).answers, []);
  });
  it("telling the phone broke off with an error: it is tried again (a push every device refused is no error, and counts as told)", async () => {
    await say(mac.key, "talk-pushfail");
    const a = await answerTo(mac.key, "talk-pushfail");
    let tries = 0;
    const one = new Aloud(async () => {
      if (++tries === 1) throw new Error("stand-in: no");
    });
    one.playing(mac.id, a!.id, 0);
    one.played(mac.id, a!.id, false);
    assert.ok(await until(() => tries === 2, 3000));
  });
});

describe("heard while it is still being made", () => {
  const SKY = "The sky looks blue because sunlight is scattered by the air. Short waves are scattered far more than long ones, so blue reaches your eyes from every side. At sunset the light comes a longer way. Then most of the blue is gone, and red is what is left of it.";
  const words = SKY.split(" ").length;
  type Offer = { id: string; note: string; sec: number; rate?: number };
  const live = (key: string, id: string, writes: object[] = [{ text: SKY, then: 400 }], says = SKY) => (writeFileSync(WRITES, JSON.stringify(writes)), writeFileSync(SAYS, says), say(key, id));
  async function offerTo(key: string, note: string): Promise<Offer | null> {
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(20)) {
      const v = await (await dash.request("/ui/aloud?wait=5", { headers: headers(key) })).json(), a = v.answers.find((x: Offer) => x.note === note);
      if (a || !v.waiting.includes(note)) return a ?? null;
    }
    return null;
  }
  const open = (key: string, id: string, from = 0) => dash.request(`/ui/aloud/live/${id}?from=${from}`, { headers: headers(key) });
  async function heardOf(r: Response) {
    const text = await r.text(), [sound, end] = text.split("event: end\ndata: ");
    return { bytes: [...sound.matchAll(/^data: (.*)$/gm)].reduce((n, m) => n + Buffer.from(m[1], "base64").length, 0), end: end?.trim() ?? null };
  }
  const answersIn = (note: string) => thread().filter((m) => m.direction === "out" && m.meta?.replyTo?.clientMessageId === note);
  beforeEach(() => {
    voice = new FakeVoice();
    voices = noteTakes = 0;
    __setLiveVoiceForTests(callVoice);
  });
  after(() => {
    rmSync(WRITES, { force: true });
    writeFileSync(SAYS, "ok");
    __setLiveVoiceForTests(null);
  });

  it("the sound comes before there is a note; the note is in the thread as ever, once, and nothing alerts", async () => {
    noteTakes = 500;
    await live(mac.key, "live-1");
    const a = (await offerTo(mac.key, "live-1"))!;
    assert.equal(a.rate, 1000);
    assert.deepEqual(answersIn("live-1"), [], "before the note");
    assert.equal((await post(mac.key, "playing", { id: a.id })).status, 200);
    const r = await open(mac.key, a.id);
    assert.match(r.headers.get("content-type")!, /^text\/event-stream/);
    assert.match(r.headers.get("cache-control")!, /no-transform/);
    assert.deepEqual(await heardOf(r), { bytes: words * 200, end: "whole" });
    assert.equal((await post(mac.key, "played", { id: a.id, heard: true })).status, 200);
    await settled();
    await pastEveryDeadline();
    const [note, ...more] = answersIn("live-1");
    assert.deepEqual([more, note.contentType, note.text, note.media?.transcript, note.meta?.voiceDuration, note.meta?.aloud], [[], "voice", SKY, SKY, 3, true]);
    assert.deepEqual([pushed, telegram, voices, (await answers(mac.key, 0)).answers], [[], [], 1, []]);
  });
  it("it breaks off: the note is offered, and played once", async () => {
    const half = Math.floor(words / 2);
    voice = new FakeVoice({ failAfter: half });
    await live(mac.key, "live-cut");
    const a = (await offerTo(mac.key, "live-cut"))!;
    await post(mac.key, "playing", { id: a.id });
    const { bytes, end } = await heardOf(await open(mac.key, a.id));
    assert.deepEqual([bytes, end], [half * 200, "cut"]);
    assert.equal((await post(mac.key, "broke", { id: a.id, sec: bytes / 2000 })).status, 200);
    const b = (await offerTo(mac.key, "live-cut"))!;
    assert.deepEqual([b.rate, b.sec, b.id], [undefined, 3, answersIn("live-cut")[0].meta!.messageId]);
    assert.deepEqual(await Promise.all(["", ".0", ".1", ".x"].map(async (q) => (await dash.request(`/ui/aloud/audio/${b.id}${q}`, { headers: headers(mac.key) })).status)), [200, 200, 404, 404]);
    await post(mac.key, "playing", { id: b.id });
    await post(mac.key, "played", { id: b.id, heard: true });
    await settled();
    await pastEveryDeadline();
    assert.deepEqual([pushed, (await answers(mac.key, 0)).answers], [[], []]);
  });
  it("a long line before a tool: that sound ends as an aside, and the answer after it is another", async () => {
    voice = new FakeVoice();
    const made: FakeVoice[] = [];
    __setLiveVoiceForTests(() => (made.push(new FakeVoice()), made.at(-1)!));
    try {
      await live(mac.key, "live-tool", [{ text: SKY, tool: "Read", then: 200 }], "Two meetings.");
      let a = (await offerTo(mac.key, "live-tool"))!;
      const first = a.id;
      await post(mac.key, "playing", { id: a.id });
      const r = await open(mac.key, a.id);
      if (r.status === 200) assert.equal((await heardOf(r)).end, "aside");
      a = (await offerTo(mac.key, "live-tool"))!;
      assert.notEqual(a.id, first);
      await post(mac.key, "playing", { id: a.id });
      await post(mac.key, "played", { id: a.id, heard: true });
      assert.ok(await until(() => answersIn("live-tool").length > 0));
      await settled();
      assert.equal(made.at(-1)!.pieces.join(" ").trim(), "Two meetings.");
      assert.deepEqual([answersIn("live-tool").map((m) => m.text), pushed], [["Two meetings."], []]);
    } finally {
      __setLiveVoiceForTests(callVoice);
    }
  });
  it("it could not be played, or is never taken up: the phone is told, once", async () => {
    await live(mac.key, "live-mute");
    const a = (await offerTo(mac.key, "live-mute"))!;
    await post(mac.key, "playing", { id: a.id });
    await post(mac.key, "played", { id: a.id, heard: false });
    assert.ok(await until(() => pushed.length === 1, 3000));
    voice = new FakeVoice();
    await live(mac.key, "live-nobody");
    assert.ok(await until(() => pushed.length === 2, 5000));
    await pastEveryDeadline();
    assert.equal(pushed.length, 2);
  });
  it("on a call in the app: no voice is made, and nothing is offered", async () => {
    setCalling({ on: () => true, settled: () => false });
    await live(mac.key, "live-call");
    assert.deepEqual([await offerTo(mac.key, "live-call"), voices], [null, 0]);
    await settled();
  });
  it("a call begins while it plays: it is told to stop, also once the note is there, and the phone hears of it after the call", async () => {
    await live(mac.key, "live-callnow");
    const a = (await offerTo(mac.key, "live-callnow"))!, still = () => post(mac.key, "playing", { id: a.id, still: true });
    assert.equal((await post(mac.key, "playing", { id: a.id })).status, 200);
    await settled();
    assert.ok(await until(() => answersIn("live-callnow").length > 0));
    assert.equal((await still()).status, 200);
    let calling = true;
    setCalling({ on: () => calling, settled: () => false });
    assert.equal((await still()).status, 409);
    assert.equal((await post(mac.key, "played", { id: a.id, heard: true })).status, 409);
    await pastEveryDeadline();
    assert.deepEqual(pushed, [], "not into the call");
    calling = false;
    await deliverHeld("omer");
    assert.equal(pushed.length, 1);
  });
  it("switched off: no second voice, the finished note as ever", async () => {
    process.env.ALOUD_LIVE = "off";
    try {
      await live(mac.key, "live-off");
      const b = (await offerTo(mac.key, "live-off"))!;
      assert.deepEqual([b.sec, b.rate, voices], [3, undefined, 0]);
      await post(mac.key, "playing", { id: b.id });
      await post(mac.key, "played", { id: b.id, heard: true });
    } finally {
      delete process.env.ALOUD_LIVE;
    }
  });
  it("another computer of the same person, and one signed out while it listens, get none of it", async () => {
    const other = await pair(), one = await pair();
    await live(one.key, "live-out", [{ text: SKY, then: 600 }]);
    const a = (await offerTo(one.key, "live-out"))!;
    assert.equal((await open(other.key, a.id)).status, 404);
    assert.equal((await post(other.key, "broke", { id: a.id, sec: 0 })).status, 409);
    assert.equal((await dash.request(`/ui/aloud/live/${a.id}`, { headers: { "X-AHI-Token": TOKEN } })).status, 403);
    const r = await open(one.key, a.id), reader = r.body!.getReader();
    await reader.read();
    signOut("omer", one.id);
    let more = "";
    for (let c; !(c = await reader.read()).done; ) more += Buffer.from(c.value).toString();
    assert.ok(!more.includes("event: end"), "it breaks off");
    assert.equal((await open(one.key, a.id)).status, 401);
    assert.ok(await until(() => pushed.length === 1, 5000), "and the phone is told");
  });
  it("the desktop app itself: it plays the stream; where that breaks off, the note after it, and no phone is told", async () => {
    const load = createRequire(import.meta.url), { Gateway, signIn } = load("../onboarding/src/talk/gateway.cjs"), { Talker } = load("../onboarding/src/talk/talker.cjs"), { Outbox } = load("../onboarding/src/talk/outbox.cjs");
    const fetcher = (url: string, o: RequestInit) => dash.request(url, o), url = "https://ahi.example", a = await signIn({ url, code: newCode("omer").code, ua: UA, fetcher });
    const outbox = new Outbox(mkdtempSync(join(SANDBOX, "talk-"))), played: Array<number | string[]> = [], recording = audio(2, "webm", ["-c:a", "libopus"]);
    const speaker = {
      // As the one in the window: to its end, whichever kind it is.
      play: (sound: any) => new Promise((done) => {
        if (Array.isArray(sound)) return played.push(sound.map((p) => p.mime)), done("end");
        let bytes = 0;
        sound.feed({ more: (b: Buffer) => (bytes += b.length), whole: () => (played.push(bytes), done("end")) });
      }),
      pause() {}, resume() {}, stop() {},
    };
    const t = new Talker({ outbox, speaker, owner: { userId: a.userId, url }, agent: { id: "michael" }, gateway: new Gateway({ url, key: a.key, ua: UA, fetcher }), mic: { start: (id: string) => outbox.add(id, recording), stop: async () => 2 }, pace: { poll: 2 } });
    writeFileSync(WRITES, JSON.stringify([{ text: SKY, then: 400 }]));
    writeFileSync(SAYS, SKY);
    try {
      t.press();
      await t.release();
      assert.ok(await until(() => played.length === 1, 8000));
      await settled();
      voice = new FakeVoice({ failAfter: 10 });
      t.press();
      await t.release();
      assert.ok(await until(() => played.length === 3, 8000), JSON.stringify(played));
      assert.deepEqual(played, [words * 200, 10 * 200, ["audio/ogg"]]);
      await settled();
      await pastEveryDeadline();
      assert.deepEqual([pushed, outbox.items], [[], []]);
    } finally {
      await t.end();
    }
  });
  it("too many readers at once are turned away; one that hangs up makes room; from a byte on it is the rest", async () => {
    await live(mac.key, "live-many", [{ text: SKY, then: 900 }]);
    const a = (await offerTo(mac.key, "live-many"))!;
    await post(mac.key, "playing", { id: a.id });
    const three = await Promise.all([1, 2, 3].map(() => open(mac.key, a.id)));
    assert.equal((await open(mac.key, a.id)).status, 429);
    await three[0].body!.cancel();
    assert.deepEqual(await heardOf(await open(mac.key, a.id, 300)), { bytes: words * 200 - 300, end: "whole" });
    await Promise.all(three.slice(1).map((r) => r.body!.cancel()));
    await post(mac.key, "played", { id: a.id, heard: true });
    await settled();
    assert.deepEqual(pushed, []);
  });
});
