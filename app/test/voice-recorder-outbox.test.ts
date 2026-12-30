/* ============================================================
   voice-recorder-outbox.test.ts — the Recorder, rendered.

   The engine tests (voice-outbox.test.ts) prove the queue keeps a note.
   This file proves the RECORDER uses it: that the component Omer actually
   taps writes the audio to disk BEFORE it opens a socket, and that when
   storage refuses the note it still falls back to sending it rather than
   dropping it on the floor.

   The ordering claim is checked the only way that cannot be faked: the
   fake /ui/voice-send asserts, from inside the request, that the note is
   already in IndexedDB. On the pre-outbox code it is not, so this file
   fails without the fix.
   ============================================================ */

import test from "node:test";
import assert from "node:assert/strict";
import { installFakeIndexedDb, type FakeIDBFactory } from "./helpers/indexeddb-fake.js";

process.env.NODE_ENV = "development";
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const DB = "ahi-voice-outbox";
const STORE = "notes";

// ── Platform ────────────────────────────────────────────────────────

(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

type Listener = () => void;
const hides = new Set<Listener>();
const hide = () => hides.forEach((f) => f());
const noopHost = {
  addEventListener: (_t: string, _f: Listener) => {},
  removeEventListener: (_t: string, _f: Listener) => {},
};
(globalThis as Record<string, unknown>).window = { ...noopHost };
(globalThis as Record<string, unknown>).document = {
  hidden: false,
  addEventListener: (t: string, f: Listener) => void (t === "visibilitychange" && hides.add(f)),
  removeEventListener: (_t: string, f: Listener) => void hides.delete(f),
};
const openedStreams: FakeStream[] = [];
Object.defineProperty(globalThis, "navigator", {
  value: {
    onLine: true,
    mediaDevices: {
      getUserMedia: async () => {
        const stream = new FakeStream();
        openedStreams.push(stream);
        return stream;
      },
    },
  },
  configurable: true,
  writable: true,
});

let alerts: string[] = [];
(globalThis as Record<string, unknown>).alert = (message: string) => alerts.push(message);

/** A clock the test drives, so a "long" recording takes no real time. */
const realNow = Date.now;
let clock = 1_759_000_000_000;
Date.now = () => clock;

class FakeTrack {
  stopped = false;
  kind = "audio";
  stop(): void {
    this.stopped = true;
  }
}

class FakeStream {
  tracks = [new FakeTrack()];
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
}

/** MediaRecorder, reduced to what Recorder.tsx touches. */
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported(mime: string): boolean {
    return mime === "audio/webm;codecs=opus";
  }
  static get last(): FakeMediaRecorder {
    const r = FakeMediaRecorder.instances[FakeMediaRecorder.instances.length - 1];
    assert.ok(r, "expected a MediaRecorder to have been created");
    return r;
  }

  state: "inactive" | "recording" | "paused" = "inactive";
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void | Promise<void>) | null = null;

  constructor(_stream: FakeStream, options?: { mimeType: string }) {
    this.mimeType = options?.mimeType ?? "audio/webm";
    FakeMediaRecorder.instances.push(this);
  }

  start(_timeslice?: number): void {
    this.state = "recording";
  }
  pause(): void {
    this.state = "paused";
  }
  resume(): void {
    this.state = "recording";
  }
  stop(): void {
    this.state = "inactive";
    void this.onstop?.();
  }
  /** One 250ms chunk of audio, as the browser would deliver it. */
  emit(bytes: number): void {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }
}

(globalThis as Record<string, unknown>).MediaRecorder = FakeMediaRecorder;

// ── Fake /ui/voice-send, which polices the ordering ─────────────────

let idb: FakeIDBFactory;
let uploads: Array<{ clientMessageId: string; bytes: number; diskAtRequest: number }> = [];
let sentTo: string[] = [];
let respond: { status: number; body?: unknown } | "throw" = { status: 200 };

(globalThis as Record<string, unknown>).fetch = async (_url: string, init: { body: FormData }) => {
  const audio = init.body.get("audio") as Blob;
  sentTo.push(String(init.body.get("bot") ?? init.body.get("agent")));
  uploads.push({
    clientMessageId: String(init.body.get("clientMessageId")),
    bytes: (await audio.arrayBuffer()).byteLength,
    diskAtRequest: idb.rawCount(DB, STORE),
  });
  if (respond === "throw") throw new TypeError("Failed to fetch");
  return {
    ok: respond.status >= 200 && respond.status < 300,
    status: respond.status,
    json: async () => (respond === "throw" ? {} : respond.body ?? {}),
  };
};

// ── Modules under test ──────────────────────────────────────────────

const { act, create, createElement, installReactGlobal } = await import(
  "../web/test-support/renderer.js"
);
installReactGlobal();
const store = await import("../web/src/store.js");
const db = await import("../web/src/lib/voice-outbox-db.js");
const engine = await import("../web/src/lib/voice-outbox.js");
const { recordingHere } = await import("../web/src/lib/releaseCheck.js");
const Recorder = (await import("../web/src/components/Recorder.js")).default;

const USER = { name: "Omer", userId: "omer", agents: ["michael"], admin: true };

function reset(): void {
  alerts = [];
  uploads = [];
  sentTo = [];
  respond = { status: 200 };
  clock = 1_759_000_000_000;
  FakeMediaRecorder.instances = [];
  openedStreams.length = 0;
  idb = installFakeIndexedDb();
  db.resetVoiceOutboxDb();
  engine.resetVoiceOutboxEngine();
  store.actions.loggedIn(USER);
  store.actions.setVoiceOutbox([]);
  store.actions.setVoiceOutboxWarning(null);
}

type Root = ReturnType<typeof create>;

function byLabel(root: Root, label: string) {
  return root.root
    .findAll(() => true)
    .filter((n) => typeof n.props === "object" && n.props !== null)
    .find((n) => n.props["aria-label"] === label);
}

async function click(root: Root, label: string): Promise<void> {
  const node = byLabel(root, label);
  assert.ok(node, `no control labelled "${label}"`);
  await act(async () => {
    (node.props.onClick as () => void)();
  });
}

/**
 * Record `seconds` of audio and press send. Returns once the component has
 * settled — which, with the outbox, is as soon as the note is on disk.
 */
async function recordAndSend(root: Root, seconds: number, chunkBytes = 600): Promise<void> {
  await click(root, "Record voice note");
  const recorder = FakeMediaRecorder.last;
  await act(async () => {
    recorder.emit(chunkBytes);
    clock += seconds * 1000;
  });
  await click(root, "Send voice note");
  // recorder.stop() runs an async onstop; let its microtasks drain.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
}

test.after(() => {
  Date.now = realNow;
  // A queued note retries FOREVER — that is the feature. Its pending timer
  // would also keep this process alive forever, so the last test must cancel
  // the engine's scheduling explicitly.
  engine.resetVoiceOutboxEngine();
});

test("the recorder writes the note to disk BEFORE it uploads", async () => {
  reset();
  respond = "throw"; // the network dies mid-upload, exactly as it did for Omer

  let root!: Root;
  await act(async () => {
    root = create(createElement(Recorder, { bot: "michael" }));
  });

  await recordAndSend(root, 360);

  assert.equal(uploads.length, 1, "the queued note should have been attempted");
  assert.equal(
    uploads[0].diskAtRequest,
    1,
    "THE ORDERING: the audio must already be in IndexedDB when the POST is made",
  );
  assert.equal(idb.rawCount(DB, STORE), 1, "and it must still be there after the POST failed");
  assert.equal(alerts.length, 0, "the outbox replaces the alert-and-drop — nothing is lost to alert about");

  // The mic is released and the composer is usable again immediately: the
  // recorder no longer waits on the network to finish.
  assert.ok(byLabel(root, "Record voice note"), "the recorder should be back to idle");
  const outboxed = store.getState().voiceOutbox;
  assert.equal(outboxed.length, 1, "the note must be visible in the outbox");
  assert.equal(outboxed[0].durationSec, 360);
  assert.equal(outboxed[0].bot, "michael");
  root.unmount();
});

test("a successful send leaves nothing behind", async () => {
  reset();
  let root!: Root;
  await act(async () => {
    root = create(createElement(Recorder, { bot: "michael" }));
  });

  await recordAndSend(root, 12);

  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].diskAtRequest, 1, "persisted first, even on the happy path");
  assert.equal(idb.rawCount(DB, STORE), 0, "a confirmed note is deleted");
  assert.equal(store.getState().voiceOutbox.length, 0);
  assert.equal(alerts.length, 0);
  root.unmount();
});

test("fail open: storage refuses the note, so the recorder sends it the old way", async () => {
  reset();
  let root!: Root;
  await act(async () => {
    root = create(createElement(Recorder, { bot: "michael" }));
  });
  idb.failWrites = true;

  await recordAndSend(root, 90);

  assert.equal(idb.rawCount(DB, STORE), 0, "nothing could be stored");
  assert.equal(uploads.length, 1, "a storage fault must NOT cost the recording — it still goes out");
  assert.equal(uploads[0].diskAtRequest, 0);
  assert.equal(uploads[0].bytes, 600, "the real audio was uploaded");
  assert.equal(alerts.length, 0, "the upload succeeded, so there is nothing to alert");
  assert.equal(
    store.getState().voiceOutboxWarning,
    engine.VOICE_STORAGE_WARNING,
    "but the user is told the safety net is off",
  );
  root.unmount();
});

test("fail open AND the network fails: he is told, and the note waits here for another try", async () => {
  reset();
  let root!: Root;
  await act(async () => {
    root = create(createElement(Recorder, { bot: "michael" }));
  });
  idb.failWrites = true;
  respond = "throw";

  await recordAndSend(root, 90);

  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /could not be sent/i);
  assert.equal(recordingHere(), true, "no reload comes under it");
  assert.equal(byLabel(root, "Record voice note"), undefined, "a new one does not take its place");

  respond = { status: 200 };
  await click(root, "Send voice note");
  await settle();
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1].clientMessageId, uploads[0].clientMessageId, "the same note, so it cannot arrive twice");
  assert.equal(uploads[1].bytes, 600);
  assert.ok(byLabel(root, "Record voice note"));
  assert.equal(recordingHere(), false);
  root.unmount();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
const mount = async (bot = "michael") => {
  let root!: Root;
  await act(async () => {
    root = create(createElement(Recorder, { bot }));
  });
  return root;
};
const say = async (root: Root, seconds: number, bytes = 600) => {
  await click(root, "Record voice note");
  await act(async () => {
    FakeMediaRecorder.last.emit(bytes);
    clock += seconds * 1000;
  });
};

test("the app goes to the background in the middle of a recording: the microphone goes, what he said stays", async () => {
  reset();
  const root = await mount();
  await say(root, 40);
  const doc = document as unknown as { hidden: boolean };
  doc.hidden = true;
  await act(async () => hide());
  await settle();
  doc.hidden = false;
  assert.ok(openedStreams[0].getTracks().every((t) => t.stopped));
  assert.equal(uploads.length, 0, "it is not sent without him");
  assert.equal(recordingHere(), true);
  await click(root, "Send voice note");
  await settle();
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].bytes, 600);
  root.unmount();
});

test("the box goes from the screen: the recording is there when he comes back, for the one he spoke to", async () => {
  reset();
  const first = await mount("michael");
  await say(first, 40);
  await act(async () => first.unmount());
  await settle();
  assert.equal(recordingHere(), true);
  const next = await mount("avi");
  assert.ok(JSON.stringify(next.toJSON()).includes("Michael"), "it says whose it is");
  await click(next, "Send voice note");
  await settle();
  assert.equal(uploads.length, 1);
  assert.equal(sentTo[0], "michael");
  await act(async () => next.unmount());
});

test("the microphone is taken away: what he said stays, and he can delete it", async () => {
  reset();
  const root = await mount();
  await say(root, 40);
  await act(async () => (openedStreams[0].getTracks()[0] as unknown as { onended: () => void }).onended());
  await settle();
  assert.equal(recordingHere(), true);
  await click(root, "Delete recording");
  assert.equal(recordingHere(), false);
  assert.equal(uploads.length, 0);
  assert.ok(byLabel(root, "Record voice note"));
  root.unmount();
});

test("somebody else signs in on this page: they do not see it, and it waits for the one who made it", async () => {
  reset();
  const root = await mount();
  await say(root, 40);
  await act(async () => (openedStreams[0].getTracks()[0] as unknown as { onended: () => void }).onended());
  await settle();
  await act(async () => store.actions.loggedIn({ ...USER, name: "Noa", userId: "noa" }));
  await act(async () => root.unmount());
  const theirs = await mount();
  assert.ok(byLabel(theirs, "Record voice note"));
  await act(async () => theirs.unmount());
  store.actions.loggedIn(USER);
  const his = await mount();
  await click(his, "Delete recording");
  assert.equal(recordingHere(), false);
  await act(async () => his.unmount());
});

test("a blip shorter than MIN_NOTE_MS is discarded, not queued", async () => {
  reset();
  let root!: Root;
  await act(async () => {
    root = create(createElement(Recorder, { bot: "michael" }));
  });

  await click(root, "Record voice note");
  const recorder = FakeMediaRecorder.last;
  await act(async () => {
    recorder.emit(4);
    clock += 100; // under the 400ms floor
  });
  await click(root, "Send voice note");
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });

  assert.equal(idb.rawCount(DB, STORE), 0, "an accidental tap must not fill the outbox");
  assert.equal(uploads.length, 0);
  assert.ok(byLabel(root, "Record voice note"));
  root.unmount();
});

test("the microphone is still released, and before the note is queued", async () => {
  reset();
  respond = "throw";
  let root!: Root;
  await act(async () => {
    root = create(createElement(Recorder, { bot: "michael" }));
  });

  await recordAndSend(root, 30);

  // Step 8's iOS fix must survive the outbox. The tracks are stopped inside
  // onstop, before the audio is handed anywhere — a leaked track keeps the
  // whole phone in communication audio, and now the handoff is a disk write
  // rather than a POST, the release must not have drifted after it.
  assert.equal(openedStreams.length, 1, "exactly one capture was opened");
  assert.ok(
    openedStreams[0].getTracks().every((t) => t.stopped),
    "the microphone was left open",
  );
  assert.equal(idb.rawCount(DB, STORE), 1, "and the note is queued");
  root.unmount();
});
