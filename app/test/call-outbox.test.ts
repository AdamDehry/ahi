/** The record of a call stays on the device until the gateway answers for it, for the person who made the call only. */
import { strict as assert } from "node:assert";
import { beforeEach, mock, test } from "node:test";

const mem = new Map<string, string>();
let full = false;
(globalThis as any).localStorage = { getItem: (k: string) => mem.get(k) ?? null, removeItem: (k: string) => void mem.delete(k), key: () => null, length: 0, setItem: (k: string, v: string) => { if (full && k.startsWith("ahi.calls")) throw new Error("QuotaExceededError"); mem.set(k, v); } };
(globalThis as any).window = { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true };
const { actions } = await import("../web/src/store.js");
const { registerVoiceWs } = await import("../web/src/lib/voicebus.js");
const { callAnswered, flushCalls, keepCall, onLateCall } = await import("../web/src/lib/call-outbox.js");

const sent: any[] = [], late: string[] = [];
onLateCall((k, bot) => late.push(`${k} ${bot}`));
const as = (id: string) => { actions.loggedIn({ userId: id, name: id, agents: ["michael"], admin: false } as any); actions.setConnection("open"); };
beforeEach(() => { mem.clear(); full = false; sent.length = late.length = 0; mock.timers.reset(); registerVoiceWs({ send: (m: any) => void sent.push(m) } as any); as("omer"); });
const rec = { startedAt: 1, durationSec: 60, turns: 2, transcript: [] };
const kept = () => JSON.parse(mem.get("ahi.calls.unsaved") ?? "[]").map((e: any) => e.id);

test("saved is said only after the gateway says so, and then the device lets go of it", async () => {
  const k = keepCall("c1", "michael", rec);
  assert.deepEqual([sent.length, sent[0].type, sent[0].voiceStreamId, kept()], [1, "voice-session-record", "c1", ["c1"]]);
  callAnswered({ type: "voice-record-saved", voiceStreamId: "c1" });
  assert.equal(await k.soon, "saved");
  assert.deepEqual(kept(), []);
});
test("no answer: it says it waits, goes again by itself and on the next connection, and a late yes is told once", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const k = keepCall("c2", "michael", rec);
  mock.timers.tick(4_000);
  assert.equal(await k.soon, "waiting");
  mock.timers.tick(4_100);
  assert.equal(sent.length, 2, "again after a while");
  actions.setConnection("closed");
  mock.timers.tick(60_000);
  assert.equal(sent.length, 2, "not into a closed line");
  actions.setConnection("open");
  flushCalls();
  assert.equal(sent.length, 3);
  callAnswered({ type: "voice-record-saved", voiceStreamId: "c2" });
  callAnswered({ type: "voice-record-saved", voiceStreamId: "c2" });
  assert.deepEqual([late, kept()], [["saved michael"], []]);
});
test("someone else on the device never sends it, nor settles it; its owner still does", () => {
  void keepCall("c3", "michael", rec);
  as("dina");
  sent.length = 0;
  flushCalls();
  callAnswered({ type: "voice-record-saved", voiceStreamId: "c3" });
  assert.deepEqual([sent.length, kept()], [0, ["c3"]]);
  as("omer");
  flushCalls();
  assert.equal(sent.length, 1);
});
test("a refusal is told as one; a device with no room keeps it while the app is open and says so", async () => {
  full = true;
  const k = keepCall("c4", "michael", rec);
  assert.equal(k.kept, false);
  flushCalls();
  assert.equal(sent.length, 2, "still sent again");
  callAnswered({ type: "voice-record-refused", voiceStreamId: "c4" });
  assert.equal(await k.soon, "refused");
  sent.length = 0;
  flushCalls();
  assert.equal(sent.length, 0);
});
test("a record waits as long as it takes: days without a connection lose nothing, and what comes later does not push it out", () => {
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T10:00:00Z") });
  actions.setConnection("closed");
  void keepCall("c-old", "michael", rec);
  mock.timers.setTime(Date.parse("2026-12-28T10:00:00Z"));
  void keepCall("c-new", "michael", rec);
  assert.deepEqual(kept(), ["c-old", "c-new"]);
  sent.length = 0;
  actions.setConnection("open");
  flushCalls();
  assert.deepEqual(sent.map((s) => s.voiceStreamId), ["c-old", "c-new"]);
  callAnswered({ type: "voice-record-saved", voiceStreamId: "c-old" });
  assert.deepEqual(kept(), ["c-new"]);
  callAnswered({ type: "voice-record-saved", voiceStreamId: "c-new" });
});
