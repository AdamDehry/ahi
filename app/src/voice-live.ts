/**
 * A voice note that is still being recorded. The app sends the audio as it is recorded, so that by the
 * time Send is tapped the gateway already holds it and has transcribed all but the last few seconds.
 *
 * What is held here has NOT been sent. So:
 *  - it lives in this process's memory only: never on disk, never in the thread, the journal, a log or
 *    any agent's hands. A restart forgets it (the app then sends the whole recording the old way);
 *  - Delete wipes it at once: the held audio is zeroed, transcription calls in flight are cancelled and
 *    their words dropped;
 *  - a recording that is neither sent nor deleted (app killed, battery dead) is wiped after
 *    VOICE_LIVE_IDLE_MS without a sign of life from the app (2 minutes);
 *  - only Send (`takeLiveNote`) hands it on, and only when every byte the app recorded is here.
 *
 * Pieces of the recording go to the transcription provider before Send (voice-in.ts), once there are
 * about 36 seconds past the previous cut. VOICE_LIVE_TRANSCRIBE=off keeps the audio here until Send.
 */
import { hasFfmpeg, heardUnsent, headOfOgg, isOpus, joinOgg, oggOpusSeconds, pauseNear, PAUSE_WINDOW_SEC, PIECE_TARGET_SEC, restAsOgg, toStoredVoice, transcribeVoiceNote, type StoredVoice, type Transcribe } from "./voice-note-audio.js";

const idleMs = () => Number(process.env.VOICE_LIVE_IDLE_MS ?? 120_000);
/** One person records one note at a time; a second device or a stuck tab may hold another. */
const MAX_NOTES_PER_USER = 3;
/** A recording that is over (deleted, or sent) is refused for this long: a slice still on its way cannot bring it back. */
const OVER_MEMORY_MS = 3600_000;
/** ...and only the newest this many per person are remembered, so the list cannot be made to grow. */
const MAX_OVER_PER_USER = 200;

export const voiceLiveEnabled = () => process.env.VOICE_LIVE !== "off" && hasFfmpeg();
const transcribeEarly = () => process.env.VOICE_LIVE_TRANSCRIBE !== "off";

interface Piece {
  ogg: Buffer;
  words: Promise<string>;
  /** The point (30 s, 60 s, ...) this piece was cut for. */
  targetSec: number;
}

export interface LiveNote {
  userId: string;
  bot: string;
  id: string;
  mime: string;
  chunks: Buffer[];
  size: number;
  /** How much has been recorded, by the app's clock. Only decides WHEN to look; the audio decides the cut. */
  recordedSec: number;
  /** The audio before this point is in `pieces`. */
  cutSec: number;
  nextTargetSec: number;
  pieces: Piece[];
  work: Promise<void>;
  working: boolean;
  /** How far the app's clock has been seen to run ahead of the audio that has arrived. */
  clockAheadSec: number;
  cancel: AbortController;
  touchedAt: number;
  transcribe?: Transcribe;
}

const notes = new Map<string, LiveNote>();
/** Per person: the ids of recordings that are over, and when. */
const over = new Map<string, Map<string, number>>();
const keyOf = (userId: string, id: string) => `${userId}:${id}`;
const isOver = (userId: string, id: string) => over.get(userId)?.has(id) ?? false;

function markOver(userId: string, id: string): void {
  const mine = over.get(userId) ?? new Map<string, number>();
  over.set(userId, mine);
  mine.delete(id);
  mine.set(id, Date.now());
  while (mine.size > MAX_OVER_PER_USER) mine.delete(mine.keys().next().value!);
}

function wipe(note: LiveNote): void {
  notes.delete(keyOf(note.userId, note.id));
  note.cancel.abort();
  for (const chunk of note.chunks) chunk.fill(0);
  for (const piece of note.pieces) {
    piece.ogg.fill(0);
    piece.words.catch(() => {});
  }
  note.chunks = [];
  note.pieces = [];
  note.size = 0;
}

/** Wipe every recording the app has gone quiet on. Runs every few seconds. */
export function sweepLiveNotes(now = Date.now()): void {
  for (const note of [...notes.values()]) if (now - note.touchedAt > idleMs()) wipe(note);
  for (const [userId, mine] of over) {
    for (const [id, at] of mine) if (now - at > OVER_MEMORY_MS) mine.delete(id);
    if (!mine.size) over.delete(userId);
  }
}
setInterval(sweepLiveNotes, 5_000).unref?.();

export type AppendResult = { status: "ok" | "mismatch" | "gone" | "too-large"; have: number };

/**
 * More of a recording, at byte `offset` of it. The bytes are kept only when they continue exactly where
 * the last ones ended, so what is held is always a true beginning of the recording; otherwise the answer
 * says how much is held (`have`) and the app sends from there.
 */
export function appendLiveNote(o: { userId: string; bot: string; id: string; mime: string; offset: number; bytes: Buffer; recordedMs?: number; maxBytes: number; last?: boolean; transcribe?: Transcribe }): AppendResult {
  const key = keyOf(o.userId, o.id);
  if (isOver(o.userId, o.id)) return { status: "gone", have: 0 };
  let note = notes.get(key);
  if (!note) {
    if (o.offset !== 0) return { status: "mismatch", have: 0 };
    const mine = [...notes.values()].filter((n) => n.userId === o.userId).sort((a, b) => a.touchedAt - b.touchedAt);
    while (mine.length >= MAX_NOTES_PER_USER) wipe(mine.shift()!);
    note = { userId: o.userId, bot: o.bot, id: o.id, mime: o.mime, chunks: [], size: 0, recordedSec: 0, cutSec: 0, nextTargetSec: PIECE_TARGET_SEC, pieces: [], work: Promise.resolve(), working: false, clockAheadSec: 0, cancel: new AbortController(), touchedAt: Date.now(), transcribe: o.transcribe };
    notes.set(key, note);
  }
  if (note.bot !== o.bot) return { status: "mismatch", have: note.size };
  note.touchedAt = Date.now();
  if (o.offset > note.size) return { status: "mismatch", have: note.size };
  // Bytes that are already here must BE the ones here. If a repeat disagrees, nobody can say which copy
  // is the recording: it is wiped and refused, and the app uploads the whole recording instead.
  const again = o.bytes.subarray(0, Math.min(o.bytes.length, note.size - o.offset));
  if (again.length && !Buffer.concat(note.chunks).subarray(o.offset, o.offset + again.length).equals(again)) {
    wipe(note);
    markOver(o.userId, o.id);
    return { status: "gone", have: 0 };
  }
  const fresh = o.bytes.subarray(again.length);
  if (note.size + fresh.length > o.maxBytes) {
    wipe(note);
    return { status: "too-large", have: 0 };
  }
  if (fresh.length) {
    note.chunks.push(Buffer.from(fresh));
    note.size += fresh.length;
  }
  if (Number.isFinite(o.recordedMs)) note.recordedSec = Math.max(note.recordedSec, Number(o.recordedMs) / 1000);
  // The last bytes arrive with Send: what is left then goes in one pass, which is quicker than another cut.
  if (transcribeEarly() && fresh.length && !o.last) lookForCuts(note);
  return { status: "ok", have: note.size };
}

/** Delete: wiped now, and the id is refused from here on. Safe to repeat, and for a recording never seen. */
export function deleteLiveNote(userId: string, id: string): void {
  const key = keyOf(userId, id);
  const note = notes.get(key);
  if (note) wipe(note);
  markOver(userId, id);
}

/**
 * Send: the recording leaves the holding area, if and only if all `total` bytes of it are here. From this
 * moment it is a sent note and belongs to the caller, and its id is over: a slice of it that arrives late
 * is refused, not held as a new recording. Otherwise it stays (and expires) and null comes back.
 */
export function takeLiveNote(userId: string, bot: string, id: string, total: number): LiveNote | null {
  const key = keyOf(userId, id);
  const note = notes.get(key);
  if (!note || note.bot !== bot || note.size !== total || total <= 0) return null;
  notes.delete(key);
  markOver(userId, id);
  return note;
}

/** Enough has been recorded for the whole window around the next cut point to be here. */
const cutIsDue = (note: LiveNote) => note.recordedSec - note.clockAheadSec >= note.nextTargetSec + PAUSE_WINDOW_SEC;

/** One job at a time per recording. A recording that cannot be read while it grows is left for Send. */
function lookForCuts(note: LiveNote): void {
  if (note.working || !cutIsDue(note)) return;
  note.working = true;
  note.work = cutPieces(note).catch(() => void (note.clockAheadSec = Number.POSITIVE_INFINITY)).finally(() => (note.working = false));
}

/**
 * Try the next cut: at the longest pause within 6 seconds of the next 30-second point, in `rest` (the
 * audio after the last cut). The same rule a finished note is cut by. No pause there: no cut, the piece
 * runs on to the next point. Returns what is left after the cut (or all of `rest`).
 */
async function cutNext(note: LiveNote, rest: { ogg: Buffer; durationSec: number }, raw: Buffer, signal?: AbortSignal): Promise<{ ogg: Buffer; durationSec: number }> {
  const targetSec = note.nextTargetSec;
  const pause = await pauseNear(rest.ogg, targetSec - note.cutSec, signal);
  note.nextTargetSec += PIECE_TARGET_SEC;
  if (!pause) return rest;
  const ogg = await headOfOgg(rest.ogg, pause.at, signal);
  if (signal?.aborted) return rest;
  const words = signal ? heardUnsent(ogg, signal, note.transcribe) : transcribeVoiceNote(ogg, pause.at, note.transcribe);
  words.catch(() => {}); // heard again when the note is sent
  note.pieces.push({ ogg, words, targetSec });
  note.cutSec += pause.at;
  return restAsOgg(raw, note.cutSec, signal);
}

/** While recording: cut every piece whose whole window (6 seconds past its point) has arrived. */
async function cutPieces(note: LiveNote): Promise<void> {
  const signal = note.cancel.signal;
  const raw = Buffer.concat(note.chunks);
  let rest = await restAsOgg(raw, note.cutSec, signal);
  while (!signal.aborted && cutIsDue(note)) {
    const short = note.nextTargetSec - note.cutSec + PAUSE_WINDOW_SEC - rest.durationSec;
    if (short > 0) {
      // The audio decides, not the app's clock: wait until that much more has been recorded.
      note.clockAheadSec += short + 0.25;
      return;
    }
    rest = await cutNext(note, rest, raw, signal);
  }
}

/**
 * A recording that has just been sent (takeLiveNote), finished: the stored audio, and its words. The
 * pieces end up exactly the ones a finished note of this length is cut into (voice-note-audio.ts planCuts),
 * so the words are the same; only the part after the last cut is still to transcribe. Either promise may
 * reject; the caller then falls back to the audio it has (the words) or to the whole recording (the
 * audio), as for any uploaded note.
 */
export function finishLiveNote(note: LiveNote): { stored: Promise<StoredVoice>; words: Promise<string> } {
  const raw = Buffer.concat(note.chunks);
  const opus = isOpus(raw);
  const whole = () => toStoredVoice(raw, note.mime);
  // Opus is repackaged whole, as an uploaded note is. Anything else was encoded piece by piece already.
  const storedWhole = opus ? whole() : null;
  const last = note.work.then(async () => {
    // Nothing was looked at while recording (a short note, or early transcription is off): the whole
    // note goes the way an uploaded one does, and for Opus the stored audio is that same file.
    if (!note.pieces.length && note.nextTargetSec === PIECE_TARGET_SEC) return storedWhole ? storedWhole.then((s) => ({ ogg: s.audioBuffer, durationSec: s.durationSec ?? 0 })) : restAsOgg(raw, 0);
    let rest = await restAsOgg(raw, note.cutSec);
    const totalSec = note.cutSec + rest.durationSec;
    // A finished note is cut at every point that leaves at least 15 seconds after it: catch up to that...
    while (note.nextTargetSec < totalSec - PIECE_TARGET_SEC / 2) rest = await cutNext(note, rest, raw);
    // ...and a cut made while recording that leaves less than 15 seconds is undone: its piece joins the rest.
    const tail = note.pieces.at(-1);
    if (tail && totalSec - tail.targetSec < PIECE_TARGET_SEC / 2) {
      note.pieces.pop();
      const joined = await joinOgg([tail.ogg, rest.ogg]);
      rest = { ogg: joined.audioBuffer, durationSec: joined.durationSec ?? oggOpusSeconds(joined.audioBuffer) };
    }
    return rest;
  });
  const stored = storedWhole ?? last.then((r) => {
    const parts = [...note.pieces.map((p) => p.ogg), ...(r.durationSec > 0 ? [r.ogg] : [])];
    return parts.length === 1 ? { audioBuffer: parts[0], durationSec: r.durationSec, mime: "audio/ogg", ext: "ogg" } : joinOgg(parts);
  }).catch(whole);
  const words = last.then(async (r) => {
    const rest = r.durationSec > 0.05 ? transcribeVoiceNote(r.ogg, r.durationSec, note.transcribe) : Promise.resolve("");
    return (await Promise.all([...note.pieces.map((p) => p.words), rest])).filter(Boolean).join(" ");
  });
  stored.catch(() => {});
  words.catch(() => {});
  return { stored, words };
}
