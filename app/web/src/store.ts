import { codexLiveNudge } from "./lib/codexLive";
import type { Step } from "../../src/app-next/shapes";
import { useSyncExternalStore } from "react";
import { dismissedKey, loadDismissed, saveDismissed, type AttentionItem, type ShipState } from "./lib/ship";
import { forgetSetup, loadSetup } from "./lib/setup";
import type { Bill, BillSettings, Clip, CostEntry, FileEntry, HistoryEvent, LocalMessage, McFile, McL2Entry, MessageAbout, MessageEvent, ServerEvent, StreamStartEvent, UserPublic } from "./lib/types";
import { BOT_ORDER, BRAIN_UPDATE_EVENT, isPrivate } from "./lib/types";
import type { ConnectionStatus } from "./lib/ws";
import { loadSnapshot, saveSnapshot, type AnswerLink } from "./lib/cache";
import { openDrafts } from "./lib/draft-store";
import { leftOver } from "./lib/draft";
import { answersFor, MAX_ANSWERS, type SentAnswer } from "./lib/answers";
import { getLang, setLang, t, type Key } from "./i18n";
import { saveLanguage } from "./lib/prefs";
import { dropOutboxEntry, keepOutboxEntry, loadOutbox } from "./lib/outbox-store";
import { cameIn } from "./lib/signed-out";
import { clearLocalMedia } from "./lib/mediaFormat";
import { clearHeld } from "./lib/held";

export interface StreamState {
  streamId: string;
  bot: string;
  text: string;
  tools: string[];
  /** What it did on the way so far, newest last. */
  steps: Step[];
  done: boolean;
  error: string | null;
  /** Boundary of the current assistant message inside `text`. */
  messageStart: number;
  /** Client/server identity of the user message this stream answers. */
  originMessageId: string | null;
  /** The gateway said so; otherwise it is this app's guess. */
  named: boolean;
}

/** One key for a message before and after the gateway echoes it: the id the app gave it, else the gateway's. */
export function localMessageId(message: LocalMessage): string {
  return message.meta?.clientMessageId
    ?? message.localId
    ?? message.meta?.messageId
    ?? `${message.timestamp}|${message.text}`;
}

/**
 * One more chunk of a reply. A gateway that says where the chunk belongs (`at`) has it WRITTEN there, over
 * exactly its own length: a chunk that arrives twice then changes nothing, whatever follows it stays, and
 * text restored after a reconnect carries on without a repeat or a gap. Without `at` (an older gateway) it
 * is added to the end, as it always was.
 */
export function appendStreamChunkText(stream: StreamState, chunk: string, at?: number): StreamState {
  if (!chunk) return stream;
  const placed = typeof at === "number" && at >= 0 && at <= stream.text.length;
  const text = placed ? stream.text.slice(0, at) + chunk + stream.text.slice(at + chunk.length) : stream.text + chunk;
  return text === stream.text ? stream : { ...stream, text };
}

/** A reply being written, as the gateway holds it when an app connects (the `turn-state` frame). */
export interface LiveReplyFrame {
  streamId: string;
  bot: string;
  text: string;
  tools?: string[];
  steps?: Step[];
  messageStart?: number;
  done?: boolean;
  messageId?: string | null;
  clientMessageId?: string | null;
}

export interface OutboxEntry {
  localId: string;
  bot: string;
  text: string;
  /**
   * Staged media ids travelling WITH this message (design lock v4: words +
   * cargo are one message). They ride in the outbox so a flaky network
   * retries the whole message — caption and cargo together — instead of
   * landing the words now and the files never.
   */
  attachmentIds?: string[];
  /** Build questions this message answers (see answerInThread) — the gateway clears their cards. */
  answers?: SentAnswer[];
  /** What it is about (see AppState.abouts). */
  about?: MessageAbout;
  /** When it was sent (the bubble's time, kept across a reopen). */
  createdAt: string;
  /** The gateway said no: kept, with everything it carried, until Retry. */
  failed?: boolean;
  /** Brought back from an earlier run of the app: not re-sent until the history frame has shown whether
   *  the gateway already has it. Never written to the device. */
  held?: boolean;
}

/** Where a sent message stands after it left the device. Before that it is `pending`; a refusal is `failed`. */
export type DeliveryStatus = "sent" | "received" | "answering";
const DELIVERY_RANK: Record<DeliveryStatus, number> = { sent: 1, received: 2, answering: 3 };

/**
 * A recorded voice note waiting to reach the gateway. The audio itself lives
 * in IndexedDB (lib/voice-outbox-db.ts) — this is the metadata the outbox
 * strip renders, and it is REBUILT from disk on every change rather than
 * being a second copy of the truth.
 */
export type VoiceOutboxState = "queued" | "sending" | "failed";

export interface VoiceOutboxItem {
  /** Also the clientMessageId — stable across retries. */
  id: string;
  bot: string;
  about?: MessageAbout;
  durationSec: number;
  sizeBytes: number;
  createdAt: number;
  attempts: number;
  state: VoiceOutboxState;
  lastError?: string;
}

/**
 * Every screen the app can show. The original eleven views keep their names
 * (deep links, NavSnapshot, push taps all speak them); the redesign adds its
 * new pages, and groups old views under them (redesign/nav.ts PAGE_OF):
 * feed/builds/review/live → Your work · files/clipboard/mission-control/
 * documents → Documents · costs/bills → Finances.
 */
export type View =
  | "messages" | "feed" | "review" | "builds" | "whatsapp" | "mission-control" | "clipboard" | "files" | "costs" | "bills" | "vault"
  | "home" | "today" | "live" | "documents" | "gmail" | "team" | "connections";

export type { McFile } from "./lib/types";

export interface AppState {
  user: UserPublic | null;
  /** null until the /ui/session probe resolves — the login screen must
   *  not flash while we still might be authenticated. */
  sessionChecked: boolean;
  connection: ConnectionStatus;
  /** True once the WS has opened at least once — gates the reconnect
   *  banner so the initial connect never flashes it. */
  hadConnection: boolean;
  /** When the gateway announced a planned restart (ms) — null once the socket is back (lib/connection.ts). */
  restartingAt: number | null;
  /** Per-bot threads, ascending by timestamp. Includes pending local sends. */
  threads: Record<string, LocalMessage[]>;
  /** Bots whose deep history (/ui/messages) has been fetched this session. */
  deepened: Record<string, boolean>;
  /** Media / Files / Links panel over the chat. Memory only. */
  mediaPanelOpen: boolean;
  /** "Show in chat": the message the thread should scroll to and flash.
   *  `nonce` makes a second tap on the same item scroll again. */
  reveal: { bot: string; messageId: string; nonce: number } | null;
  /** Live streams by streamId. */
  streams: Record<string, StreamState>;
  activeBot: string | null;
  /** The device refused to keep a typed message (private mode, full storage): it is in memory only, and
   *  the composer says so once. */
  sendsNotKept: boolean;
  /** Unsent composer text per bot — survives agent switches AND reloads. */
  drafts: Record<string, string>;
  /** Build questions quoted into a bot's draft by Answer in thread (at most MAX_ANSWERS).
   *  Words under a quote answer that question (lib/answers.ts); any send spends them all. */
  answerLinks: Record<string, AnswerLink[]>;
  /** What the next message to each agent is about: set by the button that opened the message box, or by
   *  Reply. It stands apart from the words, so deleting them does not lose it; the next send takes it. */
  abouts: Record<string, MessageAbout>;
  /** Sends awaiting a successful POST. Flushed by lib/outbox.ts; network
   *  failures stay queued (bubble stays pending), server rejections stay
   *  here marked failed (tap-to-retry). Kept on the device too
   *  (lib/outbox-store.ts): the gateway stores a message once per id, so a
   *  reopened app can send again without doubling. */
  outbox: OutboxEntry[];
  /** Sent messages still on their way to an answer, by message key (localMessageId): the gateway has it,
   *  the agent has it, the agent is answering. Cleared when the reply lands. */
  delivery: Record<string, { bot: string; status: DeliveryStatus }>;
  /** The signed-in user's recorded voice notes not yet confirmed by the
   *  gateway, oldest first. The audio is in IndexedDB and survives a reload,
   *  a crash and a week offline. Mirror only: written by lib/voice-outbox.ts
   *  from what is actually on disk, and emptied on sign-out (the recordings
   *  stay on disk for their owner). */
  voiceOutbox: VoiceOutboxItem[];
  /** Set when the voice queue could not be written or read. Recording still
   *  works (it falls back to send-from-memory) — this is the warning that
   *  says the safety net is off. A catalog key: the strip translates it. */
  voiceOutboxWarning: Key | null;
  /** Agents with voice mode enabled server-side (from the session event). */
  voiceBots: string[];
  /** Of those, the ones whose calls go over ElevenLabs (VOICE_CALL_ROLLBACK=elevenlabs since voice step 3). */
  elevenBots: string[];
  /** This gateway takes a voice note's audio while it is recorded (lib/voice-live.ts). Off until it says so. */
  voiceLive: boolean;
  /** bot → epoch-ms of the last send still awaiting any reply signal.
   *  Drives the typing indicator; cleared by stream-start / out-message. */
  awaiting: Record<string, number>;
  /** True while the state came from the localStorage snapshot only. */
  hydratedFromCache: boolean;
  /** Current tool view (design: one anchored menu switches views). */
  view: View;
  /** Desktop sidebar collapsed (Claude-Code pattern). Persisted. */
  sidebarCollapsed: boolean;
  /** Mobile nav stack: true = thread pushed over the root list. */
  mobileThreadOpen: boolean;
  /** Mobile Files drill-in (3f#2): true = a category's files pushed over
   *  the layer-1 categories list. Files only — Clipboard stays flat. */
  mobileFilesOpen: boolean;
  /** Mission-control cards, keyed by file name; null = not yet loaded. */
  mcFiles: Record<string, McFile> | null;
  /** Fitness card entries (mc-structured, deployed); null = not loaded. */
  fitnessEntries: McL2Entry[] | null;
  /** Mission Control drill-down: L2 = open card key ("fitness" or file
   *  name), L3 = open fitness day id. Back pops one level (3c2#3). */
  mcL2: string | null;
  mcL3: string | null;
  /** Sidebar filter for tool pages (clipboard type, files/costs category). */
  toolFilter: string;
  /** Settings is an OVERLAY, not a view — the prior view (and its scroll,
   *  and the sidebar state) stays mounted underneath and is restored
   *  exactly on close. */
  settingsOpen: boolean;
  /**
   * The live voice call (call-minimize-pill). It lives HERE, not in
   * the chat composer, so the call survives every view change: the call
   * screen is mounted by the app shell (components/voice/CallHost) for as
   * long as this is set, and nothing a view does can unmount it. `minimized`
   * swaps the full screen for the floating pill; the call itself does not
   * change. One call at a time — starting another replaces it.
   */
  call: { bot: string; minimized: boolean } | null;
  /** Shared tool-page data (sidebar + peek + views all read these). */
  clips: Clip[] | null;
  filesList: FileEntry[] | null;
  costEntries: CostEntry[] | null;
  /** The signed-in user's OWN bills (null = not loaded). Cleared on logout. */
  bills: Bill[] | null;
  billSettings: BillSettings | null;
  /** Step 3d: server-backed category lists. */
  fileCategories: string[] | null;
  costCategories: Array<{ key: string; label: string; builtin: boolean }> | null;
  /** Review desk: the open item (mobile pushes it as a screen), the waiting
   *  count (menu badge), and a revision bumped by the WS review-update
   *  event so an open Review screen refetches. */
  reviewItem: string | null;
  reviewWaiting: number;
  reviewRev: number;
  /** Builds panel: the open card (mobile pushes it), the warn badge (open
   *  questions + his own steps only — C11), and a refetch revision. */
  buildsItem: string | null;
  buildsNeedYou: number;
  buildsRev: number;
  /** The attention bar: what waits on him across every screen, and
   *  the keys he dismissed (kept per user on this device, so a dismissal
   *  survives a refresh; a new occurrence has a new key). */
  attention: AttentionItem[];
  attentionDismissed: string[];
  /** The ship he is watching land: set by his Ship tap (or by opening a card
   *  that is shipping); cleared when it is back and seen, or by him. */
  shipWatch: { cardId: string; title: string } | null;
  /** The watched ship's state as last read from its card (App polls while it moves). */
  shipLive: ShipState | null;
  /** /health's build sha: the one before the ship, and the newest seen since the socket came back. */
  gatewayShaBefore: string | null;
  gatewayShaNow: string | null;
  /** WhatsApp dashboard: the open thread by HMAC key (never digits) and the
   *  gap it was opened on (scrolled to), the tab, the warn badge (people
   *  waiting on a call back) and a refetch revision. Memory only. */
  waItem: { key: string; gap: string | null } | null;
  waTab: "gaps" | "inbox";
  waWaiting: number;
  waRev: number;
}

let state: AppState = {
  user: null,
  sessionChecked: false,
  connection: "closed",
  hadConnection: false,
  restartingAt: null,
  threads: {},
  deepened: {},
  mediaPanelOpen: false,
  reveal: null,
  streams: {},
  activeBot: null,
  drafts: {},
  answerLinks: {},
  abouts: {},
  outbox: [],
  sendsNotKept: false,
  delivery: {},
  voiceOutbox: [],
  voiceOutboxWarning: null,
  voiceBots: [],
  elevenBots: [],
  voiceLive: false,
  awaiting: {},
  hydratedFromCache: false,
  view: "messages",
  sidebarCollapsed: localStorage.getItem("ahi-sidebar-collapsed") === "1",
  mobileThreadOpen: false,
  mobileFilesOpen: false,
  mcFiles: null,
  fitnessEntries: null,
  mcL2: null,
  mcL3: null,
  toolFilter: "all",
  settingsOpen: false,
  call: null,
  clips: null,
  filesList: null,
  costEntries: null,
  bills: null,
  billSettings: null,
  fileCategories: null,
  costCategories: null,
  reviewItem: null,
  reviewWaiting: 0,
  reviewRev: 0,
  buildsItem: null,
  buildsNeedYou: 0,
  buildsRev: 0,
  attention: [],
  attentionDismissed: [],
  shipWatch: null,
  shipLive: null,
  gatewayShaBefore: null,
  gatewayShaNow: null,
  waItem: null,
  waTab: "gaps",
  waWaiting: 0,
  waRev: 0,
};

// ── Instant shell: hydrate last-known user + threads synchronously at
// module load, before any network. This is what replaces the vanilla
// app's blank-then-pop (public/app.js:752-770).
/** The bubble for a message that is still in the outbox. */
function outboxBubble(e: OutboxEntry, user: UserPublic): LocalMessage {
  return {
    type: "message",
    bot: e.bot,
    direction: "in",
    contentType: e.attachmentIds?.length ? "photo" : "text",
    text: e.text,
    timestamp: e.createdAt,
    chatId: 0,
    userId: user.userId,
    senderName: user.name,
    source: "app",
    localId: e.localId,
    pending: !e.failed,
    failed: !!e.failed,
    ...(e.answers?.length ? { answers: e.answers } : {}),
    ...(e.about ? { meta: { about: e.about } } : {}),
  };
}

/** This user's unsent messages from the device, back in the outbox (held) and back in their threads. */
function restoreOutbox(user: UserPublic, threads: Record<string, LocalMessage[]>): Pick<AppState, "outbox" | "threads"> {
  const outbox = loadOutbox(user.userId).map((e) => ({ ...e, createdAt: e.createdAt ?? new Date().toISOString(), held: !e.failed }));
  if (!outbox.length) return { outbox, threads };
  const next = { ...threads };
  for (const e of outbox) {
    if ((next[e.bot] ?? []).some((m) => localMessageId(m) === e.localId)) continue;
    next[e.bot] = [...(next[e.bot] ?? []), outboxBubble(e, user)];
  }
  return { outbox, threads: next };
}

const snap = loadSnapshot();
if (snap) {
  state = {
    ...state,
    user: snap.user,
    activeBot: snap.activeBot ?? null,
    drafts: snap.drafts ?? {},
    answerLinks: snap.answerLinks ?? {},
    abouts: snap.abouts ?? {},
    attentionDismissed: loadDismissed(snap.user.userId),
    hydratedFromCache: true,
    ...restoreOutbox(snap.user, snap.threads),
  };
}

// A dismissal made in another tab of the same user lands here too (the storage event fires in the OTHER tabs).
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e) => {
    const userId = state.user?.userId;
    if (userId && e.key === dismissedKey(userId)) emit({ ...state, attentionDismissed: loadDismissed(userId) });
  });
}

const listeners = new Set<() => void>();

function emit(next: AppState): void {
  state = next;
  for (const l of listeners) l();
  saveSnapshot(state); // debounced inside
}

export function getState(): AppState {
  return state;
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useAppState(): AppState {
  return useSyncExternalStore(subscribe, getState);
}

// ── Derived helpers ─────────────────────────────────────────────────

export function availableBots(user: UserPublic | null): string[] {
  const allowed = user ? new Set(user.agents) : null;
  return BOT_ORDER.filter((b) => !allowed || allowed.has(b));
}

export function lastMessage(threads: Record<string, LocalMessage[]>, bot: string): LocalMessage | null {
  const t = threads[bot];
  return t && t.length ? t[t.length - 1] : null;
}

// ── Message merge ───────────────────────────────────────────────────

function messageKey(m: MessageEvent): string {
  // meta.messageId is the canonical server id (deployed contract,
  // AUDIT.md §2.4); legacy records fall back to a content key.
  return m.meta?.messageId ? `id:${m.meta.messageId}` : `${m.bot}|${m.direction}|${m.timestamp}|${m.text}`;
}

/** Not known to be with the gateway: its not having it says nothing. */
const notStored = (m: LocalMessage): boolean => !!(m.pending || m.failed || !m.meta?.messageId);
/** Merge incoming messages into a thread. Three cases per message:
 *  1. Known messageId → UPSERT in place (e.g. a voice reply upgrading its
 *     fast text placeholder with playable media — deployed contract).
 *  2. Our own "in" echo → replaces the pending optimistic copy.
 *  3. New → insert in ascending timestamp order. */
function mergeThread(existing: LocalMessage[], incoming: MessageEvent[]): LocalMessage[] {
  if (!incoming.length) return existing;
  const seen = new Set(existing.filter((m) => !m.pending).map(messageKey));
  let next = existing;
  for (const raw of incoming) {
    if (isPrivate(raw)) continue;
    const key = messageKey(raw);
    if (seen.has(key)) {
      // Same messageId again = an update to a message we hold (never a
      // duplicate append). Content-keyed duplicates are true repeats — skip.
      const id = raw.meta?.messageId;
      if (id) {
        const idx = next.findIndex((m) => m.meta?.messageId === id);
        if (idx >= 0) next = [...next.slice(0, idx), {
          ...raw,
          localId: next[idx].localId,
          cancelled: next[idx].cancelled,
          steered: next[idx].steered,
        }, ...next.slice(idx + 1)];
      }
      continue;
    }
    seen.add(key);
    // Reconcile: our own "in" message echoing back — replace the local copy.
    // Precise key first (meta.clientMessageId, echoed by the deployed
    // /app/send), then a text-match fallback for messages without one. One that
    // carries another id is another message, also when its words are the same.
    if (raw.direction === "in") {
      const echoedId = raw.meta?.clientMessageId;
      let localIdx = echoedId ? next.findIndex((m) => m.localId === echoedId) : -1;
      if (localIdx < 0 && !echoedId) {
        localIdx = next.findIndex((m) => m.pending && m.text === raw.text && m.bot === raw.bot);
      }
      if (localIdx >= 0) {
        next = [...next.slice(0, localIdx), {
          ...raw,
          localId: next[localIdx].localId,
          cancelled: next[localIdx].cancelled,
          steered: next[localIdx].steered,
        }, ...next.slice(localIdx + 1)];
        continue;
      }
    }
    next = insertSorted(next, { ...raw });
  }
  return next;
}

function insertSorted(list: LocalMessage[], msg: LocalMessage): LocalMessage[] {
  // Overwhelmingly the common case: append at the end.
  if (!list.length || list[list.length - 1].timestamp.localeCompare(msg.timestamp) <= 0) {
    return [...list, msg];
  }
  let i = list.length - 1;
  while (i > 0 && list[i - 1].timestamp.localeCompare(msg.timestamp) > 0) i--;
  return [...list.slice(0, i), msg, ...list.slice(i)];
}

function sameVoiceOutbox(a: VoiceOutboxItem[], b: VoiceOutboxItem[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, i) => {
    const other = b[i];
    return (
      item.id === other.id &&
      item.state === other.state &&
      item.attempts === other.attempts &&
      item.lastError === other.lastError
    );
  });
}

// ── Who owns async results (B1) ─────────────────────────────
//
// A Bills request from one account must never land in another's screen.
// Logging out cleared the bills, but a response still in flight from the
// first account was installed by the plain setter after the second signed in.
// Every sign-in, sign-out or change of user bumps the generation; a stamp
// taken when the request started is checked IN THE STORE when it completes.

let authGeneration = 0;

export interface AuthStamp {
  userId: string | null;
  gen: number;
}

/** Who is signed in right now, and in which sign-in. Taken when an owned request starts. */
export function authStamp(): AuthStamp {
  return { userId: state.user?.userId ?? null, gen: authGeneration };
}

/** Is that person still the one signed in, in that same sign-in? Asked before a late answer is used. */
export function stampIsCurrent(stamp: AuthStamp): boolean {
  return stamp.gen === authGeneration && stamp.userId !== null && stamp.userId === (state.user?.userId ?? null);
}

/** What the pages of the app hold of one person. */
const PAGES = {
  mcFiles: null, fitnessEntries: null, mcL2: null, mcL3: null, clips: null, filesList: null, costEntries: null, bills: null, billSettings: null, fileCategories: null, costCategories: null,
  reviewItem: null, reviewWaiting: 0, reviewRev: 0, buildsItem: null, buildsNeedYou: 0, buildsRev: 0, attention: [], shipWatch: null, shipLive: null, waItem: null, waTab: "gaps", waWaiting: 0, waRev: 0,
} satisfies Partial<AppState>;

/** A different user (or none): new generation, and the old user's private data goes. */
function userChange(user: UserPublic | null): Partial<AppState> {
  // The saved language rides on the session: a new device opens in it without a reload.
  if (user?.language) setLang(user.language);
  // Never saved, but the app is showing another language (picked at sign-in, or the device's own): the agents
  // follow the server's copy, so it is saved there — the app in Hebrew means Hebrew answers.
  else if (user && getLang() !== "en") void saveLanguage(getLang());
  if ((user?.userId ?? null) === (state.user?.userId ?? null)) return {};
  authGeneration++;
  clearHeld(); // what the pages held belonged to the user before
  clearLocalMedia();
  forgetSetup();
  // Nothing of the user before carries over: not their threads, drafts or streams, not their waiting
  // voice notes (those stay on disk for them). What THIS user had not finished sending comes back.
  return {
    ...PAGES,
    attentionDismissed: loadDismissed(user?.userId),
    // A call belongs to who made it: its screen goes, which releases the microphone and ends it.
    call: null,
    delivery: {},
    streams: {},
    awaiting: {},
    deepened: {},
    ...(user ? openDrafts(user.userId) : { drafts: {}, answerLinks: {}, abouts: {} }),
    voiceOutbox: [],
    hydratedFromCache: false,
    ...(user ? restoreOutbox(user, {}) : { outbox: [], threads: {} }),
  };
}

/** `delivery` with this message moved forward to `status` (never backward). */
function withDelivery(delivery: AppState["delivery"], id: string, bot: string, status: DeliveryStatus): AppState["delivery"] {
  const had = delivery[id];
  if (had && DELIVERY_RANK[had.status] >= DELIVERY_RANK[status]) return delivery;
  return { ...delivery, [id]: { bot, status } };
}

// ── Actions ─────────────────────────────────────────────────────────

export const actions = {
  /** What the device keeps of the chats changed (Settings): the copy is written again now. */
  keepAgain(): void {
    saveSnapshot(state);
  },

  sessionResolved(user: UserPublic | null): void {
    emit({ ...state, ...userChange(user), user, sessionChecked: true, hydratedFromCache: user ? state.hydratedFromCache : false });
  },

  loggedIn(user: UserPublic): void {
    cameIn(true);
    authGeneration++; // even the same account signing in again starts a new generation
    emit({ ...state, ...userChange(user), user, sessionChecked: true });
  },

  loggedOut(): void {
    authGeneration++;
    forgetSetup();
    clearHeld();
    clearLocalMedia();
    emit({
      // The voice note list is emptied here and its audio links released: the next
      // person at this device must never see or play it. The RECORDINGS are not
      // touched: they stay on disk and come back when their owner signs in.
      ...state,
      voiceOutbox: [],
      user: null,
      sessionChecked: true,
      connection: "closed",
      hadConnection: false,
      threads: {},
      deepened: {},
      mediaPanelOpen: false,
      reveal: null,
      streams: {},
      activeBot: null,
      drafts: {},
      answerLinks: {},
      abouts: {},
      // The outbox on the device is NOT cleared: an unsent message comes back when its owner signs in again.
      outbox: [],
      delivery: {},
      voiceBots: [],
      elevenBots: [],
      voiceLive: false,
      awaiting: {},
      hydratedFromCache: false,
      view: "messages",
      mobileThreadOpen: false,
      mobileFilesOpen: false,
      ...PAGES,
      settingsOpen: false,
      // Signing out ends the call: the host unmounts the screen, which
      // releases the mic and tells the gateway (voicelayer.ts cleanup).
      call: null,
      attentionDismissed: [],
    });
  },

  setConnection(connection: ConnectionStatus): void {
    if (state.connection === connection) return;
    emit({
      ...state,
      connection,
      hadConnection: state.hadConnection || connection === "open",
      // Back up: the restart is over.
      restartingAt: connection === "open" ? null : state.restartingAt,
    });
  },

  /** The gateway said it is restarting (frame or close 1012); null clears it (back, or the 90 s grace ran out). */
  setRestarting(at: number | null): void {
    if (state.restartingAt === at) return;
    if (at !== null && state.restartingAt !== null) return; // keep the first mark — the grace runs from it
    emit({ ...state, restartingAt: at });
  },

  setDraft(bot: string, text: string): void {
    if ((state.drafts[bot] ?? "") === text) return;
    emit({ ...state, drafts: { ...state.drafts, [bot]: text } });
  },

  /** A message he deleted (here or on another device) leaves the thread. */
  dropMessage(bot: string, messageId: string): void {
    const thread = state.threads[bot];
    if (!thread?.some((m) => m.meta?.messageId === messageId)) return;
    emit({ ...state, threads: { ...state.threads, [bot]: thread.filter((m) => m.meta?.messageId !== messageId) } });
  },

  /** What the next message to this agent is about; null takes it off. */
  setAbout(bot: string, about: MessageAbout | null): void {
    const abouts = { ...state.abouts };
    if (about) abouts[bot] = about;
    else delete abouts[bot];
    emit({ ...state, abouts });
  },

  setView(view: View): void {
    // A destination always lands on its page: picking one while Settings is
    // open closes Settings (the redesign renders Settings as a page).
    if (state.view === view) {
      if (state.settingsOpen) emit({ ...state, settingsOpen: false });
      return;
    }
    emit({ ...state, view, settingsOpen: false, mobileThreadOpen: false, mobileFilesOpen: false, toolFilter: "all", mcL2: null, mcL3: null, reviewItem: null, buildsItem: null, waItem: null });
  },

  /** Open WhatsApp — on the board (C12), or straight onto a thread, scrolled to one gap. */
  openWhatsApp(key: string | null = null, gap: string | null = null): void {
    emit({ ...state, view: "whatsapp", waItem: key ? { key, gap } : null, reviewItem: null, buildsItem: null, mobileThreadOpen: false, mobileFilesOpen: false, settingsOpen: false });
  },

  closeWhatsAppItem(): void {
    if (!state.waItem) return;
    emit({ ...state, waItem: null });
  },

  setWhatsAppTab(tab: "gaps" | "inbox"): void {
    if (state.waTab === tab) return;
    emit({ ...state, waTab: tab });
  },

  setWhatsAppWaiting(n: number): void {
    if (state.waWaiting === n) return;
    emit({ ...state, waWaiting: n });
  },

  whatsappChanged(): void {
    emit({ ...state, waRev: state.waRev + 1 });
  },

  /** Open Builds (optionally straight onto one card — #builds/<id>, push taps). */
  openBuilds(id: string | null = null): void {
    emit({ ...state, view: "builds", buildsItem: id, reviewItem: null, mobileThreadOpen: false, mobileFilesOpen: false, settingsOpen: false });
  },

  /** Put the app back on one screen after the release reload (NavSnapshot). */
  restoreNav(snap: NavSnapshot): void {
    emit({
      ...state,
      view: snap.view,
      buildsItem: snap.view === "builds" ? snap.buildsItem : null,
      reviewItem: snap.view === "review" ? snap.reviewItem : null,
      waItem: snap.view === "whatsapp" ? snap.waItem : null,
      activeBot: snap.activeBot ?? state.activeBot,
      mobileThreadOpen: snap.view === "messages" && snap.mobileThreadOpen,
      mobileFilesOpen: false,
      settingsOpen: false,
    });
  },

  closeBuildItem(): void {
    if (!state.buildsItem) return;
    emit({ ...state, buildsItem: null });
  },

  setBuildsNeedYou(n: number): void {
    if (state.buildsNeedYou === n) return;
    emit({ ...state, buildsNeedYou: n });
  },

  buildsChanged(): void {
    emit({ ...state, buildsRev: state.buildsRev + 1 });
  },

  setAttention(items: AttentionItem[]): void {
    const same = items.length === state.attention.length && items.every((it, i) => it.key === state.attention[i].key && it.line === state.attention[i].line);
    if (same) return;
    emit({ ...state, attention: items });
  },

  /** "Not now" (the bar's ×, or seen in the bell) — remembered per user. A new occurrence (new key) comes back on its own. */
  dismissAttention(...keys: string[]): void {
    const fresh = keys.filter((k) => !state.attentionDismissed.includes(k));
    if (!fresh.length) return;
    // Merged with what is stored, so another open tab's dismissals are never written over (Codex review).
    const attentionDismissed = [...new Set([...loadDismissed(state.user?.userId), ...state.attentionDismissed, ...fresh])];
    saveDismissed(state.user?.userId, attentionDismissed);
    emit({ ...state, attentionDismissed });
  },

  watchShip(w: { cardId: string; title: string } | null): void {
    if (w?.cardId === state.shipWatch?.cardId && w?.title === state.shipWatch?.title) return;
    emit({ ...state, shipWatch: w, shipLive: w ? state.shipLive : null });
  },

  setShipLive(ship: ShipState | null): void {
    if (JSON.stringify(ship) === JSON.stringify(state.shipLive)) return;
    emit({ ...state, shipLive: ship });
  },

  /** /health answered: remember the sha. The first one seen is "before"; a later different one is "now". */
  setGatewaySha(sha: string | null): void {
    if (!sha || sha === state.gatewayShaNow) return;
    emit({ ...state, gatewayShaBefore: state.gatewayShaNow ?? state.gatewayShaBefore ?? sha, gatewayShaNow: sha });
  },

  /**
   * "Answer in thread" (C9): the panel never answers. It opens the agent's
   * thread with the question quoted in the composer; the answer is a normal
   * message there, so there is one record.
   *
   * `asked`: the run and the needs_operator record. The quote is
   * remembered against them; when he SENDS words under that quote, the send
   * names that exact question so the gateway clears it (build_answered).
   * Backing out, or Later, clears nothing. Past MAX_ANSWERS a quote is simply
   * not linked — that card keeps asking.
   */
  answerInThread(bot: string, quote: string, asked: { build: string | null | undefined; record: string | null | undefined } | null = null): void {
    const quoted = quote.split("\n").map((l) => `> ${l}`).join("\n");
    const existing = state.drafts[bot]?.trim();
    const links = state.answerLinks[bot] ?? [];
    const others = asked?.build ? links.filter((l) => l.build !== asked.build) : links;
    const link: AnswerLink | null = asked?.build && asked.record && others.length < MAX_ANSWERS ? { build: asked.build, record: asked.record, quote: quoted } : null;
    emit({
      ...state,
      view: "messages",
      activeBot: bot,
      mobileThreadOpen: true,
      buildsItem: null,
      settingsOpen: false,
      drafts: { ...state.drafts, [bot]: existing ? `${existing}\n\n${quoted}\n\n` : `${quoted}\n\n` },
      answerLinks: link ? { ...state.answerLinks, [bot]: [...others, link] } : state.answerLinks,
    });
  },

  /** Open Review (optionally straight onto one item — push deep links). */
  openReview(id: string | null = null): void {
    emit({ ...state, view: "review", reviewItem: id, mobileThreadOpen: false, mobileFilesOpen: false, settingsOpen: false });
  },

  closeReviewItem(): void {
    if (!state.reviewItem) return;
    emit({ ...state, reviewItem: null });
  },

  setReviewWaiting(n: number): void {
    if (state.reviewWaiting === n) return;
    emit({ ...state, reviewWaiting: n });
  },

  reviewChanged(waiting?: number): void {
    // A review item can sit on a build card (B4), so Builds refetches too.
    emit({ ...state, reviewRev: state.reviewRev + 1, buildsRev: state.buildsRev + 1, reviewWaiting: typeof waiting === "number" ? waiting : state.reviewWaiting });
  },

  openMcCard(key: string): void {
    emit({ ...state, view: "mission-control", mcL2: key, mcL3: null, settingsOpen: false });
  },

  closeMcCard(): void {
    emit({ ...state, mcL2: null, mcL3: null });
  },

  openFitnessDay(id: string): void {
    emit({ ...state, mcL3: id });
  },

  closeFitnessDay(): void {
    emit({ ...state, mcL3: null });
  },

  setToolFilter(toolFilter: string): void {
    if (state.toolFilter === toolFilter) return;
    emit({ ...state, toolFilter });
  },

  toggleSidebar(): void {
    const sidebarCollapsed = !state.sidebarCollapsed;
    try {
      localStorage.setItem("ahi-sidebar-collapsed", sidebarCollapsed ? "1" : "0");
    } catch {}
    emit({ ...state, sidebarCollapsed });
  },

  /** Mobile push/pop — one context per screen. */
  openMobileThread(bot: string): void {
    emit({ ...state, activeBot: bot, mobileThreadOpen: true });
  },

  popMobile(): void {
    // Back over an open media sheet closes the sheet, not the thread.
    if (state.mediaPanelOpen) {
      emit({ ...state, mediaPanelOpen: false });
      return;
    }
    if (!state.mobileThreadOpen) return;
    emit({ ...state, mobileThreadOpen: false });
  },

  /** Mobile Files drill-in (3f#2) — category picked on layer-1 (toolFilter
   *  is already set by the row's onSelect); its files push as layer-2,
   *  mirroring agents→thread. */
  pushMobileFiles(): void {
    if (state.mobileFilesOpen) return;
    emit({ ...state, mobileFilesOpen: true });
  },

  popMobileFiles(): void {
    if (!state.mobileFilesOpen) return;
    emit({ ...state, mobileFilesOpen: false });
  },

  setMcFiles(files: McFile[]): void {
    const mcFiles: Record<string, McFile> = {};
    for (const f of files) mcFiles[f.name] = f;
    emit({ ...state, mcFiles });
  },

  mcUpdate(name: string, entry: McFile): void {
    // Live push for a card — merge and stamp for the brass pulse.
    const prev = state.mcFiles ?? {};
    emit({ ...state, mcFiles: { ...prev, [name]: { ...entry, touchedAt: Date.now() } } });
  },

  setFitnessEntries(fitnessEntries: McL2Entry[]): void {
    emit({ ...state, fitnessEntries });
  },

  toggleSettings(open?: boolean): void {
    const settingsOpen = open ?? !state.settingsOpen;
    if (settingsOpen === state.settingsOpen) return;
    emit({ ...state, settingsOpen });
  },

  /* ── The live call (call-minimize-pill) ───────────────────────────── */

  /**
   * Open the call screen for this agent. Tapping the voice button on the
   * agent whose call is already running brings a minimized call back
   * instead of starting a second one.
   */
  startCall(bot: string): void {
    const cur = state.call;
    if (cur && cur.bot === bot) {
      if (cur.minimized) emit({ ...state, call: { bot, minimized: false } });
      return;
    }
    emit({ ...state, call: { bot, minimized: false } });
  },

  /** Hide the call screen behind the pill. The call keeps running. */
  minimizeCall(): void {
    const cur = state.call;
    if (!cur || cur.minimized) return;
    emit({ ...state, call: { ...cur, minimized: true } });
  },

  /** Bring the full call screen back over whatever view is open. */
  restoreCall(): void {
    const cur = state.call;
    if (!cur || !cur.minimized) return;
    emit({ ...state, call: { ...cur, minimized: false } });
  },

  /** The call screen is done (the call ended and its glow collapsed, or he backed out of a failed start). */
  leaveCall(): void {
    if (!state.call) return;
    emit({ ...state, call: null });
  },

  setClips(clips: Clip[]): void {
    emit({ ...state, clips });
  },

  setFiles(filesList: FileEntry[]): void {
    emit({ ...state, filesList });
  },

  /**
   * Install the signed-in user's bills — only if `owner` (stamped when the
   * request started) is still the signed-in user, in the same sign-in.
   * Returns whether it was installed.
   */
  setBills(bills: Bill[], billSettings: BillSettings, owner: AuthStamp): boolean {
    if (!stampIsCurrent(owner)) return false;
    emit({ ...state, bills, billSettings });
    return true;
  },
  setCosts(costEntries: CostEntry[]): void {
    emit({ ...state, costEntries });
  },

  setFileCategories(fileCategories: string[]): void {
    emit({ ...state, fileCategories });
  },

  setCostCategories(costCategories: Array<{ key: string; label: string; builtin: boolean }>): void {
    emit({ ...state, costCategories });
  },

  setActiveBot(bot: string | null): void {
    emit({ ...state, activeBot: bot });
  },

  mergeMessages(messages: MessageEvent[]): void {
    if (!messages.length) return;
    const byBot = new Map<string, MessageEvent[]>();
    for (const m of messages) {
      if (isPrivate(m)) continue;
      const list = byBot.get(m.bot) ?? [];
      list.push(m);
      byBot.set(m.bot, list);
    }
    if (!byBot.size) return;
    const threads = { ...state.threads };
    for (const [bot, list] of byBot) {
      threads[bot] = mergeThread(threads[bot] ?? [], list);
    }
    emit({ ...state, threads, hydratedFromCache: false });
  },

  /** The reconnect history frame is authoritative for the recent window.
   *  Replace that window per bot so server-side deletions do not survive
   *  forever in the instant-shell cache. Older cached history and unsent
   *  optimistic messages remain intact. `since`: the frame is all there is
   *  from that moment, in every conversation, also one it says nothing of. */
  reconcileHistory(messages: MessageEvent[], since?: string): void {
    if (!messages.length && since === undefined) return;
    const byBot = new Map<string, MessageEvent[]>();
    for (const message of messages) {
      if (isPrivate(message)) continue;
      const list = byBot.get(message.bot) ?? [];
      list.push(message);
      byBot.set(message.bot, list);
    }

    const threads = { ...state.threads };
    for (const bot of since === undefined ? byBot.keys() : new Set([...Object.keys(threads), ...byBot.keys()])) {
      const incoming = (byBot.get(bot) ?? []).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      const windowStart = since ?? incoming[0].timestamp;
      const retained = (threads[bot] ?? []).filter((m) => notStored(m) || m.timestamp.localeCompare(windowStart) < 0);
      threads[bot] = mergeThread(retained, incoming);
    }
    emit({ ...state, threads, hydratedFromCache: false });
  },

  /** One conversation as the gateway has it. Of what was here when it was asked (`had`), whatever it no longer has was
   *  deleted while this device was away. `whole`: these are all of them, not only the last ones. */
  conversationRead(bot: string, messages: MessageEvent[], had: LocalMessage[], whole: boolean): void {
    const there = new Set(messages.map((m) => m.meta?.messageId)), from = messages[0]?.timestamp ?? "", old = new Set(had);
    const left = (state.threads[bot] ?? []).filter((m) => !old.has(m) || notStored(m) || there.has(m.meta?.messageId) || (!whole && m.timestamp <= from));
    emit({ ...state, threads: { ...state.threads, [bot]: mergeThread(left, messages) }, hydratedFromCache: false });
  },

  toggleMediaPanel(open?: boolean): void {
    const next = open ?? !state.mediaPanelOpen;
    if (next === state.mediaPanelOpen) return;
    emit({ ...state, mediaPanelOpen: next });
  },

  /** Scroll the thread of `bot` to one message (the panel's "Show in chat").
   *  Switches to that agent's thread; the caller has already made sure the
   *  message is loaded (lib/mediaPanel.ts ensureLoaded). */
  revealMessage(bot: string, messageId: string, closePanel: boolean): void {
    emit({
      ...state,
      view: "messages",
      settingsOpen: false,
      activeBot: bot,
      mobileThreadOpen: true,
      mediaPanelOpen: closePanel ? false : state.mediaPanelOpen,
      reveal: { bot, messageId, nonce: (state.reveal?.nonce ?? 0) + 1 },
    });
  },

  revealDone(nonce: number): void {
    if (state.reveal?.nonce !== nonce) return;
    emit({ ...state, reveal: null });
  },

  markDeepened(bot: string): void {
    emit({ ...state, deepened: { ...state.deepened, [bot]: true } });
  },

  /** Optimistic send: bubble + outbox entry exist before any network I/O.
   *  Clears the bot's draft in the same emit (single render). `aside`: written somewhere else than the
   *  message box, with what it is about; what waits in the box, and what that is about, stays. `box`: what
   *  stood in the message box when he pressed Send. It leaves the box; other words that stand there by now stay. */
  enqueueSend(bot: string, text: string, user: UserPublic, attachmentIds: string[] = [], answered: SentAnswer[] = [], aside?: { about?: MessageAbout | null; box?: string }): string {
    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // The questions this send answers: words under a linked quote. The draft empties
    // on send, so every link for this bot is spent.
    const answers = [...answered, ...(aside ? [] : answersFor(state.answerLinks[bot] ?? [], text))];
    const answerLinks = { ...state.answerLinks };
    const about = aside ? aside.about : state.abouts[bot];
    const abouts = { ...state.abouts };
    const left = !aside ? "" : aside.box === undefined ? state.drafts[bot] : leftOver(state.drafts[bot] ?? "", aside.box);
    if (!aside || (aside.box !== undefined && !left)) delete answerLinks[bot];
    if (!aside || (aside.box !== undefined && abouts[bot] === aside.about)) delete abouts[bot];
    const msg: LocalMessage = {
      type: "message",
      bot,
      direction: "in",
      contentType: attachmentIds.length ? "photo" : "text",
      text,
      timestamp: new Date().toISOString(),
      chatId: 0,
      userId: user.userId,
      senderName: user.name,
      source: "app",
      localId,
      pending: true,
      ...(answers.length ? { answers } : {}),
      ...(about ? { meta: { about } } : {}),
    };
    const outbox: OutboxEntry[] = [
      ...state.outbox,
      { localId, bot, text, createdAt: msg.timestamp, ...(attachmentIds.length ? { attachmentIds } : {}), ...(answers.length ? { answers } : {}), ...(about ? { about } : {}) },
    ];
    // On the device BEFORE it becomes sendable: closing the app now cannot lose it.
    const kept = keepOutboxEntry(user.userId, outbox[outbox.length - 1]);
    if (kept) performance.mark?.("ahi:outbox-saved");
    emit({
      ...state,
      threads: { ...state.threads, [bot]: [...(state.threads[bot] ?? []), msg] },
      outbox,
      sendsNotKept: state.sendsNotKept || !kept,
      awaiting: { ...state.awaiting, [bot]: Date.now() },
      drafts: left === state.drafts[bot] ? state.drafts : { ...state.drafts, [bot]: left ?? "" },
      answerLinks,
      abouts,
    });
    return localId;
  },

  /** Which agents the server will accept voice mode for. */
  setVoiceBots(bots: string[], elevenBots: string[] = [], voiceLive = false): void {
    emit({ ...state, voiceBots: bots, elevenBots, voiceLive });
  },

  /** Mirror the durable voice queue. Called on every queue change, which
   *  during a drain is often — so identical lists do not re-render. */
  setVoiceOutbox(voiceOutbox: VoiceOutboxItem[]): void {
    if (sameVoiceOutbox(state.voiceOutbox, voiceOutbox)) return;
    emit({ ...state, voiceOutbox });
  },

  setVoiceOutboxWarning(voiceOutboxWarning: Key | null): void {
    if (state.voiceOutboxWarning === voiceOutboxWarning) return;
    emit({ ...state, voiceOutboxWarning });
  },

  /** The gateway has it (its answer to the POST, or its echo over the socket): out of the outbox, and
   *  the bubble moves from waiting to sent. */
  sendDelivered(localId: string): void {
    const entry = state.outbox.find((e) => e.localId === localId);
    if (!entry) return;
    const outbox = state.outbox.filter((e) => e.localId !== localId);
    const thread = state.threads[entry.bot] ?? [];
    const idx = thread.findIndex((m) => m.localId === localId && m.pending);
    const threads = idx < 0 ? state.threads : { ...state.threads, [entry.bot]: [...thread.slice(0, idx), { ...thread[idx], pending: false }, ...thread.slice(idx + 1)] };
    emit({ ...state, outbox, threads, delivery: withDelivery(state.delivery, localId, entry.bot, "sent") });
    dropOutboxEntry(state.user?.userId, localId);
  },

  /** Server rejected the send — bubble becomes failed (tap-to-retry). The entry stays, with what it carried. */
  sendRejected(localId: string, why?: string): void {
    const entry = state.outbox.find((e) => e.localId === localId);
    if (!entry) return;
    const outbox = state.outbox.map((e) => (e.localId === localId ? { ...e, failed: true, held: false } : e));
    let threads = state.threads;
    const thread = threads[entry.bot] ?? [];
    const idx = thread.findIndex((m) => m.localId === localId);
    if (idx >= 0) {
      const next = [...thread];
      next[idx] = { ...next[idx], pending: false, failed: true, why };
      threads = { ...threads, [entry.bot]: next };
    }
    const awaiting = { ...state.awaiting };
    delete awaiting[entry.bot];
    emit({ ...state, outbox, threads, awaiting });
    keepOutboxEntry(state.user?.userId, { ...entry, failed: true });
  },

  /** He gave up on a message that was never sent. */
  dropUnsent(bot: string, localId: string): void {
    dropOutboxEntry(state.user?.userId, localId);
    emit({ ...state, outbox: state.outbox.filter((e) => e.localId !== localId), threads: { ...state.threads, [bot]: (state.threads[bot] ?? []).filter((m) => m.localId !== localId || !(m.pending || m.failed)) } });
  },

  /** Tap-to-retry on a failed bubble: back to pending, re-queued. */
  retrySend(bot: string, localId: string): void {
    const thread = state.threads[bot];
    if (!thread) return;
    const idx = thread.findIndex((m) => m.localId === localId);
    if (idx < 0) return;
    const msg = thread[idx];
    const next = [...thread];
    next[idx] = { ...msg, pending: true, failed: false, why: undefined };
    const had = state.outbox.find((e) => e.localId === localId);
    const entry: OutboxEntry = had ? { ...had, failed: false, held: false } : { localId, bot, text: msg.text, createdAt: msg.timestamp, ...(msg.answers?.length ? { answers: msg.answers } : {}), ...(msg.meta?.about ? { about: msg.meta.about } : {}) };
    const outbox = [...state.outbox.filter((e) => e.localId !== localId), entry];
    emit({
      ...state,
      threads: { ...state.threads, [bot]: next },
      outbox,
      awaiting: { ...state.awaiting, [bot]: Date.now() },
    });
    keepOutboxEntry(state.user?.userId, entry);
  },

  /**
   * Messages brought back from an earlier run of the app may now be sent. With `afterHistory`, the ones
   * the gateway's history already shows are dropped first (it has them; an older gateway that cannot
   * recognise a repeat would otherwise store a second copy).
   */
  releaseHeld(afterHistory: boolean): void {
    if (!state.outbox.some((e) => e.held)) return;
    const has = (e: OutboxEntry) => afterHistory && (state.threads[e.bot] ?? []).some((m) => m.meta?.clientMessageId === e.localId);
    for (const e of state.outbox) if (e.held && has(e)) dropOutboxEntry(state.user?.userId, e.localId);
    const outbox = state.outbox.filter((e) => !(e.held && has(e))).map((e) => (e.held ? { ...e, held: false } : e));
    emit({ ...state, outbox });
  },

  /** A sent message moved on: the gateway has it, the agent has it, the agent is answering. */
  setDelivery(id: string, bot: string, status: DeliveryStatus): void {
    const delivery = withDelivery(state.delivery, id, bot, status);
    if (delivery === state.delivery) return;
    emit({ ...state, delivery });
  },

  /** On (re)connect the gateway lists the turns it holds. That list is the truth: anything the app still
   *  showed as with the agent, and is not on it, finished while the app was away.
   *
   *  `replies` (a newer gateway) = the answers being written right now, with their text so far.
   *  They REPLACE whatever stream cards the app held: the text is the gateway's, not this app's memory of
   *  it, and the chunks that follow say where they belong. An older gateway sends none and nothing changes. */
  turnState(turns: Array<{ bot: string; messageId?: string | null; clientMessageId?: string | null; status: string }>, replies?: LiveReplyFrame[]): void {
    const delivery: AppState["delivery"] = {};
    for (const [id, d] of Object.entries(state.delivery)) if (d.status === "sent") delivery[id] = d;
    const awaiting = { ...state.awaiting };
    for (const t of turns) {
      const id = t.clientMessageId ?? t.messageId;
      if (!id) continue;
      const running = t.status === "received";
      delivery[id] = { bot: t.bot, status: running ? "received" : "sent" };
      if (running && !awaiting[t.bot]) awaiting[t.bot] = Date.now();
    }
    let streams = state.streams;
    if (replies) {
      streams = {};
      for (const r of replies) {
        if (typeof r?.streamId !== "string" || typeof r.bot !== "string") continue;
        const originMessageId = r.clientMessageId ?? r.messageId ?? null;
        streams[r.streamId] = { streamId: r.streamId, bot: r.bot, text: String(r.text ?? ""), tools: Array.isArray(r.tools) ? r.tools.map(String) : [], steps: Array.isArray(r.steps) ? r.steps : [], done: !!r.done, error: null, messageStart: Number(r.messageStart) || 0, originMessageId, named: !!originMessageId };
        if (originMessageId) delivery[originMessageId] = { bot: r.bot, status: "answering" };
        delete awaiting[r.bot]; // the reply itself is on screen
      }
    }
    emit({ ...state, delivery, awaiting, streams });
  },

  clearAwaiting(bot: string): void {
    if (!(bot in state.awaiting)) return;
    const awaiting = { ...state.awaiting };
    delete awaiting[bot];
    emit({ ...state, awaiting });
  },

  /** The typing dots stay while the agent holds a message. */
  restIfIdle(bot: string): void {
    if (!Object.values(state.delivery).some((d) => d.bot === bot && d.status === "received")) actions.clearAwaiting(bot);
  },

  // ── Stream lifecycle ──
  streamStart(streamId: string, bot: string, answers: string | null = null): void {
    // The one the gateway names. Without that: the message the agent holds, else the newest one sent.
    const held = Object.entries(state.delivery).find(([, d]) => d.bot === bot && d.status === "received")?.[0];
    const origin = [...(state.threads[bot] ?? [])].reverse().find((m) => m.direction === "in");
    const originMessageId = answers ?? held ?? (origin ? localMessageId(origin) : null);
    emit({
      ...state,
      delivery: originMessageId && state.delivery[originMessageId] ? withDelivery(state.delivery, originMessageId, bot, "answering") : state.delivery,
      streams: { ...state.streams, [streamId]: {
        streamId,
        bot,
        text: "",
        tools: [],
        steps: [],
        done: false,
        error: null,
        messageStart: 0,
        originMessageId,
        named: !!answers,
      } },
    });
  },

  streamChunk(streamId: string, chunk: string, at?: number): void {
    const s = state.streams[streamId];
    if (!s) return;
    const next = appendStreamChunkText(s, chunk, at);
    if (next !== s) emit({ ...state, streams: { ...state.streams, [streamId]: next } });
  },

  streamTool(streamId: string, toolName: string): void {
    const s = state.streams[streamId];
    if (!s || s.tools.includes(toolName)) return;
    emit({
      ...state,
      streams: {
        ...state.streams,
        [streamId]: { ...s, messageStart: s.text.length, tools: [...s.tools, toolName] },
      },
    });
  },

  /** A step he can read, or one that turned out not to have worked (the same number again). */
  streamStep(streamId: string, step: Step): void {
    const s = state.streams[streamId];
    if (s) emit({ ...state, streams: { ...state.streams, [streamId]: { ...s, steps: [...s.steps.filter((x) => x.n !== step.n), step].sort((a, b) => a.n - b.n) } } });
  },

  streamEnd(streamId: string, finalText?: string, error?: string): void {
    const s = state.streams[streamId];
    if (!s) return;
    emit({
      ...state,
      streams: {
        ...state.streams,
        [streamId]: { ...s, text: finalText ?? s.text, messageStart: finalText ? 0 : s.messageStart, done: true, error: error ?? null },
      },
    });
  },

  cancelStream(streamId: string, bot: string, status: "cancelled" | "steered"): void {
    const stream = state.streams[streamId];
    const targetBot = stream?.bot ?? bot;
    const streams = { ...state.streams };
    delete streams[streamId];

    let threads = state.threads;
    if (stream?.originMessageId) {
      const thread = state.threads[targetBot] ?? [];
      const next = thread.map((m) =>
        m.direction === "in" && localMessageId(m) === stream.originMessageId
          ? {
              ...m,
              pending: false,
              cancelled: status === "cancelled",
              steered: status === "steered",
              meta: { ...m.meta, turnStatus: status },
            }
          : m,
      );
      threads = { ...threads, [targetBot]: next };
    }

    const awaiting = { ...state.awaiting };
    delete awaiting[targetBot];
    const delivery = { ...state.delivery };
    if (stream?.originMessageId) delete delivery[stream.originMessageId];
    emit({ ...state, streams, threads, awaiting, delivery });
  },

  /** Contract rule (AUDIT.md §2.3 #3): the canonical `out` message that
   *  follows a finished stream replaces the stream card. Called when an
   *  out-message for that bot arrives, and when the gateway says a turn is over.
   *
   *  A message that names nothing (a reminder, news of a build, a card) may land in the middle of an answer:
   *  it ends no answer the gateway named. It only replaces a finished stream nobody named. */
  consumeStreamsFor(bot: string, answered: string | null = null): void {
    const over = Object.values(state.streams).filter((s) => s.bot === bot && (answered ? !s.originMessageId || s.originMessageId === answered : s.done && !s.named));
    const ids = over.map((s) => s.streamId);
    const done = (answered ? [answered] : over.map((s) => s.originMessageId ?? "")).filter((id) => state.delivery[id]);
    if (!ids.length && !done.length) return;
    const streams = { ...state.streams };
    for (const id of ids) delete streams[id];
    const delivery = { ...state.delivery };
    for (const id of done) delete delivery[id];
    emit({ ...state, streams, delivery });
  },

  /** Reconnect replay only includes canonical messages, never stream
   *  lifecycle frames. Any unfinished stream or awaiting marker that survived
   *  a disconnect is stale UI and will be superseded by replay/live messages. */
  reconcileStreamsAfterReconnect(): void {
    const orphanIds = Object.values(state.streams)
      .filter((s) => !s.done)
      .map((s) => s.streamId);
    if (!orphanIds.length && !Object.keys(state.awaiting).length) return;

    const streams = orphanIds.length ? { ...state.streams } : state.streams;
    for (const id of orphanIds) delete streams[id];

    emit({ ...state, streams, awaiting: {} });
  },
};

// ── Server event router ─────────────────────────────────────────────

export function handleServerEvent(ev: ServerEvent): void {
  // A call's token stream is tagged `voiceCall` by the gateway: it belongs to
  // the voice screen, which has already had it (App dispatches to the voice bus
  // first). The thread must ignore it, because nothing would ever clean up
  // after it — a voice reply is not written to the thread as a message, so the
  // out-message that normally consumes a finished stream card never arrives,
  // and the bubble would simply sit there once the call ended.
  //
  // The call's container card is a plain message and is NOT tagged, so it still
  // lands. That card is a call's only representation in the thread.
  if ((ev as { voiceCall?: string }).voiceCall) return;

  switch (ev.type) {
    case "review-update":
      actions.reviewChanged((ev as { waiting?: number }).waiting);
      break;
    case "app-update": {
      const u = ev as { what?: string; botName?: string; id?: string; message?: MessageEvent };
      if (u.what === "message-gone" && u.botName && u.id) actions.dropMessage(u.botName, u.id);
      else if (u.what === "message-back" && u.message) actions.mergeMessages([u.message]);
      break;
    }
    case "builds-update":
      actions.buildsChanged();
      break;
    case "restarting":
      actions.setRestarting(Date.now());
      break;
    case "session": {
      const se = ev as { user: UserPublic; voiceBots?: string[]; elevenBots?: string[]; voiceLive?: boolean };
      actions.sessionResolved(se.user);
      actions.setVoiceBots(se.voiceBots ?? [], se.elevenBots ?? [], se.voiceLive === true);
      void loadSetup();
      break;
    }
    case "history":
      actions.reconcileHistory((ev as HistoryEvent).messages ?? [], (ev as HistoryEvent).since);
      actions.releaseHeld(true);
      break;
    case "turn-state": {
      const t = ev as { turns?: Parameters<typeof actions.turnState>[0]; streams?: LiveReplyFrame[] };
      actions.turnState(t.turns ?? [], Array.isArray(t.streams) ? t.streams : undefined);
      break;
    }
    case "turn-status": {
      const t = ev as { botName?: string; messageId?: string | null; clientMessageId?: string | null; status?: string };
      const id = t.clientMessageId ?? t.messageId;
      if (id && t.botName) actions.setDelivery(id, t.botName, t.status === "received" ? "received" : "sent");
      break;
    }
    case "message": {
      const msg = ev as MessageEvent;
      // Our own message coming back: the gateway has it, whatever became of the answer to the POST.
      const echoed = msg.direction === "in" ? msg.meta?.clientMessageId : undefined;
      if (echoed && state.outbox.some((e) => e.localId === echoed)) actions.sendDelivered(echoed);
      else if (echoed && state.voiceOutbox.some((v) => v.id === echoed)) actions.setDelivery(echoed, msg.bot, "sent");
      // A search card (or a studio card landing) is not the agent's reply: it
      // must not end a live stream or the typing state (the owner can search, or a
      // job can land, while the agent answers).
      if (msg.direction === "out" && !msg.meta?.search && !msg.meta?.studio) {
        const to = msg.meta?.replyTo;
        actions.consumeStreamsFor(msg.bot, to ? to.clientMessageId ?? to.messageId : null);
        actions.restIfIdle(msg.bot);
      }
      actions.mergeMessages([msg]);
      break;
    }
    case "turn-over": {
      const t = ev as { botName?: string; messageId?: string | null; clientMessageId?: string | null }, id = t.clientMessageId ?? t.messageId;
      if (!t.botName || !id) break;
      actions.consumeStreamsFor(t.botName, id);
      actions.restIfIdle(t.botName);
      break;
    }
    case "stream-start": {
      const s = ev as StreamStartEvent, bot = s.botName;
      actions.streamStart(s.streamId, bot, s.clientMessageId ?? s.messageId ?? null);
      actions.clearAwaiting(bot); // live stream replaces the typing indicator
      break;
    }
    case "stream-chunk":
      actions.streamChunk((ev as { streamId: string }).streamId, (ev as { chunk: string }).chunk ?? "", (ev as { at?: number }).at);
      break;
    case "stream-tool-use":
      actions.streamTool((ev as { streamId: string }).streamId, (ev as { toolName: string }).toolName ?? "tool");
      break;
    case "stream-step":
      actions.streamStep(...((e) => [e.streamId, e.step] as const)(ev as unknown as { streamId: string; step: Step }));
      break;
    case "stream-end":
      actions.streamEnd((ev as { streamId: string }).streamId, (ev as { finalText?: string }).finalText);
      break;
    case "stream-error": {
      const e = ev as { streamId: string; botName: string; error?: string };
      if (e.error === "stopped" || e.error === "steered") {
        actions.cancelStream(e.streamId, e.botName, e.error === "stopped" ? "cancelled" : "steered");
      } else {
        actions.streamEnd(e.streamId, undefined, e.error || t("chat.streamError"));
      }
      break;
    }
    case "bills-update": {
      // The gateway sends this only to the bills' owner (scoped by userId).
      const e = ev as { userId?: string; bills?: Bill[]; settings?: BillSettings };
      if (e.bills && e.settings && (!e.userId || e.userId === state.user?.userId)) actions.setBills(e.bills, e.settings, authStamp());
      break;
    }
    case "app-update":
      if ((ev as { what?: string }).what === "setup") void loadSetup();
      break;
    case "brain-update":
      // Doorbell only: the chat's brain chip fetches its own state (redesign/BrainChip.tsx).
      window.dispatchEvent(new CustomEvent(BRAIN_UPDATE_EVENT, { detail: { botName: (ev as { botName?: string }).botName } }));
      break;
    case "codex-live":
      // Doorbell only: the open live panel fetches the delta itself.
      codexLiveNudge((ev as { build?: unknown }).build);
      break;
    case "mc-update": {
      const e = ev as { file?: string; entry?: McFile };
      if (e.file && e.entry) actions.mcUpdate(e.file, e.entry);
      break;
    }
    default:
      // voice-* — Step 3 (recorder port).
      break;
  }
}

// ── Nav resume across the release reload ───────────────────────────────
// main.tsx reloads the page exactly once when a new release's service worker
// takes control. Nothing of the screen lives in the URL, so a tap inside that
// window — the attention bar's Answer on a fresh open after a release (the owner,
//) — used to land on a reset app: Messages, the bar back, nothing
// opened. The screen is stashed just before that reload and taken back once
// on the next boot; a stale stash (older than the TTL) is ignored.
export interface NavSnapshot {
  v: 1;
  at: number;
  view: View;
  buildsItem: string | null;
  reviewItem: string | null;
  waItem: { key: string; gap: string | null } | null;
  activeBot: string | null;
  mobileThreadOpen: boolean;
}
export const NAV_RESUME_KEY = "ahi-nav-resume";
export const NAV_RESUME_TTL_MS = 60_000;

export function navSnapshot(now = Date.now()): NavSnapshot {
  return { v: 1, at: now, view: state.view, buildsItem: state.buildsItem, reviewItem: state.reviewItem, waItem: state.waItem, activeBot: state.activeBot, mobileThreadOpen: state.mobileThreadOpen };
}

function sessionStore(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Called right before the release reload: remember where he is. */
export function stashNav(now = Date.now()): void {
  try {
    sessionStore()?.setItem(NAV_RESUME_KEY, JSON.stringify(navSnapshot(now)));
  } catch {
    /* private mode / quota — the reload still happens, it just lands on Messages */
  }
}

/** The stash, once: read, removed, and null when absent, malformed or older than the TTL. */
export function takeNavResume(now = Date.now()): NavSnapshot | null {
  const store = sessionStore();
  if (!store) return null;
  let raw: string | null = null;
  try {
    raw = store.getItem(NAV_RESUME_KEY);
    store.removeItem(NAV_RESUME_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const snap = JSON.parse(raw) as Partial<NavSnapshot>;
    if (snap?.v !== 1 || typeof snap.at !== "number" || typeof snap.view !== "string") return null;
    if (now - snap.at > NAV_RESUME_TTL_MS || now < snap.at) return null;
    return { v: 1, at: snap.at, view: snap.view, buildsItem: snap.buildsItem ?? null, reviewItem: snap.reviewItem ?? null, waItem: snap.waItem ?? null, activeBot: snap.activeBot ?? null, mobileThreadOpen: !!snap.mobileThreadOpen };
  } catch {
    return null;
  }
}
