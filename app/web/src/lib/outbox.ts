import { sendMessage } from "./api";
import { actions, getState, subscribe } from "../store";
import { checkSession } from "./session";

/**
 * Outbox flush engine — the only place send I/O happens.
 *
 * Lifecycle per entry (created by actions.enqueueSend, kept on the device):
 *   POST ok        → sendDelivered (bubble: sent)
 *   server reject  → sendRejected  (bubble → failed, tap-to-retry; the entry stays)
 *   network error  → stays queued; retried with backoff and flushed
 *                    again on WS reconnect / browser 'online'
 *
 * In-flight guard prevents double-POSTs when flush triggers overlap
 * (send + reconnect + online can all fire close together). A repeat that
 * does reach the gateway is harmless: it stores a message once per id.
 *
 * NOTHING is sent until the gateway has confirmed who is signed in
 * (sessionChecked). The screen may open from a remembered user, but a
 * remembered user's kept messages must never leave under a sign-in that
 * now belongs to someone else: on a mismatch the store swaps in the real
 * user's outbox before this ever runs.
 */
const inFlight = new Set<string>();
/** Nothing leaves for an agent while a choice about how he works is still being set (the new app says when). */
let choosing: (bot: string) => boolean = () => false;
export const sendsWaitFor = (fn: typeof choosing) => void (choosing = fn);
export const sendsWait = (bot: string) => choosing(bot);
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 2_000;
const RETRY_MAX = 30_000;
/** How long messages from an earlier run wait for the history frame before they are sent anyway. */
const HELD_MAX_MS = 4_000;

/**
 * Another tab signed this browser in as someone else (the gateway refused a send made in the old user's
 * name, storing nothing). Ask who is signed in now: the store then swaps to that user, and the messages
 * that were waiting stay on the device for their owner. One check at a time.
 */
let rechecking = false;
export function recheckSession(): void {
  if (rechecking) return;
  rechecking = true;
  void checkSession().finally(() => (rechecking = false));
}

export function flushOutbox(): void {
  const { outbox, sessionChecked, user } = getState();
  if (!sessionChecked || !user) return;
  for (const entry of outbox) {
    if (entry.failed || entry.held || inFlight.has(entry.localId) || sendsWait(entry.bot)) continue;
    inFlight.add(entry.localId);
    sendMessage(entry.bot, entry.text, entry.localId, entry.attachmentIds, entry.answers, user.userId, entry.about)
      .then((result) => {
        if (result.ok) {
          retryDelay = 2_000; // network is healthy again
          actions.sendDelivered(entry.localId);
        } else if (result.kind === "rejected") {
          actions.sendRejected(entry.localId, result.error);
        } else if (result.kind === "wrong-user") {
          recheckSession(); // kept, not failed: it is not this sign-in's to send
        } else {
          scheduleRetry(); // network — keep queued, try again later
        }
      })
      .finally(() => inFlight.delete(entry.localId));
  }
}

function scheduleRetry(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryDelay = Math.min(retryDelay * 2, RETRY_MAX);
    flushOutbox();
  }, retryDelay);
}

/** Wire the flush triggers once (App calls this on mount). */
export function initOutboxTriggers(): () => void {
  const onOnline = () => flushOutbox();
  window.addEventListener("online", onOnline);
  // Anything that becomes sendable (a new message, a retry, held messages released) goes out.
  let waiting = 0;
  const unsubscribe = subscribe(() => {
    const { outbox, sessionChecked } = getState();
    const ready = sessionChecked ? outbox.filter((e) => !e.failed && !e.held).length : 0;
    if (ready > waiting) flushOutbox();
    waiting = ready;
  });
  // Held messages go anyway if no history frame has spoken, but never before the sign-in is confirmed.
  const release = setInterval(() => {
    if (!getState().sessionChecked) return;
    actions.releaseHeld(false);
    clearInterval(release);
  }, HELD_MAX_MS);
  return () => {
    window.removeEventListener("online", onOnline);
    unsubscribe();
    clearInterval(release);
  };
}
