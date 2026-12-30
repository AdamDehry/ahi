/**
 * A real page in the panel: the picture of it as the server's browser draws it (src/browser/live.ts), his hands on
 * it, and an agent's while he watches. The page itself never comes to his device, so nothing on it can reach the app.
 */
import type { Hand, PageState, Said, Size } from "../../../src/browser/host";
import { useEffect, useRef, useState } from "react";
import { S, act, closePop, darkNow, onUserLeaves, phone, pops, render, run, toast, type Tab } from "./core";
import { Icon } from "./icons";
import { post, reload, use } from "./net";
import { stillSignedIn } from "../lib/session";
import { Av, Empty, Mi, Row, Skel, Switch } from "./parts";
import { agent, can } from "./setup";
import { curTab } from "./space";
import "./css/live.css";
import { said, tr, trx } from "./tr";

interface FileHere { id: string; name: string; size: number }
interface Conn {
  t: Tab; ws: WebSocket | null; tries: number;
  /** Which entry of the tab's history the server's page belongs to, and the address it was opened at. */
  at: number; url: string; /** It was not asked for yet. */ fresh: boolean;
  s: PageState | null; size: Size; seen: boolean; cv: HTMLCanvasElement | null; w: number; h: number; drawn: boolean;
  doing: string; fields: number[][]; secretOn: boolean;
  dialog: { type: string; text: string; fill: string } | null; pick: { label: string; list: Array<{ i: number; x: string; on: boolean; off: boolean; g: string }> } | null;
  files: FileHere[]; words: ((s: string) => void) | null; opened: Array<() => void>;
}
const conns = new Map<string, Conn>();
onUserLeaves(() => { for (const c of conns.values()) c.ws?.close(); conns.clear(); });

/** The page this tab shows is the real one. */
export const isLive = (t: Tab): boolean => can("realweb") && !t.reader && /^https?:/.test(String(t.hist?.[t.i] ?? ""));
export const live = (t: Tab): PageState | null => { const c = conns.get(t.id); return c && isLive(t) && c.at === t.i ? c.s : null; };
const coarse = matchMedia("(pointer: coarse)");
const guess = (): Size => ({ w: phone() ? innerWidth : 900, h: Math.max(400, innerHeight - (phone() ? 130 : 96)), scale: Math.min(devicePixelRatio || 1, 2), touch: coarse.matches && phone(), dark: darkNow() });

/* ── The line to the server's browser ── */
const say = (c: Conn, m: object): void => { if (c.ws?.readyState === 1) c.ws.send(JSON.stringify(m)); };
function connect(t: Tab): Conn {
  let c = conns.get(t.id);
  if (!c) conns.set(t.id, (c = { t, ws: null, tries: 0, at: -1, url: "", fresh: false, s: null, size: guess(), seen: false, cv: null, w: 0, h: 0, drawn: false, doing: "", fields: [], secretOn: false, dialog: null, pick: null, files: [], words: null, opened: [] }));
  const it = c;
  if (it.ws && it.ws.readyState < 2) return it;
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/app/live?tab=${t.id}`);
  it.ws = ws;
  ws.binaryType = "arraybuffer";
  ws.onopen = () => { it.tries = 0; if (it.at >= 0) show(it, it.fresh); };
  ws.onmessage = (e) => (typeof e.data === "string" ? heard(it, JSON.parse(e.data)) : void draw(it, e.data));
  ws.onclose = (e) => {
    if (it.ws !== ws) return;
    it.ws = null;
    if (t.driver) ((t.driver = null), (t.ptr = null), toast(tr("The line dropped, so the page is yours again.")));
    render();
    if (e.code === 4401) return void stillSignedIn();
    if (conns.get(t.id) === it && e.code !== 4000) setTimeout(() => conns.get(t.id) === it && !it.ws && (document.visibilityState === "visible" ? connect(t) : document.addEventListener("visibilitychange", () => conns.get(t.id) === it && !it.ws && connect(t), { once: true })), Math.min(8000, 400 * 2 ** it.tries++));
  };
  return it;
}
const show = (c: Conn, fresh: boolean) => { if (c.ws?.readyState === 1) c.fresh = false; say(c, { do: "show", url: c.url, size: c.size, seen: c.seen, fresh }); };
/** The page this tab stands on is the one the server's browser has open for it. */
function follow(t: Tab): Conn {
  const c = connect(t), url = String(t.hist[t.i]);
  if (c.at === t.i) return c;
  Object.assign(c, { at: t.i, url, fresh: true, s: null, drawn: false, doing: "", fields: [], dialog: null, pick: null });
  show(c, true);
  return c;
}
/** He goes on from here: what came after this place in the tab's history is overwritten, and with it the page that stood there. */
export const liveCut = (t: Tab): void => { const c = conns.get(t.id); if (c && c.at > t.i) c.at = -1; };
/** A page to go to while a real one is open: the browser's own history keeps the one before. */
export function liveGo(t: Tab, url: string): boolean {
  const c = conns.get(t.id);
  if (!c?.s || c.at !== t.i || !isLive(t)) return false;
  t.hist[t.i] = c.url = url;
  Object.assign(c, { doing: "", s: { ...c.s, url, title: "", loading: true, fail: null } });
  say(c, { do: "go", url });
  return true;
}
export const liveNav = (t: Tab, by: -1 | 0 | 1): boolean => { const s = live(t); if (!s || (by < 0 && !s.back) || (by > 0 && !s.fwd)) return false; say(conns.get(t.id)!, { do: "nav", by }); return true; };
export const liveTake = (t: Tab): void => { const c = conns.get(t.id); if (c) (say(c, { do: "take" }), (c.doing = "")); };
export const liveClosed = (t: Tab): void => { const c = conns.get(t.id); if (c) (say(c, { do: "close" }), conns.delete(t.id)); };
/** For an agent's `open`: the page is there, whether he is looking at this tab or not. */
export async function liveOpen(t: Tab): Promise<void> {
  const c = follow(t);
  if (c.s) return;
  await new Promise<void>((ok) => { c.opened.push(ok); setTimeout(ok, 9000); });
  if (t.reader) throw new Error(tr("The live browser is not there right now."));
}

function heard(c: Conn, m: Said | { ev: "off" | "gone"; why: string } | { ev: "drive"; bot: string | null; /** Why it was not handed over. */ why?: string } | { ev: "doing"; say: string } | { ev: "words"; text: string }): void {
  if (!("ev" in m)) return;
  const t = c.t;
  if (m.ev === "page") {
    const was = c.s?.url;
    c.s = m.s;
    c.url = m.s.url || c.url;
    if (c.at === t.i && c.url && document.activeElement?.id !== "addr") t.hist[t.i] = c.url;
    if (was !== m.s.url) Object.assign(c, { secretOn: false, pick: null, dialog: null });
    c.opened.splice(0).forEach((f) => f());
    pageSeen({ title: m.s.title, url: m.s.url, ok: !m.s.fail && !m.s.loading });
  } else if (m.ev === "ptr") {
    const k = c.cv ? c.cv.clientWidth / (c.size.w || 1) : 1;
    Object.assign(t, { ptr: { x: m.x * k, y: m.y * k, say: m.say } });
    c.doing = m.say;
  } else if (m.ev === "doing") {
    c.doing = m.say;
    if (t.ptr) t.ptr = { ...t.ptr, say: "" }; // the arrow stays where it was, without the step that is over
  } else if (m.ev === "drive") {
    if (m.why) toast(m.why);
    else if (t.driver && !m.bot) toast(tr("The page is yours again."));
    t.driver = m.bot;
    if (!m.bot) ((t.ptr = null), (c.doing = ""));
  } else if (m.ev === "tell") {
    const x = m.m as Record<string, any>;
    if (x.t === "focus") c.secretOn = !!x.secret;
    else if (x.t === "blur") return void (c.secretOn = false);
    else if (x.t === "pick") c.pick = { label: String(x.label), list: x.list };
    else if (x.t === "unsaved") toast(tr("Something on this page is not saved, so it was not left. Take the page to save it, or leave it yourself."));
    else if (x.t === "chooser") toast(tr("Files cannot be given to a page from here yet. Open it in your own browser for that."));
  } else if (m.ev === "fields") return void (c.fields = m.list);
  else if (m.ev === "dialog") c.dialog = { type: m.type, text: m.text, fill: m.fill };
  else if (m.ev === "file") {
    if (m.state === "here") c.files = [...c.files, { id: m.id, name: m.name, size: m.size }];
    else if (m.state === "stopped") toast(tr("“{0}” was too big, so it was stopped.", m.name));
  } else if (m.ev === "words") return c.words?.(m.text);
  else if (m.ev === "gone") {
    // Put away to save room, it opens again when he comes back to it; closed for a reason, he is told.
    Object.assign(c, { at: -1, s: null, drawn: false });
    if (m.why) toast(m.why);
    else if (c.seen) follow(t);
  } else if (m.ev === "off") {
    t.reader = true;
    t.whyReader = m.why;
    reload("/app/setup");
    c.opened.splice(0).forEach((f) => f());
  }
  render();
}
/** Set by web.tsx: a page that opened well goes to "Lately". */
let pageSeen: (p: { title: string; url: string; ok: boolean }) => void = () => {};
export const onPageSeen = (f: typeof pageSeen) => void (pageSeen = f);

async function draw(c: Conn, buf: ArrayBuffer): Promise<void> {
  const [w, h, fine] = new Uint16Array(buf, 0, 3);
  try {
    const pic = await createImageBitmap(new Blob([new Uint8Array(buf, 6)], { type: "image/jpeg" })), cv = c.cv;
    if (cv) {
      if (cv.width !== pic.width || cv.height !== pic.height) Object.assign(cv, { width: pic.width, height: pic.height });
      cv.getContext("2d", { alpha: false })!.drawImage(pic, 0, 0);
      Object.assign(c, { w, h });
      if (!c.drawn) ((c.drawn = true), render());
    }
    pic.close();
  } catch { /* half a picture: the next one comes */ }
  say(c, { do: "ack", fine: fine === 1 });
}

/* ── His hands ── */
const VK: Record<string, number> = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, " ": 32, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, F5: 116 };
const vkOf = (key: string) => VK[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) & 255 : 0);
const modOf = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => (e.altKey ? 1 : 0) | (e.ctrlKey || e.metaKey ? 2 : 0) | (e.shiftKey ? 8 : 0);
const press = (c: Conn, key: string, mod = 0, text?: string) => { for (const t of ["down", "up"] as const) hand(c, { k: "key", t, key, code: key.length > 1 ? key : "", vk: vkOf(key), mod, ...(t === "down" && text ? { text } : {}) }); };
const hand = (c: Conn, e: Hand) => say(c, { do: "in", e });

/** Everything he does on the picture, put where it belongs on the page. Returns how to stop listening. */
function hands(c: Conn, box: HTMLElement, plain: HTMLTextAreaElement, secret: HTMLInputElement): () => void {
  const t = c.t, stop = new AbortController(), on = (el: HTMLElement, k: string, f: (e: any) => void) => el.addEventListener(k, f, { signal: stop.signal, passive: false });
  const at = (e: { clientX: number; clientY: number }): [number, number] => { const r = c.cv!.getBoundingClientRect(), k = c.size.w / r.width; return [Math.round((e.clientX - r.left) * k * 10) / 10, Math.round((e.clientY - r.top) * k * 10) / 10]; };
  /** Touching a page an agent has takes it back; that touch does nothing else. */
  const mine = (e: Event): boolean => { if (!t.driver) return true; e.preventDefault(); run("drive", { x: t.id }); return false; };
  const fieldAt = (x: number, y: number) => c.fields.find(([l, u, w, h]) => x >= l && x <= l + w && y >= u && y <= u + h);
  const focusOn = (hidden: boolean) => { const el = hidden ? secret : plain; el.value = ""; was = ""; el.focus({ preventScroll: true }); };
  let was = "", moved = false, start: [number, number] = [0, 0], next: Hand | null = null, taken = false;
  const soon = (e: Hand) => { if (!next) requestAnimationFrame(() => { if (next) hand(c, next); next = null; }); next = e; }, now = (e: Hand) => { if (next) hand(c, next); next = null; hand(c, e); };

  on(box, "pointerdown", (e: PointerEvent) => {
    if (e.pointerType === "touch" || !mine(e)) return;
    e.preventDefault();
    box.setPointerCapture(e.pointerId);
    const [x, y] = at(e);
    now({ k: "mouse", t: "down", x, y, b: e.button as 0, n: Math.min(3, Math.max(1, clicks(e))), mod: modOf(e) });
    focusOn(!!fieldAt(x, y)?.[4] || c.secretOn);
  });
  let lastDown = { at: 0, x: 0, y: 0, n: 0 };
  const clicks = (e: PointerEvent) => { const again = e.timeStamp - lastDown.at < 450 && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 5; lastDown = { at: e.timeStamp, x: e.clientX, y: e.clientY, n: again ? lastDown.n + 1 : 1 }; return lastDown.n; };
  on(box, "pointermove", (e: PointerEvent) => { if (e.pointerType === "touch" || t.driver) return; const [x, y] = at(e); soon({ k: "mouse", t: "move", x, y, b: 0, n: e.buttons & 1, mod: modOf(e) }); });
  on(box, "pointerup", (e: PointerEvent) => { if (e.pointerType === "touch" || t.driver) return; const [x, y] = at(e); now({ k: "mouse", t: "up", x, y, b: e.button as 0, n: Math.max(1, Math.min(3, lastDown.n)), mod: modOf(e) }); });
  on(box, "wheel", (e: WheelEvent) => { e.preventDefault(); if (t.driver) return; const [x, y] = at(e), k = e.deltaMode ? 32 : 1; hand(c, { k: "wheel", x, y, dx: e.deltaX * k, dy: e.deltaY * k, mod: modOf(e) }); });
  on(box, "contextmenu", (e: Event) => e.preventDefault());

  const points = (e: TouchEvent, list = e.touches): Array<[number, number, number]> => [...list].slice(0, 5).map((p) => [...at(p), p.identifier % 1000]);
  on(box, "touchstart", (e: TouchEvent) => {
    if ((taken = !mine(e))) return;
    e.preventDefault();
    if (e.touches.length === 1) ((moved = false), (start = [e.touches[0].clientX, e.touches[0].clientY]));
    now({ k: "touch", t: "start", p: points(e) });
  });
  on(box, "touchmove", (e: TouchEvent) => { e.preventDefault(); if (taken || t.driver) return; if (Math.hypot(e.touches[0].clientX - start[0], e.touches[0].clientY - start[1]) > 8) moved = true; soon({ k: "touch", t: "move", p: points(e) }); });
  on(box, "touchend", (e: TouchEvent) => {
    e.preventDefault();
    if (taken || t.driver) return;
    now({ k: "touch", t: "end", p: points(e) });
    if (moved || e.touches.length) return;
    // The keyboard only comes up inside the touch itself, so what lies there was asked for beforehand.
    const [x, y] = at(e.changedTouches[0]), f = fieldAt(x, y);
    if (f) focusOn(!!f[4]);
    else (document.activeElement as HTMLElement | null)?.blur();
  });
  on(box, "touchcancel", () => { if (!t.driver) hand(c, { k: "touch", t: "cancel", p: [] }); });

  for (const el of [plain, secret]) {
    on(el, "keydown", (e: KeyboardEvent) => {
      e.stopPropagation(); // the app's own keys are for the app
      if (e.isComposing || e.key === "Unidentified" || e.key === "Process") return;
      if (e.key === "Escape" && e.shiftKey) return void (e.preventDefault(), document.getElementById("addr")?.focus()); // the way out by keyboard
      if (!mine(e)) return;
      const mod = modOf(e), k = e.key.toLowerCase(), alt = e.getModifierState("AltGraph");
      if (mod & 2 && !alt && k === "v") return; // comes as a paste
      if (mod & 2 && !alt && (k === "c" || k === "x")) {
        e.preventDefault();
        c.words = (s) => { c.words = null; if (s) void navigator.clipboard.writeText(s).then(() => k === "x" && press(c, "Delete"), () => toast(tr("This device did not let me copy."))); };
        return say(c, { do: "words" });
      }
      if (e.key === "Backspace" && el.value) return; // the field on this device tells the difference
      const writes = e.key.length === 1 && (!(mod & 3) || alt);
      if (writes && coarse.matches && phone()) return; // his phone's keyboard may still change the word
      if (e.key === "Enter") ((el.value = ""), (was = ""));
      e.preventDefault();
      hand(c, { k: "key", t: "down", key: e.key.slice(0, 24), code: e.code.slice(0, 24), vk: vkOf(e.key), mod: alt ? 0 : mod, ...(writes ? { text: e.key } : e.key === "Enter" ? { text: "\r" } : {}) });
    });
    on(el, "keyup", (e: KeyboardEvent) => { e.stopPropagation(); if (!t.driver && !e.isComposing && e.key.length < 24 && e.key !== "Unidentified" && e.key !== "Process") hand(c, { k: "key", t: "up", key: e.key, code: e.code.slice(0, 24), vk: vkOf(e.key), mod: modOf(e) }); });
    on(el, "input", () => {
      const v = el.value;
      let same = 0;
      while (same < was.length && same < v.length && was[same] === v[same]) same++;
      for (let i = same; i < was.length; i++) press(c, "Backspace");
      if (v.length > same) hand(c, { k: "text", s: v.slice(same) });
      was = v;
      if (el.value.length > 400) ((el.value = ""), (was = ""));
    });
    on(el, "paste", (e: ClipboardEvent) => { e.preventDefault(); const s = e.clipboardData?.getData("text/plain"); if (s && mine(e)) hand(c, { k: "text", s: s.slice(0, 20_000) }); });
    on(el, "blur", () => { el.value = ""; was = ""; });
  }
  return () => stop.abort();
}

/* ── The page on his screen ── */
const kb = (n: number) => (n > 1e6 ? tr("{0} MB", (n / 1e6).toFixed(1)) : tr("{0} KB", Math.max(1, Math.round(n / 1000))));
export function Live({ t }: { t: Tab }) {
  const box = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null), plain = useRef<HTMLTextAreaElement>(null), secret = useRef<HTMLInputElement>(null), [lift, setLift] = useState(0);
  const c = connect(t), dark = darkNow(), s = c.at === t.i ? c.s : null;
  useEffect(() => {
    let timer = 0;
    const fit = (first = false) => {
      const w = Math.round(box.current!.clientWidth), h = Math.round(box.current!.clientHeight), typing = document.activeElement === plain.current || document.activeElement === secret.current;
      if (!w || !h) return;
      // His phone's keyboard covers part of it: the page keeps its size and moves up to the field.
      if (c.size.touch && typing && w === c.size.w && h < c.size.h) { const f = c.fields.find((x) => x[1] + x[3] > h - 24); return setLift(f ? Math.min(c.size.h - h, Math.max(0, f[1] + f[3] + 32 - h)) : 0); }
      setLift(0);
      const size: Size = { w, h, scale: Math.min(devicePixelRatio || 1, 2), touch: coarse.matches, dark }, turned = JSON.stringify(size) !== JSON.stringify(c.size);
      c.size = size;
      if (c.at !== t.i) follow(t);
      else if (first || turned) show(c, c.fresh);
    };
    Object.assign(c, { cv: cv.current, seen: true });
    fit(true);
    const ro = new ResizeObserver(() => { clearTimeout(timer); timer = window.setTimeout(fit, 120); }), off = hands(c, cv.current!, plain.current!, secret.current!); // on the picture only: what lies over it is the app's own
    ro.observe(box.current!);
    const eye = () => { const on = document.visibilityState === "visible"; if (c.seen !== on) ((c.seen = on), say(c, { do: "seen", seen: on })); };
    document.addEventListener("visibilitychange", eye);
    return () => { clearTimeout(timer); ro.disconnect(); off(); document.removeEventListener("visibilitychange", eye); if (c.cv === cv.current) c.cv = null; Object.assign(c, { seen: false, drawn: false }); say(c, { do: "seen", seen: false }); };
  }, [t.id, t.i, dark]);
  const refused = s && !s.loading && !s.fail && [401, 403, 406, 429, 451, 503].includes(s.status);
  return (
    <div className={`livepage${s?.loading ? " busy" : ""}`} ref={box} data-live={s ? (s.fail ? "failed" : s.loading ? "loading" : "ready") : "opening"}>
      <canvas ref={cv} style={{ transform: lift ? `translateY(${-lift}px)` : undefined, visibility: c.drawn && !s?.fail ? undefined : "hidden" }} role="img" aria-label={s?.title ? tr("The page “{0}”. For a screen reader, choose Read as text under More.", s.title) : tr("The page is opening")} />
      <textarea ref={plain} className="live-keys" aria-label={tr("Type on the page. Shift and Escape leaves it.")} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} tabIndex={0} />
      <input ref={secret} className="live-keys" type="password" aria-label={tr("Type on the page, hidden")} autoComplete="off" data-1p-ignore data-lpignore="true" tabIndex={-1} />
      {s?.loading && <i className="live-bar" aria-hidden="true" />}
      {!c.drawn && !s?.fail && <div className="live-wait" role="status"><Skel n={5} /><span className="t-meta">{tr("Opening the page")}</span></div>}
      {s?.fail && <div className="live-over"><Empty icon="alert" title={tr("The page did not open")} sub={said(`${s.fail[0].toUpperCase()}${s.fail.slice(1)}.`)}><button className="btn quiet" data-a="web-reload"><Icon name="refresh" size={16} />{" "}{tr("Try again")}</button></Empty><Else t={t} url={s.url} /></div>}
      {refused && <div className="live-note" role="status" id="live-refused"><span className="grow">{s.status === 429 || s.status === 503 ? tr("This site is not letting pages open from here right now.") : tr("This site refuses to open here.")}</span><Else t={t} url={s.url} small /></div>}
      {c.files.length > 0 && <div className="live-note" id="live-file"><Icon name="file" size={18} /><span className="grow"><b>{c.files[0].name}</b><span className="t-meta">{trx("{0}, kept apart and not opened", kb(c.files[0].size))}</span></span><a className="btn quiet sm" href={`/app/live/file?id=${c.files[0].id}`} download={c.files[0].name} data-a="live-file" data-x={t.id} target="_blank" rel="noopener">{tr("Save it")}</a><button className="btn ghost sm" data-a="live-file" data-x={t.id} data-k="gone">{tr("Delete")}</button></div>}
      {c.dialog && <Ask t={t} d={c.dialog} />}
      {c.pick && <div className="live-sheet" role="listbox" aria-label={c.pick.label || tr("Choose")} id="live-pick"><div className="rowx"><b className="grow">{c.pick.label || tr("Choose")}</b><button className="ib" data-a="live-pick" data-x={t.id} data-k="" aria-label={tr("Close")}><Icon name="x" size={18} /></button></div><div className="live-list">{c.pick.list.map((o, n, all) => <span key={o.i} style={{ display: "contents" }}>{o.g && o.g !== all[n - 1]?.g ? <span className="pop-h">{o.g}</span> : null}<button role="option" aria-selected={o.on} disabled={o.off} data-a="live-pick" data-x={t.id} data-k={String(o.i)}>{o.x || "(empty)"}{o.on && <Icon name="check" size={16} />}</button></span>)}</div></div>}
      {t.driver && c.doing && <div className="live-doing" role="status" id="live-doing"><Av id={t.driver} size="s" /><span>{said(c.doing)}</span></div>}
    </div>
  );
}
/** What is left when a site does not open here. */
const Else = ({ t, url, small }: { t: Tab; url: string; small?: boolean }) => <div className={small ? "rowx" : "rowx center wrap"}><a className={`btn ${small ? "quiet sm" : "primary"}`} href={url} target="_blank" rel="noopener noreferrer" data-a="noop"><Icon name="ext" size={16} />{" "}{small ? tr("Open in my browser") : tr("Open in my own browser")}</a><button className={`btn ghost${small ? " sm" : ""}`} data-a="live-read" data-x={t.id}>{tr("Read as text")}</button></div>;
function Ask({ t, d }: { t: Tab; d: NonNullable<Conn["dialog"]> }) {
  const leaving = d.type === "beforeunload", [v, set] = useState(d.fill), first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return <div className="live-sheet" role="alertdialog" aria-label={tr("The page says")} id="live-ask"><span className="t-meta">{tr("The page says")}</span>{leaving ? <p>{tr("Something on this page is not saved. Leave it anyway?")}</p> : <p data-words>{d.text}</p>}{d.type === "prompt" && <input className="field" value={v} onChange={(e) => set(e.target.value)} aria-label={tr("Your answer")} />}<div className="rowx"><button ref={first} className="btn primary sm" data-a="live-answer" data-x={t.id} data-k={leaving ? "" : "yes"} data-v={v}>{leaving ? tr("Stay on the page") : tr("OK")}</button>{d.type !== "alert" && <button className="btn ghost sm" data-a="live-answer" data-x={t.id} data-k={leaving ? "yes" : ""}>{leaving ? tr("Leave it") : tr("Cancel")}</button>}</div></div>;
}
const connOf = (id: string) => conns.get(id)!, tabOf = (id: string) => S.tabs.find((x) => x.id === id)!;
act["live-answer"] = (d) => { const c = connOf(d.x); c.dialog = null; say(c, { do: "dialog", ok: d.k === "yes", text: d.v ?? "" }); };
act["live-pick"] = (d) => { const c = connOf(d.x); c.pick = null; if (d.k) hand(c, { k: "pick", i: Number(d.k) }); };
act["live-file"] = (d) => { const c = connOf(d.x), f = c.files[0]; c.files = c.files.slice(1); if (d.k === "gone") void post("/app/live/file/remove", { id: f.id }).catch(() => {}); };
act["live-read"] = (d) => { const t = tabOf(d.x); if (t.driver) run("drive", { x: t.id }); Object.assign(t, { reader: true, whyReader: "" }); closePop(); };
act["live-real"] = (d) => { const t = tabOf(d.x); Object.assign(t, { reader: false, whyReader: "" }); const c = conns.get(t.id); if (c) c.at = -1; closePop(); };
/** Everything else one does with a page, behind one button. */
pops.livemore = () => {
  const t = curTab()!, url = live(t)?.url ?? String(t.hist[t.i]), title = live(t)?.title || url;
  return { title: tr("This page"), body: <>
    {phone() && <><Mi a="web-nav" x="1" icon="fwd" label={tr("Forward")} /><Mi a="web-reload" x="" icon="refresh" label={tr("Reload")} /></>}
    <Mi a="page-ask" x={url} k={title} icon="chat" label={tr("Ask {0} about this page", agent(S.chat).name)} />
    <Mi a="page-save" x={url} k={title} icon="bookmark" label={tr("Save to Library")} />
    {t.reader ? can("realweb") && <Mi a="live-real" x={t.id} icon="globe" label={tr("Show the real page")} /> : <Mi a="live-read" x={t.id} icon="file" label={tr("Read as text")} />}
    <Mi a="live-out" x={url} icon="ext" label={tr("Open in my own browser")} />
  </> };
};
act["live-out"] = (d) => { closePop(); window.open(d.x, "_blank", "noopener,noreferrer"); };

/** Wherever he is in the app, he sees that a page is being driven and can stop it: in a conversation, on a call. */
export function DriveBar({ covered }: { covered: boolean }) {
  const t = S.tabs.find((x) => x.driver && x.kind === "web" && isLive(x));
  if (!t || (!covered && curTab() === t && conns.get(t.id)?.cv?.offsetParent)) return null;
  const c = conns.get(t.id), site = (c?.url ?? "").replace(/^https?:\/\/(www\.)?/, "").split("/")[0];
  return <div className="live-pill" id="drivebar" role="status"><button className="grow" data-a="live-see" data-x={t.id} aria-label={tr("{0} is on {1}. Look", agent(t.driver).name, site)}><Av id={t.driver} size="s" /><span><b>{c?.doing ? said(c.doing) : tr("On {0}", site)}</b><span className="t-meta">{trx("{0} is driving. Tap to look.", agent(t.driver).name)}</span></span></button><button className="btn primary sm" data-a="drive" data-x={t.id}>{tr("Stop")}</button></div>;
}
/** The page he is told about, with a call that lay over it made small. */
act["live-see"] = (d) => { act.tab(d); act["call-size"]({ x: "bar" }); };

/* ── Settings, Status ── */
interface About { on: boolean; why: string | null; /** Being put in, or why that did not work; null where nobody is putting one in. */ setUp: "working" | "failed" | "small" | null; version: string | null; kept: number; files: FileHere[] }
const aboutUrl = "/app/live/about";
/** The switch, what it keeps, and the way to be rid of it. Not shown where the browser was never set up. */
export function LiveRow() {
  const a = use<About>(can("browser") ? aboutUrl : null, 60_000).data, was = useRef<string | null>(null);
  // It has just been put in: pages open in it from now on, without the app being opened again.
  useEffect(() => { if (was.current === "working" && a?.version) reload("/app/setup"); was.current = a?.setUp ?? null; }, [a?.setUp, a?.version]);
  if (a && !a.version && a.setUp) return <Row title={tr("Real pages in the panel")} sub={a.setUp === "working" ? tr("The browser is being put in on your server. This takes a few minutes, and AHI works meanwhile.") : a.setUp === "small" ? tr("This server has too little memory for the browser. It needs 4 GB or more. Pages are shown as words and pictures to read.") : tr("The browser could not be put in. Everything else works, and pages are shown as words and pictures to read.")} trail={a.setUp === "failed" ? <button className="btn quiet sm" data-a="live-set-up">{tr("Try again")}</button> : undefined} />;
  if (!a?.version) return null;
  return <>
    <Row title={tr("Real pages in the panel")} sub={a.on ? (a.why ?? tr("They run on the server, walled off from everything else on it.")) : tr("Off. Pages are shown as words and pictures to read.")} trail={<Switch a="live-switch" on={a.on} label={tr("Real pages in the panel")} />} />
    {(a.kept > 1e6 || a.files.length > 0) && <Row title={tr("What that browser keeps")} sub={tr("Your sign-ins there and its files, {0}. Only for you, only on the server.", kb(a.kept + a.files.reduce((n, f) => n + f.size, 0)))} trail={<button className="btn quiet sm" data-a="live-forget">{S.sub.liveForget ? tr("Delete them") : tr("Forget it all")}</button>} />}
  </>;
}
act["live-set-up"] = async () => { await post("/app/live/set-up"); reload(aboutUrl); };
act["live-switch"] = async () => {
  const on = !use<About>(aboutUrl).data?.on;
  await post("/app/live/switch", { on });
  reload(aboutUrl, "/app/setup");
};
act["live-forget"] = async () => {
  if (!S.sub.liveForget) return void ((S.sub.liveForget = true), setTimeout(() => { delete S.sub.liveForget; render(); }, 6000));
  delete S.sub.liveForget;
  await post("/app/live/forget");
  for (const c of conns.values()) c.at = -1;
  reload(aboutUrl);
  toast(tr("Gone. You will be signed out of every site there."));
};
