/**
 * What the screens read from the gateway. `use(url)` gives what is held at once and fetches behind it; an
 * event from the gateway marks a page old, and only what is on screen is read again. A failed read keeps what
 * was there and says so.
 */
import { onUserLeaves, render } from "./core";
import { fetchAs } from "../lib/as";
import { within } from "../lib/within";
import { inWords, tr } from "./tr";

export interface Res<T> {
  data?: T;
  /** Why the last read failed; `data` is then what was held before, if anything. */
  error?: string;
  /** The answer's status when it failed: 423 is a place he locked. */
  status?: number;
  loading: boolean;
  at: number;
}
interface Entry extends Res<any> { busy: boolean; old: boolean; /** When it was last asked for, answered or not. */ asked: number; /** Which asking its answer belongs to: one from before is dropped. */ turn: number }
const held = new Map<string, Entry>();
let generation = 0;

export class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly body: any) {
    super(message);
  }
}
const OFFLINE = tr("You are offline. This will work when you are back.");
const READ_MS = 20_000;

let locked: (url: string) => void = () => {};
/** Told of every answer that says his Vault is locked, so what was open of it is let go. */
export const onLocked = (fn: typeof locked) => void (locked = fn);

/** Every request says who this page believes is signed in: another tab may have changed it, and then nothing is done or shown. */
export async function ask<T = any>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response, data: any;
  const send = async (signal?: AbortSignal): Promise<void> => {
    res = await fetchAs(url, {
      method,
      cache: "no-store",
      signal,
      headers: { ...(method === "GET" ? {} : { "X-AHI-Review": "1", ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }) }), ...headers },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
    data = await res.json().catch(() => null);
  };
  try {
    await (method === "GET" ? within(READ_MS, send) : send());
  } catch {
    throw new HttpError(navigator.onLine === false ? OFFLINE : tr("The server did not answer. Try again in a moment."), 0, null);
  }
  res = res!;
  if (res.status === 423) locked(url);
  if (!res.ok) throw new HttpError(typeof data?.error === "string" ? data.error : res.status === 401 ? tr("Sign in again to do that.") : res.status === 403 ? tr("That is not open to you.") : res.status === 404 ? tr("It is not there any more.") : tr("That did not work. Try again."), res.status, data);
  return (method === "GET" ? inWords(data) : data) as T;
}
export const get = <T = any>(url: string) => ask<T>("GET", url);
export const post = <T = any>(url: string, body: unknown = {}) => ask<T>("POST", url, body);

function read(url: string, e: Entry): void {
  if (e.busy) return;
  e.busy = true;
  e.old = false;
  e.asked = Date.now();
  const mine = generation, turn = ++e.turn;
  get(url).then(
    (data) => {
      if (mine !== generation || turn !== e.turn) return;
      Object.assign(e, { data, error: undefined, status: undefined, loading: false, busy: false, at: Date.now() });
      render();
    },
    (err: HttpError) => {
      if (mine !== generation || turn !== e.turn) return;
      Object.assign(e, { error: err.message, status: err.status, loading: false, busy: false });
      if (err.status === 404 || err.status === 403 || err.status === 423) e.data = undefined;
      render();
    },
  );
}

const NONE: Res<any> = { loading: false, at: 0 };
/** What is held for this address; the first ask, an old copy or `every` ms going by reads it again. */
export function use<T = any>(url: string | null | false | undefined, every = 0): Res<T> {
  if (!url) return NONE;
  let e = held.get(url);
  if (!e) held.set(url, (e = { loading: true, busy: false, old: true, at: 0, asked: 0, turn: 0 }));
  if ((e.old || (every && e.asked && Date.now() - e.asked > every)) && !e.busy) {
    const it = e;
    queueMicrotask(() => read(url, it));
  }
  return e;
}
/** Something changed: every held page under these addresses is read again when it is next on screen. */
export function reload(...prefixes: string[]): void {
  for (const [url, e] of held) if (prefixes.some((p) => url.startsWith(p))) e.old = true;
  render();
}
/** He opens this one: it is asked for now, also when an earlier asking is still out. What is held stands until the answer. */
export function again(url: string): void {
  const e = held.get(url);
  if (e) Object.assign(e, { old: true, busy: false, turn: e.turn + 1, loading: e.data === undefined, error: undefined });
}
/** Put a known answer in at once (a switch he just moved), before the gateway is asked again. */
export function put<T>(url: string, change: (was: T) => T): void {
  const e = held.get(url);
  if (e?.data !== undefined) e.data = change(e.data);
  render();
}
/** Let go of what is held: figures behind a lock do not stay in the page. */
export function forget(prefix: string): void {
  for (const url of held.keys()) if (url.startsWith(prefix)) held.delete(url);
}
/** A page that failed is asked for again (the Try again button, and coming back online). */
export function retry(): void {
  for (const e of held.values()) if (e.error) Object.assign(e, { old: true, loading: e.data === undefined, error: undefined });
  render();
}
onUserLeaves(() => {
  generation++;
  held.clear();
});
/** Whose time it is. An answer asked for in another one is dropped: `const mine = era(); … if (mine !== era()) return;` */
export const era = () => generation;

/** Which pages each event from the gateway makes old. */
const ON_EVENT: Record<string, string[]> = {
  "review-update": ["/app/review", "/app/needs", "/app/builds", "/app/feed", "/app/ideas"],
  "builds-update": ["/app/builds", "/app/needs", "/app/work", "/app/feed", "/app/today", "/app/activity"],
  "bills-update": ["/app/bills", "/app/vault", "/app/today"],
  "brain-update": ["/app/setup", "/app/session"],
  "mc-update": ["/app/plans"],
  "call-record": ["/app/calls/"],
};
export function onServerEvent(ev: { type: string; what?: string; recordId?: string }): void {
  if (ev.type === "app-update") return reload(...(ev.what === "call" ? ["/app/call"] : ev.what === "needs" ? ["/app/needs"] : ev.what === "session" ? ["/app/setup", "/app/session"] : ev.what === "gmail" ? ["/app/setup", "/app/gmail", "/app/inbox", "/app/connections"] : [`/app/${ev.what}`]));
  const p = ON_EVENT[ev.type];
  if (p) reload(...p);
}
/** Back on the line after a gap: anything may have changed meanwhile. */
export function onReconnect(): void {
  for (const e of held.values()) e.old = true;
  render();
}
