import { draftsRefused, forgetDrafts, openDrafts, readDrafts, writeDrafts } from "./draft-store";
import { mayClear, outWaits, wentOut } from "./signed-out";
import type { LocalMessage, MessageAbout, UserPublic } from "./types";

// Instant-shell cache: the last-known user + tail of each thread persisted
// to localStorage so a fresh load paints real content synchronously,
// before any network round-trip. Reconciled (deduped) when the WS history
// frame arrives.

const KEY = "ahi-web-snapshot-v1";
const PER_BOT = 50;
/** "Keep a copy of chats on this device": off keeps who is signed in and what he was writing, never the conversations. */
export const KEEP_KEY = "ahi-keep-chats";
const keepsChats = (): boolean => localStorage.getItem(KEEP_KEY) !== "0";
const DEBOUNCE_MS = 500;

export interface Snapshot {
  user: UserPublic;
  threads: Record<string, LocalMessage[]>;
  activeBot?: string | null;
  /** Unsent composer text per bot — a draft survives a reload. */
  drafts?: Record<string, string>;
  /** Build questions quoted into those drafts (Answer in thread) — the link survives with the draft. */
  answerLinks?: Record<string, AnswerLink[]>;
  /** What the next message to each agent is about (the chip in the message box). */
  abouts?: Record<string, MessageAbout>;
}

/** One build question quoted into a composer: the run, the needs_operator record, and the quoted block. */
export interface AnswerLink {
  build: string;
  record: string;
  quote: string;
}

export function loadSnapshot(): Snapshot | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw || outWaits()) return null; // signed out, and the server does not know yet
    const parsed = JSON.parse(raw) as Snapshot;
    if (!parsed || !parsed.user || typeof parsed.threads !== "object") return null;
    // The builder was renamed: a snapshot saved before the rename still opens on, and caches, its old id.
    if (parsed.activeBot === "tzali") parsed.activeBot = "zali";
    if (parsed.threads.tzali) {
      parsed.threads.zali ??= parsed.threads.tzali;
      delete parsed.threads.tzali;
    }
    // Never resurrect pending/failed local sends from a previous session.
    for (const bot of Object.keys(parsed.threads)) {
      parsed.threads[bot] = (parsed.threads[bot] ?? []).filter((m) => !m.pending && !m.failed);
    }
    // Drafts have records of their own (draft-store.ts). The ones in here are from before that, or for a version before it.
    const own = openDrafts(parsed.user.userId);
    return { ...parsed, drafts: { ...parsed.drafts, ...own.drafts }, answerLinks: { ...parsed.answerLinks, ...own.answerLinks }, abouts: { ...parsed.abouts, ...own.abouts } };
  } catch {
    return null;
  }
}

type PersistableState = {
  user: UserPublic | null;
  threads: Record<string, LocalMessage[]>;
  activeBot: string | null;
  drafts: Record<string, string>;
  answerLinks?: Record<string, AnswerLink[]>;
  abouts?: Record<string, MessageAbout>;
};

let timer: ReturnType<typeof setTimeout> | null = null;
let latest: PersistableState | null = null;

export function saveSnapshot(nextState: PersistableState): void {
  latest = nextState; // always keep the newest; the timer flushes it
  // Signed out: what is kept here goes now. In half a second the app may be closed, or somebody else's.
  if (!nextState.user) {
    const all = mayClear();
    if (all) try {
      localStorage.removeItem(KEY);
    } catch {
      /* nothing was kept there either */
    }
    forgetDrafts(all);
    return;
  }
  timer ??= setTimeout(keep, DEBOUNCE_MS);
}
/** True while something he is writing would be lost with this page. What waits to be written is written first. */
export function draftsOnlyHere(): boolean {
  if (timer || draftsRefused()) keep();
  return draftsRefused();
}
function keep(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const state = latest;
  if (!state?.user || wentOut()) return; // signed out on another tab meanwhile: nothing of theirs is kept again
  writeDrafts(state.user.userId, state);
  try {
    const threads: Record<string, LocalMessage[]> = {};
    if (keepsChats()) for (const [bot, msgs] of Object.entries(state.threads)) {
      threads[bot] = msgs.filter((m) => !m.pending && !m.failed).slice(-PER_BOT);
    }
    localStorage.setItem(KEY, JSON.stringify({ user: state.user, threads, activeBot: state.activeBot, ...readDrafts(state.user.userId) } satisfies Snapshot));
  } catch {
    /* quota or private mode — cache is best-effort */
  }
}

/** A small list of strings kept in localStorage (seen / dismissed keys). Storage that refuses
 *  (private mode, a blocked context) reads as empty and drops the write — the caller keeps it in memory. */
export function readStoredList(key: string): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

export function writeStoredList(key: string, list: string[], cap: number): void {
  try {
    localStorage.setItem(key, JSON.stringify(list.slice(-cap)));
  } catch {
    // refused: memory only for this session
  }
}
