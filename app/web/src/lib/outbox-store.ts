import type { OutboxEntry } from "../store";

// Typed messages that have not reached the gateway yet, kept on the device so closing the app mid-send
// cannot lose one. ONE RECORD PER MESSAGE (localStorage key per user and message id): two tabs each add
// and remove only their own messages and can never overwrite each other's. The gateway stores a message
// once per id, so two tabs (or a reopened app) sending the same kept message cannot double it.

const prefix = (userId: string) => `ahi-outbox-v2:${userId}:`;

/** What the device took no copy of (full, private mode), by its key: these messages are in this page's memory only. */
const refused = new Map<string, OutboxEntry>();
/** True while a typed message, of anyone or of `who`, would be lost with this page. Each is tried again first: there may be room by now. */
export function sendsOnlyHere(who?: string): boolean {
  for (const [key, entry] of refused) write(key, entry);
  return [...refused.keys()].some((key) => !who || key.startsWith(prefix(who)));
}
function write(key: string, entry: OutboxEntry): boolean {
  try {
    const { held: _held, ...kept } = entry; // "held" is one run's note, never written down
    localStorage.setItem(key, JSON.stringify(kept));
    refused.delete(key);
    return true;
  } catch {
    refused.set(key, entry);
    return false;
  }
}

export function loadOutbox(userId: string | null | undefined): OutboxEntry[] {
  if (!userId) return [];
  const out: OutboxEntry[] = [...refused].filter(([key]) => key.startsWith(prefix(userId))).map(([, e]) => e);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix(userId)) || refused.has(key)) continue;
      try {
        const e = JSON.parse(localStorage.getItem(key) ?? "null") as OutboxEntry | null;
        if (e && typeof e.localId === "string" && typeof e.bot === "string" && typeof e.text === "string") out.push(e);
      } catch {
        /* one unreadable record costs that record only */
      }
    }
  } catch {
    /* this browser keeps nothing */
  }
  return out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

/** False when the device refused the write (private mode, full storage): the message is then in memory only. */
export function keepOutboxEntry(userId: string | null | undefined, entry: OutboxEntry): boolean {
  return !!userId && write(prefix(userId) + entry.localId, entry);
}

export function dropOutboxEntry(userId: string | null | undefined, localId: string): void {
  if (!userId) return;
  refused.delete(prefix(userId) + localId);
  try {
    localStorage.removeItem(prefix(userId) + localId);
  } catch {
    /* nothing was kept */
  }
}
