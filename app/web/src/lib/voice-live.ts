/* ============================================================
   voice-live.ts — a voice note's audio goes to the gateway WHILE it
   is being recorded, so that Send has almost nothing left to upload.

   What this does NOT change: the whole recording is still built on the
   device and written to the voice outbox at Send (lib/voice-outbox.ts),
   and stays there until the gateway confirms the note. This is only a
   head start. If any part of it fails (an old gateway, a gap, a lost
   connection, a restart) `commit` answers null and the outbox uploads
   the whole recording the way it always has, under the same id, which
   the gateway stores once.

   Before Send the gateway only HOLDS the audio (in memory) and
   transcribes it; nothing is shown, stored or answered. Delete wipes it
   there at once. A delete made with no connection is written down here
   first and sent as soon as there is one; the gateway also wipes a
   recording it has not heard from for two minutes.
   ============================================================ */

import { getState, subscribe } from "../store";
import { recheckSession } from "./outbox";
import type { VoiceUploadResult } from "./api";
import type { MessageAbout } from "./types";

/** Never more often than this while recording; Send flushes at once. */
const SPACING_MS = 900;
/** A sign of life while the recording is paused (the gateway forgets a silent one after two minutes). */
const ALIVE_EVERY_MS = 25_000;
const RETRY_MS = [1_000, 2_000, 4_000];
const POST_TIMEOUT_MS = 15_000;
/** Send waits this long for its answer, then the whole recording goes the old way (the gateway stores a note once). */
const COMMIT_TIMEOUT_MS = 20_000;
const DELETE_TIMEOUT_MS = 10_000;
/** A delete the gateway has not confirmed is tried again this often for as long as the app is open. */
const DELETE_RETRY_MS = 15_000;
/** How long Send waits for a request already on its way before giving up on the head start. */
const SETTLE_MS = 4_000;
const DELETES_KEY = "ahi-voice-live-deletes";
/** After this long the gateway has wiped the recording by itself many times over. */
const DELETE_KEEP_MS = 24 * 3600_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A request and its answer, within `ms`. The clock runs until the answer's body has been read, not only
 * until its first bytes: one that stalls half-way on a dead connection must not hold up what waits behind it.
 */
function askWithin<T = Record<string, unknown>>(ms: number, url: string, init: RequestInit): Promise<{ status: number; ok: boolean; body: T }> {
  const stop = new AbortController();
  let timer!: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      stop.abort();
      fail(new Error("timed out"));
    }, ms);
  });
  const answer = fetch(url, { ...init, signal: stop.signal }).then(async (res) => ({ status: res.status, ok: res.ok, body: (await res.json().catch(() => ({}))) as T }));
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

const address = (path: string, q: Record<string, string | number>) => `${path}?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]))}`;

const uploads = new Map<string, LiveUpload>();

export class LiveUpload {
  private parts: Blob[] = [];
  private total = 0;
  /** Bytes the gateway has confirmed it holds. */
  private sent = 0;
  private recordedMs = 0;
  private dead = false;
  /** Send was tapped: nothing new is started, and a request that is only waiting its turn is dropped. */
  private closing = false;
  private skipWait: (() => void) | null = null;
  private busy: Promise<void> | null = null;
  private lastPostAt = 0;
  private failures = 0;
  private alive: ReturnType<typeof setInterval> | null = null;

  constructor(readonly id: string, readonly bot: string, readonly userId: string, private mime: string) {
    this.alive = setInterval(() => {
      if (Date.now() - this.lastPostAt >= ALIVE_EVERY_MS) this.pump(true);
    }, ALIVE_EVERY_MS);
  }

  /** One more slice from the recorder. */
  push(slice: Blob, recordedMs: number): void {
    if (this.dead) return;
    this.parts.push(slice);
    this.total += slice.size;
    this.recordedMs = recordedMs;
    this.pump();
  }

  /** No more requests for this recording, and it is no longer the note's head start. */
  stop(): void {
    this.dead = true;
    if (this.alive) clearInterval(this.alive);
    this.alive = null;
    uploads.delete(this.id);
  }

  private pump(evenIfNothingNew = false): void {
    if (this.dead || this.closing || this.busy || (this.sent >= this.total && !evenIfNothingNew)) return;
    this.busy = this.run().finally(() => {
      this.busy = null;
      if (this.sent < this.total) this.pump();
    });
  }

  private async run(): Promise<void> {
    const wait = Math.max(this.lastPostAt + SPACING_MS - Date.now(), this.failures ? RETRY_MS[Math.min(this.failures, RETRY_MS.length) - 1] : 0);
    if (wait > 0) await Promise.race([sleep(wait), new Promise<void>((go) => (this.skipWait = go))]);
    this.skipWait = null;
    if (this.dead || this.closing) return;
    const upTo = this.total;
    this.lastPostAt = Date.now();
    let res: { status: number; body: { have?: number } };
    try {
      res = await askWithin(POST_TIMEOUT_MS, address("/ui/voice-live", { id: this.id, bot: this.bot, offset: this.sent, ms: Math.round(this.recordedMs), as: this.userId }), {
        method: "POST",
        headers: { "Content-Type": this.mime || "application/octet-stream" },
        body: new Blob(this.parts).slice(this.sent, upTo),
      });
    } catch {
      this.failures++;
      return;
    }
    if (res.status === 200 || res.status === 409) {
      // Either way the gateway says how much it holds; the next request continues from there.
      const have = Number(res.body.have);
      if (!Number.isSafeInteger(have) || have < 0 || have > this.total) return this.stop();
      this.sent = have;
      this.failures = 0;
      return;
    }
    if (res.status >= 500 || res.status === 408 || res.status === 429) {
      this.failures++;
      return;
    }
    // Refused (an older gateway, a deleted recording, another sign-in, too large): no head start for this note.
    if (res.status === 412) recheckSession();
    this.stop();
  }

  /**
   * Send. The last bytes go with the request that sends the note. Null = the head start is not usable
   * (nothing was sent as a note): upload the whole recording instead.
   */
  async commit(durationSec: number, about?: MessageAbout): Promise<VoiceUploadResult | null> {
    this.closing = true;
    this.skipWait?.();
    if (this.busy) await Promise.race([this.busy, sleep(SETTLE_MS)]);
    const usable = !this.dead && !this.busy;
    this.stop();
    if (!usable) return null;
    try {
      const { status, ok, body } = await askWithin<{ ok?: boolean; taken?: boolean; transcript?: string; error?: string }>(COMMIT_TIMEOUT_MS, address("/ui/voice-live/commit", { id: this.id, bot: this.bot, offset: this.sent, total: this.total, durationSec, as: this.userId, ...(about ? { source: JSON.stringify(about) } : {}) }), {
        method: "POST",
        headers: { "Content-Type": this.mime || "application/octet-stream" },
        body: new Blob(this.parts).slice(this.sent, this.total),
      });
      if (ok && body.ok) return { ok: true, transcript: body.transcript };
      if (status === 412) return { ok: false, kind: "wrong-user", status: 412, error: body.error || "wrong user" };
      // Final only when the gateway says it HAS the note (`taken`) and then could not finish it (its words):
      // the same answer an upload of it would get. Any other refusal was made before the note was taken
      // in, so nothing was sent and the whole recording goes instead.
      if (body.taken && status === 400) return { ok: false, kind: "rejected", status: 400, error: body.error || "HTTP 400" };
      return null;
    } catch {
      return null;
    }
  }

  /** Delete: nothing more is sent, and the gateway wipes what it holds (now, or as soon as it can be told). */
  discard(): void {
    this.stop();
    rememberDelete({ id: this.id, userId: this.userId, at: Date.now() });
    void sendDeletes();
  }
}

/**
 * Begin sending a recording as it is made. Null when there is no head start to be had: the gateway does
 * not offer it, or the sign-in is not confirmed yet (the outbox's own rule for sending anything).
 */
export function startLiveUpload(id: string, bot: string, mime: string): LiveUpload | null {
  const { user, sessionChecked, voiceLive } = getState();
  if (!voiceLive || !sessionChecked || !user) return null;
  const upload = new LiveUpload(id, bot, user.userId, mime);
  uploads.set(id, upload);
  return upload;
}

/** The head start for this note, if this run of the app made one. */
export function liveUploadFor(id: string): LiveUpload | undefined {
  return uploads.get(id);
}

// ── Deletes that have not reached the gateway yet ───────────────────
//
// A delete is a promise made to the person who tapped it, so it does not depend on anything else going
// right: it is held in memory for this run of the app whether or not the device will write it down, each
// one is sent on its own (one that hangs or fails holds up no other), each request has a deadline, and
// whatever the gateway has not confirmed is tried again every few seconds, when the connection returns,
// when the app comes to the front, when it is next opened, and the moment the sign-in is confirmed.

interface PendingDelete {
  id: string;
  userId: string;
  at: number;
}

const pending = new Map<string, PendingDelete>();
/** Confirmed in this run: never taken back from the device's list, even if another tab still writes an old copy. */
const done = new Set<string>();
const inFlight = new Set<string>();
let retry: ReturnType<typeof setTimeout> | null = null;

const fresh = (d: PendingDelete) => Date.now() - d.at < DELETE_KEEP_MS;

/** The device's list as it is right now. Every tab of this browser shares it. */
function readDevice(): PendingDelete[] {
  try {
    const list = JSON.parse(localStorage.getItem(DELETES_KEY) ?? "[]") as PendingDelete[];
    return Array.isArray(list) ? list.filter((d) => d && typeof d.id === "string" && typeof d.userId === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Change the device's list by one step, always from what is there NOW: another tab may have added a delete
 * since this one last looked, and writing this tab's own picture over it would erase a delete nobody has
 * confirmed. Best effort: a device that refuses the write still has the delete in this tab's memory.
 */
function changeDevice(change: (list: PendingDelete[]) => PendingDelete[]): void {
  try {
    const next = change(readDevice()).filter(fresh);
    if (next.length) localStorage.setItem(DELETES_KEY, JSON.stringify(next));
    else localStorage.removeItem(DELETES_KEY);
  } catch {
    /* the gateway's own two-minute limit is the last resort */
  }
}

/** In memory and written down BEFORE the request, so closing the app or losing the connection cannot lose it. */
function rememberDelete(d: PendingDelete): void {
  pending.set(d.id, d);
  changeDevice((list) => [...list.filter((x) => x.id !== d.id), d]);
}

async function sendDelete(d: PendingDelete): Promise<void> {
  if (inFlight.has(d.id)) return;
  inFlight.add(d.id);
  try {
    // keepalive: the request outlives a page that is being closed or put in the background.
    const res = await askWithin(DELETE_TIMEOUT_MS, address("/ui/voice-live/discard", { id: d.id, as: d.userId }), { method: "POST", keepalive: true });
    // Confirmed, or a gateway with nothing to wipe (one from before this never held anything).
    if (res.ok || res.status === 404) {
      pending.delete(d.id);
      done.add(d.id);
      changeDevice((list) => list.filter((x) => x.id !== d.id));
    }
  } catch {
    /* no connection, or no answer in time: tried again below */
  } finally {
    inFlight.delete(d.id);
  }
}

/** The signed-in user's deletes the gateway has not confirmed, as of now. */
function owed(): PendingDelete[] {
  const { user, sessionChecked } = getState();
  return sessionChecked && user ? [...pending.values()].filter((d) => d.userId === user.userId) : [];
}

/** Tell the gateway about every delete it has not confirmed. Only the signed-in user's own. */
export async function sendDeletes(): Promise<void> {
  // What the device holds (this tab's earlier runs, other tabs) joins what this run holds.
  for (const d of readDevice()) if (!pending.has(d.id) && !done.has(d.id)) pending.set(d.id, d);
  for (const d of [...pending.values()]) if (!fresh(d)) pending.delete(d.id);
  changeDevice((list) => list); // the ones past a day leave the device too
  await Promise.all(owed().map(sendDelete));
  // Decided from everything owed NOW, after every round: a round that began earlier and ends later must
  // not take away the next try of a delete that failed in the meantime.
  if (retry) clearTimeout(retry);
  retry = owed().length ? setTimeout(() => void sendDeletes(), DELETE_RETRY_MS) : null;
}

// The moment the sign-in is confirmed (the app has just opened, or its owner signed back in), whatever
// was deleted without a connection goes.
let confirmed: string | null = null;
subscribe(() => {
  const { user, sessionChecked } = getState();
  const now = sessionChecked ? user?.userId ?? null : null;
  if (now === confirmed) return;
  confirmed = now;
  if (now) void sendDeletes();
});
