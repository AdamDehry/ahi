import { ownerUserId } from "./users.js";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "fs";
import { resolve } from "path";
import { randomUUID } from "crypto";
import type { MessageEvent } from "./websocket.js";
import { loadUsers, lookupByChatId } from "./users.js";
import {
  atomicWriteJson,
  gatewayStateRoot,
  multiUserPaths,
  warnDeprecatedPath,
} from "./multi-user-paths.js";
import { NOBODY, personName, plainName } from "./person-names.js";

const LEGACY_MESSAGES_DIR = resolve(gatewayStateRoot(), "messages");

function canonicalMessagesDir(userId: string): string {
  return multiUserPaths(userId).messageThreadsDir;
}

/** A thread is named after the person it is with, in the folder that is theirs alone. */
const fileOf = (userId: string): string => (userId === NOBODY ? personName(NOBODY) : plainName(userId));

/** Per-bot user-scoped storage: <bot>/<userId>.json */
function botDir(bot: string, userId: string): string {
  return resolve(canonicalMessagesDir(userId), bot);
}

function legacyBotDir(bot: string): string {
  return resolve(LEGACY_MESSAGES_DIR, bot);
}

function userFile(bot: string, userId: string): string {
  return resolve(botDir(bot, userId), `${fileOf(userId)}.json`);
}

/**
 * Messages that age out of the live 500-message window, appended in order
 * (one JSON per line). The live thread stays the fast, cached read path; the
 * archive is what lets the media panel and "Show in chat" reach further back.
 * Written only by this process, append-only, never rewritten — so it cannot
 * race the thread cache.
 */
function archiveFile(bot: string, userId: string): string {
  return resolve(botDir(bot, userId), `${fileOf(userId)}.archive.jsonl`);
}

function legacyBotFile(bot: string): string {
  return resolve(LEGACY_MESSAGES_DIR, `${bot}.json`);
}

function legacyUserFile(bot: string, userId: string): string {
  return resolve(legacyBotDir(bot), `${fileOf(userId)}.json`);
}

/** Has this person ever talked with anyone here? Read straight from the files, whichever layout they are in. */
export function everTalked(userId: string): boolean {
  const names = (dir: string): string[] => {
    try {
      return readdirSync(dir);
    } catch (err) {
      if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return []; // no such folder: nothing was said there
      throw err;
    }
  };
  return names(canonicalMessagesDir(userId)).some((bot) => names(botDir(bot, userId)).some((n) => n.startsWith(`${fileOf(userId)}.`))) || names(LEGACY_MESSAGES_DIR).some((bot) => existsSync(legacyUserFile(bot, userId)) || (userId === ownerUserId() && existsSync(legacyBotFile(bot.replace(/\.json$/, "")))));
}

function ensureBotDir(bot: string, userId: string): void {
  const dir = botDir(bot, userId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function knownUserIds(): string[] {
  try {
    return [...new Set([...loadUsers().map((u) => u.userId), NOBODY])];
  } catch {
    return [ownerUserId(), NOBODY];
  }
}

/**
 * One-time migration: pre-multi-user layout was `messages/<bot>.json` with
 * mixed conversations keyed only by `chatId`. We migrate each legacy file
 * by grouping records by resolved `chatId → userId` and writing per-user
 * files. Records whose chatId doesn't map to a known user are kept in a
 * preserved `<bot>.json.legacy-unmapped` so nothing is ever silently lost.
 *
 * Idempotent: runs once on startup and is a no-op when no legacy file exists.
 */
function migrateLegacyBotFileIfNeeded(bot: string): void {
  const legacy = legacyBotFile(bot);
  if (!existsSync(legacy)) return;
  // Refuse to migrate if target is a directory — bail so we don't overwrite
  // already-migrated state.
  try {
    const st = statSync(legacy);
    if (!st.isFile()) return;
  } catch {
    return;
  }

  let parsed: MessageEvent[];
  try {
    parsed = JSON.parse(readFileSync(legacy, "utf-8"));
  } catch (err) {
    console.warn(
      `[message-store] migration: could not parse ${legacy}: ${(err as Error).message}`,
    );
    return;
  }
  if (!Array.isArray(parsed)) return;

  const byUser: Record<string, MessageEvent[]> = {};
  const unmapped: MessageEvent[] = [];
  for (const msg of parsed) {
    const user = lookupByChatId(msg.chatId);
    if (user) {
      (byUser[user.userId] ||= []).push(msg);
    } else {
      unmapped.push(msg);
    }
  }

  for (const [userId, msgs] of Object.entries(byUser)) {
    ensureBotDir(bot, userId);
    const target = userFile(bot, userId);
    // If a per-user file already exists, merge by timestamp rather than
    // blow it away — prior partial runs shouldn't dedupe silently.
    const existing = existsSync(target)
      ? (JSON.parse(readFileSync(target, "utf-8")) as MessageEvent[])
      : [];
    const merged = [...existing, ...msgs]
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      .slice(-500);
    atomicWriteJson(target, merged);
  }

  if (unmapped.length > 0) {
    const preserve = `${legacy}.legacy-unmapped`;
    atomicWriteJson(preserve, unmapped);
    console.warn(
      `[message-store] migration: ${bot} had ${unmapped.length} messages with unmapped chatIds — preserved at ${preserve}`,
    );
  }

  // Rename the legacy file out of the way so we don't re-process it next
  // boot. Keep it (with a .migrated suffix) instead of deleting — if the
  // migration missed something, the evidence is still on disk.
  try {
    renameSync(legacy, `${legacy}.migrated`);
    console.log(
      `[message-store] migrated ${bot}: ${Object.keys(byUser).length} users, ${unmapped.length} unmapped`,
    );
  } catch (err) {
    console.warn(`[message-store] migration: rename failed: ${(err as Error).message}`);
  }
}

/** Run migration for every bot folder we see a legacy file for. */
function runMigrationsOnce(): void {
  if (!existsSync(LEGACY_MESSAGES_DIR)) return;
  // Touch users.json so migration can resolve chatId → userId.
  loadUsers();
  const entries = readdirSync(LEGACY_MESSAGES_DIR);
  const legacyBots = entries
    .filter((f) => f.endsWith(".json") && !f.endsWith(".bak") && !f.includes(".migrated"))
    .map((f) => f.replace(/\.json$/, ""));
  for (const bot of legacyBots) {
    migrateLegacyBotFileIfNeeded(bot);
  }
}

// Keep migration helpers opt-in. Do not mutate the owner's legacy state
// during ordinary gateway import/startup.

/**
 * Pass 2 — sender-attribution backfill on already-migrated per-user files.
 *
 * The W2 migration split legacy records into per-user threads but did not
 * populate `senderName` / `userId` on individual MessageEvent records.
 * That left the feed rendering "unknown" for every pre-migration message.
 *
 * For each record missing `senderName`, resolve via stored `chatId` →
 * user, fill in `senderName` + `userId`. Records with no chatId or an
 * unresolvable chatId keep `senderName: "unknown"` (stamped explicitly
 * so we don't revisit them on every boot).
 *
 * Idempotent: skips records that already have `senderName` set.
 */
function backfillSenderAttribution(): { bot: string; filled: number; unknown: number }[] {
  const results: { bot: string; filled: number; unknown: number }[] = [];
  if (!existsSync(LEGACY_MESSAGES_DIR)) return results;

  const botDirs = readdirSync(LEGACY_MESSAGES_DIR).filter((name) => {
    const full = resolve(LEGACY_MESSAGES_DIR, name);
    try {
      return statSync(full).isDirectory();
    } catch {
      return false;
    }
  });

  for (const bot of botDirs) {
    const dir = botDir(bot, ownerUserId());
    let totalFilled = 0;
    let totalUnknown = 0;
    let totalChecked = 0;
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    for (const f of files) {
      const p = resolve(dir, f);
      let arr: MessageEvent[];
      try {
        arr = JSON.parse(readFileSync(p, "utf-8"));
      } catch {
        continue;
      }
      if (!Array.isArray(arr)) continue;
      let touched = false;
      for (const msg of arr) {
        totalChecked++;
        if (msg.senderName) continue;
        const user = lookupByChatId(msg.chatId);
        if (user) {
          msg.senderName = user.name;
          msg.userId = user.userId;
          totalFilled++;
        } else {
          msg.senderName = "unknown";
          totalUnknown++;
        }
        touched = true;
      }
      if (touched) {
        atomicWriteJson(p, arr);
      }
    }
    if (totalFilled > 0 || totalUnknown > 0) {
      results.push({ bot, filled: totalFilled, unknown: totalUnknown });
      console.log(
        `[message-store] backfill ${bot}: checked=${totalChecked} filled=${totalFilled} unknown-stamped=${totalUnknown}`,
      );
    }
  }
  return results;
}

/**
 * Pass 3 — recover `.legacy-unmapped` records whose chatId is now known.
 *
 * A message whose chatId was not yet in users.json when the per-user migration
 * ran lands in `<bot>.json.legacy-unmapped`. Once that chatId is
 * registered, walk each `.legacy-unmapped` file and migrate
 * newly-resolvable records into the correct per-user thread. Records
 * that still don't resolve are left in place for a future pass.
 *
 * Idempotent: if a `.legacy-unmapped` file is empty (or vanishes) after
 * a run, subsequent runs are no-ops.
 */
function recoverUnmappedLegacy(): { bot: string; recovered: number; left: number }[] {
  const results: { bot: string; recovered: number; left: number }[] = [];
  if (!existsSync(LEGACY_MESSAGES_DIR)) return results;
  const entries = readdirSync(LEGACY_MESSAGES_DIR).filter((f) => f.endsWith(".legacy-unmapped"));
  for (const entry of entries) {
    const bot = entry.replace(/\.json\.legacy-unmapped$/, "");
    const path = resolve(LEGACY_MESSAGES_DIR, entry);
    let arr: MessageEvent[];
    try {
      arr = JSON.parse(readFileSync(path, "utf-8"));
    } catch (err) {
      console.warn(
        `[message-store] recover: could not parse ${entry}: ${(err as Error).message}`,
      );
      continue;
    }
    if (!Array.isArray(arr)) continue;

    const byUser: Record<string, MessageEvent[]> = {};
    const leftover: MessageEvent[] = [];
    for (const msg of arr) {
      const user = lookupByChatId(msg.chatId);
      if (user) {
        // Stamp identity while we have it.
        msg.senderName = user.name;
        msg.userId = user.userId;
        (byUser[user.userId] ||= []).push(msg);
      } else {
        leftover.push(msg);
      }
    }

    let recovered = 0;
    for (const [userId, msgs] of Object.entries(byUser)) {
      ensureBotDir(bot, userId);
      const target = userFile(bot, userId);
      const existing = existsSync(target)
        ? (JSON.parse(readFileSync(target, "utf-8")) as MessageEvent[])
        : [];
      const merged = [...existing, ...msgs]
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
        .slice(-500);
      atomicWriteJson(target, merged);
      recovered += msgs.length;
    }

    // Write remaining unmapped back (or remove file if empty).
    if (leftover.length === 0) {
      try {
        // Keep evidence: rename rather than delete.
        renameSync(path, `${path}.drained`);
      } catch {
        /* ignore */
      }
    } else {
      atomicWriteJson(path, leftover);
    }

    if (recovered > 0 || leftover.length > 0) {
      results.push({ bot, recovered, left: leftover.length });
      console.log(
        `[message-store] recover ${bot}: recovered=${recovered} still-unmapped=${leftover.length}`,
      );
    }
  }
  return results;
}

// Run pass 3 BEFORE pass 2 only from an explicit migration script so records
// moved out of .legacy-unmapped get attribution stamped in the same run.

// ── In-memory thread cache (P1 — read-through / write-through) ───────────────
//
// Disk JSON stays the durable source of truth. This cache only avoids
// re-reading + re-parsing the same per-user thread on every /ui/messages
// request and every WS (re)connect — the architectural hot path the audit
// flagged. Consistency is safe because, within a running gateway, EVERY
// write goes through saveUserThread() below (storeMessage / upsert), which
// updates the cache and the disk file atomically. The deprecated cross-user
// readers (getMessages / getAllMessages) read disk directly, which stays
// current because each write flushes synchronously.
//
// NOTE: the opt-in migration helpers above mutate disk out-of-band, but they
// are never run during ordinary gateway startup/operation (see the
// note there), so they cannot desync a live cache.
const threadCache = new Map<string, MessageEvent[]>();

function threadCacheKey(bot: string, userId: string): string {
  return `${bot}::${userId}`;
}

/** It is there but cannot be read right now. Like a full disk: nothing was stored, and whoever sent it tries again. */
export class StoreUnreadable extends Error {}
const unreadable = (err: unknown) => new StoreUnreadable(`the message store cannot be read: ${(err as Error).message}`);
/** It is there and it reads, but it is not a list of messages. */
class NotAThread extends Error {
  constructor(readonly file: string) {
    super("the file is not a list of messages");
  }
}
/** Null = there is none. One that is there but cannot be read throws: that is never the same as an empty one. */
function readThreadFile(file: string): MessageEvent[] | null {
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw unreadable(err);
  }
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // said below, without the parser's words: they quote the file
  }
  throw new NotAThread(file);
}
function readUserThreadFromDisk(bot: string, userId: string): MessageEvent[] {
  const file = userFile(bot, userId), legacy = legacyUserFile(bot, userId);
  const thread = readThreadFile(file);
  if (thread) return thread;
  if (existsSync(legacy)) warnDeprecatedPath(`messages:${bot}:${userId}`, legacy, file);
  return readThreadFile(legacy) ?? [];
}

/**
 * The cached thread array for a bot+user, for a reader: nothing while it cannot be read, and asked again next
 * time. Treat it as read-only: writers (storeMessage, upsertMessageById) build a new array and hand it to
 * saveUserThread(), which publishes it only once it is on disk.
 */
function loadUserThread(bot: string, userId: string): MessageEvent[] {
  try {
    return loadThreadOrThrow(bot, userId);
  } catch {
    return [];
  }
}
/** Only what was really read is remembered. */
function loadThreadOrThrow(bot: string, userId: string): MessageEvent[] {
  const key = threadCacheKey(bot, userId);
  const cached = threadCache.get(key);
  if (cached) return cached;
  const arr = readUserThreadFromDisk(bot, userId);
  threadCache.set(key, arr);
  return arr;
}
/**
 * The thread for a writer. What cannot be read is never written over: it throws, like a disk that is full. A file
 * that reads but makes no sense is kept beside it, and a new thread starts.
 */
function loadThreadToChange(bot: string, userId: string): MessageEvent[] {
  try {
    return loadThreadOrThrow(bot, userId);
  } catch (err) {
    if (!(err instanceof NotAThread)) throw err;
    try {
      renameSync(err.file, `${err.file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    } catch (e) {
      throw unreadable(e);
    }
    console.error(`[message-store] the thread of ${bot}/${userId} made no sense: kept beside it, a new one starts`);
    threadCache.set(threadCacheKey(bot, userId), []);
    return [];
  }
}

/**
 * Disk first, then the cache: a thread in memory never holds something the disk refused (a full disk).
 * A write that throws leaves both exactly as they were, so a message that was not stored
 * is not found by a retry and is stored then.
 */
function saveUserThread(bot: string, userId: string, messages: MessageEvent[]): void {
  ensureBotDir(bot, userId);
  atomicWriteJson(userFile(bot, userId), messages);
  threadCache.set(threadCacheKey(bot, userId), messages);
}

/**
 * Append a message to the correct per-user thread and persist to disk.
 *
 * The full MessageEvent shape is serialized as-is — including the `source`
 * field ("telegram" | "ui-send" | "app" | "private-edge") and the
 * resolved `senderName`. Retrieval uses `source` to exclude /ui/send test
 * injections from the scoring corpus; do not strip it.
 *
 * We require every MessageEvent to carry a `userId` at write time — see
 * the MessageEvent type. Callers that couldn't resolve a user (unknown
 * telegram sender) write to the `unknown` bucket so nothing is lost but
 * it stays clearly separated.
 */
export function storeMessage(msg: MessageEvent): void {
  ensureMessageId(msg);
  const userId = msg.userId || NOBODY;
  // A new array, published only once it is on disk (saveUserThread).
  let messages = [...loadThreadToChange(msg.bot, userId), msg];
  // Keep last 500 per user thread on disk; the overflow goes to the archive. Until it is there it stays here.
  if (messages.length > LIVE_THREAD_CAP) {
    try {
      archiveMessages(msg.bot, userId, messages.slice(0, -LIVE_THREAD_CAP), true);
      messages = messages.slice(-LIVE_THREAD_CAP);
    } catch (err) {
      // Never fail a live message over the archive; say so loudly instead. The next message tries again.
      console.error(`[message-store] archive append failed for ${msg.bot}/${userId}, ${messages.length} kept in the live thread:`, err);
    }
  }
  saveUserThread(msg.bot, userId, messages);
}

export const LIVE_THREAD_CAP = 500;

/**
 * What an earlier try already got there (the live thread was not written after it, or the disk filled up halfway) is
 * not added again. `newer`: these come from the live thread, so one that was changed there since replaces its copy.
 */
function archiveMessages(bot: string, userId: string, aged: MessageEvent[], newer: boolean): void {
  ensureBotDir(bot, userId);
  const fd = openSync(archiveFile(bot, userId), "a+");
  try {
    const end = lastLines(fd, aged.length + 1); // one more: the last may be torn
    const idOf = (m: MessageEvent) => m.meta?.messageId ?? JSON.stringify(m);
    const there = new Map(parseLines(end).map((m) => [idOf(m), JSON.stringify(m)])), add = aged.filter((m) => !there.has(idOf(m)));
    // A torn last line stays as it is; what follows starts on its own.
    if (add.length) appendFileSync(fd, (end && !end.endsWith("\n") ? "\n" : "") + add.map((m) => `${JSON.stringify(m)}\n`).join(""));
    if (newer) for (const m of aged) if (there.has(idOf(m)) && there.get(idOf(m)) !== JSON.stringify(m)) changeArchived(bot, userId, idOf(m), () => m);
  } finally {
    closeSync(fd);
  }
}
/** At least the last `n` lines of a file, read from its end. */
function lastLines(fd: number, n: number): string {
  let from = fstatSync(fd).size, end = Buffer.alloc(0);
  for (let breaks = 0; from > 0 && breaks <= n; ) {
    const part = Buffer.alloc(Math.min(from, 64 * 1024));
    from -= part.length;
    readSync(fd, part, 0, part.length, from);
    for (const byte of part) if (byte === 10) breaks++;
    end = Buffer.concat([part, end]);
  }
  return end.toString("utf-8");
}
/** A line that does not parse (torn by a crash mid-append) costs that line only. */
function parseLines(text: string): MessageEvent[] {
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as MessageEvent];
    } catch {
      return [];
    }
  });
}

// Parsed once per change (append-only file: size is the version).
const archiveCache = new Map<string, { size: number; mtimeMs: number; messages: MessageEvent[] }>();

/** Archived (aged-out) messages for a bot+user, oldest first. Read-only copy. Throws when it is there but cannot be read. */
export function getArchivedMessagesForUser(bot: string, userId: string): MessageEvent[] {
  const file = archiveFile(bot, userId);
  try {
    const st = statSync(file);
    const hit = archiveCache.get(file);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.messages.slice();
    const messages = parseLines(readFileSync(file, "utf-8"));
    archiveCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, messages });
    return messages.slice();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw unreadable(err);
  }
}

/** Does the archive have lines that do not parse? */
export function archiveDamaged(bot: string, userId: string): boolean {
  const file = archiveFile(bot, userId);
  return existsSync(file) && readFileSync(file, "utf-8").split("\n").filter((l) => l.trim()).length > getArchivedMessagesForUser(bot, userId).length;
}

/**
 * The whole known thread: archive + live window, oldest first. For the media
 * catalog and "Show in chat" — NOT for prompts (those read the live window).
 * While only the archive cannot be read, the live window is still shown.
 */
export function getFullThreadForUser(bot: string, userId: string): MessageEvent[] {
  const live = loadUserThread(bot, userId).slice();
  let archived: MessageEvent[] = [];
  try {
    archived = getArchivedMessagesForUser(bot, userId);
  } catch {
    // asked again next time
  }
  if (!archived.length) return live;
  // A message is never in both, but be defensive about ids across a crash
  // between append and rewrite.
  const liveIds = new Set(live.map((m) => m.meta?.messageId).filter(Boolean));
  const all = [...archived.filter((m) => !m.meta?.messageId || !liveIds.has(m.meta.messageId)), ...live];
  // A message put back into the archive is on its last line, whatever its time.
  return all.some((m, i) => i > 0 && m.timestamp < all[i - 1].timestamp) ? all.sort((a, b) => a.timestamp.localeCompare(b.timestamp)) : all;
}

/** One message by its id, live or archived; null when there is none. Throws when either cannot be read. */
export function findMessageById(bot: string, userId: string, messageId: string): MessageEvent | null {
  const is = (m: MessageEvent) => m.meta?.messageId === messageId;
  return loadThreadOrThrow(bot, userId).find(is) ?? getArchivedMessagesForUser(bot, userId).find(is) ?? null;
}

/**
 * Stamp a stable `meta.messageId` on a message if it doesn't already have
 * one, and return it. Additive only — legacy records without ids keep
 * parsing fine; the id is the client-side dedupe/upsert key (P0). Mutates
 * the passed object so the same id is used for delivery and persistence.
 */
export function ensureMessageId(msg: MessageEvent): string {
  if (!msg.meta) msg.meta = {};
  if (!msg.meta.messageId) {
    msg.meta.messageId = `msg-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  }
  return msg.meta.messageId;
}

/**
 * Update an existing persisted message in place, matched by `meta.messageId`
 * (preferred) or `meta.turnId` + direction. Used by the voice-reply upsert
 * (P0): a fast text out-message is persisted first, then upgraded to a voice
 * message (contentType "voice" + media) once TTS finishes — same record, so
 * reconnect/delta shows voice instead of stale text. Returns the merged
 * record, or null if no matching record was found (caller may then append).
 */
export function upsertMessageById(patch: MessageEvent): MessageEvent | null {
  const userId = patch.userId || NOBODY;
  const messages = loadThreadToChange(patch.bot, userId);
  const messageId = patch.meta?.messageId;
  const turnId = patch.meta?.turnId;
  let idx = -1;
  if (messageId) {
    idx = messages.findIndex((m) => m.meta?.messageId === messageId);
  }
  if (idx < 0 && turnId) {
    idx = messages.findIndex((m) => m.meta?.turnId === turnId && m.direction === patch.direction);
  }
  const merge = (existing: MessageEvent): MessageEvent => ({
    ...existing,
    ...patch,
    // Preserve original ordering timestamp so the upgraded message doesn't
    // jump position in the thread.
    timestamp: existing.timestamp,
    meta: { ...existing.meta, ...patch.meta },
  });
  if (idx < 0) {
    // It may have aged out of the live window: a call's own copy can come long after its card.
    const old = messageId ? changeArchived(patch.bot, userId, messageId, merge) : null;
    return old && merge(old);
  }
  const merged = merge(messages[idx]);
  const next = [...messages];
  next[idx] = merged;
  saveUserThread(patch.bot, userId, next);
  return merged;
}

/**
 * The stored message a sender tagged with this id (meta.clientMessageId), newest first, or null.
 * This is what makes a send safe to repeat: the same id is the same message, stored once. So it throws when it
 * cannot look: "not found" would store a repeat a second time.
 */
export function findMessageByClientId(bot: string, userId: string, clientMessageId: string): MessageEvent | null {
  const newestWith = (messages: MessageEvent[]) => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].meta?.clientMessageId === clientMessageId) return messages[i];
    }
    return null;
  };
  // The live window, then what has aged out of it: a phone can come back with a message after a long time.
  return newestWith(loadThreadToChange(bot, userId)) ?? newestWith(getArchivedMessagesForUser(bot, userId));
}

/**
 * Take one message out of its owner's thread (live window or archive) and hand it back, or null. Like every
 * other write here: disk first, then memory.
 */
export function removeMessage(bot: string, userId: string, messageId: string): MessageEvent | null {
  const is = (m: MessageEvent) => m.meta?.messageId === messageId;
  const live = loadThreadToChange(bot, userId);
  const hit = live.find(is);
  // It can be in both: archived, and the disk was full when it had to leave the live thread. It goes from both or it is not deleted.
  const old = changeArchived(bot, userId, messageId, () => null);
  if (hit) saveUserThread(bot, userId, live.filter((m) => !is(m)));
  return hit ?? old;
}

/** One message in the archive put differently, or taken out (null). What it was, or null when it is not there. */
function changeArchived(bot: string, userId: string, messageId: string, to: (was: MessageEvent) => MessageEvent | null): MessageEvent | null {
  const is = (m: MessageEvent) => m.meta?.messageId === messageId;
  const old = getArchivedMessagesForUser(bot, userId).find(is);
  if (!old) return null;
  const file = archiveFile(bot, userId);
  const tmp = `${file}.tmp-${process.pid}`;
  // Line by line, so a line this version cannot read is kept as it is.
  const lines = readFileSync(file, "utf-8").split("\n").flatMap((l) => {
    if (!l.includes(messageId)) return [l];
    try {
      const m = JSON.parse(l) as MessageEvent, now = is(m) ? to(m) : m;
      return now === m ? [l] : now ? [JSON.stringify(now)] : [];
    } catch {
      return [l];
    }
  });
  writeFileSync(tmp, lines.join("\n"), { mode: 0o600 });
  renameSync(tmp, file);
  return old;
}

/** Put a removed message back at its time. A message that is already there is left alone. Throws when it could not be put back. */
export function restoreMessage(msg: MessageEvent): void {
  const userId = msg.userId || NOBODY;
  const live = loadThreadToChange(msg.bot, userId);
  if (live.some((m) => m.meta?.messageId === msg.meta?.messageId)) return;
  if (live.length >= LIVE_THREAD_CAP && msg.timestamp < live[0].timestamp) return archiveMessages(msg.bot, userId, [msg], false);
  const at = live.findIndex((m) => m.timestamp > msg.timestamp);
  saveUserThread(msg.bot, userId, at < 0 ? [...live, msg] : [...live.slice(0, at), msg, ...live.slice(at)]);
}

/** Voice notes from the app that were saved but whose words never arrived (a stop mid-transcription). */
export function unfinishedVoiceNotes(bot: string, userId: string): MessageEvent[] {
  return loadUserThread(bot, userId).filter((m) => m.direction === "in" && m.meta?.transcribing === true && !!m.media);
}

/** What is there of these conversations can be read: only then does a message that is missing mean that it was deleted. */
export function threadsReadable(bots: string[], userId: string): boolean {
  try {
    for (const bot of bots) loadThreadOrThrow(bot, userId);
    return true;
  } catch {
    return false;
  }
}

/**
 * Messages for a specific bot+user pair. This is the main read path once
 * auth is in place: the dashboard/PWA shows each authenticated user only
 * their own conversation with each agent.
 */
export function getMessagesForUser(bot: string, userId: string, limit = 100): MessageEvent[] {
  return loadUserThread(bot, userId).slice(-limit);
}

/**
 * DEPRECATED shape preserved for backward compatibility — read all
 * messages for a bot across every user. Used by the cross-user feed
 * (the owner's dashboard aggregates everything he has access to). New code
 * should prefer `getMessagesForUser`.
 */
export function getMessages(bot: string, limit = 100): MessageEvent[] {
  const all: MessageEvent[] = [];
  let sawCanonical = false;
  for (const userId of knownUserIds()) {
    const dir = botDir(bot, userId);
    if (!existsSync(dir)) continue;
    sawCanonical = true;
    for (const f of readdirSync(dir).filter((file) => file.endsWith(".json"))) {
      try {
        all.push(...JSON.parse(readFileSync(resolve(dir, f), "utf-8")));
      } catch {
        /* skip corrupt file */
      }
    }
  }
  if (!sawCanonical) {
    const readDir = legacyBotDir(bot);
    if (!existsSync(readDir)) return [];
    warnDeprecatedPath(`messages:${bot}:all`, readDir, botDir(bot, ownerUserId()));
    for (const f of readdirSync(readDir).filter((file) => file.endsWith(".json"))) {
      try {
        all.push(...JSON.parse(readFileSync(resolve(readDir, f), "utf-8")));
      } catch {
        /* skip corrupt file */
      }
    }
  }
  all.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return all.slice(-limit);
}

/** Get messages for all bots, merged and sorted by timestamp. */
export function getAllMessages(limit = 100): MessageEvent[] {
  const all: MessageEvent[] = [];
  let sawCanonical = false;
  for (const userId of knownUserIds()) {
    const root = canonicalMessagesDir(userId);
    if (!existsSync(root)) continue;
    sawCanonical = true;
    const botDirs = readdirSync(root).filter((name) => {
      const full = resolve(root, name);
      try {
        return statSync(full).isDirectory();
      } catch {
        return false;
      }
    });
    for (const bot of botDirs) {
      const dir = botDir(bot, userId);
      for (const f of readdirSync(dir).filter((file) => file.endsWith(".json"))) {
        try {
          all.push(...JSON.parse(readFileSync(resolve(dir, f), "utf-8")));
        } catch {
          /* skip corrupt */
        }
      }
    }
  }
  if (!sawCanonical) {
    if (!existsSync(LEGACY_MESSAGES_DIR)) return [];
    warnDeprecatedPath("messages:all", LEGACY_MESSAGES_DIR, canonicalMessagesDir(ownerUserId()));
    const botDirs = readdirSync(LEGACY_MESSAGES_DIR).filter((name) => {
      const full = resolve(LEGACY_MESSAGES_DIR, name);
      try {
        return statSync(full).isDirectory();
      } catch {
        return false;
      }
    });
    for (const bot of botDirs) {
      const dir = legacyBotDir(bot);
      for (const f of readdirSync(dir).filter((file) => file.endsWith(".json"))) {
        try {
          all.push(...JSON.parse(readFileSync(resolve(dir, f), "utf-8")));
        } catch {
          /* skip corrupt */
        }
      }
    }
  }
  all.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return all.slice(-limit);
}

/**
 * Retrieval-safe view of a bot+user thread: excludes `source: "ui-send"`
 * records (and `private-edge`).
 *
 * Use this (NOT `getMessagesForUser`/`getAllMessages`) any time the
 * messages feed into a scoring, indexing, or LLM-context pipeline.
 * Dashboard Quick Send forges the last-known chatId and writes test
 * injections into the store — those look identical to real turns except
 * for the `source` tag, and they will skew retrieval if included. Legacy
 * records without a `source` field (older installs) are treated as
 * Telegram for backward compat.
 */
export function getMessagesForRetrieval(
  bot: string,
  userId: string,
  limit = 100,
): MessageEvent[] {
  return loadUserThread(bot, userId)
    .filter((m) => m.source !== "ui-send" && m.source !== "private-edge")
    .slice(-limit);
}
