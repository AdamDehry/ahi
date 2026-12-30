/* ============================================================
   app-reply-restore.test.ts — the answer in progress comes back.

   An app that was closed, in the background or reconnecting while an
   agent is answering is told the true status and the text so far, then
   carries on from the chunks that follow: nothing repeated, nothing
   missing, and nobody but the owner of the message is sent any of it.

   Server half: a real socket connects in the middle of a real app turn
   (sandbox state, a stand-in agent that streams the way a real turn does).
   App half: the store, fed the same frames.
   ============================================================ */
import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WebSocket as WsClient } from "ws";

const SANDBOX = mkdtempSync(join(tmpdir(), "ahi-reply-restore-test-"));
process.env.AHI_GATEWAY_STATE_DIR = join(SANDBOX, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(SANDBOX, "business");
process.env.AHI_USERS_FILE = join(SANDBOX, "users.json");
process.env.AHI_TURN_LOG_DIR = join(SANDBOX, "logs");
process.env.AHI_CLAUDE_BIN = resolve(import.meta.dirname, "helpers/fake-claude-stream.mjs");
process.env.FAKE_STREAM_GAP_MS = "70";
process.env.HOME = join(SANDBOX, "home");
mkdirSync(join(SANDBOX, "state", "sessions"), { recursive: true });
mkdirSync(join(SANDBOX, "home"), { recursive: true });
const TOKENS = { omer: "test-owner-token-not-a-real-credential-0001", dana: "test-other-token-not-a-real-credential-0002" };
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([
  { token: TOKENS.omer, name: "Omer", telegramChatId: null, agents: ["michael"], admin: true },
  { token: TOKENS.dana, name: "Dana", telegramChatId: null, agents: ["michael"] },
]));

(globalThis as Record<string, unknown>).localStorage = { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} };
(globalThis as Record<string, unknown>).window = { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true };

const { createDashboard } = await import("../src/dashboard.js");
(await import("./helpers/check.js")).withCheck();
const { handleUpgrade } = await import("../src/websocket.js");
const { followReply, liveRepliesFor, liveTurnsFor } = await import("../src/dashboard-turns.js");
const { getMessagesForUser } = await import("../src/message-store.js");
const { SessionMap } = await import("../src/session-map.js");
const { appendStreamChunkText } = await import("../web/src/store.js");

const instance = { config: { name: "michael", model: "claude-test-model" }, sessionMap: new SessionMap(join(SANDBOX, "state", "sessions")), bot: { api: {} }, lastChatId: 0, lastMessageTime: "" };
const dash = createDashboard([instance as never], { userIdentityMap: {} } as never);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FIRST = "Let me look at that for you now.";
const SECOND = "Here is the answer, in a few plain words.";
/** A block the first message only has the second time it arrives (never streamed in pieces). */
const NOTED = " Noted.";

let server: Server;
let port = 0;
const sockets: WsClient[] = [];
type Frame = Record<string, any>;
async function connect(who: keyof typeof TOKENS): Promise<{ got: Frame[]; of: (type: string) => Frame[] }> {
  const client = new WsClient(`ws://127.0.0.1:${port}/ui/ws?token=${TOKENS[who]}`);
  const got: Frame[] = [];
  client.on("message", (d, bin) => void (!bin && got.push(JSON.parse(d.toString()))));
  await once(client, "open");
  sockets.push(client);
  for (let i = 0; i < 100 && !got.some((m) => m.type === "turn-state"); i++) await sleep(10);
  return { got, of: (type) => got.filter((m) => m.type === type) };
}
const send = (text: string, id: string) => dash.request("/app/send", { method: "POST", headers: { "X-AHI-Token": TOKENS.omer, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text, clientMessageId: id }) });
/** What an app shows for one reply: the restored text (if it connected mid-answer), then each chunk written where it belongs. */
function shown(frames: Frame[]): string {
  const state = frames.find((f) => f.type === "turn-state")?.streams?.[0];
  let s = { streamId: "", bot: "michael", text: state?.text ?? "", tools: [], done: false, error: null, messageStart: 0, originMessageId: null };
  for (const f of frames) if (f.type === "stream-chunk") s = appendStreamChunkText(s as never, f.chunk, f.at) as never;
  return s.text;
}

before(async () => {
  server = createServer((_q, r) => r.end());
  server.on("upgrade", (req, sock, head) => handleUpgrade(req, sock as Socket, head));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
after(async () => {
  for (const s of sockets) s.terminate();
  await new Promise<void>((r) => {
    server.closeAllConnections?.();
    server.close(() => r());
  });
});

describe("an app that connects while the agent is answering", () => {
  it("is sent the text so far and the true status, then the rest with nothing repeated or missing; nobody else is sent any of it", async () => {
    const watcher = await connect("omer"); // an app that was open the whole time: the reference
    assert.deepEqual(watcher.of("turn-state")[0].streams, [], "nothing is being answered yet");
    assert.equal((await send("what is the status?", "local-restore-1")).status, 200);
    await sleep(450); // the agent is part-way through its first sentence

    const late = await connect("omer"); // the app, reopened
    const other = await connect("dana");
    const state = late.of("turn-state")[0];
    assert.deepEqual(state.turns, [{ bot: "michael", messageId: state.turns[0].messageId, clientMessageId: "local-restore-1", status: "received" }], "an older app still reads the turn as it did");
    assert.equal(state.streams.length, 1);
    const restored = state.streams[0];
    assert.ok(restored.text.length > 0 && FIRST.startsWith(restored.text) && restored.text !== FIRST, `mid-sentence: "${restored.text}"`);
    assert.deepEqual([restored.bot, restored.clientMessageId, restored.done, restored.userId], ["michael", "local-restore-1", false, undefined], "names the message it answers; the owner's id is not sent");
    assert.deepEqual(other.of("turn-state")[0].streams, [], "another user is sent no text");

    for (let i = 0; i < 200 && liveTurnsFor("omer").length; i++) await sleep(25);
    for (let i = 0; i < 200 && !late.of("message").some((m) => m.direction === "out"); i++) await sleep(25);
    assert.equal(shown(late.got), FIRST + NOTED + SECOND, "the reopened app ends with exactly the text the agent wrote");
    assert.equal(shown(watcher.got), FIRST + NOTED + SECOND, "and so does the one that never left");
    assert.equal(late.of("stream-chunk").filter((f) => typeof f.at !== "number").length, 0, "every chunk says where it belongs");
    assert.equal(other.got.filter((f) => String(f.type).startsWith("stream-")).length, 0, "another user is sent no chunk");
    // The first message arrived twice, the second time with one more block and one more tool call: what
    // it already had is not repeated, and what is new is delivered.
    assert.deepEqual(late.of("stream-tool-use").map((f) => f.toolName), ["Read", "Grep"]);

    // The end. The turn's final text is the last message alone (the part after the tool call). An app that
    // stayed open swaps its card to that text, the gateway's copy does the same, and it is what the thread
    // stores: the three cannot differ.
    assert.equal(late.of("stream-end")[0].finalText, SECOND);
    const reply = getMessagesForUser("michael", "omer", 50).filter((m) => m.direction === "out" && m.meta?.replyTo?.clientMessageId === "local-restore-1");
    assert.deepEqual(reply.map((m) => m.text), [SECOND], "one reply in the thread, with the final text");

    // Each names the message it is about, so the app never has to guess; and the end comes last, to him only.
    const me = { messageId: state.turns[0].messageId, clientMessageId: "local-restore-1" }, id = (f: Frame) => ({ messageId: f.messageId, clientMessageId: f.clientMessageId });
    assert.deepEqual(watcher.of("stream-start").map(id), [me]);
    assert.deepEqual(late.of("turn-over").map(id), [me]);
    assert.ok(late.got.findIndex((f) => f.type === "turn-over") > late.got.findIndex((f) => f.type === "message" && f.direction === "out"), "after the reply itself");
    assert.deepEqual(other.of("turn-over"), [], "another user is not told");

    // The reply is in the thread: nothing is held any more.
    assert.deepEqual(liveRepliesFor("omer"), []);
    assert.deepEqual((await connect("omer")).of("turn-state")[0].streams, []);
  });

  it("a reply whose text is finished but which is not in the thread yet is still shown", async () => {
    const reply = followReply("omer", "michael", { messageId: "m-9", clientMessageId: "local-9" });
    reply.note({ type: "stream-start", streamId: "s-9", botName: "michael" });
    reply.note({ type: "stream-chunk", streamId: "s-9", chunk: "Done." });
    reply.note({ type: "stream-end", streamId: "s-9", finalText: "Done, and tidied." });
    const state = (await connect("omer")).of("turn-state")[0];
    assert.deepEqual(state.streams, [{ bot: "michael", streamId: "s-9", messageId: "m-9", clientMessageId: "local-9", text: "Done, and tidied.", tools: [], steps: [], messageStart: 0, done: true }]);
    reply.end();
    assert.deepEqual(liveRepliesFor("omer"), []);
  });
});

describe("where each chunk belongs", () => {
  it("a finished message arriving again whole is written over itself, however often it comes", () => {
    const reply = followReply("omer", "michael", { messageId: null, clientMessageId: "c" });
    const at = (chunk: string, block?: string) => (reply.note({ type: "stream-chunk", streamId: "s", chunk, ...(block ? { block } : {}) }) as { at?: number }).at;
    reply.note({ type: "stream-start", streamId: "s", botName: "michael" });
    assert.deepEqual([at("Let me "), at("check.")], [0, 7]);
    assert.equal(at("Let me check.", "m1:0"), 0, "the finished first message: its pieces already wrote it");
    assert.equal(at("Let me check.", "m1:0"), 0, "and again: where it already is");
    reply.note({ type: "stream-tool-use", streamId: "s", toolName: "Read" });
    assert.equal(at("Let me check.", "m1:0"), 0, "and again after the tool call: still where it is, not added");
    assert.deepEqual([at("All "), at("green.")], [13, 17]);
    assert.equal(at("All green.", "m2:0"), 13, "the finished second message");
    assert.equal(at("All green.", "m2:0"), 13);
    assert.equal(at(" One more."), 23);
    const held = liveRepliesFor("omer").find((r) => r.streamId === "s")!;
    assert.deepEqual([held.text, held.messageStart, held.tools], ["Let me check.All green. One more.", 13, ["Read"]]);
    reply.note({ type: "stream-error", streamId: "s", error: "stopped" });
    assert.equal(liveRepliesFor("omer").find((r) => r.streamId === "s"), undefined, "a stopped reply is not restored");
  });

  it("two pieces with the same text are two pieces; only a finished block can be a repeat", () => {
    const reply = followReply("omer", "michael", { messageId: null, clientMessageId: "c" });
    const at = (chunk: string, block?: string) => (reply.note({ type: "stream-chunk", streamId: "p", chunk, ...(block ? { block } : {}) }) as { at?: number }).at;
    const text = () => liveRepliesFor("omer").find((r) => r.streamId === "p")!.text;
    reply.note({ type: "stream-start", streamId: "p", botName: "michael" });
    assert.deepEqual([at("ha"), at("ha")], [0, 2]);
    assert.equal(text(), "haha", "the second 'ha' is not taken for the first one again");
    assert.equal(at("haha", "m1:0"), 0);
    assert.equal(text(), "haha");
    // A message that was never streamed in pieces arrives only as a finished block, and may arrive twice.
    assert.deepEqual([at("Whole.", "m2:0"), at("Whole.", "m2:0")], [4, 4]);
    assert.equal(text(), "hahaWhole.");
    // A piece that happens to repeat everything so far is still a piece.
    assert.equal(at("hahaWhole."), 10);
    assert.equal(text(), "hahaWhole.hahaWhole.");
    reply.end();
  });

  it("a finished block is only ever matched against pieces nobody has claimed; never against text before it", () => {
    const run = (events: Array<[string, string?]>) => {
      const reply = followReply("omer", "michael", { messageId: null, clientMessageId: "c" });
      reply.note({ type: "stream-start", streamId: "b5", botName: "michael" });
      for (const [chunk, block] of events) reply.note({ type: "stream-chunk", streamId: "b5", chunk, ...(block ? { block } : {}) });
      const text = liveRepliesFor("omer").find((r) => r.streamId === "b5")!.text;
      reply.end();
      return text;
    };
    assert.equal(run([["ha", "m1:0"], ["ha", "m1:1"], ["ha", "m1:2"]]), "hahaha", "three different blocks that say the same are three");
    assert.equal(run([["A"], ["A", "m1:0"], ["B", "m1:1"]]), "AB", "pieces, their finished block, then a new block");
    assert.equal(run([["A"], ["A", "m1:0"], ["A", "m2:0"]]), "AA", "the next message saying the same thing is not the first one again");
    assert.equal(run([["A"], ["B"], ["A", "m1:0"], ["B", "m1:1"]]), "AB", "two blocks streamed in pieces, then each finished: each over its own pieces");
    assert.equal(run([["ha", "m1:0"], ["ha", "m1:0"], ["ha", "m1:1"], ["ha", "m1:0"]]), "haha", "and the same block again is still only itself");
  });

  it("at its end the gateway's copy is the final text, exactly what an app that stayed open shows", async () => {
    const store = (await import(`../web/src/store.js?end=1`)) as typeof import("../web/src/store.js");
    store.actions.sessionResolved({ userId: "omer", name: "Omer", admin: true, agents: ["michael"] } as never);
    const reply = followReply("omer", "michael", { messageId: "m-e", clientMessageId: "local-e" });
    const both = (event: Record<string, unknown>) => store.handleServerEvent(reply.note(event) as never);
    both({ type: "stream-start", streamId: "e", botName: "michael" });
    for (const chunk of ["Let me ", "check."]) both({ type: "stream-chunk", streamId: "e", chunk });
    both({ type: "stream-tool-use", streamId: "e", toolName: "Read" });
    for (const chunk of ["All ", "green."]) both({ type: "stream-chunk", streamId: "e", chunk });
    const held = () => liveRepliesFor("omer").find((r) => r.streamId === "e")!;
    assert.equal(held().text, "Let me check.All green.");
    assert.equal(store.getState().streams.e.text, held().text, "mid-answer: the same text on both sides");
    both({ type: "stream-end", streamId: "e", finalText: "All green." });
    assert.deepEqual([held().text, held().messageStart, held().done], ["All green.", 0, true]);
    assert.equal(store.getState().streams.e.text, held().text, "after the end: the same text on both sides");
    reply.end();
  });

  it("the app writes a chunk at its place: twice changes nothing, and an older gateway's chunks are added as before", () => {
    const base = { streamId: "s", bot: "michael", text: "Let me check.", tools: [], done: false, error: null, messageStart: 0, originMessageId: null };
    assert.equal(appendStreamChunkText(base, "Let me check.", 0), base, "the same text at the same place: no change at all");
    assert.equal(appendStreamChunkText(base, " Now.", 13).text, "Let me check. Now.");
    assert.equal(appendStreamChunkText(base, " Now.").text, "Let me check. Now.", "no place given: added to the end");
    assert.equal(appendStreamChunkText(base, "later", 99).text, "Let me check.later", "a place past the end cannot be written to: added to the end");
    assert.equal(appendStreamChunkText(base, "Let me", 0), base, "an earlier piece again: what follows it stays");
    assert.equal(appendStreamChunkText(base, "LET", 0).text, "LET me check.", "a piece is written over its own length only");
  });
});

describe("the app, reopened mid-answer", () => {
  const OWNER = { userId: "omer", name: "Omer", admin: true, agents: ["michael"] };
  let n = 0;
  const openApp = async () => (await import(`../web/src/store.js?restore=${++n}`)) as typeof import("../web/src/store.js");
  const inMessage = (id: string) => ({ type: "message", bot: "michael", direction: "in", contentType: "text", text: "what is the status?", timestamp: new Date().toISOString(), chatId: 0, userId: "omer", senderName: "Omer", meta: { messageId: `m-${id}`, clientMessageId: id } });

  it("shows the text so far and 'is answering', then carries on from the next chunk", async () => {
    const { actions, getState, handleServerEvent } = await openApp();
    actions.sessionResolved(OWNER as never);
    handleServerEvent({ type: "history", messages: [inMessage("local-1")] } as never);
    handleServerEvent({ type: "turn-state", turns: [{ bot: "michael", messageId: "m-local-1", clientMessageId: "local-1", status: "received" }], streams: [{ streamId: "s-1", bot: "michael", text: "Let me look", tools: ["Read"], messageStart: 0, done: false, messageId: "m-local-1", clientMessageId: "local-1" }] } as never);
    assert.equal(getState().delivery["local-1"].status, "answering", "not 'has it'");
    assert.equal(getState().streams["s-1"].text, "Let me look");
    assert.deepEqual(getState().streams["s-1"].tools, ["Read"]);
    assert.equal(getState().awaiting.michael, undefined, "the reply itself is on screen, not the typing dots");

    handleServerEvent({ type: "stream-chunk", streamId: "s-1", chunk: " at that.", at: 11 } as never);
    handleServerEvent({ type: "stream-chunk", streamId: "s-1", chunk: "Let me look at that.", at: 0 } as never);
    assert.equal(getState().streams["s-1"].text, "Let me look at that.");

    handleServerEvent({ type: "message", bot: "michael", direction: "out", contentType: "text", text: "Let me look at that.", timestamp: new Date().toISOString(), chatId: 0, userId: "omer", senderName: "Omer", meta: { messageId: "m-reply", replyTo: { messageId: "m-local-1", clientMessageId: "local-1" } } } as never);
    assert.deepEqual([getState().streams["s-1"], getState().delivery["local-1"]], [undefined, undefined], "the reply in the thread replaces both");
  });

  it("the gateway's list replaces what the app remembered: a card for a reply that has landed goes", async () => {
    const { actions, getState, handleServerEvent } = await openApp();
    actions.sessionResolved(OWNER as never);
    handleServerEvent({ type: "stream-start", streamId: "s-old", botName: "michael" } as never);
    handleServerEvent({ type: "stream-chunk", streamId: "s-old", chunk: "half a sen" } as never);
    handleServerEvent({ type: "stream-end", streamId: "s-old", finalText: "half a sentence, finished." } as never);
    handleServerEvent({ type: "turn-state", turns: [], streams: [] } as never);
    assert.deepEqual(getState().streams, {});
  });

  it("with a gateway from before this, nothing changes", async () => {
    const { actions, getState, handleServerEvent } = await openApp();
    actions.sessionResolved(OWNER as never);
    handleServerEvent({ type: "stream-start", streamId: "s-kept", botName: "michael" } as never);
    handleServerEvent({ type: "stream-end", streamId: "s-kept", finalText: "done" } as never);
    handleServerEvent({ type: "turn-state", turns: [{ bot: "michael", clientMessageId: "local-2", messageId: "m", status: "received" }] } as never);
    assert.ok(getState().streams["s-kept"], "its own stream cards are left as they were");
    assert.equal(getState().delivery["local-2"].status, "received");
    assert.equal(getState().voiceLive, false, "and no audio is sent while recording");
    handleServerEvent({ type: "session", user: OWNER, voiceBots: [], voiceLive: true } as never);
    assert.equal(getState().voiceLive, true);
  });
});
