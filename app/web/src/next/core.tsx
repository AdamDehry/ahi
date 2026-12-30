/**
 * The new app's own state and wiring. One place holds what is on screen (`S`), one listener turns a tap on
 * anything with `data-a` into the action of that name, and `render()` draws again. Conversations, sending and
 * the connection stay in the app's store (../store.ts), which both apps share.
 */
import { useSyncExternalStore, type ReactNode } from "react";
import type { Stays } from "../lib/releaseCheck";
import type { MessageAbout } from "../lib/types";
import type { StagedItem } from "../lib/staging";
import { fromStart, LOC, said, tr, trCount } from "./tr";

export type Dict = Record<string, any>;
export interface Tab { id: string; kind: string; [k: string]: any }
export interface Pop { type: string; x: number; y: number; up: boolean }
export interface MenuItem { icon: string; label: string; a: string; x?: string; k?: string; hint?: string; bad?: boolean; d?: string }

const KEY = "ahi-next-ui";
const saved: Dict = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch {
    return {};
  }
})();
const ua = navigator.userAgent;
export type OS = "android" | "ios" | "win" | "mac";
const realOS: OS = /Android/i.test(ua) ? "android" : /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) ? "ios" : /Windows/i.test(ua) ? "win" : "mac";

const fresh = () => ({
  os: realOS,
  theme: (saved.theme ?? "auto") as "auto" | "light" | "dark",
  motion: (saved.motion ?? "auto") as "auto" | "full" | "reduced",
  msg: (saved.msg ?? "plain") as "plain" | "bubbles",
  size: (saved.size ?? "std") as "std" | "large",
  form: formNow(),
  width: 0,
  place: (saved.place ?? "today") as string | null,
  /** Which part of a place is open, which fold is open: keyed by name. */
  sub: {} as Dict,
  side: saved.side !== false,
  panel: saved.panel !== false,
  full: false,
  split: (saved.split ?? 0.44) as number,
  tabs: [] as Tab[],
  closed: [] as Tab[],
  cur: "place",
  phoneView: "line" as "line" | "place",
  /** Phone: the conversation pulled up over the place he is on. Sheets open above it and leave it there. */
  over: false as boolean | "out",
  chat: (saved.chat ?? "") as string,
  sheet: null as (Dict & { type: string }) | null,
  menu: null as { x: number; y: number; items: Array<MenuItem | "-"> } | null,
  pop: null as Pop | null,
  toast: null as { text: string; undo?: () => unknown; label?: string; id: string; out?: boolean } | null,
  staged: {} as Record<string, StagedItem[]>,
  shelfOpen: false,
  shelfHidden: false,
  /** Money, unlocked with a fingerprint until he locks it, leaves it or the app closes. */
  vaultOpen: false,
  hide: (saved.hide ?? false) as boolean,
  /** His screen is being shared and he wants sums covered then. */
  masked: false,
  boot: false,
});
export type State = ReturnType<typeof fresh>;
/** A phone turned on its side is still a phone. */
function formNow(): "phone" | "desktop" {
  return innerWidth < 800 || (innerHeight < 500 && matchMedia("(pointer: coarse)").matches) ? "phone" : "desktop";
}
export const S: State = fresh();

export function save(): void {
  try {
    const { theme, motion, msg, size, split, side, panel, place, chat, hide } = S;
    localStorage.setItem(KEY, JSON.stringify({ theme, motion, msg, size, split, side, panel, place, chat, hide }));
  } catch {
    /* a private window keeps nothing; the choices last until it closes */
  }
}
const parting = new Set<() => void>();
/** Told when the person on this device changes: each page lets go of what it kept of theirs. */
export const onUserLeaves = (fn: () => void) => void parting.add(fn);
/** Someone else signed in: nothing that was open carries over. How the app looks on this device stays. */
export function resetForUser(): void {
  for (const fn of parting) fn();
  const look = { theme: S.theme, motion: S.motion, msg: S.msg, size: S.size, split: S.split, side: S.side, panel: S.panel, form: S.form, width: S.width };
  saved.chat = "";
  saved.place = "today";
  Object.assign(S, fresh(), look);
  save();
}

/* ── Drawing ── */
let version = 0;
const listeners = new Set<() => void>();
let queued = false;
export function render(): void {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    version++;
    for (const l of listeners) l();
  });
}
export function useUI(): number {
  return useSyncExternalStore((fn) => (listeners.add(fn), () => listeners.delete(fn)), () => version);
}

/* ── What controls do ── */
export type Act = (d: Dict, el?: HTMLElement, ev?: Event) => unknown;
export const act: Record<string, Act> = {};
/** An action that returns false has drawn whatever it needed to. */
export function run(name: string, d: Dict = {}, el?: HTMLElement, ev?: Event): void {
  const fn = act[name];
  if (!fn) return void console.error(`[app] no action "${name}"`);
  const r = fn(d, el, ev);
  if (r instanceof Promise) {
    render();
    void r.catch((e) => toast(e instanceof Error && e.message ? said(e.message) : tr("That did not work. Try again."))).finally(render);
  } else if (r !== false) render();
}
/** The control of ours this happened on. Written words are never controls: markup inside a message, a mail or a file cannot press anything here, by a tap or by a key. */
export function control(ev: Event, mark: "[data-a]" | "[data-enter]" | "#seam"): HTMLElement | null {
  const el = (ev.target as Element).closest?.<HTMLElement>(mark);
  return el && !(el as HTMLButtonElement).disabled && !el.closest("[data-words]") ? el : null;
}
document.addEventListener("click", (ev) => {
  const el = control(ev, "[data-a]");
  if (!el) return;
  // A link that opens its own page still does; the action runs beside it.
  if (!(el instanceof HTMLAnchorElement && el.target)) ev.preventDefault();
  run(el.dataset.a!, el.dataset, el, ev);
});

let toastTimer: ReturnType<typeof setTimeout>;
let toastId = 0;
export function toast(text: string, undo?: () => unknown, label = tr("Undo")): void {
  text = said(text);
  clearTimeout(toastTimer);
  const t: NonNullable<State["toast"]> = { text: said(text), undo, label, id: `t${++toastId}` };
  S.toast = t;
  render();
  toastTimer = setTimeout(() => {
    if (S.toast !== t) return;
    t.out = true;
    render();
    setTimeout(() => S.toast === t && ((S.toast = null), render()), 170);
  }, undo ? Math.max(5200, text.length * 65) : Math.max(2400, text.length * 45));
}
act["toast-undo"] = () => {
  const u = S.toast?.undo;
  S.toast = null;
  return u?.();
};
act.toast = (d) => toast(d.x);
act.noop = () => false;

export const buzz = (ms = 8) => {
  if (S.os === "android") navigator.vibrate?.(ms);
};
let focusNext = "";
/** Put the cursor somewhere once it is drawn. */
export const focus = (id: string) => void (focusNext = id);
export function takeFocus(): void {
  if (!focusNext) return;
  const el = document.getElementById(focusNext) as HTMLTextAreaElement | null;
  if (!el) return;
  focusNext = "";
  el.focus({ preventScroll: true });
  if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length);
}

/* ── Size and look ── */
export const phone = () => S.form === "phone";
export const SIDE = 244;
export const DETAIL = ["project", "block", "node", "idea", "routine", "mail", "wa", "agent", "set", "src", "path"]; // what a place has open, in the order Back closes it
export const panelOpen = () => S.panel && (!!S.place || S.tabs.length > 0);
/** The conversation's share of what the sidebar leaves; the divider drags it. */
export const lineW = (width: number) => {
  const w = width - (S.side ? SIDE : 0);
  return Math.round(Math.max(340, Math.min(w - 400, w * S.split)));
};
export const spaceW = () => (phone() ? S.width : S.width - (S.side ? SIDE : 0) - (S.full ? 0 : lineW(S.width) + 9));
const darkMq = matchMedia("(prefers-color-scheme: dark)");
export const darkNow = () => S.theme === "dark" || (S.theme === "auto" && darkMq.matches);
const calmMq = matchMedia("(prefers-reduced-motion: reduce)");
export function layout(): Dict {
  const w = innerWidth;
  S.form = formNow();
  S.width = w;
  const dark = darkNow();
  const calm = S.motion === "reduced" || (S.motion === "auto" && calmMq.matches);
  const tc = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const color = dark ? "#1A1A1D" : "#F4F0E8";
  if (tc && tc.content !== color) tc.content = color;
  document.body.style.background = color;
  return {
    "data-form": S.form, "data-os": S.os, "data-theme": dark ? "dark" : "light", "data-msg": S.msg, "data-motion": calm ? "reduced" : "full",
    "data-lay": !panelOpen() ? "alone" : S.full ? "full" : "beside", "data-view": S.phoneView, "data-reduced": calm ? "1" : "0", "data-side": S.side ? "1" : "0", "data-size": S.size,
    style: { "--line-w": `${lineW(w)}px` },
  };
}
darkMq.addEventListener("change", render);
calmMq.addEventListener("change", render);

/** How loud it is right now, 0 to 1: the light under the header and the call's bars follow it. */
export function level(v: number): void {
  document.getElementById("app")?.style.setProperty("--lvl", (document.getElementById("app")?.dataset.reduced === "1" ? (v ? 0.5 : 0) : v).toFixed(2));
}

/* ── Words ── */
export const mmss = (sec: number) => {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};
/** In dollars, or in its own `currency` with its name behind it. */
export const money = (n: number, cents = false, currency?: string | null) => {
  const sum = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }), s = `${n < 0 ? "−" : ""}${currency ? `${sum} ${currency}` : `$${sum}`}`;
  return S.hide || S.masked ? s.replace(/\d/g, "•") : s;
};
export const count = (n: number, one: string, many = `${one}s`) => trCount(n, one, many);
export const time = (ts: string | number | Date) => new Date(ts).toLocaleTimeString(LOC, { hour: "numeric", minute: "2-digit" });
export const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
export function day(ts: string | number | Date): string {
  const d = new Date(ts), now = new Date();
  if (sameDay(d, now)) return tr("Today");
  if (sameDay(d, new Date(now.getTime() - 86_400_000))) return tr("Yesterday");
  if (sameDay(d, new Date(now.getTime() + 86_400_000))) return tr("Tomorrow");
  const near = Math.abs(now.getTime() - d.getTime()) < 6 * 86_400_000;
  return d.toLocaleDateString(LOC, near ? { weekday: "long" } : { month: "short", day: "numeric", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
/** "9:12 AM" today, "Yesterday", "Tuesday", "Dec 3". */
export const when = (ts: string | number | Date) => (sameDay(new Date(ts), new Date()) ? time(ts) : day(ts));
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const DOT = "\u00a0· ";
export const mod = () => (S.os === "mac" || S.os === "ios" ? "⌘" : tr("Ctrl"));
export const bioName = () => ({ ios: tr("Face ID"), android: tr("fingerprint"), mac: tr("Touch ID"), win: tr("Windows Hello") })[S.os];
/** Why the page may not start again now: something on it would be lost. */
export const whyStays = (why: Stays): string => ({ call: tr("Hang up first."), recording: tr("You have a recording that was not sent. Send it or delete it first."), message: tr("A message was not sent yet, and this device has no room to keep it. Wait until it is sent, or delete it."), draft: tr("What you are writing is not saved, because this device has no room left. Send it or copy it first.") })[why];
export const errText = (e: unknown) => (e instanceof Error && e.message ? said(e.message) : tr("That did not work. Try again."));

/* ── Layers ── */
export const openSheet = (type: string, extra: Dict = {}) => {
  S.menu = null;
  S.pop = null;
  S.sheet = { type, ...extra };
};
export const overLine = () => phone() && !!S.over && S.phoneView === "place";
export const closeSheet = () => {
  const s = S.sheet;
  if (!s && overLine() && S.over !== "out") {
    S.over = "out";
    render();
    return void setTimeout(() => S.over === "out" && ((S.over = false), render()), 180);
  }
  if (!s || s.out) return;
  s.out = true;
  s.gone?.();
  render();
  setTimeout(() => S.sheet === s && ((S.sheet = null), render()), 180);
};
act.sheet = (d) => openSheet(d.x, { id: d.id, k: d.k });
act["sheet-close"] = closeSheet;
act["menu-close"] = () => void (S.menu = null);
export const closePop = () => {
  S.pop = null;
  if (S.sheet && ["pop", "deck"].includes(S.sheet.type)) S.sheet = null;
};
act["pop-close"] = closePop;
act.pop = (d, el) => {
  S.menu = null;
  if (phone()) return openSheet("pop", { pop: d.x });
  const r = el!.getBoundingClientRect(), up = (r.top + r.bottom) / 2 > innerHeight / 2;
  S.pop = { type: d.x, x: Math.max(8, Math.min(fromStart(r.left, r.right), innerWidth - 316)), y: up ? innerHeight - r.top + 6 : r.bottom + 6, up };
};
act.sub = (d) => {
  if (d.k === "" || d.k === undefined) delete S.sub[d.x];
  else S.sub[d.x] = d.k;
};
act.tog = (d) => void (S.sub[d.x] = d.k === "1" ? true : d.k === "0" ? false : !S.sub[d.x]);

export interface SheetDef { title: string; body: ReactNode; foot?: ReactNode; wide?: boolean; tall?: boolean; lock?: boolean }
export const sheets: Record<string, (s: Dict) => SheetDef | null> = {};
export const pops: Record<string, () => { title: string; body: ReactNode }> = {};

/** The places. `back` names what a phone's header shows when something inside the place is open. */
export interface Place { title: string; view: () => ReactNode; back?: () => string; reading?: () => [words: string, tone: string, n?: number];
  /** Shown only where this gateway and this person have it. */
  on?: () => boolean;
  /** Opened by a link where it is not set up, it says so in its own words. */
  saysOff?: true;
  /** What stands at the end of its header. */
  tools?: () => ReactNode }
export const places: Record<string, Place> = {};

/* ── Where he is ── */
const leaving: Array<() => void> = [];
/** Told when he moves on to another place. */
export const onLeave = (fn: () => void) => void leaving.push(fn);
export const go = (place: string, sub: Dict = {}) => {
  if (S.place !== place) leaving.forEach((f) => f());
  DETAIL.forEach((k) => delete S.sub[k]);
  Object.assign(S.sub, sub);
  S.place = place;
  S.cur = "place";
  S.panel = true;
  S.phoneView = "place";
  S.over = false;
  S.sheet = S.menu = S.pop = null;
  save();
};
act.go = (d) => go(d.x);
export const showLine = (who?: string) => {
  if (who) S.chat = who;
  S.menu = S.pop = S.sheet = null;
  if (phone()) {
    // Over a place, the conversation comes up above it and he is still where he was underneath.
    if (S.phoneView === "place" && S.place) S.over = true;
    else S.phoneView = "line";
  } else S.full = false;
  save();
  bottom();
};
act.chat = (d) => {
  S.chat = d.x;
  S.menu = S.pop = S.sheet = null;
  if (phone()) S.phoneView = "line";
  else S.full = false;
  save();
  bottom();
};
/** The conversation listens for this and goes to its newest message. */
let toBottom = () => {};
export const onBottom = (fn: () => void) => void (toBottom = fn);
export const bottom = () => toBottom();
act.side = () => {
  S.side = !S.side;
  save();
};
act.panel = () => {
  if (panelOpen()) S.panel = S.full = false;
  else {
    S.panel = true;
    if (!S.place && !S.tabs.length) S.place = "today";
  }
  save();
};
act["place-full"] = () => void (S.full = !S.full);
act["place-back"] = () => {
  const k = DETAIL.find((d) => S.sub[d]);
  if (k === "path") {
    const up = String(S.sub.path).split("/").slice(0, -1).join("/");
    if (up) return void (S.sub.path = up);
  }
  if (k) delete S.sub[k];
};
act.shelf = () => void (S.shelfOpen = !S.shelfOpen);
act["shelf-hide"] = () => {
  S.shelfHidden = true;
  S.shelfOpen = false;
  toast(tr("Put away. The gold count at the top brings it back."));
};
act["shelf-show"] = () => void (S.shelfHidden = false);

/** A button that starts a message: it opens the message box with the first words and what the message is about. */
let openDraft: (bot: string, words: string, about: MessageAbout | null) => void = () => {};
export const onDraft = (fn: typeof openDraft) => void (openDraft = fn);
export const startMessage = (words: string, about: MessageAbout | null, bot?: string) => {
  S.sheet = null;
  showLine(bot);
  openDraft(S.chat, words, about);
  focus("draft");
};
