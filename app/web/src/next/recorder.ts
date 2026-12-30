/**
 * Recording a voice note. It belongs to the app, not to the message box, so he can walk through the places
 * while it runs. Everything after Send is the voice outbox's (lib/voice-outbox.ts): kept on the device first,
 * then sent, with the head start of lib/voice-live.ts.
 *
 * When the app goes to the background the recording is closed and KEPT: the phone gives the microphone back,
 * and what he said waits here for Send or Delete.
 *
 * A recording belongs to who made it. When somebody else signs in it stops and waits, in memory, for its owner;
 * nobody else sees it, plays it or sends it.
 */
import { claimCaptureSession, releaseCaptureSession, settleAudioSession } from "../lib/audiosession";
import { pauseVoice } from "../lib/nowplaying";
import { holdsReload, holdsReloadUntil, onUpdateWaits } from "../lib/releaseCheck";
import { startLiveUpload, type LiveUpload } from "../lib/voice-live";
import { drainVoiceOutbox, enqueueVoiceNote, mintVoiceNoteId, sendVoiceNote } from "../lib/voice-outbox";
import type { MessageAbout } from "../lib/types";
import { actions, getState } from "../store";
import { S, act, bottom, buzz, level, mmss, onUserLeaves, render, showLine, toast } from "./core";
import { ready } from "./setup";
import { tr } from "./tr";

const OWNER = "voice-note";
const MIN_MS = 400;

interface Rec {
  bot: string;
  owner: string;
  /** "held": closed because the app went to the background, or brought back after Delete. It can be sent or deleted, not continued. */
  state: "starting" | "on" | "paused" | "held" | "sending";
  id: string;
  mime: string;
  stream: MediaStream | null;
  recorder: MediaRecorder | null;
  live: LiveUpload | null;
  parts: Blob[];
  ms: number;
  since: number;
  levels: number[];
  meter: (() => number) | null;
  audio: AudioContext | null;
  /** What it answers, once he pressed Send: it stays with this recording however often it is tried. */
  about?: MessageAbout | null;
  /** On the device: from here it is the outbox's. */
  kept?: boolean;
}
let rec: Rec | null = null;
/** Recordings that wait their turn: their owner is not signed in, or another one is on the screen. */
const shelf: Rec[] = [];
/** Neither on the screen nor on the shelf for a moment: closing, going out, or deleted with Undo still there. */
const aside = new Set<Rec>();
// They are all in this page's memory only: no reload that nobody asked for comes under one (lib/releaseCheck.ts).
holdsReload((who) => [rec, ...shelf, ...aside].some((r) => r && (!who || r.owner === who)));
onUpdateWaits(render);
function shelve(r: Rec): void {
  aside.delete(r);
  r.state = "held";
  shelf.push(r);
  next();
}
/** The next one of his that waits is on the screen as soon as there is room for it. */
function next(): void {
  const i = rec ? -1 : shelf.findIndex((r) => r.owner === getState().user?.userId);
  if (i >= 0) rec = shelf.splice(i, 1)[0];
  render();
}
onUserLeaves(() => {
  const r = rec;
  rec = null;
  if (!r || r.state === "starting" || r.state === "sending") return; // one is dropped, the other is already going out as his
  r.ms = recMs(r);
  r.state = "held";
  aside.add(r);
  void close(r).then(() => {
    // No head start under another sign-in: the whole recording goes when he sends it.
    r.live?.stop();
    shelve(r);
  });
});
/** Who is signed in changed: what waited for them is back. */
export const userCame = () => next();
export const recording = () => rec;
export const recMs = (r: Rec) => r.ms + (r.state === "on" ? Date.now() - r.since : 0);

function pickOptions(): MediaRecorderOptions | undefined {
  const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
  // Speech: Opus at 32 kbps is what the gateway keeps anyway; AAC (iPhone) needs more for the same words.
  return mimeType ? { mimeType, audioBitsPerSecond: mimeType.includes("mp4") ? 64_000 : 32_000 } : undefined;
}
function freeMic(r: Rec): void {
  r.stream?.getTracks().forEach((t) => t.stop());
  r.stream = r.meter = null;
  void r.audio?.close().catch(() => {});
  r.audio = null;
  releaseCaptureSession(OWNER);
  level(0);
}
/** Close the recorder and wait for its last piece. */
function close(r: Rec): Promise<void> {
  r.ms = recMs(r);
  return new Promise<void>((done) => {
    const m = r.recorder;
    r.recorder = null;
    if (!m || m.state === "inactive") return done();
    m.onstop = () => done();
    setTimeout(done, 1500);
    try {
      m.stop();
    } catch {
      done();
    }
  }).then(() => freeMic(r));
}

async function start(bot: string): Promise<void> {
  const owner = getState().user?.userId;
  if (rec || !owner) return;
  if (getState().call) return toast(tr("You are on a call. Say it there, or end the call first."));
  pauseVoice();
  const r: Rec = (rec = { bot, owner, state: "starting", id: mintVoiceNoteId(), mime: "", stream: null, recorder: null, live: null, parts: [], ms: 0, since: 0, levels: [], meter: null, audio: null });
  render();
  claimCaptureSession(OWNER);
  try {
    // No call-style processing: with it on, Android moves the whole phone into call audio while recording.
    r.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    if (rec !== r) return freeMic(r);
    const m = (r.recorder = new MediaRecorder(r.stream, pickOptions()));
    r.mime = m.mimeType || "audio/webm";
    r.live = startLiveUpload(r.id, bot, r.mime);
    m.ondataavailable = (e) => {
      if (!e.data.size) return;
      r.parts.push(e.data);
      r.live?.push(e.data, recMs(r));
    };
    // The microphone going away by itself (unplugged, taken by a phone call) keeps what was said.
    r.stream.getTracks()[0].onended = () => void hold();
    m.start(250);
    r.since = Date.now();
    r.state = "on";
    meterOf(r);
    buzz(12);
  } catch (e) {
    const his = rec === r;
    if (his) rec = null;
    freeMic(r);
    r.live?.discard();
    if (his) toast((e as Error).name === "NotAllowedError" ? tr("The microphone is blocked. Allow it for AHI in this device's settings, then try again.") : tr("The microphone did not open. Close anything else that is using it and try again."));
  }
  render();
}
function meterOf(r: Rec): void {
  try {
    const ctx = (r.audio = new AudioContext()), an = ctx.createAnalyser(), buf = new Uint8Array(512);
    an.fftSize = 512;
    ctx.createMediaStreamSource(r.stream!).connect(an);
    r.meter = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      return Math.min(1, (peak / 128) * 2.2);
    };
  } catch {
    /* no meter on this device: the recording is the same, only the picture is still */
  }
}
/** Keep what was said and give the microphone back. */
async function hold(): Promise<void> {
  const r = rec;
  if (!r || (r.state !== "on" && r.state !== "paused")) return;
  r.ms = recMs(r);
  r.state = "held";
  await close(r);
  render();
}
document.addEventListener("visibilitychange", () => document.hidden && void hold());
settleAudioSession();

async function dropRecording(): Promise<void> {
  const r = rec;
  rec = null;
  if (!r) return;
  await close(r);
  r.live?.discard();
  next();
}
async function finishRecording(r = rec): Promise<void> {
  if (!r || r.state === "sending" || r.state === "starting") return;
  aside.add(r);
  try {
    await send(r);
  } catch (e) {
    // Broken off in the middle. If it is not on the device, it exists only here: it goes back to who made it.
    console.warn("[recorder] sending broke off:", e);
    if (rec === r) rec = null;
    if (r.kept) next();
    else backTo(r);
  } finally {
    aside.delete(r);
  }
}
/** It could not be sent and is nowhere else, so it goes back to him instead of being lost. */
function backTo(r: Rec): void {
  shelve(r);
  if (getState().user?.userId === r.owner) toast(rec === r ? tr("It could not be sent. The recording is still here.") : tr("One recording could not be sent. It is back after this one."));
}
async function send(r: Rec): Promise<void> {
  r.ms = recMs(r);
  if (r.ms < MIN_MS) return void dropRecording();
  r.state = "sending";
  if (r.about === undefined) {
    r.about = getState().abouts[r.bot] ?? null;
    if (r.about) actions.setAbout(r.bot, null);
  }
  const about = r.about ?? undefined;
  render();
  await close(r);
  const his = () => getState().user?.userId === r.owner;
  const go = await ready(r.bot, () => true, () => {
    // That very recording, wherever it waits by now; none when he deleted it.
    const i = shelf.indexOf(r);
    if (i >= 0) shelf.splice(i, 1);
    return i >= 0 || rec === r ? finishRecording(r) : undefined;
  });
  if (!go || !his()) {
    if (rec === r) rec = null;
    return shelve(r);
  }
  const blob = new Blob(r.parts, { type: r.mime }), sec = Math.max(1, Math.round(r.ms / 1000));
  // On the device before anything goes out: from here nothing can lose it.
  r.kept = (await enqueueVoiceNote(r.bot, blob, sec, r.id, about, r.owner)).persisted;
  if (rec === r) rec = null;
  buzz(8);
  next();
  bottom();
  if (r.kept) return holdsReloadUntil(drainVoiceOutbox());
  toast(tr("This device could not keep a copy. Keep the app open until it is sent."));
  // Its head start is spent on this try. Sent again it is the same note: if it did arrive after all, that adds nothing.
  r.live = null;
  const sent = await sendVoiceNote(r.bot, blob, sec, r.id, r.owner, about);
  if (!sent.ok) backTo(r);
}

act["rec-start"] = () => start(S.chat);
act["ask-rec"] = (d) => {
  showLine(d.x);
  return start(S.chat);
};
act["rec-pause"] = () => {
  const r = rec;
  if (r?.state === "on") {
    r.ms = recMs(r);
    r.state = "paused";
    r.recorder?.pause();
    level(0);
  } else if (r?.state === "paused") {
    r.since = Date.now();
    r.state = "on";
    r.recorder?.resume();
  }
};
act["rec-cancel"] = async () => {
  const r = rec;
  if (!r) return;
  if (r.state === "starting" || r.ms + (Date.now() - r.since) < MIN_MS) return dropRecording();
  r.ms = recMs(r);
  rec = null;
  aside.add(r);
  await close(r);
  let back = false;
  next();
  toast(tr("Recording deleted"), () => {
    back = true;
    shelve(r);
    if (rec !== r) toast(tr("It is back. You see it when this one is sent or deleted."));
  });
  setTimeout(() => {
    if (back) return;
    aside.delete(r);
    r.live?.discard();
  }, 5600);
};
act["rec-send"] = () => finishRecording();

/** Draws the sound as it comes in and keeps the clock; called by the recording row while it is on screen. */
export function drawRec(canvas: HTMLCanvasElement | null, clock: HTMLElement | null): void {
  const r = rec;
  if (!r) return;
  if (r.state === "on") {
    const v = r.meter?.() ?? 0;
    r.levels.push(v);
    if (r.levels.length > 120) r.levels.shift();
    level(v);
  }
  const t = mmss(recMs(r) / 1000);
  if (clock && clock.textContent !== t) clock.textContent = t;
  const g = canvas?.getContext("2d");
  if (!canvas || !g) return;
  const w = canvas.width, h = canvas.height, n = r.levels.length;
  g.clearRect(0, 0, w, h);
  g.strokeStyle = getComputedStyle(canvas).color;
  g.lineWidth = 3;
  g.lineCap = "round";
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const x = w - (n - i) * 4.4, a = Math.max(1, r.levels[i] * h * 0.42);
    if (x < 0) continue;
    g.moveTo(x, h / 2 - a);
    g.lineTo(x, h / 2 + a);
  }
  g.stroke();
}
