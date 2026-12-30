import type { AnswerLink } from "./cache";
import type { MessageAbout } from "./types";

// What stands in the message boxes, unsent. ONE RECORD PER PERSON AND AGENT, and a tab writes only the ones it changed
// itself: a second tab that knows nothing of a draft cannot write its own empty box over it.

const PREFIX = "ahi-draft-v1:";
const keyOf = (userId: string, bot: string): string => `${PREFIX}${userId}:${bot}`;
export interface Drafts {
  drafts: Record<string, string>;
  /** Build questions quoted into a draft. */
  answerLinks?: Record<string, AnswerLink[]>;
  /** What the next message is about. */
  abouts?: Record<string, MessageAbout>;
}
interface Kept { text: string; links?: AnswerLink[]; about?: MessageAbout }

/** What this tab last read or wrote. */
let mine: { userId: string; was: Map<string, string> } | null = null;
/** The device took no copy (full, private mode): these are in this page's memory only. */
const refused = new Map<string, string>();
export const draftsRefused = (): boolean => refused.size > 0;

function stored(): Map<string, string> {
  const out = new Map<string, string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) out.set(key, localStorage.getItem(key) ?? "");
    }
  } catch {
    /* this browser keeps nothing */
  }
  return new Map([...out, ...refused]);
}

export function readDrafts(userId: string): Required<Drafts> {
  const out: Required<Drafts> = { drafts: {}, answerLinks: {}, abouts: {} }, start = keyOf(userId, "");
  for (const [key, json] of stored()) {
    if (!key.startsWith(start)) continue;
    const bot = key.slice(start.length);
    try {
      const k = JSON.parse(json) as Kept;
      if (k.text) out.drafts[bot] = k.text;
      if (k.links?.length) out.answerLinks[bot] = k.links;
      if (k.about) out.abouts[bot] = k.about;
    } catch {
      /* one unreadable record costs that record only */
    }
  }
  return out;
}

const packed = (d: Drafts, bot: string): string => {
  const text = d.drafts[bot]?.trim() ? d.drafts[bot] : "", links = text ? d.answerLinks?.[bot] : undefined, about = d.abouts?.[bot];
  return text || about ? JSON.stringify({ text, ...(links?.length ? { links } : {}), ...(about ? { about } : {}) } satisfies Kept) : "";
};
const bots = (d: Drafts): string[] => [...Object.keys(d.drafts), ...Object.keys(d.abouts ?? {})];

/** This person's drafts, for this tab to start from. */
export function openDrafts(userId: string): Required<Drafts> {
  const d = readDrafts(userId);
  mine = { userId, was: new Map(bots(d).map((bot) => [bot, packed(d, bot)])) };
  return d;
}

/** Writes what this tab changed since it last read or wrote. */
export function writeDrafts(userId: string, now: Drafts): void {
  if (mine?.userId !== userId) mine = { userId, was: new Map() };
  const { was } = mine;
  for (const bot of new Set([...was.keys(), ...bots(now)])) {
    const key = keyOf(userId, bot), next = packed(now, bot);
    if (next === (was.get(bot) ?? "") && !refused.has(key)) continue;
    was.set(bot, next);
    refused.delete(key);
    try {
      if (next) localStorage.setItem(key, next);
      else localStorage.removeItem(key);
    } catch {
      if (next) refused.set(key, next);
    }
  }
}

/** Signed out: nothing of what was being written stays on the device. `all` = false: only this tab lets go, the records are somebody's who came in since. */
export function forgetDrafts(all: boolean): void {
  mine = null;
  const keys = [...stored().keys()];
  refused.clear();
  if (all) try {
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    /* nothing was kept there either */
  }
}
