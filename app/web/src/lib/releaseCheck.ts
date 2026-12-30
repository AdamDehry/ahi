/* ============================================================
   releaseCheck.ts — a long-open tab picks up a new release, and the release
   reload never lands on a live call.

   main.tsx checks for a new service worker once, when the app opens, and the
   browser itself re-checks only on a navigation. The app is a single page: a
   desktop tab left open across a ship never navigates, so it kept running the
   old release while the phone, opened again, had the new one.

   Two rules, both pure so they can be tested without a browser:
   - CHECK again when the tab comes back into view, at most every
     RELEASE_CHECK_EVERY_MS, and never while a call is live (an update found
     mid-call would reload the page under it).
   - RELOAD for a new release only when no call is live, nobody is in the
     middle of signing in, and no voice note, message or draft lives on this
     page only. A release that takes control then (the browser's own check, or a
     check that raced a call starting) waits; the page reloads once the call has
     left, the sign-in is done or given up, or what was here is sent, deleted or
     on the device. A reload he asks for himself is held to the same.
   ============================================================ */
import { getState, subscribe } from "../store";
import { draftsOnlyHere } from "./cache";
import { sendsOnlyHere } from "./outbox-store";

export const RELEASE_CHECK_EVERY_MS = 10 * 60_000;

export function shouldCheckForRelease(o: { visible: boolean; inCall: boolean; lastCheckAt: number; now: number }): boolean {
  return o.visible && !o.inCall && o.now - o.lastCheckAt >= RELEASE_CHECK_EVERY_MS;
}

let held = false;
const waiting = new Set<() => void>();
/** The front door keeps the page as it is while someone is signing in (door/Door.tsx). */
export function holdReloads(on: boolean): void {
  held = on;
  for (const look of [...waiting]) look();
}

/** Each recorder says here whether it holds something a reload would lose: of anyone, or of `who`. */
type Has = (who?: string) => boolean;
const recorders = new Set<Has>();
export const holdsReload = (has: Has): void => void recorders.add(has);
/** A note that was handed on: from here until its first try is over. */
export function holdsReloadUntil(over: Promise<unknown>): void {
  const has = () => true;
  recorders.add(has);
  void over.catch(() => {}).then(() => recorders.delete(has));
}
/** A voice note that is being recorded, waits to be sent, or is on its way. */
export const recordingHere = (who?: string): boolean => [...recorders].some((has) => has(who)) || getState().voiceOutbox.some((v) => v.state === "sending");
/** An update waits for a recording and for nothing else: the recorder says so in one line. */
export const updateWaits = (): boolean => waiting.size > 0 && !getState().call && recordingHere();
const told = new Set<() => void>();
export function onUpdateWaits(fn: () => void): () => void {
  told.add(fn);
  return () => void told.delete(fn);
}

/** What would go with this page if it started again now; the gravest first, null for nothing. */
type OnlyHere = "recording" | "message" | "draft";
export const onlyHere = (who?: string): OnlyHere | null => (recordingHere(who) ? "recording" : sendsOnlyHere(who) ? "message" : draftsOnlyHere() ? "draft" : null);
/** Why the page may not start again now, also when he asks for it himself: each app says it in its own words. */
export type Stays = "call" | OnlyHere;
export const stays = (who?: string): Stays | null => (getState().call ? "call" : onlyHere(who));
/** Signing out: what he is still writing goes with it, as it always did. What somebody else left here stays in the page for them. */
export const staysIn = (): Stays | null => ((why) => (why === "draft" ? null : why))(stays(getState().user?.userId));

/** Run `reload` now when no call is live, nobody is signing in and nothing would be lost, else once that is over. Returns how to call it off. */
export function reloadWhenNoCall(reload: () => void): () => void {
  const free = (): boolean => !held && !stays();
  if (free()) {
    reload();
    return () => {};
  }
  const stop = (): void => {
    waiting.delete(look);
    unsubscribe();
    clearInterval(timer);
  };
  const look = (): void => {
    if (!waiting.has(look) || !free()) return;
    stop();
    reload();
  };
  waiting.add(look);
  const unsubscribe = subscribe(look);
  // A recording, and what the device keeps, are not in the store, so they are looked at.
  const timer = setInterval(look, 500);
  for (const fn of told) fn();
  return stop;
}

/** Re-check for a new release whenever the tab becomes visible again (throttled, never mid-call). */
export function watchForReleases(check: () => void, now: () => number = Date.now): () => void {
  let lastCheckAt = now();
  const onVisible = (): void => {
    const t = now();
    if (!shouldCheckForRelease({ visible: document.visibilityState === "visible", inCall: !!getState().call, lastCheckAt, now: t })) return;
    lastCheckAt = t;
    check();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
  };
}
