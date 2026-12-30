/* ============================================================
   voice-outbox.test.ts — the note must survive the network.

   THE BUG. The recorder built the audio in memory, POSTed it once, and on
   failure raised an alert() and let the Blob go out of scope. Omer lost a
   six-minute voice note that way twice in two weeks: the recording was
   perfect, the network wasn't, and there was nothing left to retry.

   So these tests are about one property and its edges: between "the user
   pressed send" and "the gateway confirmed it holds the audio", the note is
   on disk. Every case below fails on the pre-outbox code, because on the
   pre-outbox code nothing is ever written at all.

   The seams are the PLATFORM, not the app: a fake IndexedDB and a fake
   fetch. Nothing in web/src is parameterised for these tests.
   ============================================================ */

import test from "node:test";
import assert from "node:assert/strict";
import { installFakeIndexedDb, type FakeIDBFactory } from "./helpers/indexeddb-fake.js";

const DB = "ahi-voice-outbox";
const STORE = "notes";

// ── Platform globals the client code reaches for ────────────────────
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

type Listener = (ev?: unknown) => void;
const windowListeners = new Map<string, Set<Listener>>();
const documentListeners = new Map<string, Set<Listener>>();

function listenerHost(map: Map<string, Set<Listener>>) {
  return {
    addEventListener(type: string, fn: Listener) {
      const set = map.get(type) ?? new Set<Listener>();
      set.add(fn);
      map.set(type, set);
    },
    removeEventListener(type: string, fn: Listener) {
      map.get(type)?.delete(fn);
    },
  };
}

function fire(map: Map<string, Set<Listener>>, type: string): void {
  for (const fn of map.get(type) ?? []) fn();
}

(globalThis as Record<string, unknown>).window = listenerHost(windowListeners);
(globalThis as Record<string, unknown>).document = { hidden: false, ...listenerHost(documentListeners) };
// navigator.onLine is only ever read as "definitely offline"; Node's own
// navigator has no such property, so the code's default is already "try".
Object.defineProperty(globalThis, "navigator", {
  value: { onLine: true },
  configurable: true,
  writable: true,
});

// ── Fake /ui/voice-send ─────────────────────────────────────────────

interface Attempt {
  clientMessageId: string;
  bot: string;
  durationSec: string;
  bytes: number;
}

let attempts: Attempt[] = [];
/** Per-call scripted responses; the last entry repeats once exhausted. */
let script: Array<{ status: number; body?: unknown } | "throw"> = [];

async function recordAttempt(form: FormData): Promise<Attempt> {
  const audio = form.get("audio") as Blob;
  return {
    clientMessageId: String(form.get("clientMessageId")),
    bot: String(form.get("bot")),
    durationSec: String(form.get("durationSec")),
    bytes: (await audio.arrayBuffer()).byteLength,
  };
}

/** Who the gateway says is signed in, when the outbox asks again after a refusal (null = nobody asked yet). */
let sessionAnswers: { userId: string; name: string; agents: string[]; admin: boolean } | null = null;
let sessionChecks = 0;

(globalThis as Record<string, unknown>).fetch = async (url: string, init: { body: FormData }) => {
  if (url === "/ui/session") {
    sessionChecks++;
    return { ok: true, status: 200, json: async () => ({ user: sessionAnswers }) };
  }
  assert.equal(url, "/ui/voice-send", "the outbox must use the deployed voice endpoint");
  attempts.push({ ...(await recordAttempt(init.body)), as: init.body.get("as") === null ? undefined : String(init.body.get("as")) } as Attempt);
  const next = script.length > 1 ? script.shift()! : (script[0] ?? { status: 200 });
  if (next === "throw") throw new TypeError("Failed to fetch");
  return {
    ok: next.status >= 200 && next.status < 300,
    status: next.status,
    json: async () => next.body ?? {},
  };
};

// ── Modules under test (imported after the globals exist) ───────────

const store = await import("../web/src/store.js");
const db = await import("../web/src/lib/voice-outbox-db.js");
const outbox = await import("../web/src/lib/voice-outbox.js");

const USER = { name: "Omer", userId: "omer", agents: ["michael"], admin: true };

let idb: FakeIDBFactory;

function reset(scripted: typeof script = [{ status: 200 }]): void {
  attempts = [];
  script = scripted;
  windowListeners.clear();
  documentListeners.clear();
  idb = installFakeIndexedDb();
  db.resetVoiceOutboxDb();
  outbox.resetVoiceOutboxEngine();
  store.actions.loggedIn(USER);
  store.actions.setVoiceOutbox([]);
  store.actions.setVoiceOutboxWarning(null);
}

// A queued note retries forever — the feature, and also a timer that would
// hold this process open forever after the last case.
test.after(() => outbox.resetVoiceOutboxEngine());

/** A stand-in for a recording. `seconds` also sizes it, so the FIFO tests can
 *  tell the notes apart by their bytes on the wire. */
function note(seconds: number): Blob {
  return new Blob([new Uint8Array(seconds * 10)], { type: "audio/webm;codecs=opus" });
}

const onDisk = () => idb.rawCount(DB, STORE);
const queued = () => store.getState().voiceOutbox;

// ── 1. Persist BEFORE the upload ────────────────────────────────────

test("the note is on disk before any upload is attempted", async () => {
  reset(["throw"]); // the network is down for the whole test

  // enqueueVoiceNote is the only thing the recorder calls, and it does no
  // network I/O at all — so a note exists on disk with ZERO attempts made.
  const { id, persisted } = await outbox.enqueueVoiceNote("michael", note(360), 360);

  assert.equal(persisted, true, "a six-minute note must be accepted by storage");
  assert.equal(onDisk(), 1, "the recording was not written to IndexedDB");
  assert.equal(attempts.length, 0, "enqueue must not touch the network");

  const record = idb.rawGet(DB, STORE, id)!;
  assert.equal(record.bot, "michael");
  assert.equal(record.durationSec, 360);
  assert.equal(record.attempts, 0);
  assert.ok(record.blob instanceof Blob, "the audio itself must be stored, not a description of it");
  assert.equal((record.blob as Blob).size, 3600, "the stored blob is not the recording");
});

// ── 2. Deleted ONLY on confirmed receipt ────────────────────────────

test("a failed upload keeps the note; a 200 deletes it", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(360), 360);
  await outbox.drainVoiceOutbox();

  assert.equal(attempts.length, 1, "the queued note should have been attempted once");
  assert.equal(onDisk(), 1, "THE BUG: a failed upload must not lose the audio");
  assert.equal(queued()[0].state, "queued");
  assert.equal(queued()[0].attempts, 1, "the failure should be recorded against the note");

  script = [{ status: 200 }]; // network comes back
  await outbox.drainVoiceOutbox();

  assert.equal(onDisk(), 0, "a confirmed note must be deleted");
  assert.equal(queued().length, 0, "the outbox strip must empty out");
  assert.equal(attempts.length, 2);
  assert.equal(
    attempts[0].clientMessageId,
    attempts[1].clientMessageId,
    "a retry must reuse the note's id so the gateway can recognise the duplicate",
  );
});

test("a 5xx and a 401 are transient — the note stays queued, not failed", async () => {
  for (const status of [500, 503, 507, 429, 401]) {
    reset([{ status, body: { error: `HTTP ${status}` } }]);
    await outbox.enqueueVoiceNote("michael", note(12), 12);
    await outbox.drainVoiceOutbox();
    assert.equal(onDisk(), 1, `HTTP ${status} must keep the note`);
    assert.equal(queued()[0].state, "queued", `HTTP ${status} must not be treated as a refusal`);
  }
});

test("a 4xx refusal keeps the audio but stops auto-retrying", async () => {
  reset([{ status: 422, body: { error: "Could not decode audio" } }]);
  await outbox.enqueueVoiceNote("michael", note(30), 30);
  await outbox.drainVoiceOutbox();

  assert.equal(onDisk(), 1, "even a refused note is the user's audio — never auto-deleted");
  assert.equal(queued()[0].state, "failed");
  assert.equal(queued()[0].lastError, "Could not decode audio");

  // A refused note is not retried by later sweeps; only the button retries it.
  await outbox.drainVoiceOutbox();
  assert.equal(attempts.length, 1, "a permanently refused note must not be re-POSTed on every sweep");

  script = [{ status: 200 }];
  await outbox.retryVoiceNote(queued()[0].id);
  assert.equal(attempts.length, 2, "the Retry button must re-attempt the note");
  assert.equal(onDisk(), 0);
});

// ── 3. Survives a reload ────────────────────────────────────────────

test("the note survives a reload and sends itself on app open", async () => {
  reset(["throw"]);
  const { id } = await outbox.enqueueVoiceNote("michael", note(360), 360);
  await outbox.drainVoiceOutbox();
  assert.equal(onDisk(), 1);

  // ── The reload. Everything in memory goes: the engine's timers and
  // in-flight state, the module-level database handle, and the store's mirror
  // of the queue. Only IndexedDB persists, which is the whole point.
  //
  // (A real reload re-evaluates the modules; in-process the nearest honest
  // equivalent is to clear exactly the in-memory state a reload would clear.
  // The store's voiceOutbox is emptied by hand here because the module
  // singleton cannot be re-created — a reload would start it at [].)
  outbox.resetVoiceOutboxEngine();
  db.resetVoiceOutboxDb();
  store.actions.setVoiceOutbox([]);
  assert.equal(queued().length, 0, "the fresh session starts with an empty mirror");

  script = [{ status: 200 }];
  const teardown = outbox.initVoiceOutbox(); // what App.tsx does on mount
  await new Promise((r) => setTimeout(r, 5));

  assert.equal(onDisk(), 0, "the note did not survive the reload and send");
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].clientMessageId, id, "the same note, same id, after the reload");
  assert.equal(attempts[1].bytes, 3600, "the full six minutes of audio came back off disk");
  teardown();
});

test("connectivity returning drains the queue", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(20), 20);
  const teardown = outbox.initVoiceOutbox();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(attempts.length, 1, "the drain on app open should have tried once");

  script = [{ status: 200 }];
  fire(windowListeners, "online");
  await new Promise((r) => setTimeout(r, 5));

  assert.equal(onDisk(), 0, "the 'online' event must flush the outbox");
  teardown();

  // And the teardown really unsubscribes — a fired event after unmount does
  // nothing (an installed PWA mounts and unmounts across its lifetime).
  fire(windowListeners, "online");
  assert.equal(attempts.length, 2);
});

test("returning to the foreground drains the queue", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(20), 20);
  const teardown = outbox.initVoiceOutbox();
  await new Promise((r) => setTimeout(r, 5));
  const beforeResume = attempts.length;

  script = [{ status: 200 }];
  fire(documentListeners, "visibilitychange");
  await new Promise((r) => setTimeout(r, 5));

  assert.ok(attempts.length > beforeResume, "a resumed PWA performs no navigation — visibility is the signal");
  assert.equal(onDisk(), 0);
  teardown();
});

// ── 4. Oldest first ────────────────────────────────────────────────

test("queued notes upload oldest-first", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(1), 1);
  await outbox.enqueueVoiceNote("michael", note(2), 2);
  await outbox.enqueueVoiceNote("michael", note(3), 3);
  assert.equal(onDisk(), 3);
  assert.deepEqual(
    queued().map((n) => n.durationSec),
    [1, 2, 3],
    "the outbox strip must list them in recording order",
  );

  script = [{ status: 200 }];
  await outbox.drainVoiceOutbox();

  assert.deepEqual(
    attempts.map((a) => a.durationSec),
    ["1", "2", "3"],
    "the queue must drain in recording order",
  );
  assert.equal(onDisk(), 0);
});

test("a stalled oldest note is not overtaken by the notes behind it", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(1), 1);
  await outbox.enqueueVoiceNote("michael", note(2), 2);
  await outbox.drainVoiceOutbox();

  // The sweep STOPS at the first transient failure rather than skipping to
  // the next note: a queue that reorders itself under failure is not a queue,
  // and voice notes are usually one thought continued across several.
  assert.deepEqual(attempts.map((a) => a.durationSec), ["1"]);
  assert.equal(onDisk(), 2);
});

// ── 5. Storage errors must not block recording ─────────────────────

test("fail open: storage that refuses the note does not swallow it", async () => {
  reset([{ status: 200 }]);
  idb.failWrites = true;

  const result = await outbox.enqueueVoiceNote("michael", note(360), 360);

  assert.equal(result.persisted, false, "the caller must be told the queue did not take it");
  assert.equal(onDisk(), 0);
  assert.equal(attempts.length, 0, "enqueue still performs no I/O — the RECORDER falls back");
  assert.equal(
    store.getState().voiceOutboxWarning,
    outbox.VOICE_STORAGE_WARNING,
    "a device with no safety net must say so",
  );
  assert.ok(result.id, "the fallback upload still needs a clientMessageId");
});

test("fail open: a database that will not open at all", async () => {
  reset([{ status: 200 }]);
  idb.failOpen = true;

  const result = await outbox.enqueueVoiceNote("michael", note(30), 30);
  assert.equal(result.persisted, false);
  assert.equal(store.getState().voiceOutboxWarning, outbox.VOICE_STORAGE_WARNING);

  // And a drain against dead storage is a no-op, not a crash.
  await outbox.drainVoiceOutbox();
  assert.equal(attempts.length, 0);
});

test("an upload that throws is a try that failed for now: it is kept, waits again, and goes by itself", async () => {
  reset([{ status: 200 }]);
  const { id } = await outbox.enqueueVoiceNote("michael", note(20), 20), Form = globalThis.FormData;
  globalThis.FormData = class { constructor() { globalThis.FormData = Form; throw new Error("no memory"); } } as never;
  await outbox.drainVoiceOutbox();
  assert.equal(attempts.length, 0);
  assert.deepEqual(queued().map((v) => [v.id, v.state, v.attempts]), [[id, "queued", 1]]);
  assert.equal(onDisk(), 1);
  await new Promise((r) => setTimeout(r, 2_300)); // the usual retry
  assert.deepEqual(attempts.map((a) => a.clientMessageId), [id]);
  assert.equal(onDisk(), 0);
  assert.equal(queued().length, 0);
});

test("whatever breaks around an upload, no row stays \"sending\"", async () => {
  for (const status of [200, 400, 412, 500]) {
    reset([{ status }]);
    sessionAnswers = USER;
    const { id } = await outbox.enqueueVoiceNote("michael", note(20), 20), send = globalThis.fetch;
    // The device's storage stops answering while the note goes out.
    globalThis.fetch = (async (...a: Parameters<typeof fetch>) => { idb.failReads = idb.failWrites = true; return send(...a); }) as never;
    await outbox.drainVoiceOutbox().finally(() => (globalThis.fetch = send));
    assert.equal(attempts.length, 1);
    assert.deepEqual(queued().map((v) => [v.id, v.state]), [[id, "queued"]], String(status));
  }
});

// ── The WS echo: the second confirmation channel ────────────────────

test("the WS echo confirms a note whose HTTP response was lost", async () => {
  reset(["throw"]);
  const { id } = await outbox.enqueueVoiceNote("michael", note(360), 360);
  await outbox.drainVoiceOutbox();
  assert.equal(onDisk(), 1, "as far as the POST knows, it failed");

  // The gateway broadcasts the stored voice message BEFORE it responds
  // (src/dashboard.ts:1587), so this echo proves the audio is safe even
  // though the upload reported a network error.
  await outbox.confirmVoiceReceipt(id);

  assert.equal(onDisk(), 0, "an echoed clientMessageId is proof of receipt");
  assert.equal(queued().length, 0);

  script = [{ status: 200 }];
  await outbox.drainVoiceOutbox();
  assert.equal(attempts.length, 1, "a confirmed note must never be uploaded a second time");
});

test("an echo for somebody else's message leaves the queue alone", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(20), 20);
  await outbox.confirmVoiceReceipt("local-1759000000000-ab12cd"); // a text send
  await outbox.confirmVoiceReceipt("voice-9999999999999-zzzzzz"); // not ours
  assert.equal(onDisk(), 1);
});

test("a note confirmed mid-flight is not resurrected by its own failure", async () => {
  // The race the annotate() guard exists for: the echo lands and deletes the
  // record while the POST is still open, then the POST fails. Writing the
  // attempt count back blindly would re-create the note and send it again.
  reset([]);
  let releaseFetch!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  const realFetch = (globalThis as Record<string, unknown>).fetch as (...a: unknown[]) => unknown;
  (globalThis as Record<string, unknown>).fetch = async (url: string, init: { body: FormData }) => {
    attempts.push(await recordAttempt(init.body));
    await gate;
    throw new TypeError("Failed to fetch");
  };

  const { id } = await outbox.enqueueVoiceNote("michael", note(360), 360);
  const draining = outbox.drainVoiceOutbox();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(attempts.length, 1, "the POST should be in flight");

  await outbox.confirmVoiceReceipt(id); // the echo arrives first
  assert.equal(onDisk(), 0);

  releaseFetch();
  await draining;

  assert.equal(onDisk(), 0, "the failing POST must not resurrect a note the server already holds");
  (globalThis as Record<string, unknown>).fetch = realFetch;
});

// ── Ownership and idempotence ───────────────────────────────────────

test("a note is only drained for the user who recorded it", async () => {
  reset([{ status: 200 }]);
  await outbox.enqueueVoiceNote("michael", note(20), 20);

  store.actions.loggedIn({ ...USER, name: "Someone Else", userId: "other" });
  await outbox.drainVoiceOutbox();

  assert.equal(attempts.length, 0, "another user must not be able to send Omer's note");
  assert.equal(onDisk(), 1, "and it must still be there when he comes back");
  assert.equal(queued().length, 0, "nor should it appear in their outbox");

  store.actions.loggedIn(USER);
  await outbox.drainVoiceOutbox();
  assert.equal(onDisk(), 0);
});

test("logging out does not destroy a queued note", async () => {
  reset(["throw"]);
  await outbox.enqueueVoiceNote("michael", note(360), 360);
  await outbox.drainVoiceOutbox();
  const before = queued();
  assert.equal(before.length, 1);

  store.actions.loggedOut();

  assert.equal(onDisk(), 1, "the audio must outlive the session");
  //  review: the note is now a playable bubble in the thread, so the list must NOT outlive the
  // sign-out. Nobody signed in, and nobody else, sees or sends it; its owner gets it back.
  assert.deepEqual(queued(), [], "the next person at this device must not see it");
  await outbox.drainVoiceOutbox();
  assert.deepEqual(queued(), [], "nor with nobody signed in");
  assert.equal(attempts.length, 1, "and nothing more is sent");

  store.actions.loggedIn(USER);
  await outbox.drainVoiceOutbox();
  assert.equal(queued().length, 1, "its owner sees it again");
});

test("a note is not sent, confirmed, retried or deleted by anyone but its owner", async () => {
  reset([{ status: 200 }]);
  const { id } = await outbox.enqueueVoiceNote("michael", note(20), 20);

  store.actions.loggedOut();
  await outbox.drainVoiceOutbox();
  assert.equal(attempts.length, 0, "signed out: nothing leaves");

  store.actions.loggedIn({ ...USER, name: "Someone Else", userId: "other" });
  await outbox.confirmVoiceReceipt(id);
  await outbox.retryVoiceNote(id);
  await outbox.discardVoiceNote(id);
  assert.equal(onDisk(), 1, "another user can neither confirm away nor delete his recording");
  assert.equal(attempts.length, 0);

  // A recording with no owner on it is nobody's: kept, never shown, never sent.
  const raw = idb.rawGet(DB, STORE, id)!;
  await db.putVoiceNote({ ...raw, id: "voice-unowned", userId: undefined } as never);
  store.actions.loggedIn(USER);
  await outbox.drainVoiceOutbox();
  assert.deepEqual(attempts.map((a) => a.clientMessageId), [id]);
  assert.equal(onDisk(), 1, "the unowned one stays on disk");
  assert.deepEqual(queued(), []);
});

test("another tab signed in as someone else: the upload is refused, the note is kept for its owner and the session is checked again", async () => {
  reset([{ status: 412, body: { error: "This device is now signed in as someone else.", code: "wrong-user" } }]);
  sessionAnswers = { ...USER, name: "Someone Else", userId: "other" };
  sessionChecks = 0;
  const { id } = await outbox.enqueueVoiceNote("michael", note(20), 20);
  await outbox.drainVoiceOutbox();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal((attempts[0] as Attempt & { as?: string }).as, "omer", "the upload says whose note it is");
  assert.equal(sessionChecks, 1, "the session is checked again");
  assert.equal(store.getState().user?.userId, "other", "the tab now knows who is signed in");
  const record = idb.rawGet(DB, STORE, id)!;
  assert.equal(onDisk(), 1, "the recording stays");
  assert.deepEqual([record.failed, record.attempts], [undefined, 0], "not marked failed, and no attempt spent");
  assert.deepEqual(queued(), [], "and it is not in the other user's list");
  outbox.resetVoiceOutboxEngine();
  sessionAnswers = null;
});

test("overlapping drains never POST one note twice", async () => {
  reset([{ status: 200 }]);
  await outbox.enqueueVoiceNote("michael", note(20), 20);
  await Promise.all([
    outbox.drainVoiceOutbox(),
    outbox.drainVoiceOutbox(),
    outbox.drainVoiceOutbox(),
  ]);
  assert.equal(attempts.length, 1, "send + reconnect + online can all fire together");
  assert.equal(onDisk(), 0);
});

test("discard is the only path that destroys unsent audio", async () => {
  reset(["throw"]);
  const { id } = await outbox.enqueueVoiceNote("michael", note(20), 20);
  await outbox.drainVoiceOutbox();
  assert.equal(onDisk(), 1);

  await outbox.discardVoiceNote(id);
  assert.equal(onDisk(), 0);
  assert.equal(queued().length, 0);
});
