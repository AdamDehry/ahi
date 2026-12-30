/**
 * That somebody signed out on this device, kept where every tab sees it. `done` comes when the server has said so. Until
 * then the device is locked here, and the sign-out is asked for again before anybody's session comes back.
 */
export const OUT_KEY = "ahi-signed-out";
interface Out { at: number; done: boolean }

let mem: Out | null = null; // for a browser that keeps nothing, or whose storage is full
const valid = (v: unknown): v is Out => typeof (v as Out | null)?.at === "number";
/** The newest one there is, wherever it is kept; of one and the same, the one that is done. */
const newer = (a: Out | null, b: Out | null): Out | null => (!a || !b ? (a ?? b) : a.at !== b.at ? (a.at > b.at ? a : b) : a.done ? a : b);
function stored(): Out | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(OUT_KEY) ?? "null");
    return valid(v) ? v : null;
  } catch {
    return null;
  }
}
const read = (): Out | null => newer(stored(), mem);
const told = new Set<() => void>();
export const onOut = (fn: () => void): (() => void) => (told.add(fn), () => void told.delete(fn));
globalThis.addEventListener?.("storage", (e) => (e as StorageEvent).key === OUT_KEY && told.forEach((fn) => fn()));
/** The other tabs are told directly too: where nothing could be stored, storage tells them nothing. */
const line = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(OUT_KEY);
(line as unknown as { unref?(): void } | null)?.unref?.();
if (line) line.onmessage = ({ data }) => {
  if (!valid(data)) return;
  mem = newer(mem, { at: data.at, done: data.done === true });
  told.forEach((fn) => fn());
};
function write(out: Out): void {
  mem = out;
  keepOut();
  line?.postMessage(out);
  told.forEach((fn) => fn());
}
/** Writes it down where that did not work before: once somebody's things are cleared from the device there is room. */
export function keepOut(): void {
  const out = read(), was = stored();
  if (!out || (was?.at === out.at && was.done === out.done)) return;
  try {
    localStorage.setItem(OUT_KEY, JSON.stringify(out));
  } catch {
    /* in memory only */
  }
}

/** Which sign-out was the last one here: compared before and after a question that takes a while. */
export const lastOut = (): number => read()?.at ?? 0;
export const outWaits = (): boolean => read()?.done === false;
export const markOut = (): void => write({ at: Math.max(Date.now(), lastOut() + 1), done: false });
export function outDone(): void {
  const out = read();
  if (out && !out.done) write({ ...out, done: true });
}

/** The last sign-in on this device, and the one this tab is part of. */
const IN_KEY = "ahi-signed-in";
const lastIn = (): string => { try { return localStorage.getItem(IN_KEY) ?? ""; } catch { return ""; } };
let mine = lastIn(), sure = false;
/**
 * What is kept on this device may be cleared by this tab. Not when somebody came in after the sign-in it knows: then it is
 * theirs, and only what this tab holds itself goes. Where no sign-in is written down (it could not be) nothing says whose it
 * is, so there it takes `nobodyHere`.
 */
export const mayClear = (): boolean => mine === lastIn() && (mine !== "" || sure);
/** The sign-out was asked for on this tab, or the server says nobody is signed in here: what is kept is no newcomer's. */
export const nobodyHere = (): void => void (sure = true);

/** The last one before the person on this tab came in. */
let seen = lastOut();
/** `fresh`: they signed in here, just now. Else this tab finds them signed in. */
export function cameIn(fresh = false): void {
  seen = lastOut();
  if (fresh) try { localStorage.setItem(IN_KEY, String(Math.max(Date.now(), (Number(lastIn()) || 0) + 1))); } catch {
    // No room for it: then the last one goes too, or a tab that knows that one would take what is kept from now on for its own.
    try { localStorage.removeItem(IN_KEY); } catch { /* nothing is kept here */ }
  }
  mine = lastIn();
  sure = false;
}
/** They were signed out since, here or on another tab. A tab that was put away hears it only when it is looked at again. */
export const wentOut = (): boolean => lastOut() !== seen;
