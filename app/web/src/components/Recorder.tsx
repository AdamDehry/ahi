import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { drainVoiceOutbox, enqueueVoiceNote, mintVoiceNoteId, sendVoiceNote } from "../lib/voice-outbox";
import { startLiveUpload, type LiveUpload } from "../lib/voice-live";
import { getState } from "../store";
import { IconMic, IconTrash, IconSend, IconPause, IconPlay } from "./icons";
import { holdsReload, holdsReloadUntil, onUpdateWaits, updateWaits } from "../lib/releaseCheck";
import { claimCaptureSession, releaseCaptureSession, settleAudioSession } from "../lib/audiosession";
import { t as translate, useT } from "../i18n";
import { BOT_LABELS } from "../lib/types";

type Phase = "idle" | "recording" | "paused" | "sending";

const MIN_NOTE_MS = 400; // ignore accidental blips

/** The recorders with a note in them. It is in this page's memory only: no reload that nobody asked for comes under it. */
const withNote = new Set<object>();
/**
 * Closed and not sent: the app went to the background, the box went from the screen, or it could not be sent and this
 * device kept no copy. It waits here, in this page's memory, until whoever made it sends it or deletes it. Nobody else sees it.
 */
interface Held { id: string; bot: string; owner?: string; live: LiveUpload | null; parts: Blob[]; mime: string; ms: number }
let held: Held[] = [];
const heldTold = new Set<() => void>();
const onHeld = (fn: () => void): (() => void) => (heldTold.add(fn), () => void heldTold.delete(fn));
function setHeld(next: Held[]): void {
  held = next;
  heldTold.forEach((fn) => fn());
}
holdsReload((who) => withNote.size > 0 || held.some((n) => !who || n.owner === who));

/** Send it. What could not go and is not on the device goes back to wait, and he is told. */
async function deliver(n: Held): Promise<void> {
  const sec = Math.max(1, Math.round(n.ms / 1000));
  let kept = false;
  try {
    const blob = new Blob(n.parts, { type: n.mime }); // a phone with no memory left fails here too, and then it is kept as well
    // The recording goes to disk BEFORE any network I/O. Everything after this line can fail (the network, the gateway,
    // the tab, the phone's battery) and the note is still there to send.
    kept = (await enqueueVoiceNote(n.bot, blob, sec, n.id, undefined, n.owner)).persisted;
    // The composer is free at once: the outbox strip owns the note now, and the gateway shows it in the thread once it has it.
    if (kept) return holdsReloadUntil(drainVoiceOutbox());
    // This device keeps no copy (full, private mode): one try from memory. The outbox strip carries the warning.
    n.live = null; // its head start is spent on this try; sent again it is the same note, so nothing arrives twice
    const sent = await sendVoiceNote(n.bot, blob, sec, n.id, n.owner);
    if (sent.ok) return;
    setHeld([...held, n]);
    alert(translate("media.voiceNoteKept", { error: sent.error }));
  } catch (e) {
    if (kept) return;
    setHeld([...held, n]);
    alert(translate("media.voiceNoteKept", { error: (e as Error)?.message || translate("media.errorWord") }));
  }
}

/**
 * iOS/WebKit audio-session control (Step 8 mic fix) lives in
 * lib/audiosession.ts now: the call claims the same session, and the two
 * must not undo each other. "play-and-record" only while the mic is open,
 * "playback" the instant it closes.
 */
const SESSION_OWNER = "voice-note";

function pickMime(): string {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

/**
 * Speech does not need music bitrates. The browser's default (about 128 kbps) made a 3-minute note
 * 2.9 MB to upload; the gateway stores notes at 32 kbps anyway. Opus at 32 kbps is that same quality in
 * a quarter of the bytes, and is kept as recorded (no second encode). AAC (iPhone) needs more for speech.
 */
function recorderOptions(): MediaRecorderOptions | undefined {
  const mimeType = pickMime();
  if (!mimeType) return undefined;
  return { mimeType, audioBitsPerSecond: mimeType.includes("mp4") ? 64_000 : 32_000 };
}

function formatTimer(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Composer voice recorder: TAP the mic →
 * recording starts immediately in the locked state. No hold/swipe
 * gestures. The active bar has FIXED positions:
 *
 *   [🗑 delete] [● Recording…] [0:MM] ……spacer…… [⏸/▶] [➤ send]
 *
 * Pause is a real icon toggle (⏸ ⇄ ▶) acting on the RECORDING
 * (MediaRecorder.pause/resume, 3d3 §4b); Send is pinned far right and
 * never moves as the timer grows.
 *
 * Send path (3d3 §4b, outbox): MediaRecorder (webm/opus) →
 * blob → IndexedDB (lib/voice-outbox.ts) → POST /ui/voice-send
 * (deployed) → durable voice media + Whisper transcript, broadcast with
 * the media attached — the note arrives in the thread as a playable
 * voice message over the WS.
 *
 * Head start: while recording, each slice also goes to the gateway
 * (lib/voice-live.ts), which holds it until Send or Delete. Send then
 * has only the last slice left to upload. One that is deleted, or too
 * short to send, is wiped there too. One cut off by the app going to
 * the background is closed and waits for Send or Delete.
 *
 * The recorder does NOT own the upload any more. It records, hands the
 * blob to the queue, and is immediately ready to record again; the queue
 * is what retries, and what survives a reload. The only upload still
 * made from here is the fail-open one, for a device whose storage will
 * not take the note at all.
 */
export default function Recorder({ bot, onPhase }: { bot: string; onPhase?: (recording: boolean) => void }) {
  const t = useT();
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const waits = useSyncExternalStore(onUpdateWaits, updateWaits);

  const phaseRef = useRef<Phase>("idle");
  const mediaRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  /** This recording's id, who made it, and its head start, from the first slice until it is sent or deleted. */
  const noteRef = useRef<{ id: string; bot: string; owner?: string; live: LiveUpload | null } | null>(null);
  const waiting = useSyncExternalStore(onHeld, () => held), me = getState().user?.userId, back = phase === "idle" ? waiting.find((n) => n.owner === me) : undefined;
  useEffect(() => void (phaseRef.current === "idle" && onPhase?.(!!back)), [back, phase, onPhase]);
  const holdRef = useRef<() => void>(() => {});
  /** The start that is wanted: one that waits for the microphone when the box goes is not any more. */
  const starting = useRef<object | null>(null);
  const startedAt = useRef(0);
  const pausedTotal = useRef(0);
  const pausedAt = useRef(0);

  const setPhaseBoth = useCallback(
    (p: Phase) => {
      phaseRef.current = p;
      if (p === "idle") withNote.delete(phaseRef);
      else withNote.add(phaseRef);
      setPhase(p);
      onPhase?.(p === "recording" || p === "paused");
    },
    [onPhase],
  );

  // timer tick
  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => setElapsed(Date.now() - startedAt.current - pausedTotal.current), 250);
    return () => clearInterval(timer);
  }, [phase]);

  function teardownAudio(): void {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        /* already stopped */
      }
    }
    recorderRef.current = null;
    mediaRef.current?.getTracks().forEach((track) => track.stop());
    mediaRef.current = null;
    releaseCaptureSession(SESSION_OWNER);
    // Still here = this recording was never sent: the gateway wipes what it was holding of it.
    noteRef.current?.live?.discard();
    noteRef.current = null;
  }

  async function start(): Promise<void> {
    if (phaseRef.current !== "idle" || starting.current) return;
    const mine = (starting.current = {}), owner = getState().user?.userId;
    let stream: MediaStream;
    claimCaptureSession(SESSION_OWNER);
    try {
      // Android: with echoCancellation/
      // noiseSuppression/autoGainControl on (the defaults), Android flips
      // the SYSTEM audio into VOICE_COMMUNICATION mode for the life of the
      // stream — that's the "everything sounds like speakerphone" effect.
      // A one-way voice note needs none of that call-oriented processing
      // (Whisper handles raw audio fine), so ask for plain media capture
      // and the phone stays in normal media mode even WHILE recording.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch {
      if (!withNote.size) releaseCaptureSession(SESSION_OWNER);
      if (starting.current !== mine) return;
      starting.current = null;
      alert(translate("media.micRequired"));
      return;
    }
    if (starting.current !== mine) {
      // Allowed after the box went: nobody is there to stop it, so it never begins.
      stream.getTracks().forEach((t) => t.stop());
      if (!withNote.size) releaseCaptureSession(SESSION_OWNER);
      return;
    }
    starting.current = null;
    mediaRef.current = stream;
    // The microphone going away by itself (unplugged, taken by a phone call) keeps what was said.
    stream.getTracks()[0].onended = () => holdRef.current();
    chunksRef.current = [];
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, recorderOptions());
      const id = mintVoiceNoteId();
      const note = (noteRef.current = { id, bot, owner, live: startLiveUpload(id, bot, recorder.mimeType || "audio/webm") });
      recorder.ondataavailable = (e) => {
        if (e.data.size <= 0) return;
        chunksRef.current.push(e.data);
        // Paused time is not recorded time; while paused no slice arrives, so the last figure stands.
        note.live?.push(e.data, Date.now() - startedAt.current - pausedTotal.current);
      };
      recorder.start(250); // chunked so nothing is lost on stop
    } catch (err) {
      // A recorder that cannot start must not keep the mic: a live track
      // left here holds the phone in communication mode, and on iOS can
      // make the next capture (a call) fail to open the mic at all.
      teardownAudio();
      alert(translate("media.notSupported", { reason: (err as Error).name || translate("media.errorWord") }));
      return;
    }
    recorderRef.current = recorder;

    startedAt.current = Date.now();
    pausedTotal.current = 0;
    setElapsed(0);
    setPhaseBoth("recording");
  }

  const cancel = useCallback(() => {
    if (phaseRef.current === "idle") return;
    chunksRef.current = [];
    teardownAudio();
    setPhaseBoth("idle");
  }, [setPhaseBoth]);

  /** Close it and give the microphone back; `then` gets all that was said. Once, however the recorder came to its end. */
  const close = useCallback((then: (n: Held) => Promise<void> | void) => {
    const recorder = recorderRef.current, note = noteRef.current;
    if (!recorder || !note || (phaseRef.current !== "recording" && phaseRef.current !== "paused")) return;
    const ms = (phaseRef.current === "paused" ? pausedAt.current : Date.now()) - startedAt.current - pausedTotal.current, parts = chunksRef.current, mime = recorder.mimeType || "audio/webm";
    if (ms < MIN_NOTE_MS) return cancel();
    // From here nothing may wipe its head start.
    noteRef.current = null;
    setPhaseBoth("sending");
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      // The mic goes BEFORE the upload starts: the phone must leave communication-audio mode the instant the
      // recording ends, not when the network round trip finishes.
      mediaRef.current?.getTracks().forEach((track) => track.stop());
      mediaRef.current = null;
      recorderRef.current = null;
      releaseCaptureSession(SESSION_OWNER);
      chunksRef.current = [];
      void Promise.resolve(then({ ...note, parts, mime, ms })).finally(() => setPhaseBoth("idle"));
    };
    recorder.onstop = end;
    // One that stopped by itself (the microphone was unplugged) says so no second time: what it had is here.
    if (recorder.state === "inactive") return end();
    setTimeout(end, 1500); // a phone that puts the page away may never say that it stopped
    try {
      recorder.stop();
    } catch {
      end();
    }
  }, [cancel, setPhaseBoth]);
  const finish = useCallback(() => close(deliver), [close]);
  /** Keep what was said, for Send or Delete later. */
  const hold = useCallback(() => close((n) => setHeld([...held, n])), [close]);
  holdRef.current = hold;
  const sendHeld = (n: Held) => {
    if (!held.includes(n)) return;
    setHeld(held.filter((x) => x !== n));
    setPhaseBoth("sending");
    void deliver(n).finally(() => setPhaseBoth("idle"));
  };
  const dropHeld = (n: Held) => {
    n.live?.discard();
    setHeld(held.filter((x) => x !== n));
  };

  function togglePause(): void {
    if (phaseRef.current === "recording") {
      pausedAt.current = Date.now();
      try {
        recorderRef.current?.pause();
      } catch {}
      setPhaseBoth("paused");
    } else if (phaseRef.current === "paused") {
      pausedTotal.current += Date.now() - pausedAt.current;
      try {
        recorderRef.current?.resume();
      } catch {}
      setPhaseBoth("recording");
    }
  }

  useEffect(() => () => {
    // One that is going out still ends by itself; one that was not sent waits for him, wherever he is in the app.
    starting.current = null;
    hold();
    if (phaseRef.current === "idle") teardownAudio();
  }, [hold]);

  // Baseline: declare "playback" on mount. A previous visit's capture can
  // leave WebKit's session sticky in communication mode across reloads —
  // claiming playback here resets the whole phone's audio to full quality.
  // Not while a call holds the mic, though: see settleAudioSession.
  useEffect(() => {
    settleAudioSession();
  }, []);

  // The app goes to the background mid-recording: iOS suspends the capture anyway, and a stream held while hidden keeps
  // the phone in communication mode. So it is closed there, and what he said is kept.
  useEffect(() => {
    const onHide = () => document.hidden && hold();
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [hold]);

  if (back) {
    return (
      <div className="recorder-strip" role="group" aria-label={t("media.heldFor", { name: BOT_LABELS[back.bot] ?? back.bot })}>
        <button type="button" className="composer-icon rec-cancel" onClick={() => dropHeld(back)} aria-label={t("media.deleteRecording")} title={t("common.delete")}>
          <IconTrash />
        </button>
        <span className="rec-dot paused" />
        <span className="rec-label">{t("media.heldFor", { name: BOT_LABELS[back.bot] ?? back.bot })}</span>
        <span className="mono-label rec-timer">{formatTimer(back.ms)}</span>
        <div className="rec-right">
          <button type="button" className="send-circle" onClick={() => sendHeld(back)} aria-label={t("media.sendVoiceNote")}>
            <IconSend />
          </button>
        </div>
      </div>
    );
  }

  if (phase === "idle") {
    return (
      <button
        type="button"
        className="composer-icon mic-live"
        title={t("media.recordTitle")}
        aria-label={t("media.recordLabel")}
        onClick={() => void start()}
      >
        <IconMic />
      </button>
    );
  }

  if (phase === "sending") {
    return (
      <div className="recorder-strip" aria-live="polite">
        <span className="rec-dot transcribing" />
        <span className="mono-label">{t("media.sendingVoiceNote")}</span>
      </div>
    );
  }

  // recording / paused — fixed layout (3d4):
  // [delete] [dot Recording…] [timer] …spacer… [pause/resume] [send]
  return (
    <div className="recorder-strip" aria-live="polite">
      <button type="button" className="composer-icon rec-cancel" onClick={cancel} aria-label={t("media.deleteRecording")} title={t("common.delete")}>
        <IconTrash />
      </button>
      <span className={`rec-dot${phase === "paused" ? " paused" : ""}`} />
      <span className="rec-label">{waits ? t("media.updateWaits") : phase === "paused" ? t("media.paused") : t("media.recording")}</span>
      <span className="mono-label rec-timer">{formatTimer(elapsed)}</span>
      <div className="rec-right">
        <button
          type="button"
          className="rec-icon-btn"
          onClick={togglePause}
          aria-label={phase === "paused" ? t("media.resumeRecording") : t("media.pauseRecording")}
          title={phase === "paused" ? t("media.resume") : t("media.pause")}
        >
          {phase === "paused" ? <IconPlay /> : <IconPause />}
        </button>
        <button type="button" className="send-circle" onClick={finish} aria-label={t("media.sendVoiceNote")}>
          <IconSend />
        </button>
      </div>
    </div>
  );
}
