/* ============================================================
   voice-standing-call.test.ts — the session outlives the socket, and the
   floor (src/websocket.ts + src/voice/floor.ts).

   The real websocket path with a scripted recognizer (same harness as
   voice-call-drop.test.ts): a call's socket closes and the call is PARKED,
   not ended — the turn in flight keeps running and its output is held; a new
   socket naming the same id gets the call back with a snapshot and the held
   output; a call nobody resumes ends with by=transport and the line says how
   long it waited; another user cannot take a call; standby drops an
   utterance without the name and the name opens the floor on a partial; the
   spoken commands move the floor; a second speaker's reply is an aside.
   ============================================================ */

import { strict as assert } from "node:assert";
import { after, afterEach, before, describe, it } from "node:test";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket as WsClient } from "ws";
import type { UserConfig } from "../src/users.js";
import type { SttUsage } from "../src/voice/stt-cartesia.js";
import type { VoiceSttCallbacks, VoiceSttStream } from "../src/voice/stt-select.js";

const SANDBOX = mkdtempSync(join(tmpdir(), "ahi-standing-test-"));
process.env.AHI_GATEWAY_STATE_DIR = join(SANDBOX, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(SANDBOX, "business");
process.env.HOME = SANDBOX;
// Short clocks: the grace window and the floor's start window, read per call.
process.env.CALL_RESUME_GRACE_MS = "1500";
process.env.CALL_FLOOR_OPEN_START_MS = "60000";
// The floor and aside rules as shipped: the foreman build shell exports production's CALL_FLOOR=off and
// CALL_ASIDE=off, which failed the floor tests here on main too (voice step 3). Tests that want `off` set it.
delete process.env.CALL_FLOOR;
delete process.env.CALL_ASIDE;

const { handleUpgrade, setVoiceTurnHandler, setVoiceModeEnabled, setVoiceCommandHandler, voiceFloorState, __setSocketAuthForTests } = await import("../src/websocket.js");
const { __setVoiceSttFactoryForTests, __resetVoiceSttFactoryForTests } = await import("../src/voice/stt-select.js");
const { beginWorkingTurn } = await import("../src/voice/turn-liveness.js");

const BOT = "standingbot";
const USER: UserConfig = {
  token: "standing-test-token-0000",
  name: "Standing",
  userId: "standing",
  telegramChatId: null,
  timezone: "America/New_York",
  locationLabel: "Springfield",
  agents: [BOT],
  admin: false,
};
const OTHER: UserConfig = { ...USER, token: "standing-other-token-0000", name: "Other", userId: "other" };

class FakeStt implements VoiceSttStream {
  readonly provider = "cartesia" as const;
  readonly supportsPartials = true;
  readonly usage: SttUsage | null = null;
  closed = false;
  constructor(private readonly cb: VoiceSttCallbacks) {}
  feed(): void {}
  async endUtterance(): Promise<void> {}
  async close(): Promise<SttUsage | null> {
    this.closed = true;
    return null;
  }
  partial(text: string): void {
    this.cb.onSpeechStart?.();
    this.cb.onPartial?.(text);
  }
  say(text: string): void {
    this.cb.onSpeechStart?.();
    this.cb.onSpeechEnd?.();
    this.cb.onTurnEnd?.(text, { sttMs: 50, audioSec: 1, nativeTurnEnd: true });
  }
}

type TurnArgs = Parameters<Parameters<typeof setVoiceTurnHandler>[0]>[0];
let server: Server;
let port = 0;
let turns: TurnArgs[] = [];
let commands: string[] = [];
const stts: FakeStt[] = [];
const clients: WsClient[] = [];
const logs: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(p: () => boolean, what: string, ms = 5000): Promise<void> {
  const t0 = Date.now();
  while (!p()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

async function connect(token = USER.token) {
  const client = new WsClient(`ws://127.0.0.1:${port}/ui/ws?token=${token}`);
  const got: Record<string, unknown>[] = [];
  const frames: Buffer[] = [];
  const order: ("json" | "pcm")[] = [];
  client.on("message", (d, bin) => {
    if (bin) {
      frames.push(d as Buffer);
      order.push("pcm");
    } else {
      got.push(JSON.parse(d.toString()));
      order.push("json");
    }
  });
  await once(client, "open");
  clients.push(client);
  await waitUntil(() => got.some((m) => m.type === "history"), "history");
  return {
    client,
    got,
    frames,
    order,
    send: (m: Record<string, unknown>) => client.send(JSON.stringify(m)),
    of: (type: string) => got.filter((m) => m.type === type),
  };
}

async function call(id: string, token = USER.token) {
  const c = await connect(token);
  const n = stts.length;
  c.send({ type: "voice-start", bot: BOT, voiceStreamId: id });
  await waitUntil(() => stts.length > n && c.got.some((m) => m.type === "voice-started"), "voice-started");
  return { ...c, id, stt: stts[stts.length - 1] };
}

before(async () => {
  setVoiceModeEnabled(BOT, true);
  __setSocketAuthForTests((req) => (String(req.url).includes(OTHER.token) ? OTHER : USER));
  setVoiceTurnHandler((a) => turns.push(a));
  setVoiceCommandHandler((ev) => commands.push(ev.command));
  __setVoiceSttFactoryForTests(async (_b, cb) => {
    const s = new FakeStt(cb);
    stts.push(s);
    return s;
  });
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
    origLog(...args);
  };
  server = createServer((_q, r) => r.end());
  server.on("upgrade", (req, sock, head) => handleUpgrade(req, sock as Socket, head));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  turns = [];
  commands = [];
  for (const c of clients.splice(0)) c.terminate();
  // Parked calls from this test end on their own within the grace window.
  await sleep(Number(process.env.CALL_RESUME_GRACE_MS) + 200);
  logs.length = 0;
});
after(async () => {
  __resetVoiceSttFactoryForTests();
  __setSocketAuthForTests(null);
  await new Promise<void>((r) => {
    server.closeAllConnections?.();
    server.close(() => r());
  });
});

const callEnd = (id: string) => logs.find((l) => l.startsWith(`[call-end] ${id} `));

describe("the session outlives the socket", () => {
  it("THE CONTRACT: the socket closes under a working turn; the call is parked, the work goes on, and a new socket resumes it by id with the held output", async () => {
    const a = await call("voice-standing-1");
    const sttsAtStart = stts.length;
    a.stt.say("build the renderer");
    await waitUntil(() => turns.length === 1, "the turn");
    const t = turns[0];
    // The turn handler is the test: a working turn that speaks a line, then
    // keeps working across the drop.
    const live = beginWorkingTurn({ voiceStreamId: t.voiceStreamId, bot: BOT, send: (m) => t.transport.event(m), manual: true });
    const out = t.transport.audioOut({ voiceStreamId: t.voiceStreamId, bot: BOT });
    t.transport.event({ type: "voice-thinking", voiceStreamId: t.voiceStreamId, bot: BOT });
    t.transport.event({ type: "stream-chunk", streamId: t.voiceStreamId, botName: BOT, chunk: "On it. ", voiceCall: t.voiceStreamId });
    out.start(44100);
    out.frame(Buffer.alloc(8820, 1)); // 100 ms
    await waitUntil(() => a.frames.length === 1 && a.of("stream-chunk").length === 1, "the first line reached the first socket");

    // The socket dies under the call (the browser's "page gone").
    a.client.close(1001, "page gone");
    await sleep(150);
    assert.equal(callEnd("voice-standing-1"), undefined, "the call must NOT end when its socket closes");
    assert.ok(logs.some((l) => l.includes("voice-standing-1 parked") && l.includes("1 turn(s) in flight")), logs.join("\n"));
    assert.equal(voiceFloorState("voice-standing-1"), "open", "the session is still live");
    assert.ok(!a.stt.closed, "the recognizer stays open for the resume");

    // The work goes on while nobody is on the line: beats are dropped, the
    // reply's text and audio are held.
    live.tick();
    t.transport.event({ type: "voice-working", voiceStreamId: t.voiceStreamId, bot: BOT, sinceMs: 1, quietMs: 1, tools: 0 });
    t.transport.event({ type: "stream-chunk", streamId: t.voiceStreamId, botName: BOT, chunk: "Renderer written. ", voiceCall: t.voiceStreamId });
    out.words({ words: ["Renderer", "written."], start: [0.1, 0.5], end: [0.5, 0.9] });
    out.frame(Buffer.alloc(8820, 2));
    out.frame(Buffer.alloc(8820, 3));

    // A new socket claims the call by id.
    const b = await connect();
    b.send({ type: "voice-start", bot: BOT, voiceStreamId: "voice-standing-1", resume: true });
    await waitUntil(() => b.of("voice-started").length === 1 && b.frames.length === 2, "the resume and the held audio");
    const started = b.of("voice-started")[0];
    assert.equal(started.resumed, true);
    assert.equal(started.resumedCount, 1);
    assert.ok(typeof started.gapMs === "number" && started.gapMs >= 100, `gap recorded: ${started.gapMs}`);
    assert.ok(started.working && typeof (started.working as { sinceMs: number }).sinceMs === "number", "the snapshot carries the turn in flight");
    assert.deepEqual(started.floor, { state: "open", untilMs: null }, "the floor is held open by his turn");
    assert.equal(started.heldAudioDropped, false);
    assert.equal(stts.length, sttsAtStart, "the recognizer was NOT reopened: the same call continues");

    // Held output, in order, behind the snapshot: text, words, then audio.
    // The frames every connect starts with (who you are, the history, which turns are held) are not the call's.
    const types = b.got.map((m) => m.type).filter((x) => x !== "session" && x !== "history" && x !== "turn-state");
    assert.deepEqual(types.slice(0, 3), ["voice-started", "stream-chunk", "voice-tts-words"]);
    assert.equal((b.of("stream-chunk")[0] as { chunk: string }).chunk, "Renderer written. ");
    assert.equal(b.of("voice-working").length, 0, "beats are only true in the moment: not replayed");
    assert.equal(b.frames[0][0], 2);
    assert.equal(b.frames[1][0], 3);
    assert.ok(b.order.indexOf("pcm") > b.order.lastIndexOf("json") - 3, "audio after the events that precede it");

    // Live again: a new frame goes straight to the new socket; the old one is gone.
    out.frame(Buffer.alloc(8820, 4));
    await waitUntil(() => b.frames.length === 3, "a live frame on the new socket");
    assert.equal(a.frames.length, 1);

    live.end();
    b.send({ type: "voice-cancel", bot: BOT, voiceStreamId: "voice-standing-1", reason: "end-button" });
    await waitUntil(() => !!callEnd("voice-standing-1"), "the call-end line");
    const line = callEnd("voice-standing-1")!;
    assert.match(line, /by=client why=end-button /);
    assert.match(line, / turns=1 /);
    assert.match(line, / resumed=1 gap=\d+s$/, `the line says the call changed sockets once: ${line}`);
    assert.ok(a.stt.closed, "the recognizer closes with the call");
  });

  it("voice step 3: the app says its audio was lost at 0.7 s of a reply — the resume re-says from that sentence's start, before what was held", async () => {
    const a = await call("voice-standing-resay");
    a.stt.say("tell me the plan");
    await waitUntil(() => turns.length === 1, "the turn");
    const t = turns[0];
    const out = t.transport.audioOut({ voiceStreamId: t.voiceStreamId, bot: BOT, turnId: "turn:1" });
    out.start(44100);
    out.frame(Buffer.alloc(44100, 1)); // 0.5 s: "First part."
    out.words({ words: ["First", "part."], start: [0, 0.25], end: [0.2, 0.45] });
    out.frame(Buffer.alloc(44100, 2)); // 0.5 s: "Second part."
    out.words({ words: ["Second", "part."], start: [0.5, 0.75], end: [0.7, 0.95] });
    await waitUntil(() => a.frames.length === 2, "the reply reached the first socket");
    a.client.close(1001, "page gone");
    await sleep(100);
    out.frame(Buffer.alloc(8820, 3)); // held while parked
    out.done();

    const b = await connect();
    b.send({ type: "voice-start", bot: BOT, voiceStreamId: "voice-standing-resay", resume: true, played: { sec: 0.7, lost: true } });
    await waitUntil(() => b.of("voice-started").length === 1 && b.frames.length >= 2, "the resume, the re-say and the held audio");
    const starts = b.of("voice-tts-start");
    assert.equal(starts[0]?.resay, true, "the re-say opens its own stretch of audio");
    assert.equal(b.frames[0][0], 2, "from the second sentence's start, not the whole reply");
    const resaid = b.frames.filter((f) => f[0] === 2).reduce((n, f) => n + f.length, 0);
    assert.equal(resaid, 44100, "exactly the second sentence");
    assert.equal(b.frames[b.frames.length - 1][0], 3, "then what was held");
    assert.ok(logs.some((l) => l.includes("re-saying turn from 0.5s (heard 0.7s of 1.0s sent)")), logs.join("\n"));
    b.send({ type: "voice-cancel", bot: BOT, voiceStreamId: "voice-standing-resay", reason: "end-button" });
    await waitUntil(() => !!callEnd("voice-standing-resay"), "the call-end line");
  });

  it("voice step 3: a line waiting behind a reply reaches the app AFTER voice-thinking, so the app's cut cannot erase it", async () => {
    const a = await call("voice-standing-order");
    a.stt.say("status?");
    await waitUntil(() => turns.length === 1, "the turn");
    const t = turns[0];
    const reply = t.transport.audioOut({ voiceStreamId: t.voiceStreamId, bot: BOT, turnId: "turn:1" });
    reply.start(44100);
    reply.frame(Buffer.alloc(44100 * 2 * 3, 1)); // 3 s still playing
    reply.done();
    const line = t.transport.audioOut({ voiceStreamId: t.voiceStreamId, bot: BOT, turnId: "line:1", priority: "line", label: "fixed-line", text: "Going quiet." });
    line.start(44100);
    line.frame(Buffer.alloc(4410, 2));
    line.done();
    await sleep(50);
    assert.equal(a.of("voice-tts-start").length, 1, "the line waits for the reply to play out");
    t.transport.event({ type: "voice-thinking", voiceStreamId: t.voiceStreamId, bot: BOT });
    await waitUntil(() => a.of("voice-tts-start").length === 2, "the line, released by the cut");
    const types = a.got.map((m) => m.type);
    assert.ok(types.indexOf("voice-thinking") < types.lastIndexOf("voice-tts-start"), `voice-thinking first: ${types.join(",")}`);
    a.send({ type: "voice-cancel", bot: BOT, voiceStreamId: "voice-standing-order", reason: "end-button" });
    await waitUntil(() => !!callEnd("voice-standing-order"), "the call-end line");
  });

  it("a call nobody resumes ends with by=transport when the grace runs out, and a late resume is refused", async () => {
    const a = await call("voice-standing-2");
    a.stt.say("hello there");
    await waitUntil(() => turns.length === 1, "the turn");
    a.client.terminate(); // no close frame: the server sees 1006
    await sleep(300);
    assert.equal(callEnd("voice-standing-2"), undefined, "parked, not ended");
    await waitUntil(() => !!callEnd("voice-standing-2"), "the grace to run out", 4000);
    const line = callEnd("voice-standing-2")!;
    assert.match(line, /by=transport why=socket-closed code=1006 /);
    assert.doesNotMatch(line, /resumed=/, "never resumed: the line does not pretend otherwise");
    assert.equal(voiceFloorState("voice-standing-2"), null);
    assert.ok(a.stt.closed);

    const sttsBefore = stts.length;
    const b = await connect();
    b.send({ type: "voice-start", bot: BOT, voiceStreamId: "voice-standing-2", resume: true });
    await waitUntil(() => b.of("voice-error").length === 1, "the refusal");
    assert.equal(b.of("voice-error")[0].code, "no-such-call");
    assert.equal(stts.length, sttsBefore, "a refused resume opens nothing");
  });

  it("another account cannot take a parked call by guessing its id", async () => {
    const a = await call("voice-standing-3");
    a.stt.say("send the brief");
    await waitUntil(() => turns.length === 1, "the turn");
    a.client.close(1001);
    await sleep(100);
    const thief = await connect(OTHER.token);
    thief.send({ type: "voice-start", bot: BOT, voiceStreamId: "voice-standing-3", resume: true });
    await waitUntil(() => thief.of("voice-error").length === 1, "the refusal");
    assert.equal(thief.of("voice-error")[0].code, "not-your-call");
    assert.equal(voiceFloorState("voice-standing-3"), "open", "the call is still parked for its owner");
    const owner = await connect();
    owner.send({ type: "voice-start", bot: BOT, voiceStreamId: "voice-standing-3", resume: true });
    await waitUntil(() => owner.of("voice-started").length === 1, "the owner's resume");
    assert.equal(owner.of("voice-started")[0].resumed, true);
  });

  it("a takeover: the client reconnects before we saw the old socket close; the old socket's close does not end the call", async () => {
    const a = await call("voice-standing-4");
    a.stt.say("send the brief");
    await waitUntil(() => turns.length === 1, "the turn");
    const b = await connect();
    b.send({ type: "voice-start", bot: BOT, voiceStreamId: "voice-standing-4", resume: true });
    await waitUntil(() => b.of("voice-started").length === 1, "the takeover");
    assert.equal(b.of("voice-started")[0].resumed, true);
    a.client.close(1001);
    await sleep(200);
    assert.equal(callEnd("voice-standing-4"), undefined, "the old socket's close is not this call's end");
    assert.equal(voiceFloorState("voice-standing-4"), "open");
    b.send({ type: "voice-cancel", bot: BOT, voiceStreamId: "voice-standing-4", reason: "end-button" });
    await waitUntil(() => !!callEnd("voice-standing-4"), "the end");
    assert.match(callEnd("voice-standing-4")!, /why=end-button .* resumed=1 gap=0s$/);
  });
});

describe("voice step 2: the hold, and the pong", () => {
  it("voice-started tells the app the holds; a call muted at the drop gets the long one", async () => {
    process.env.CALL_RESUME_QUIET_GRACE_MS = "4000";
    try {
      const a = await call("voice-standing-q1");
      const started = a.of("voice-started")[0] as { hold?: { openMs: number; quietMs: number } };
      assert.deepEqual(started.hold, { openMs: 1500, quietMs: 4000 }, "the app waits what the gateway holds");
      a.send({ type: "voice-mute", on: true });
      await sleep(50);
      a.client.terminate();
      await waitUntil(() => logs.some((l) => l.includes("voice-standing-q1 parked")), "the park");
      assert.ok(logs.some((l) => l.includes("voice-standing-q1 parked") && l.includes("resumable for 4s (muted)")), logs.filter((l) => l.includes("q1")).join("\n"));
      await sleep(2_200); // past the open hold
      assert.equal(callEnd("voice-standing-q1"), undefined, "muted: still held past the open hold");
      const b = await connect();
      b.send({ type: "voice-start", bot: BOT, voiceStreamId: "voice-standing-q1", resume: true });
      await waitUntil(() => b.of("voice-started").length === 1, "the resume");
      assert.equal(b.of("voice-started")[0].resumed, true);
      assert.equal(b.of("voice-started")[0].muted, true, "and still muted: the privacy promise survives the door");
      b.send({ type: "voice-cancel", bot: BOT, voiceStreamId: "voice-standing-q1", reason: "end-button" });
      await waitUntil(() => !!callEnd("voice-standing-q1"), "the end");
      assert.match(callEnd("voice-standing-q1")!, /by=client why=end-button .*muted=yes resumed=1 gap=\d+s$/);
    } finally {
      delete process.env.CALL_RESUME_QUIET_GRACE_MS;
    }
  });

  it("an unmuted call gets the open hold", async () => {
    const a = await call("voice-standing-q2");
    a.client.terminate();
    await waitUntil(() => logs.some((l) => l.includes("voice-standing-q2 parked")), "the park");
    assert.ok(logs.some((l) => l.includes("voice-standing-q2 parked") && /resumable for 2s$/.test(l)));
    await waitUntil(() => !!callEnd("voice-standing-q2"), "the open hold to run out", 4000);
  });

  it("a ping is answered with a pong", async () => {
    const a = await connect();
    a.send({ type: "ping" });
    await waitUntil(() => a.of("pong").length === 1, "the pong");
  });
});

describe("the floor, over the wire", () => {
  it("standby drops an utterance without the name; the name on a partial opens the floor; the sleep command closes it", async () => {
    process.env.CALL_FLOOR_OPEN_START_MS = "300";
    try {
      const a = await call("voice-standing-5");
      await waitUntil(() => a.of("voice-floor").length === 1, "standby after the start window");
      assert.deepEqual([a.of("voice-floor")[0].state, a.of("voice-floor")[0].reason], ["standby", "idle"]);
      assert.ok(logs.some((l) => l === "[floor] voice-standing-5 standby (idle)"), logs.filter((l) => l.startsWith("[floor]")).join("\n"));

      // Overheard on standby: not a turn, not a transcript line, an aside to the screen.
      a.stt.partial("did you call the plumber");
      await sleep(30);
      assert.equal(a.of("stt-interim").length, 0, "standby shows no live preview of an overheard line");
      a.stt.say("did you call the plumber");
      await waitUntil(() => a.of("voice-aside").length === 1, "the aside");
      assert.equal(a.of("voice-aside")[0].reason, "standby-no-name");
      assert.equal(turns.length, 0, "an overheard line never reaches the agent");
      assert.equal(a.of("stt-final").length, 0, "nor the call record");
      assert.ok(logs.some((l) => l.startsWith("[address] voice-standing-5 aside (standby-no-name)")));

      // The name, early in a partial: the floor opens at once and the preview flows.
      a.stt.partial("standingbot can you");
      await waitUntil(() => a.of("voice-floor").length === 2, "the floor to open on the partial");
      assert.deepEqual([a.of("voice-floor")[1].state, a.of("voice-floor")[1].reason], ["open", "wake-name"]);
      assert.equal(a.of("stt-interim").length, 1);
      a.stt.say("Standingbot, can you send the brief to Zali?");
      await waitUntil(() => turns.length === 1, "a real turn");
      assert.equal(turns[0].transcript, "Standingbot, can you send the brief to Zali?");
      assert.ok(logs.some((l) => l.startsWith("[address] voice-standing-5 addressed (name)")));

      // "Standingbot, go to sleep": standby now, a command, no turn.
      a.stt.say("Standingbot, go to sleep.");
      await waitUntil(() => a.of("voice-floor").length === 3, "standby on command");
      assert.deepEqual([a.of("voice-floor")[2].state, a.of("voice-floor")[2].reason], ["standby", "sleep"]);
      assert.deepEqual(commands, ["sleep"]);
      assert.equal(turns.length, 1);

      // The bare name: floor open, "Yes?" via the command handler, no turn.
      a.stt.say("Standingbot.");
      // The command handler runs on the server before the floor event reaches
      // this socket: wait for the event, not the handler.
      await waitUntil(() => a.of("voice-floor").length === 4, "the floor to open on the bare name");
      await waitUntil(() => commands.length === 2, "the name's answer");
      assert.deepEqual(commands, ["sleep", "name"]);
      assert.equal(a.of("voice-floor").at(-1)?.state, "open");
      assert.equal(turns.length, 1, "the bare name is not a turn");

      // "Standingbot, go quiet": muted on the server, and the app told to follow.
      a.stt.say("Standingbot, go quiet.");
      await waitUntil(() => a.of("voice-mute-state").length === 1, "the mute");
      assert.equal(a.of("voice-mute-state")[0].on, true);
      assert.deepEqual(commands, ["sleep", "name", "quiet"]);
    } finally {
      process.env.CALL_FLOOR_OPEN_START_MS = "60000";
    }
  });

  it("the Standby button: standby now, Resume opens the floor; another call's id is ignored", async () => {
    const a = await call("voice-standing-sb");
    const before = a.of("voice-floor").length;
    a.send({ type: "voice-standby", bot: BOT, on: true, voiceStreamId: "someone-elses-call" });
    await sleep(150);
    assert.equal(a.of("voice-floor").length, before, "a standby for another call does nothing");
    a.send({ type: "voice-standby", bot: BOT, on: true, voiceStreamId: a.id });
    await waitUntil(() => a.of("voice-floor").at(-1)?.state === "standby", "standby on the button");
    a.stt.say("the plumber is coming at four");
    await sleep(200);
    assert.equal(turns.length, 0, "on standby an utterance without the name is not a turn");
    a.send({ type: "voice-standby", bot: BOT, on: false, voiceStreamId: a.id });
    await waitUntil(() => a.of("voice-floor").at(-1)?.state === "open", "Resume opens the floor");
    a.stt.say("Send the brief to Zali.");
    await waitUntil(() => turns.length === 1, "an open floor takes the turn");
  });

  it("on an open floor a second speaker's reply is an aside; a plain request is a turn", async () => {
    const a = await call("voice-standing-6");
    a.stt.say("Did you call the plumber? Yeah, he's coming at four.");
    await waitUntil(() => a.of("voice-aside").length === 1, "the aside");
    assert.equal(a.of("voice-aside")[0].reason, "second-speaker");
    assert.equal(turns.length, 0);
    a.stt.say("Send the brief to Zali.");
    await waitUntil(() => turns.length === 1, "the turn");
    await waitUntil(() => a.of("stt-final").length === 1, "the committed turn on the screen");
  });

  it("with the floor off, a call is open all day — today's behaviour", async () => {
    process.env.CALL_FLOOR = "off";
    process.env.CALL_FLOOR_OPEN_START_MS = "200";
    try {
      const a = await call("voice-standing-7");
      await sleep(400);
      assert.equal(a.of("voice-floor").length, 0);
      a.stt.say("did you call the plumber");
      await waitUntil(() => turns.length === 1, "the turn");
    } finally {
      delete process.env.CALL_FLOOR;
      process.env.CALL_FLOOR_OPEN_START_MS = "60000";
    }
  });
});
