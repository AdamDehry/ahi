/**
 * The devices that are signed in. Every browser that opens the app gets an id of its own (cookie `ahi_device`),
 * so it can be named, seen and signed out from another one. A device let in by a code or a fingerprint also gets
 * a key of its own instead of the person's access token; signing it out ends that key for good.
 *
 * A device signed in with the access token keeps it, so older code still knows it after a rollback. Signing one
 * out refuses its cookie; whoever copied the token itself keeps it until the token is changed. APP_DEVICE_TOKENS=on
 * trades that cookie for a key of the device's own the next time it opens the app.
 *
 * A computer's hold-to-talk key is not a sign-in at all: it opens the few calls in aloud.ts and nothing else, so it is
 * kept in a field of its own that no other lookup (nor an older server) reads.
 */
import { isRecords, readState } from "./state-read.js";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { join } from "node:path";
import { atomicWriteJson, gatewayStateRoot } from "./multi-user-paths.js";

export interface Device {
  id: string;
  userId: string;
  name: string;
  kind: "phone" | "laptop";
  via: "token" | "code" | "fingerprint";
  made: string;
  seen: string;
  /** SHA-256 of its own key; none while it holds the access token. */
  key?: string;
  /** SHA-256 of a key that only talks (aloud.ts). */
  talkKey?: string;
  /** When it was signed out. Kept, so its cookie stays refused. */
  out?: string;
}
const KEY = "ahd_", SEEN_EVERY = 5 * 60_000, FORGET = 400 * 86_400_000;
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const path = () => join(gatewayStateRoot(), "app", "devices.json");

let mem: { path: string; list: Device[] } | null = null;
function all(): Device[] {
  const p = path();
  if (mem?.path !== p) mem = { path: p, list: readState<Device[]>(p, (v) => isRecords(v?.list)) ?? [] };
  return mem.list;
}
function save(list: Device[]): void {
  const now = Date.now(), kept = list.filter((d) => now - Date.parse(d.out ?? d.seen) < FORGET);
  atomicWriteJson(path(), { list: kept });
  mem = { path: path(), list: kept };
}

/** The device this key was given to, or null. */
export function deviceOfKey(token: string): Device | null {
  if (!token.startsWith(KEY)) return null;
  const h = hash(token);
  return all().find((d) => d.key === h && !d.out) ?? null;
}
/** The computer this talk key was given to, or null. */
export function talkDevice(token: string | undefined): Device | null {
  if (!token?.startsWith(KEY)) return null;
  const h = hash(token);
  return all().find((d) => d.talkKey === h && !d.out) ?? null;
}
/** This device may still come in. */
export const isIn = (id: string): boolean => all().some((d) => d.id === id && !d.out);
/** Whose key this is. Asked on every request that does not carry a person's own token. */
export const deviceKeyUser = (token: string): string | null => deviceOfKey(token)?.userId ?? null;
/** A device that was signed out: its cookies no longer open anything. */
export function isOut(id: string | undefined): boolean {
  return !!id && all().some((d) => d.id === id && !!d.out);
}
export const devicesOf = (userId: string): Device[] => all().filter((d) => d.userId === userId && !d.out).sort((a, b) => b.seen.localeCompare(a.seen));

/** `talk`: it holds a key that only talks. That is known here, so it is never taken from what the device says it is. */
export function nameOf(ua: string, talk = false): { name: string; kind: Device["kind"] } {
  if (talk) return { name: `${/Windows/.test(ua) ? "Windows PC" : /Mac/.test(ua) ? "Mac" : "Computer"}, hold to talk`, kind: "laptop" };
  const on = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "";
  const what = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Windows/.test(ua) ? "Windows PC" : /Mac OS X/.test(ua) ? "Mac" : /Linux|X11|CrOS/.test(ua) ? "Computer" : "A device";
  return { name: on ? `${what}, ${on}` : what, kind: /iPhone|iPad|Android/.test(ua) ? "phone" : "laptop" };
}

/** Lets a device in. `key` is shown to it once and never kept. */
export function letIn(userId: string, ua: string, via: Device["via"], ownKey: boolean, only?: "talk"): { device: Device; key: string | null } {
  const key = ownKey ? KEY + randomBytes(32).toString("base64url") : null, at = new Date().toISOString();
  const device: Device = { id: randomBytes(16).toString("base64url"), userId, ...nameOf(ua, !!only), via, made: at, seen: at, ...(key ? { [only ? "talkKey" : "key"]: hash(key) } : {}) };
  save([...all(), device]);
  return { device, key };
}
/** The device opened the app. Null when it is not one of this person's, so it is given an id. */
export function seen(id: string | undefined, userId: string, ua: string): Device | null {
  const d = id ? all().find((x) => x.id === id && x.userId === userId && !x.out) : undefined;
  if (!d) return null;
  if (Date.now() - Date.parse(d.seen) > SEEN_EVERY) save(all().map((x) => (x === d ? { ...x, ...nameOf(ua, !!x.talkKey), seen: new Date().toISOString() } : x)));
  return d;
}
/** Gives a device that holds the access token a key of its own. */
export function giveKey(id: string): string {
  const key = KEY + randomBytes(32).toString("base64url");
  save(all().map((x) => (x.id === id ? { ...x, key: hash(key) } : x)));
  return key;
}
export function signOut(userId: string, id: string): Device | null {
  const d = all().find((x) => x.id === id && x.userId === userId && !x.out);
  if (!d) return null;
  // The key goes; what is left is the refusal.
  save(all().map((x) => (x === d ? { ...x, key: undefined, talkKey: undefined, out: new Date().toISOString() } : x)));
  return d;
}

/* ── A code for another device: ten minutes, one use. For the browser Setup opens itself: one minute, and the other stays good ── */
const CODES = new Map<string, { userId: string; until: number; opens: boolean }>(), LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_MIN = 10, OPEN_MIN = 1;
const plain = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, "");
export function newCode(userId: string, now = Date.now(), opens = false): { code: string; until: string } {
  for (const [c, v] of CODES) if (v.until < now || (v.userId === userId && v.opens === opens)) CODES.delete(c); // one of each at a time
  const code = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join(""), until = now + (opens ? OPEN_MIN : CODE_MIN) * 60_000;
  CODES.set(code, { userId, until, opens });
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, until: new Date(until).toISOString() };
}
export function useCode(code: string, now = Date.now()): string | null {
  const c = plain(code), v = CODES.get(c);
  CODES.delete(c);
  return v && v.until >= now ? v.userId : null;
}
