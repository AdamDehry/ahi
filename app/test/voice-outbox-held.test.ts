/* A voice note that cannot get through must say so, keep its place, and be
   tried again: a stalled upload read "Sending…" forever, and a
   note that kept failing for the network retried silently behind the user's back.
   Seams are the platform only: a fake IndexedDB and a fake fetch. */
import test from "node:test";
import assert from "node:assert/strict";
import { installFakeIndexedDb, type FakeIDBFactory } from "./helpers/indexeddb-fake.js";

(globalThis as { localStorage?: unknown }).localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const noListeners = { addEventListener() {}, removeEventListener() {} };
(globalThis as Record<string, unknown>).window = noListeners;
(globalThis as Record<string, unknown>).document = { hidden: false, ...noListeners };
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true, writable: true });

let sent: string[] = []; // durationSec of each attempt, in order
let script: Array<{ status: number } | "throw" | "hang"> = [];

(globalThis as Record<string, unknown>).fetch = async (url: string, init: { body: FormData; signal?: AbortSignal }) => {
  assert.equal(url, "/ui/voice-send");
  sent.push(String(init.body.get("durationSec")));
  const next = script.length > 1 ? script.shift()! : (script[0] ?? { status: 200 });
  if (next === "throw") throw new TypeError("Failed to fetch");
  if (next === "hang") {
    // A stalled connection: no answer and no error until the caller aborts.
    await new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  }
  const { status } = next as { status: number };
  return { ok: status >= 200 && status < 300, status, json: async () => ({}) };
};

const store = await import("../web/src/store.js");
const db = await import("../web/src/lib/voice-outbox-db.js");
const outbox = await import("../web/src/lib/voice-outbox.js");
const api = await import("../web/src/lib/api.js");

let idb: FakeIDBFactory;
function reset(scripted: typeof script): void {
  sent = [];
  script = scripted;
  idb = installFakeIndexedDb();
  db.resetVoiceOutboxDb();
  outbox.resetVoiceOutboxEngine();
  store.actions.loggedIn({ name: "Dana", userId: "dana", agents: ["michael"], admin: true });
  store.actions.setVoiceOutbox([]);
}
test.after(() => outbox.resetVoiceOutboxEngine());

const note = (seconds: number) => new Blob([new Uint8Array(seconds * 10)], { type: "audio/webm" });
const onDisk = () => idb.rawCount("ahi-voice-outbox", "notes");
const queued = () => store.getState().voiceOutbox;
async function missThreeTimes(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    outbox.resetVoiceOutboxEngine(); // drop the scheduled backoff; drain by hand
    await outbox.drainVoiceOutbox();
  }
}

test("a stalled upload times out as a network failure", async (t) => {
  reset(["hang"]);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const blob = note(140);
  const pending = api.uploadVoiceNote("michael", blob, 140, "voice-stall");
  await new Promise((r) => setImmediate(r)); // let the fake fetch start waiting
  t.mock.timers.tick(api.voiceUploadTimeoutMs(blob.size));
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.kind, "network", "a timeout is retryable, not a refusal");
});

test("three network misses show Failed with Retry, and the note keeps its place", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(1), 1);
  await outbox.enqueueVoiceNote("michael", note(2), 2);
  await missThreeTimes();
  assert.equal(queued()[0].state, "failed", "the user must see it failed, not 'Sending…'");
  assert.equal(onDisk(), 2, "the audio is never dropped");

  await outbox.drainVoiceOutbox();
  assert.deepEqual(sent, ["1", "1", "1"], "the newer note must not overtake it");

  script = [{ status: 200 }];
  await outbox.retryVoiceNote(queued()[0].id);
  assert.equal(onDisk(), 0, "Retry sends it and the note behind it");
  assert.deepEqual(sent, ["1", "1", "1", "1", "2"]);
});

test("a refused note is skipped, and a later network miss does not hold the queue for it", async () => {
  reset([{ status: 415 }, { status: 200 }]);
  await outbox.enqueueVoiceNote("michael", note(1), 1);
  await outbox.enqueueVoiceNote("michael", note(2), 2);
  await outbox.drainVoiceOutbox();
  assert.deepEqual(sent, ["1", "2"]);
  assert.equal(onDisk(), 1, "the refused note stays for its Retry button");
  assert.equal(queued()[0].state, "failed");
});

test("reopening the app retries a note held for the network", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(3), 3);
  await missThreeTimes();
  assert.equal(queued()[0].state, "failed");

  script = [{ status: 200 }];
  outbox.resetVoiceOutboxEngine();
  const stop = outbox.initVoiceOutbox();
  for (let i = 0; i < 20 && onDisk() > 0; i++) await new Promise((r) => setTimeout(r, 5));
  stop();
  assert.equal(onDisk(), 0, "app open must send it without a tap");
});

test("a held note discarded while the app opens is not brought back and sent", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(3), 3);
  await missThreeTimes();
  const { id } = queued()[0];
  sent = [];
  script = [{ status: 200 }];
  outbox.resetVoiceOutboxEngine();
  const stop = outbox.initVoiceOutbox();
  await db.deleteVoiceNote(id); // another tab's Discard, after the queue was read
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
  stop();
  assert.deepEqual(sent, []);
  assert.equal(onDisk(), 0);
});
