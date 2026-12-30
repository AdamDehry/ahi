/* ============================================================
   webaudio-fake.ts — the browser surface voice mode actually touches.

   The client audio code reaches the platform through a small, fixed set of
   globals: `AudioContext`, `AudioWorkletNode`, `navigator.mediaDevices`, and
   the window timers. Faking those is the entire test seam — no production
   code carries a test hook for this, and none needs to.

   The two things the fakes make OBSERVABLE are the two things the review found
   bugs in: whether the microphone was actually released, and where the
   playback clock had got to when the agent was cut off. So `currentTime` is
   writable and every track/context records whether it was stopped or closed.
   ============================================================ */

import { strict as assert } from "node:assert";

export interface FakeSource {
  buffer: unknown;
  startedAt: number | null;
  stopped: boolean;
  onended: (() => void) | null;
  connect(): FakeSource;
  start(when: number): void;
  stop(): void;
}

export interface FakeTrack {
  kind: string;
  stopped: boolean;
  stop(): void;
}

export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static reset(): void {
    FakeAudioContext.instances = [];
  }
  static get last(): FakeAudioContext {
    const c = FakeAudioContext.instances[FakeAudioContext.instances.length - 1];
    assert.ok(c, "expected an AudioContext to have been created");
    return c;
  }

  sampleRate: number;
  currentTime = 0;
  state: "running" | "suspended" | "closed" = "running";
  destination = {};
  resumeCalls = 0;
  closed = false;
  sources: FakeSource[] = [];

  /** The mic graph. Present because voice mode builds one on the same class. */
  audioWorklet = { addModule: async (): Promise<void> => {} };

  constructor(opts?: { sampleRate?: number }) {
    this.sampleRate = opts?.sampleRate ?? 48000;
    FakeAudioContext.instances.push(this);
  }

  async resume(): Promise<void> {
    this.resumeCalls++;
    if (this.state === "suspended") this.state = "running";
  }

  async close(): Promise<void> {
    this.closed = true;
    this.state = "closed";
  }

  /* ── Playback side ──────────────────────────────────────────────────── */

  createBuffer(_channels: number, length: number, sampleRate: number) {
    return {
      duration: length / sampleRate,
      length,
      sampleRate,
      getChannelData: () => new Float32Array(length),
    };
  }

  createBufferSource(): FakeSource {
    const src: FakeSource = {
      buffer: null,
      startedAt: null,
      stopped: false,
      onended: null,
      connect: () => src,
      start: (when: number) => {
        src.startedAt = when;
      },
      stop: () => {
        src.stopped = true;
      },
    };
    this.sources.push(src);
    return src;
  }

  /* ── Capture side ───────────────────────────────────────────────────── */

  createMediaStreamSource(): { connect(): unknown; disconnect(): void } {
    return { connect: () => ({}), disconnect: () => {} };
  }

  createGain(): { gain: { value: number }; connect(n: unknown): unknown } {
    return { gain: { value: 1 }, connect: (n: unknown) => n };
  }
}

export class FakeAudioWorkletNode {
  static instances: FakeAudioWorkletNode[] = [];
  port: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
  disconnected = false;

  constructor() {
    FakeAudioWorkletNode.instances.push(this);
  }
  connect(next: unknown): unknown {
    return next;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

export interface FakeMediaStream {
  tracks: FakeTrack[];
  getTracks(): FakeTrack[];
}

export function fakeMediaStream(): FakeMediaStream {
  const tracks: FakeTrack[] = [
    {
      kind: "audio",
      stopped: false,
      stop() {
        this.stopped = true;
      },
    },
  ];
  return { tracks, getTracks: () => tracks };
}

export interface VoiceBrowserEnv {
  /** Every stream handed out by getUserMedia, in order. */
  micStreams: FakeMediaStream[];
  /** getUserMedia will reject, as it does when the user blocks the mic. */
  denyMic: boolean;
  /** Errors for the next getUserMedia calls, one per call, by DOMException name. */
  micErrors: string[];
  /** The constraints of every getUserMedia call, in order. */
  gumCalls: MediaStreamConstraints[];
  /** What navigator.permissions reports for "microphone"; null = no Permissions API. */
  micPermission: "granted" | "denied" | "prompt" | null;
  /**
   * Model iOS WebKit's navigator.audioSession: present, and a capture opened
   * while the page declares "playback" fails with NotAllowedError "No
   * AVAudioSessionCaptureDevice" (MediaSessionManagerCocoa applies the page's
   * category override ahead of capture). Off = the API does not exist.
   */
  iosAudioSession: boolean;
  /** Every type the page declared, in order (iosAudioSession only). */
  audioSessionTypes: string[];
  reset(): void;
}

/**
 * Install the globals voice mode expects. Call BEFORE importing the modules
 * under test, so nothing captures an undefined constructor at module scope.
 */
export function installVoiceBrowserEnv(): VoiceBrowserEnv {
  const env: VoiceBrowserEnv = {
    micStreams: [],
    denyMic: false,
    micErrors: [],
    gumCalls: [],
    micPermission: null,
    iosAudioSession: false,
    audioSessionTypes: [],
    reset() {
      env.micStreams = [];
      env.denyMic = false;
      env.micErrors = [];
      env.gumCalls = [];
      env.micPermission = null;
      env.iosAudioSession = false;
      env.audioSessionTypes = [];
      audioSession.current = "auto";
      FakeAudioContext.reset();
      FakeAudioWorkletNode.instances = [];
    },
  };

  const g = globalThis as Record<string, unknown>;

  // Real timers, deliberately. The bug this harness exists for is a timeout
  // that was cancelled and never rescheduled; a mocked clock that fires on
  // demand would paper over exactly that, because the question is not "does
  // the callback run when fired" but "is a timer still armed at all".
  g.window = {
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => clearTimeout(id as unknown as NodeJS.Timeout),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms) as unknown as number,
    clearInterval: (id: number) => clearInterval(id as unknown as NodeJS.Timeout),
    // The call screen listens for pasted images (part six); nothing pastes here.
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.requestAnimationFrame = (fn: (t: number) => void) =>
    setTimeout(() => fn(Date.now()), 16) as unknown as number;
  g.cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as NodeJS.Timeout);

  g.AudioContext = FakeAudioContext;
  g.AudioWorkletNode = FakeAudioWorkletNode;
  const audioSession = { current: "auto" };
  const nav: Record<string, unknown> = {
    mediaDevices: {
      getUserMedia: async (constraints: MediaStreamConstraints): Promise<FakeMediaStream> => {
        env.gumCalls.push(constraints);
        if (env.denyMic) throw new DOMException("Permission denied", "NotAllowedError");
        const scripted = env.micErrors.shift();
        if (scripted) throw new DOMException(`scripted ${scripted}`, scripted);
        if (env.iosAudioSession && audioSession.current === "playback") {
          throw new DOMException("No AVAudioSessionCaptureDevice", "NotAllowedError");
        }
        const s = fakeMediaStream();
        env.micStreams.push(s);
        return s;
      },
    },
  };
  Object.defineProperty(nav, "audioSession", {
    enumerable: true,
    get: () =>
      env.iosAudioSession
        ? {
            get type() {
              return audioSession.current;
            },
            set type(v: string) {
              audioSession.current = v;
              env.audioSessionTypes.push(v);
            },
          }
        : undefined,
  });
  Object.defineProperty(nav, "permissions", {
    enumerable: true,
    get: () =>
      env.micPermission === null
        ? undefined
        : { query: async () => ({ state: env.micPermission }) },
  });
  g.navigator = nav;

  return env;
}
