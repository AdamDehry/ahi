import { actions, authStamp, getState } from "../store";
import { fetchSession } from "./api";
import { unsubscribeThisDevice } from "./push";
import { cameIn, keepOut, lastOut, markOut, nobodyHere, onOut, OUT_KEY, outDone, outWaits, wentOut } from "./signed-out";
import { within } from "./within";

const AGAIN_MS = 10_000, OUT_MS = 8_000;
/** The service worker cannot read what the tabs keep. While this is there, an alert that still comes says nothing of what it is about. */
const LOCKED = "ahi-locked";

/**
 * Who is signed in, asked once as the app opens. Only the gateway's own answer signs anyone out: with no
 * connection, or while the gateway restarts, the person remembered on this device stays, with the
 * conversations kept here, and the question is asked again until it is answered. An answer that comes after someone
 * signed in here meanwhile (a phone opened with a code) is about before, and says nothing.
 * A sign-out the server has not heard of comes first: until it has, this device is nobody's.
 */
export async function checkSession(): Promise<void> {
  if (!(await finishSignOut())) return nobodyHere(), actions.sessionResolved(null);
  const { gen } = authStamp(), out = lastOut(), user = await fetchSession();
  if (out !== lastOut()) return checkSession();
  if (gen !== authStamp().gen) return;
  if (user) cameIn();
  else if (user === null) nobodyHere();
  if (user !== undefined) return actions.sessionResolved(user);
  if (!getState().user) return actions.sessionResolved(null);
  setTimeout(() => !getState().sessionChecked && void checkSession(), AGAIN_MS);
}

/** The line dropped: if it was because this device was signed out from another one, it goes to the sign-in page. */
export async function stillSignedIn(): Promise<void> {
  const { gen } = authStamp(), out = lastOut(), said = (await fetch("/ui/session", { cache: "no-store" }).catch(() => null))?.status;
  if (said === 401 && out === lastOut() && gen === authStamp().gen) (nobodyHere(), actions.loggedOut()); // not on an answer from before a sign-out or a new sign-in
}

/** Signs this device out. It is locked at once, in every tab; the sign-in page says when the server has done its part. */
export function signOut(): void {
  cameIn(); // whoever is signed in here now is who goes, with all that is kept of them
  nobodyHere();
  markOut();
  void globalThis.caches?.open(LOCKED).catch(() => {});
  actions.loggedOut();
  keepOut();
  void finishSignOut();
}

let asking: Promise<boolean> | null = null, again: ReturnType<typeof setTimeout> | null = null;
/** True when no sign-out waits here any more. One that does is asked for now, and again until the server says it is done. */
export function finishSignOut(): Promise<boolean> {
  if (!outWaits()) return Promise.resolve(true);
  return (asking ??= alone(ask).finally(() => {
    asking = null;
    if (outWaits()) again ??= setTimeout(() => ((again = null), void finishSignOut()), AGAIN_MS);
  }));
}
/** One tab at a time: an answer still under way in another would sign out whoever came in after this one. */
function alone(fn: () => Promise<boolean>): Promise<boolean> {
  if (!navigator.locks) return fn();
  // A tab that was put to sleep while it asked never lets go: after a while this one asks all the same.
  let mine = false;
  const wait = new AbortController(), t = setTimeout(() => wait.abort(), OUT_MS + 1_000);
  return (navigator.locks.request(OUT_KEY, { signal: wait.signal }, () => ((mine = true), clearTimeout(t), fn())) as unknown as Promise<boolean>).catch(() => (mine ? false : fn()));
}
async function ask(): Promise<boolean> {
  if (!outWaits()) return true;
  void unsubscribeThisDevice(); // the server forgets this device's alerts too, as part of the sign-out
  const ok = await within(OUT_MS, (signal) => fetch("/ui/logout", { method: "POST", signal })).then((r) => r.ok, () => false);
  if (!ok) return false;
  outDone();
  void globalThis.caches?.delete(LOCKED).catch(() => {});
  return true;
}

/** Signed out on another tab: this one lets go too, now or when it is looked at again. */
export function hearSignOut(): void {
  const look = () => void (getState().user && wentOut() && actions.loggedOut());
  onOut(look);
  addEventListener("focus", look);
  addEventListener("pageshow", look);
  document.addEventListener("visibilitychange", look);
  addEventListener("online", () => void finishSignOut());
}
