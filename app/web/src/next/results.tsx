/** What a search brought: pages with their site's mark and picture, and pictures that open large, one after the other. The same in the panel and on a card in a conversation. */
import { cloneElement, createElement, isValidElement, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { SearchCardMeta } from "../lib/types";
import { copyText } from "../lib/messageActions";
import { attachPicture, pictureSrc } from "../lib/search";
import { stageHeld } from "./composer";
import { S, act, focus, onUserLeaves, openSheet, render, sheets, showLine, toast, type Tab } from "./core";
import { Icon } from "./icons";
import { post, use } from "./net";
import { Loaded } from "./parts";
import { agent } from "./setup";
import { tools } from "./space";
import { tr, trx } from "./tr";

/** Where the results are kept: a search in the panel, by its words; a card, by its message. The server is told a place in that list, never an address; for a search in the panel, whose list can change, which one it is. */
export type From = { q: string } | { bot: string; m: string };
interface Page { id?: string; title: string; url: string; snippet: string; domain: string; date?: string }
interface Pic { id?: string; title: string; url: string; domain: string }
const picUrl = (f: From, i: number, v: "thumb" | "full", id = "") => ("q" in f ? `/app/find/img?q=${encodeURIComponent(f.q)}&id=${id}&v=${v}` : pictureSrc(f.bot, f.m, i, v));
const lookUrl = (f: From, i: number, v: "icon" | "thumb", id = "") => ("q" in f ? `/app/find/look?q=${encodeURIComponent(f.q)}&id=${id}&v=${v}` : `${pictureSrc(f.bot, f.m, i, v)}&of=web`);

/* ── Pages ── */
/** The site's own mark; its first letter while it loads and where there is none. */
const Mark = ({ src, domain }: { src: string; domain: string }) => { const [ok, set] = useState(false); return <span className="hit-mark" aria-hidden="true">{ok ? null : (domain[0] ?? "·").toUpperCase()}<img src={src} alt="" hidden={!ok} onLoad={() => set(true)} /></span>; };
/** Takes no room until there is a picture to show. */
const Shot = ({ src }: { src: string }) => { const [ok, set] = useState(false); return <span className="hit-pic" hidden={!ok} aria-hidden="true"><img src={src} alt="" decoding="async" onLoad={() => set(true)} /></span>; };
const Pages = ({ list, from, open }: { list: Page[]; from: From; open: string }) => (
  <div className="hits">{list.map((w, i) => (
    <button key={w.url + i} className="res hit" data-a={open} data-x={w.url}>
      <span className="hit-in">
        <span className="hit-site"><Mark src={lookUrl(from, i, "icon", w.id)} domain={w.domain} /><span>{w.domain}</span>{w.date && <span>{w.date}</span>}</span>
        <b dir="auto">{w.title}</b>
        {w.snippet && <span className="hit-say" dir="auto">{w.snippet}</span>}
      </span>
      <Shot src={lookUrl(from, i, "thumb", w.id)} />
    </button>
  ))}</div>
);

/* ── Pictures ── */
const lists = new Map<string, { from: From; list: Pic[] }>();
onUserLeaves(() => lists.clear());
const Pics = ({ list, from }: { list: Pic[]; from: From }) => {
  const key = JSON.stringify(from);
  lists.set(key, { from, list });
  return <div className="pg-imgs">{list.map((p, i) => <button key={p.url + i} className="pic" data-a="webpic" data-x={String(i)} data-k={key} aria-label={tr("Picture {0} of {1}: {2}. Open it large", i + 1, list.length, p.title || p.domain)}><img src={picUrl(from, i, "thumb", p.id)} alt="" loading="lazy" /></button>)}</div>;
};
act.webpic = (d) => { const l = lists.get(d.k!); if (l) openSheet("webpic", { ...l, i: Number(d.x) }); };
const to = (i: number) => { const s = S.sheet!; if (i >= 0 && i < s.list.length) Object.assign(s, { i, error: "" }); };
act["webpic-to"] = (d) => to(Number(d.x));
document.addEventListener("keydown", (e) => {
  if (S.sheet?.type !== "webpic" || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
  e.preventDefault();
  to(S.sheet.i + (e.key === "ArrowRight" ? 1 : -1));
  render();
});
/** One picture, large. A finger moves it aside and the next one comes. */
function Large({ from, i, list, name }: { from: From; i: number; list: Pic[]; name: string }) {
  const n = list.length, id = list[i].id;
  const box = useRef<HTMLDivElement>(null), at = useRef<number | null>(null), [state, set] = useState<"" | "full" | "small">("");
  const moved = (e: React.PointerEvent) => (at.current === null ? 0 : e.clientX - at.current), put = (x: number) => void (box.current && (box.current.style.transform = x ? `translateX(${x}px)` : ""));
  const end = (e: React.PointerEvent, take: boolean) => {
    const by = moved(e);
    at.current = null;
    put(0);
    if (!take || Math.abs(by) < 48) return;
    to(i + (by < 0 ? 1 : -1));
    render();
  };
  return (
    <div className="webpic" onPointerDown={(e) => { if (e.isPrimary && e.pointerType !== "mouse") at.current = e.clientX; }} onPointerMove={(e) => { if (at.current !== null) put(moved(e)); }} onPointerUp={(e) => end(e, true)} onPointerCancel={(e) => end(e, false)}>
      <div ref={box} className="webpic-in">
        {/* The small one is there at once; the full one takes its place when it has come. */}
        {state !== "full" && <img className="low" src={picUrl(from, i, "thumb", id)} alt={name} draggable={false} />}
        {state !== "small" && <img src={picUrl(from, i, "full", id)} alt={name} draggable={false} hidden={state !== "full"} onLoad={() => set("full")} onError={() => set("small")} />}
      </div>
      {i > 0 && <button className="ib wp-go l" data-a="webpic-to" data-x={i - 1} aria-label={tr("The picture before")}><Icon name="back" /></button>}
      {i < n - 1 && <button className="ib wp-go r" data-a="webpic-to" data-x={i + 1} aria-label={tr("The next picture")}><Icon name="chev" /></button>}
      {i < n - 1 && state !== "" && <img src={picUrl(from, i + 1, "full", list[i + 1].id)} alt="" hidden />}
    </div>
  );
}
sheets.webpic = (s) => {
  const list = s.list as Pic[], i = s.i as number, p = list[i];
  return {
    title: tr("{0} of {1}", i + 1, list.length), wide: true,
    body: <><Large key={i} from={s.from} i={i} list={list} name={p.title || p.domain} /><div className="webpic-say"><span className="grow"><b dir="auto">{p.title || p.domain}</b><span className="t-meta">{p.domain}</span></span><button className="ib" data-a="webpic-copy" aria-label={tr("Copy the link of its page")} title={tr("Copy the link of its page")}><Icon name="link" size={18} /></button></div>{s.error && <p className="form-err" role="alert">{s.error}</p>}</>,
    foot: <>
      <button className="btn quiet" data-a="webpic-visit"><Icon name="globe" size={16} />{" "}{tr("Visit site")}</button>
      <button className="btn primary" data-a="webpic-send" disabled={s.busy}><Icon name="sendto" size={16} /> {s.busy ? tr("Getting it…") : tr("Send to {0}", agent(S.chat).name)}</button>
    </>,
  };
};
act["webpic-copy"] = async () => { const p = S.sheet!.list[S.sheet!.i] as Pic; toast((await copyText(p.url)) ? tr("Link copied") : tr("This device did not allow copying.")); };
act["webpic-visit"] = () => {
  const p = S.sheet!.list[S.sheet!.i] as Pic;
  S.sheet = null;
  return act["open-url"]({ x: p.url });
};
/** It goes on his message, where he can say what he wants with it, and one more tap sends it. */
act["webpic-send"] = async () => {
  const s = S.sheet!, from = s.from as From, i = s.i as number, bot = S.chat;
  s.busy = true;
  s.error = "";
  render();
  try {
    const got = "q" in from ? (await post<{ media: { id: string; originalName: string; mime: string; size: number } }>("/app/find/attach", { q: from.q, id: (s.list as Pic[])[i].id })).media : await attachPicture(from.bot, from.m, i).then((r) => { if (!r.ok) throw new Error(r.error); return r.media; });
    // He may have closed it or gone on to the next one while it came.
    if (S.sheet !== s || s.i !== i) return;
    if (!stageHeld(bot, { id: got.id, name: got.originalName, mime: got.mime, size: got.size, preview: `/media/${got.id}` })) return;
    showLine(bot);
    focus("draft");
    toast(tr("It is on your message to {0}. Add your words and send.", agent(bot).name));
  } catch (e) {
    s.error = (e as Error).message;
  } finally {
    s.busy = false;
  }
};

/* ── In the panel ── */
interface Results { web: Page[]; images: Pic[] }
function Panel({ q, kind }: { q: string; kind: "web" | "images" }) {
  const from = { q };
  return (
    <div className="pad finds">
      <div className="seg" role="tablist">{([["web", tr("Web")], ["img", tr("Images")]] as const).map(([k, l]) => <button key={k} role="tab" data-a="web-mode" data-x={k} aria-selected={(k === "img") === (kind === "images")}>{l}</button>)}</div>
      {!q ? <p className="t-meta">{tr("Type what you are looking for above.")}</p> : <Loaded res={use<Results>(`/app/find/web?q=${encodeURIComponent(q)}&kind=${kind}`)}>{(r) => (kind === "images"
        ? r.images.length ? <Pics list={r.images} from={from} /> : <p className="t-meta">{trx("No pictures for “{0}”.", q)}</p>
        : r.web.length ? <Pages list={r.web} from={from} open="web-open" /> : <p className="t-meta">{trx("Nothing on the web for “{0}”.", q)}</p>)}</Loaded>}
    </div>
  );
}
/**
 * The browser tab draws its own bar and page (web.tsx); where that page is a search, this is what stands in it. Put in
 * from here because the tab belongs to the browser: when that file is next worked on it can show `Panel` itself.
 */
export function resultsInPanel(): void {
  const view = tools.web.view;
  tools.web.view = (t: Tab) => {
    const at = String(t.hist?.[t.i] ?? ""), cut = at.lastIndexOf("|"), el = view(t);
    if (!at.startsWith("search:") || !isValidElement(el)) return el;
    const kids = (el as ReactElement<{ children: ReactNode[] }>).props.children;
    if (!Array.isArray(kids)) return el;
    return createElement(el.type, null, ...kids.map((k) => (isValidElement<{ id?: string }>(k) && k.props.id === "space-body" ? cloneElement(k, {}, <Panel q={at.slice(7, cut)} kind={at.slice(cut + 1) === "images" ? "images" : "web"} />) : k)));
  };
}

/* ── On a card in a conversation ── */
const FIRST = 5;
export function Found({ card, id, bot }: { card: SearchCardMeta; id: string; bot: string }) {
  const [all, setAll] = useState(false), from = { bot, m: id }, pics = card.kind === "images", web = (card.web ?? []).map((w) => ({ ...w, url: w.link })), images = (card.images ?? []).map((w) => ({ title: w.title, url: w.link, domain: w.domain })), n = pics ? images.length : web.length;
  return (
    <section className="card found" aria-label={tr("{0} for {1}", pics ? tr("Pictures") : tr("Web results"), card.query)}>
      <div className="found-h"><Icon name={pics ? "image" : "globe"} size={16} /><b dir="auto">{card.query}</b></div>
      {!n ? <p className="t-meta">{tr("Nothing came back for this search.")}</p> : pics ? <Pics list={images} from={from} /> : <Pages list={all ? web : web.slice(0, FIRST)} from={from} open="open-url" />}
      {!pics && web.length > FIRST && <button className="btn quiet sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? tr("Show fewer") : tr("Show {0} more", web.length - FIRST)}</button>}
    </section>
  );
}
