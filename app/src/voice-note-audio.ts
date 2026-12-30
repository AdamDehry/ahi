/**
 * Voice notes sent from the app: get the recording into the stored format (OGG/Opus) quickly, and
 * transcribe a long note in pieces side by side instead of in one slow pass.
 *
 * Measured on a 3-minute note: re-encoding took 3.4 s and repackaging the same Opus audio 0.2 s;
 * one transcription pass took about 3.8 s and six pieces cut at pauses about 1.3 s, with the same words.
 */
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { probeDurationSec } from "./media-store.js";
import { transcribable, transcribeAudio } from "./voice-in.js";

const exec = promisify(execFile);
// Found on PATH unless pinned: installs on Mac and Windows have no /usr/bin, and ffmpeg is not bundled.
const FFMPEG_BIN = process.env.FFMPEG_BIN || "ffmpeg";
let ffmpegHere: boolean | undefined;
/** Whether this computer has ffmpeg. Asked once. Without it a note is kept as the browser recorded it. */
export const hasFfmpeg = (): boolean => (ffmpegHere ??= spawnSync(FFMPEG_BIN, ["-version"], { stdio: "ignore", timeout: 10_000, windowsHide: true }).status === 0);

/** A voice note as it is stored: OGG/Opus, or the browser's own recording where there is no ffmpeg. */
export interface StoredVoice {
  audioBuffer: Buffer;
  durationSec?: number;
  mime: string;
  ext: string;
}
const OGG = { mime: "audio/ogg", ext: "ogg" };

/** Every ffmpeg call has a deadline: a recording that hangs the tool must not hang the gateway. */
const CONVERT_TIMEOUT_MS = 120_000;
const WINDOW_TIMEOUT_MS = 20_000;
const ffmpegRun = (args: string[], timeout: number) => exec(FFMPEG_BIN, args, { timeout, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024 });

/**
 * At most `limit` of the given jobs run at once, across everyone who shares the gate. Two gates, both
 * gateway-wide: a 25 MB upload can be 100 minutes of speech, which unbounded would be 200 ffmpeg
 * processes and 200 transcription calls for one note.
 */
function gate(limit: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (job) => {
    if (running >= limit) await new Promise<void>((go) => waiting.push(go));
    running++;
    try {
      return await job();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}
/** How anything that is not already Opus is encoded for storing. */
const OPUS_ENCODE = ["-acodec", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1"];
const pauseWindowGate = gate(4);
const transcribeGate = gate(8);

/** Notes up to this long are transcribed in one pass. */
const SINGLE_PASS_MAX_SEC = 45;
export const PIECE_TARGET_SEC = 30;
/** One transcription call's deadline; a long note's pieces are each well inside it. */
const TRANSCRIBE_TIMEOUT_MS = 90_000;

export class VoiceTranscodeError extends Error {
  constructor() {
    super("Couldn't process that recording — try again");
    this.name = "VoiceTranscodeError";
  }
}

function extFromMime(mime: string): string {
  const m = mime.split(";")[0].trim().toLowerCase();
  if (m.includes("webm")) return "webm";
  if (m.includes("ogg") || m.includes("opus")) return "ogg";
  if (m.includes("mp4") || m.includes("m4a") || m.includes("aac")) return "m4a";
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  if (m.includes("wav")) return "wav";
  return "bin";
}

/** The recording is already Opus (what Chrome and Android record): its container names the codec up front. */
export function isOpus(input: Buffer): boolean {
  const head = input.subarray(0, 4096);
  return head.includes("A_OPUS") || head.includes("OpusHead");
}

/**
 * A browser recording as the OGG/Opus the app stores and plays. Opus audio is repackaged as it is (fast,
 * and no second lossy encode); anything else (an iPhone records AAC) is encoded as before. On a computer
 * without ffmpeg the recording is kept as it is, when the transcriber can read it.
 */
export async function toStoredVoice(input: Buffer, mime: string): Promise<StoredVoice> {
  const plain = mime.split(";")[0].trim().toLowerCase();
  if (!hasFfmpeg() && transcribable(plain)) return { audioBuffer: input, mime: plain, ext: extFromMime(plain) };
  const dir = await mkdtemp(join(tmpdir(), "ahi-pwa-voice-"));
  const inputPath = join(dir, `input.${extFromMime(mime)}`);
  const outputPath = join(dir, "voice.ogg");
  const ffmpeg = (codec: string[]) => ffmpegRun(["-y", "-hide_banner", "-loglevel", "error", "-i", inputPath, "-vn", ...codec, outputPath], CONVERT_TIMEOUT_MS);
  try {
    await writeFile(inputPath, input);
    const copied = isOpus(input) && (await ffmpeg(["-c:a", "copy"]).then(() => true, () => false));
    if (!copied) {
      try {
        await ffmpeg(OPUS_ENCODE);
      } catch (err) {
        const first8 = input.subarray(0, 8).toString("hex").toUpperCase().replace(/(..)/g, "$1 ").trim();
        console.error(`[voice-note] convert failed raw.length=${input.length} mime=${mime || "unknown"} first8=${first8 || "empty"}:`, (err as Error).message);
        throw new VoiceTranscodeError();
      }
    }
    const [audioBuffer, durationSec] = await Promise.all([readFile(outputPath), probeDurationSec(outputPath)]);
    return { audioBuffer, durationSec, ...OGG };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface Pause {
  /** Middle of the pause, in seconds. */
  at: number;
  /** How long the pause lasts, in seconds. */
  len: number;
}

/** Where a cut would fall with no regard for pauses: about every `target` seconds, no sliver at the end. */
function cutTargets(totalSec: number, target: number): number[] {
  const at: number[] = [];
  for (let t = target; t < totalSec - target / 2; t += target) at.push(t);
  return at;
}

/** How far a cut may move to land on a pause, in seconds either way. */
export const PAUSE_WINDOW_SEC = 6;

/**
 * Where to cut a long note: about every `target` seconds, at the longest pause near that point. With no
 * pause nearby there is no cut there and the piece runs on to the next one, so a word is never split.
 */
export function planCuts(totalSec: number, pauses: Pause[], target = PIECE_TARGET_SEC): number[] {
  return cutTargets(totalSec, target).flatMap((at) => {
    const pause = pauses.filter((p) => Math.abs(p.at - at) <= PAUSE_WINDOW_SEC).sort((a, b) => b.len - a.len)[0];
    return pause ? [pause.at] : [];
  });
}

/** The pauses ffmpeg's silence detector reported, on the clock of the whole file (`from` = where it started listening). */
function pausesIn(log: string, from: number): Pause[] {
  return [...log.matchAll(/silence_start: ([\d.]+)[\s\S]*?silence_end: ([\d.]+)/g)].map((m): Pause => {
    const start = Number(m[1]), end = Number(m[2]);
    return { at: from + (start + end) / 2, len: end - start };
  });
}

/**
 * The pauses near each place a cut would fall. Only those few seconds are decoded, each window in its
 * own ffmpeg at once: about 0.1 s for a 3-minute note, against 0.7 s to listen through all of it.
 */
async function findPauses(filePath: string, totalSec: number): Promise<Pause[]> {
  const windows = cutTargets(totalSec, PIECE_TARGET_SEC).map((at) => pauseWindowGate(async () => {
    const from = Math.max(0, at - PAUSE_WINDOW_SEC);
    // silencedetect reports on stderr; the null output means nothing is written.
    const { stderr } = await ffmpegRun(["-hide_banner", "-nostats", "-ss", String(from), "-t", String(PAUSE_WINDOW_SEC * 2), "-i", filePath, "-af", "silencedetect=noise=-32dB:d=0.2", "-f", "null", "-"], WINDOW_TIMEOUT_MS);
    return pausesIn(String(stderr), from);
  }));
  return (await Promise.all(windows)).flat();
}

export type Transcribe = (audio: Buffer, mime: string, signal?: AbortSignal, opts?: { quiet?: boolean }) => Promise<{ text: string }>;

/** One transcription call, inside the shared gate and its deadline. */
const heard = (transcribe: Transcribe, audio: Buffer, mime = OGG.mime) => transcribeGate(async () => (await transcribe(audio, mime, AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS))).text.trim());

/**
 * One piece of a recording that has NOT been sent yet: the same gate and deadline, one more try, stopped
 * the moment the recording is deleted (`signal`), and nothing of its words written to the log.
 */
export function heardUnsent(audio: Buffer, signal: AbortSignal, transcribe: Transcribe = transcribeAudio): Promise<string> {
  const once = () => transcribeGate(async () => (await transcribe(audio, "audio/ogg", AbortSignal.any([signal, AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS)]), { quiet: true })).text.trim());
  return once().catch((err) => {
    if (signal.aborted) throw err;
    return once();
  });
}

/* ── A recording that is still growing (src/voice-live.ts) ─────────────────────────────────────────────
   Everything below works on memory only: ffmpeg reads the audio on its input and writes its result on its
   output, so no part of an unsent recording is ever written to this machine's disk. */

const liveFfmpegGate = gate(4);
const PIPE_TIMEOUT_MS = 30_000;

/** ffmpeg over pipes: `input` in, the muxed result (or, with `wantLog`, what it reported) out. */
function ffmpegPipe(args: string[], input: Buffer, signal?: AbortSignal, wantLog = false): Promise<Buffer> {
  return liveFfmpegGate(() => new Promise<Buffer>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("AbortError: recording deleted"));
    const proc = spawn(FFMPEG_BIN, ["-hide_banner", "-nostats", ...(wantLog ? [] : ["-loglevel", "error"]), "-i", "pipe:0", ...args], { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const log: Buffer[] = [];
    const stop = () => proc.kill("SIGKILL");
    const deadline = setTimeout(stop, PIPE_TIMEOUT_MS);
    signal?.addEventListener("abort", stop, { once: true });
    proc.stdout.on("data", (d: Buffer) => out.push(d));
    proc.stderr.on("data", (d: Buffer) => log.push(d));
    // ffmpeg stops reading once it has what it was asked for: the rest of the write is refused, by design.
    proc.stdin.on("error", () => {});
    proc.on("error", reject);
    proc.on("close", (code) => {
      clearTimeout(deadline);
      signal?.removeEventListener("abort", stop);
      if (code === 0) resolve(Buffer.concat(wantLog ? log : out));
      else reject(new Error(signal?.aborted ? "AbortError: recording deleted" : `ffmpeg ended with ${code ?? "a signal"}`));
    });
    proc.stdin.end(input);
  }));
}

/** How long an OGG/Opus file is, read from its last page (no tool run). 0 when it holds no audio. */
export function oggOpusSeconds(ogg: Buffer): number {
  const last = ogg.lastIndexOf("OggS");
  const head = ogg.indexOf("OpusHead");
  if (last < 0 || head < 0 || last + 14 > ogg.length) return 0;
  const samples = Number(ogg.readBigInt64LE(last + 6));
  const preSkip = head + 12 <= ogg.length ? ogg.readUInt16LE(head + 10) : 0;
  return Math.max(0, (samples - preSkip) / 48_000);
}

/**
 * Everything from `fromSec` to the end of what has arrived so far, as OGG/Opus. Opus audio (Chrome,
 * Android) is copied; anything else (an iPhone records AAC) is copied out first and then encoded, so the
 * part already handled is never decoded again.
 */
export async function restAsOgg(raw: Buffer, fromSec: number, signal?: AbortSignal): Promise<{ ogg: Buffer; durationSec: number }> {
  const from = fromSec > 0 ? ["-ss", fromSec.toFixed(3)] : [];
  const ogg = isOpus(raw)
    ? await ffmpegPipe([...from, "-vn", "-c:a", "copy", "-f", "ogg", "pipe:1"], raw, signal)
    : await ffmpegPipe(["-vn", ...OPUS_ENCODE, "-f", "ogg", "pipe:1"], await ffmpegPipe([...from, "-vn", "-c:a", "copy", "-f", "matroska", "pipe:1"], raw, signal), signal);
  return { ogg, durationSec: oggOpusSeconds(ogg) };
}

/** The first `sec` seconds of an OGG/Opus buffer, copied. */
export function headOfOgg(ogg: Buffer, sec: number, signal?: AbortSignal): Promise<Buffer> {
  return ffmpegPipe(["-t", sec.toFixed(3), "-c:a", "copy", "-f", "ogg", "pipe:1"], ogg, signal);
}

/** The longest pause within the window around `atSec` (the same rule a finished note is cut by), or null. */
export async function pauseNear(ogg: Buffer, atSec: number, signal?: AbortSignal): Promise<Pause | null> {
  const from = Math.max(0, atSec - PAUSE_WINDOW_SEC);
  const window = await ffmpegPipe(["-ss", from.toFixed(3), "-t", String(PAUSE_WINDOW_SEC * 2), "-c:a", "copy", "-f", "ogg", "pipe:1"], ogg, signal);
  const log = await ffmpegPipe(["-af", "silencedetect=noise=-32dB:d=0.2", "-f", "null", "-"], window, signal, true);
  return pausesIn(log.toString(), from).filter((p) => Math.abs(p.at - atSec) <= PAUSE_WINDOW_SEC).sort((a, b) => b.len - a.len)[0] ?? null;
}

/** Several OGG/Opus pieces, in order, as one file. Used once a note has been sent, so it may use the disk. */
export async function joinOgg(pieces: Buffer[]): Promise<StoredVoice> {
  const dir = await mkdtemp(join(tmpdir(), "ahi-pwa-voice-"));
  try {
    const names = await Promise.all(pieces.map(async (piece, i) => {
      const name = `piece-${String(i).padStart(4, "0")}.ogg`;
      await writeFile(join(dir, name), piece);
      return name;
    }));
    await writeFile(join(dir, "list.txt"), names.map((n) => `file '${n}'`).join("\n"));
    const out = join(dir, "voice.ogg");
    await ffmpegRun(["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(dir, "list.txt"), "-c:a", "copy", out], CONVERT_TIMEOUT_MS);
    const [audioBuffer, durationSec] = await Promise.all([readFile(out), probeDurationSec(out)]);
    return { audioBuffer, durationSec, ...OGG };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function inPieces(ogg: Buffer, durationSec: number, transcribe: Transcribe): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ahi-voice-pieces-"));
  try {
    const whole = join(dir, "whole.ogg");
    await writeFile(whole, ogg);
    const cuts = planCuts(durationSec, await findPauses(whole, durationSec));
    if (!cuts.length) return heard(transcribe, ogg);
    await ffmpegRun(["-y", "-hide_banner", "-loglevel", "error", "-i", whole, "-c", "copy", "-f", "segment", "-reset_timestamps", "1", "-segment_times", cuts.map((c) => c.toFixed(2)).join(","), join(dir, "piece-%03d.ogg")], CONVERT_TIMEOUT_MS);
    const files = (await readdir(dir)).filter((f) => f.startsWith("piece-")).sort();
    const texts = await Promise.all(files.map(async (file) => {
      const audio = await readFile(join(dir, file));
      // One more try per piece: a single dropped request must not cost the whole note.
      return heard(transcribe, audio).catch(() => heard(transcribe, audio));
    }));
    return texts.filter(Boolean).join(" ");
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Longest note the cutting is planned for (25 MB of speech is under two hours); past it, one pass. */
const MAX_PIECED_SEC = 2 * 3600;

/** The words of a stored voice note. Long OGG/Opus notes go in pieces; anything else, or if cutting fails, in one pass. */
export async function transcribeVoiceNote(audio: Buffer, durationSec: number, transcribe: Transcribe = transcribeAudio, mime = OGG.mime): Promise<string> {
  if (mime === OGG.mime && durationSec > SINGLE_PASS_MAX_SEC && durationSec <= MAX_PIECED_SEC) {
    try {
      return await inPieces(audio, durationSec, transcribe);
    } catch (err) {
      console.warn(`[voice-note] transcribing in pieces failed, trying one pass: ${(err as Error).message}`);
    }
  }
  return heard(transcribe, audio, mime);
}
