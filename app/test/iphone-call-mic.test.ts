/* ============================================================
   iphone-call-mic.test.ts — "MICROPHONE BLOCKED" on an iPhone that had
   granted the mic (Dana).

   Voice notes recorded fine; every call said BLOCKED. Two defects together:

   1. The note recorder declares navigator.audioSession.type = "playback"
      the moment the chat mounts, and the call never declared
      "play-and-record" before getUserMedia. WebKit applies the page's
      declared type ahead of an active capture, so iOS opened a
      playback-only session with no input device and getUserMedia rejected
      with NotAllowedError ("No AVAudioSessionCaptureDevice").
   2. voicemode.ts mapped EVERY getUserMedia error to "denied".

   The fake browser (helpers/webaudio-fake.ts, `iosAudioSession`) models
   (1) exactly: a capture opened while "playback" is declared rejects the
   way iOS does. On the base commit the first test below returns "denied".
   ============================================================ */

import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";

import { installVoiceBrowserEnv, FakeAudioContext } from "./helpers/webaudio-fake.js";

process.env.NODE_ENV = "development"; // see voice-layer.test.ts
const env = installVoiceBrowserEnv();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { act, create, createElement, installReactGlobal } = await import("../web/test-support/renderer.js");
installReactGlobal();
const { registerVoiceWs } = await import("../web/src/lib/voicebus.js");
const voicemode = await import("../web/src/lib/voicemode.js");
const { classifyMicError, openCallMic, primeVoiceAudio, startVoiceMode, stopVoiceMode, voiceStartError, CALL_AUDIO_CONSTRAINTS, IGNORE_ALL_KEY, callAudio, canIgnoreAll } =
  voicemode;
const audiosession = await import("../web/src/lib/audiosession.js");
const VoiceLayer = (await import("../web/src/components/voice/VoiceLayer.js")).default;
const { formatVoiceMicError } = await import("../src/websocket.js");

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const domErr = (name: string): DOMException => new DOMException(`test ${name}`, name);

let sent: Record<string, unknown>[] = [];

beforeEach(() => {
  sent = [];
  env.reset();
  audiosession.resetAudioSessionForTest();
  registerVoiceWs({ send: (p: Record<string, unknown>) => sent.push(p), sendBinary: () => {} } as never);
});

afterEach(async () => {
  await stopVoiceMode();
  registerVoiceWs(null);
});

describe("classifyMicError — only a real refusal is 'blocked'", () => {
  it("NotAllowedError / SecurityError are a refusal unless permission is granted", () => {
    for (const p of ["denied", "prompt", "unknown"] as const) {
      assert.equal(classifyMicError(domErr("NotAllowedError"), p), "denied", p);
      assert.equal(classifyMicError(domErr("SecurityError"), p), "denied", p);
    }
    assert.equal(classifyMicError(domErr("PermissionDeniedError"), "unknown"), "denied");
  });

  it("NotAllowedError with permission GRANTED is a capture failure (iOS 'No AVAudioSessionCaptureDevice')", () => {
    assert.equal(classifyMicError(domErr("NotAllowedError"), "granted"), "retry");
  });

  it("every other error is retried, never shown as blocked", () => {
    for (const name of ["NotReadableError", "OverconstrainedError", "NotFoundError", "AbortError", "TypeError", "InvalidStateError"]) {
      assert.equal(classifyMicError(domErr(name), "unknown"), "retry", name);
    }
    assert.equal(classifyMicError(new Error("boom"), "unknown"), "retry");
    assert.equal(classifyMicError(undefined, "unknown"), "retry");
  });
});

describe("openCallMic — one retry on the plainest request", () => {
  it("a rejected constraint set is retried once with audio:true", async () => {
    const calls: MediaStreamConstraints[] = [];
    const r = await openCallMic(async (c) => {
      calls.push(c);
      if (calls.length === 1) throw domErr("OverconstrainedError");
      return { getTracks: () => [] } as unknown as MediaStream;
    });
    assert.equal(r.ok, true);
    assert.equal(r.ok && r.retried, true);
    assert.deepEqual(calls, [{ audio: CALL_AUDIO_CONSTRAINTS }, { audio: true }]);
  });

  it("a real refusal is NOT retried (one prompt, not two)", async () => {
    let n = 0;
    const r = await openCallMic(async () => {
      n++;
      throw domErr("NotAllowedError");
    });
    assert.equal(n, 1);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.denied, true);
  });
});

describe("sound from other apps — his choice, off until he asks", () => {
  const withStore = async (v: string | null, fn: () => unknown) => {
    const was = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => (k === IGNORE_ALL_KEY ? v : null) } });
    try {
      await fn();
    } finally {
      if (was) Object.defineProperty(globalThis, "localStorage", was);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  };
  it("off or never set: exactly the request every call made before", async () => {
    for (const v of [null, "0"]) await withStore(v, () => assert.deepEqual(callAudio(), { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }));
  });
  it("on: everything this computer plays, asked as a wish, so a browser that cannot never fails the call", async () => {
    await withStore("1", async () => {
      const asked: MediaStreamConstraints[] = [];
      await openCallMic(async (c) => (asked.push(c), { getTracks: () => [] } as unknown as MediaStream));
      assert.deepEqual(asked, [{ audio: { ...CALL_AUDIO_CONSTRAINTS, echoCancellation: "all" } }]);
    });
  });
  it("a browser is taken at its word: it can, it cannot, or it will not say yet", async () => {
    const nav = globalThis.navigator, was = Object.getOwnPropertyDescriptor(nav, "mediaDevices");
    const g = globalThis as { InputDeviceInfo?: unknown }, had = g.InputDeviceInfo;
    const list = (...kinds: unknown[]) => Object.defineProperty(nav, "mediaDevices", { configurable: true, value: { enumerateDevices: async () => kinds.map((k) => ({ kind: "audioinput", getCapabilities: () => (k ? { echoCancellation: k } : {}) })) } });
    try {
      g.InputDeviceInfo = class {};
      list([true, false], [true, false, "remote-only", "all"]);
      assert.equal(await canIgnoreAll(), true);
      list([true, false, "remote-only"]);
      assert.equal(await canIgnoreAll(), false);
      list(null);
      assert.equal(await canIgnoreAll(), null);
      delete g.InputDeviceInfo;
      assert.equal(await canIgnoreAll(), false, "a browser that never says");
    } finally {
      if (had) g.InputDeviceInfo = had;
      if (was) Object.defineProperty(nav, "mediaDevices", was);
      else delete (nav as { mediaDevices?: unknown }).mediaDevices;
    }
  });
});

describe("startVoiceMode on an iPhone (iOS audio-session model)", () => {
  it("opens the mic after the note recorder declared 'playback' — the Dana bug", async () => {
    env.iosAudioSession = true;
    env.micPermission = "granted";
    // What Recorder.tsx does on mount: the resting declaration.
    audiosession.settleAudioSession();
    assert.equal(audiosession.audioSessionType(), "playback");

    const phase = await startVoiceMode("miriam");
    assert.equal(phase, "listening", `expected the call to open, got ${phase} (${voiceStartError()?.name})`);
    assert.equal(env.gumCalls.length, 1, "opened on the first try, no retry needed");
    assert.equal(audiosession.audioSessionType(), "play-and-record", "declared for capture while the call is live");

    await stopVoiceMode();
    assert.equal(audiosession.audioSessionType(), "playback", "handed back to playback when the call ends");
    assert.ok(env.micStreams[0].tracks.every((t) => t.stopped), "the call's mic tracks are released");
  });

  it("a real refusal shows BLOCKED, releases the session and logs the error name", async () => {
    env.iosAudioSession = true;
    env.micPermission = "denied";
    env.micErrors = ["NotAllowedError"];
    const phase = await startVoiceMode("miriam");
    assert.equal(phase, "denied");
    assert.equal(env.gumCalls.length, 1);
    assert.equal(audiosession.audioSessionType(), "playback");
    const log = sent.find((m) => m.type === "voice-mic-error");
    assert.ok(log, "the failure reaches the gateway");
    assert.equal(log.errName, "NotAllowedError");
    assert.equal(log.permission, "denied");
    assert.equal(log.retried, false);
  });

  it("a non-permission failure retries once, then says FAILED with the error name — not BLOCKED", async () => {
    env.micErrors = ["NotReadableError", "NotReadableError"];
    const phase = await startVoiceMode("miriam");
    assert.equal(phase, "idle");
    assert.equal(env.gumCalls.length, 2);
    assert.deepEqual(env.gumCalls[1], { audio: true });
    assert.equal(voiceStartError()?.name, "NotReadableError");
    const log = sent.find((m) => m.type === "voice-mic-error");
    assert.equal(log?.errName, "NotReadableError");
    assert.equal(log?.retried, true);
    assert.equal(log?.stage, "mic");
  });

  it("a failure the retry fixes is a working call", async () => {
    env.micErrors = ["OverconstrainedError"];
    assert.equal(await startVoiceMode("miriam"), "listening");
    assert.equal(sent.some((m) => m.type === "voice-mic-error"), false);
    assert.ok(sent.some((m) => m.type === "voice-start"));
  });
});

describe("the tap primes audio (iOS starts audio only from a gesture)", () => {
  it("primeVoiceAudio declares capture, opens and resumes the mic context, and the call adopts it", async () => {
    env.iosAudioSession = true;
    audiosession.settleAudioSession();
    primeVoiceAudio();
    assert.equal(audiosession.audioSessionType(), "play-and-record");
    const primed = FakeAudioContext.last;
    const before = FakeAudioContext.instances.length;
    assert.equal(await startVoiceMode("miriam"), "listening");
    assert.equal(FakeAudioContext.instances.length, before, "no second mic context after the await");
    assert.equal(primed.closed, false);
  });

  it("a primed tap that never becomes a call gives the session back", async () => {
    env.iosAudioSession = true;
    primeVoiceAudio();
    const primed = FakeAudioContext.last;
    await stopVoiceMode();
    assert.equal(primed.closed, true);
    assert.equal(audiosession.audioSessionType(), "playback");
  });
});

describe("audiosession — the note and the call do not undo each other", () => {
  it("the resting 'playback' waits until nobody holds the mic", () => {
    env.iosAudioSession = true;
    audiosession.claimCaptureSession("voice-call");
    audiosession.settleAudioSession(); // a recorder mounting mid-call
    assert.equal(audiosession.audioSessionType(), "play-and-record");
    audiosession.claimCaptureSession("voice-note");
    audiosession.releaseCaptureSession("voice-note");
    assert.equal(audiosession.audioSessionType(), "play-and-record", "the call still holds it");
    audiosession.releaseCaptureSession("voice-call");
    assert.equal(audiosession.audioSessionType(), "playback");
  });

  it("is a no-op where the API does not exist (Android, desktop)", () => {
    audiosession.claimCaptureSession("voice-call");
    audiosession.releaseCaptureSession("voice-call");
    assert.equal(audiosession.audioSessionType(), null);
  });
});

describe("the call screen", () => {
  async function mount(): Promise<{ text(): string; unmount(): Promise<void> }> {
    let root!: { unmount(): void; toJSON(): unknown };
    await act(async () => {
      root = create(createElement(VoiceLayer, { bot: "miriam", onExit: () => {} })) as never;
    });
    await act(async () => {
      await sleep(30);
    });
    return {
      text: () => JSON.stringify(root.toJSON()),
      unmount: async () => {
        await act(async () => root.unmount());
      },
    };
  }

  it("shows CALL FAILED with the error name for a non-permission failure", async () => {
    env.micErrors = ["NotReadableError", "NotReadableError"];
    const m = await mount();
    const t = m.text();
    assert.ok(t.includes("CALL FAILED TO START"), t);
    assert.ok(!t.includes("MICROPHONE BLOCKED"));
    assert.ok(t.includes("NotReadableError"));
    await m.unmount();
  });

  it("shows MICROPHONE BLOCKED only for a refusal", async () => {
    env.denyMic = true;
    const m = await mount();
    assert.ok(m.text().includes("MICROPHONE BLOCKED"));
    await m.unmount();
  });

  it("opens on an iPhone whose recorder declared playback", async () => {
    env.iosAudioSession = true;
    env.micPermission = "granted";
    audiosession.settleAudioSession();
    const m = await mount();
    const t = m.text();
    assert.ok(!t.includes("MICROPHONE BLOCKED") && !t.includes("CALL FAILED"), t.slice(0, 400));
    assert.ok(sent.some((x) => x.type === "voice-start"));
    await m.unmount();
  });
});

describe("gateway log line for a failed mic open", () => {
  it("keeps names and short tokens, drops anything else", () => {
    const line = formatVoiceMicError("dana", {
      errName: "NotAllowedError",
      stage: "mic",
      permission: "granted",
      audioSession: "play-and-record",
      retried: true,
      standalone: true,
    });
    assert.equal(
      line,
      "user=dana err=NotAllowedError stage=mic permission=granted audioSession=play-and-record retried=true standalone=true",
    );
    const hostile = formatVoiceMicError("x y", { errName: "Not Allowed\n[fake] line", stage: "evil", permission: 3, retried: "yes" });
    assert.equal(hostile, "user=? err=?");
  });
});
