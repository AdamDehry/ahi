/* ============================================================
   voice-outbox.ts — the voice-note queue, and the only place a voice
   note is uploaded from.

   Lifecycle of one note:

     record  → putVoiceNote()            on disk before any network I/O
             → the head start, if any    (lib/voice-live.ts: most of the audio
                                         went up while it was recorded)
             → else POST /ui/voice-send  oldest queued note first
             → 200, or the WS echo       CONFIRMED → deleted
             → network/5xx/401           stays queued, retried
             → 4xx                       stays on disk, marked failed,
                                         manual Retry only

   Two things earn a delete, and nothing else does:

     1. HTTP 200 from /ui/voice-send.
     2. A WS `message` carrying meta.clientMessageId === the note's id,
        once the gateway has the note's WORDS (not while meta.transcribing).

   (2) is not redundant. The gateway broadcasts the stored voice message
   before it returns, so a connection that dies in between leaves the
   audio safely on the server and the client convinced it failed. The
   gateway stores a note once per clientMessageId, so sending it again in
   that case is harmless: it answers "duplicate", or picks the note up
   where its work stopped.

   The gateway shows a note in the thread BEFORE transcribing it (that
   first echo carries meta.transcribing). The device keeps its copy until
   the words are in, so a failure or a stop mid-way is simply sent again.

   OWNERSHIP. A note belongs to the user who recorded it. It is listed,
   played, sent, retried, confirmed or deleted only for that user, and
   only once the gateway has confirmed who is signed in. Signed out, or
   as anyone else, the list is empty; the recording stays on disk.
   ============================================================ */

import type { MessageAbout } from "./types";
import { uploadVoiceNote, type VoiceUploadResult } from "./api";
import { recheckSession, sendsWait } from "./outbox";
import { actions, getState, type VoiceOutboxItem } from "../store";
import type { Key } from "../i18n";
import { setLocalMedia } from "./mediaFormat";
import { liveUploadFor, sendDeletes } from "./voice-live";
import {
  allVoiceNotes,
  deleteVoiceNote,
  getVoiceNote,
  putVoiceNote,
  updateVoiceNote,
  type VoiceNoteRecord,
} from "./voice-outbox-db";

/**
 * Shown when the note could not be written to disk. Deliberately blunt: the
 * user is back on the old behaviour for this note and has a right to know
 * BEFORE they record a long one.
 */
export const VOICE_STORAGE_WARNING: Key = "media.voiceStorageWarning";

const RETRY_START_MS = 2_000;
const RETRY_MAX_MS = 30_000;
/** Network misses (a stalled upload timing out included) before the note
 *  shows Failed with Retry instead of "Sending…". */
const MAX_SILENT_ATTEMPTS = 3;

let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = RETRY_START_MS;
let draining = false;
let drainAgain = false;
/** The note currently mid-POST — the outbox row that reads "Sending…". */
let sendingId: string | null = null;

/**
 * Two notes recorded inside the same millisecond would share a createdAt and
 * their queue order would come down to string comparison of a random id.
 * A monotonic stamp keeps FIFO honest.
 */
let lastSequence = 0;
function nextSequence(): number {
  const now = Date.now();
  lastSequence = now > lastSequence ? now : lastSequence + 1;
  return lastSequence;
}

/** A note's id, also its clientMessageId. Minted when recording starts, so audio sent early carries it. */
export function mintVoiceNoteId(): string {
  return `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * One note to the gateway. If its audio went up while it was recorded, Send is one small request; if that
 * head start is missing or unusable, the whole recording is uploaded. Same id either way: stored once.
 */
export async function sendVoiceNote(bot: string, blob: Blob, durationSec: number, id: string, userId?: string, about?: MessageAbout): Promise<VoiceUploadResult> {
  return (await liveUploadFor(id)?.commit(durationSec, about)) ?? uploadVoiceNote(bot, blob, durationSec, id, userId, about);
}

/** Ours, vs. every other clientMessageId echoing past on the socket. */
function isVoiceOutboxId(id: string): boolean {
  return id.startsWith("voice-");
}

/**
 * A note belongs to the user who recorded it, exactly. The queue lives in a browser profile and the gateway
 * is multi-user (config/users.json). With nobody signed in nothing is owned; a note with no owner on it
 * (there should be none) is nobody's: it stays on disk and is never shown or sent.
 */
function ownedByCurrentUser(record: VoiceNoteRecord): boolean {
  const userId = getState().user?.userId;
  return userId !== undefined && record.userId === userId;
}

/** Sending waits for the gateway to confirm the sign-in; a remembered user is enough only to show the list. */
function mayAct(record: VoiceNoteRecord): boolean {
  return getState().sessionChecked && ownedByCurrentUser(record);
}

function toItem(record: VoiceNoteRecord): VoiceOutboxItem {
  return {
    id: record.id,
    bot: record.bot,
    about: record.about,
    durationSec: record.durationSec,
    sizeBytes: record.sizeBytes,
    createdAt: record.createdAt,
    attempts: record.attempts,
    state: record.failed ? "failed" : record.id === sendingId ? "sending" : "queued",
    lastError: record.lastError,
  };
}

/** Push the queue's metadata (never the blobs) into the store for the UI.
 *  Pass `known` when the caller has just read the queue, to save a second
 *  round-trip through IndexedDB. */
const playable = new Set<string>();

async function publish(known?: VoiceNoteRecord[]): Promise<void> {
  try {
    const records = (known ?? (await allVoiceNotes())).filter(ownedByCurrentUser);
    // Each waiting note plays from the device, in its bubble; a note that has left frees its audio.
    const ids = new Set(records.map((r) => r.id));
    for (const r of records) setLocalMedia(r.id, r.blob);
    for (const id of playable) if (!ids.has(id)) setLocalMedia(id, null);
    playable.clear();
    for (const id of ids) playable.add(id);
    actions.setVoiceOutbox(records.map(toItem));
  } catch {
    // Reading the queue failed. Say so rather than rendering an empty outbox,
    // which would claim there is nothing waiting. A row that is no longer on its way may not go on saying so:
    // an update waits for it (lib/releaseCheck.ts).
    actions.setVoiceOutbox(getState().voiceOutbox.map((v) => (v.state === "sending" && v.id !== sendingId ? { ...v, state: "queued" } : v)));
    actions.setVoiceOutboxWarning(VOICE_STORAGE_WARNING);
  }
}

/**
 * Persist a finished recording. Resolves with `persisted: false` when storage
 * refused it — the caller must then fall back to the old send-from-memory
 * path. This never throws and never blocks on the network: a storage problem
 * may not cost the user a recording (brief item 5).
 */
export async function enqueueVoiceNote(
  bot: string,
  blob: Blob,
  durationSec: number,
  id = mintVoiceNoteId(),
  about?: MessageAbout,
  /** Who recorded it, where that may no longer be the one signed in. */
  owner = getState().user?.userId,
): Promise<{ id: string; persisted: boolean }> {
  const record: VoiceNoteRecord = {
    id,
    bot,
    userId: owner,
    blob,
    mime: blob.type || "audio/webm",
    durationSec,
    sizeBytes: blob.size,
    createdAt: nextSequence(),
    attempts: 0,
    ...(about ? { about } : {}),
  };
  try {
    await putVoiceNote(record);
  } catch {
    actions.setVoiceOutboxWarning(VOICE_STORAGE_WARNING);
    return { id, persisted: false };
  }
  try {
    actions.setVoiceOutboxWarning(null);
    performance.mark?.("ahi:outbox-saved");
    await publish();
  } catch (e) {
    // It is on the device whatever the list on the screen makes of it: said otherwise, it would be here twice.
    console.warn("[voice-outbox]", e);
  }
  return { id, persisted: true };
}

type Outcome = "confirmed" | "transient" | "permanent" | "held";

async function uploadOne(record: VoiceNoteRecord): Promise<Outcome> {
  sendingId = record.id;
  await publish();
  // The user can change while the list is being re-read: never upload under another sign-in.
  if (!mayAct(record)) {
    sendingId = null;
    await publish();
    return "transient";
  }
  // One that throws is a try that failed for now, like one that found no connection.
  const result = await sendVoiceNote(record.bot, record.blob, record.durationSec, record.id, record.userId, record.about).catch((e): VoiceUploadResult => {
    console.warn("[voice-outbox] sending broke off:", e);
    return { ok: false, kind: "network", error: String(e?.message ?? e) };
  });
  sendingId = null;
  if (!result.ok && result.kind === "wrong-user") {
    // Another tab signed in as someone else; nothing was stored. The note stays as it is for its owner.
    recheckSession();
    await publish();
    return "transient";
  }
  if (result.ok) {
    await forget(record.id);
    return "confirmed";
  }
  if (result.kind === "rejected") {
    await annotate(record.id, { failed: true, lastError: result.error });
    return "permanent";
  }
  const attempts = record.attempts + 1;
  if (attempts >= MAX_SILENT_ATTEMPTS) {
    await annotate(record.id, { attempts, failed: true, held: true, lastError: result.error });
    return "held";
  }
  await annotate(record.id, { attempts, lastError: result.error });
  return "transient";
}

async function forget(id: string): Promise<void> {
  try {
    await deleteVoiceNote(id);
  } catch {
    /* the note stays; a later sweep finds the server already has it via the
       WS echo, or re-uploads it. Never fatal. */
  }
  await publish();
}

/**
 * Write back attempt/failure bookkeeping — but ONLY if the note is still
 * there. A WS echo can confirm and delete a note while its own POST is still
 * in flight; a blind put() would resurrect audio the server already holds and
 * send it a second time.
 */
async function annotate(id: string, patch: Partial<VoiceNoteRecord>): Promise<void> {
  try {
    if (!(await updateVoiceNote(id, (note) => ({ ...note, ...patch })))) return;
  } catch {
    /* bookkeeping only — the audio is already safe, and losing an attempt
       count costs nothing. */
  }
  await publish();
}

/**
 * Upload queued notes, oldest first. On a transient failure the sweep STOPS
 * rather than skipping ahead: the queue is a queue, and a big old note must
 * not be overtaken by the small new one behind it (brief item 4).
 */
async function sweep(): Promise<void> {
  let records: VoiceNoteRecord[];
  try {
    records = await allVoiceNotes();
  } catch {
    actions.setVoiceOutboxWarning(VOICE_STORAGE_WARNING);
    return;
  }
  // Disk is the authority: re-mirror before uploading anything. This is also
  // what corrects the strip after a user switch, when the queue the previous
  // user could see is no longer theirs to send.
  await publish(records);
  if (!records.length) {
    clearRetry();
    return;
  }
  for (const record of records) {
    if (!mayAct(record)) continue;
    if (sendsWait(record.bot)) continue; // a choice for this agent is being set: it goes right after
    // A refused note is skipped; one held for the network keeps its place, so
    // the notes behind it are not sent out of order.
    if (record.failed) {
      if (record.held) return;
      continue; // permanent — waits for the Retry button
    }
    // navigator.onLine is only ever trusted to say "definitely offline":
    // a captive portal reports online, so a false positive just means we
    // try and fail. The 'online' event wakes the sweep back up.
    if (navigator.onLine === false) return;
    const outcome = await uploadOne(record);
    if (outcome === "confirmed") {
      retryDelay = RETRY_START_MS; // network is healthy again
      continue;
    }
    if (outcome === "permanent") continue;
    if (outcome === "held") return; // waits for Retry or the next app open
    scheduleRetry();
    return;
  }
}

/**
 * Drain the queue. Safe to call from anywhere, as often as you like: a call
 * during an active drain sets a flag instead of starting a second uploader,
 * so one note is never POSTed twice concurrently.
 */
export async function drainVoiceOutbox(): Promise<void> {
  if (draining) {
    drainAgain = true;
    return;
  }
  draining = true;
  try {
    do {
      drainAgain = false;
      await sweep();
    } while (drainAgain);
  } finally {
    draining = false;
  }
}

function scheduleRetry(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
    void drainVoiceOutbox();
  }, retryDelay);
}

function clearRetry(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  retryDelay = RETRY_START_MS;
}

/**
 * The gateway echoed a stored message back over the socket. If it names one
 * of our queued notes, the server HAS the audio — whatever the POST thought.
 */
export async function confirmVoiceReceipt(clientMessageId: string): Promise<void> {
  if (!isVoiceOutboxId(clientMessageId)) return;
  try {
    const record = await getVoiceNote(clientMessageId);
    if (!record || !mayAct(record)) return;
  } catch {
    return;
  }
  await forget(clientMessageId);
}

/** The Retry button: clear the refusal and try again now. */
export async function retryVoiceNote(id: string): Promise<void> {
  try {
    const record = await getVoiceNote(id);
    if (!record || !mayAct(record)) return;
    if (!(await updateVoiceNote(id, unheld))) return;
  } catch {
    actions.setVoiceOutboxWarning(VOICE_STORAGE_WARNING);
    return;
  }
  clearRetry();
  await publish();
  await drainVoiceOutbox();
}

const isHeld = (record: VoiceNoteRecord) => record.failed && record.held;
function unheld(record: VoiceNoteRecord): VoiceNoteRecord {
  return { ...record, failed: false, held: false, lastError: undefined, attempts: 0 };
}

/**
 * Opening the app is a fresh try for notes held only for the network. Returns
 * the queue as it now stands, for the first publish; undefined if storage failed.
 */
async function requeueHeld(): Promise<VoiceNoteRecord[] | undefined> {
  try {
    const queue: VoiceNoteRecord[] = [];
    for (const record of await allVoiceNotes()) {
      const note = isHeld(record) ? await updateVoiceNote(record.id, (now) => (isHeld(now) ? unheld(now) : now)) : record;
      if (note) queue.push(note); // else discarded meanwhile, in another tab
    }
    return queue;
  } catch {
    return undefined; // the sweep's own read reports storage trouble
  }
}

/** Explicit discard. The ONLY path that destroys audio the server never got. */
export async function discardVoiceNote(id: string): Promise<void> {
  try {
    const record = await getVoiceNote(id);
    if (!record || !ownedByCurrentUser(record)) return;
    await deleteVoiceNote(id);
  } catch {
    actions.setVoiceOutboxWarning(VOICE_STORAGE_WARNING);
  }
  await publish();
}

/**
 * Wire the queue up for the session: show what is waiting, drain it now
 * (this IS "retry on app open"), and drain again whenever the browser says
 * connectivity came back or the app returns to the foreground. An installed
 * PWA resumed from the background performs no navigation, so
 * visibilitychange is the only signal that the app is being used again.
 */
export function initVoiceOutbox(): () => void {
  const wake = () => {
    void sendDeletes(); // a recording deleted with no connection is wiped on the gateway first
    void drainVoiceOutbox();
  };
  const onVisible = () => {
    if (!document.hidden) wake();
  };
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", onVisible);
  void sendDeletes();
  void requeueHeld().then(publish).then(() => drainVoiceOutbox());
  return () => {
    window.removeEventListener("online", wake);
    document.removeEventListener("visibilitychange", onVisible);
    clearRetry();
  };
}

/** Test seam only: forget in-memory scheduling state between cases. */
export function resetVoiceOutboxEngine(): void {
  clearRetry();
  draining = false;
  drainAgain = false;
  sendingId = null;
  lastSequence = 0;
}
