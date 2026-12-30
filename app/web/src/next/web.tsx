/**
 * The panel's browser and the builds' previews, and an agent driving either. A web page is shown to be read:
 * its words, links and pictures (the gateway takes the scripts out). A preview is the build's own page, live.
 */
import type { PreviewView } from "../../../src/app-next/shapes";
import type { Block, Page, Span } from "../../../src/browser/page";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { stageHeld } from "./composer";
import { DOT, S, act, closePop, onUserLeaves, phone, render, startMessage, toast, when, type Tab } from "./core";
import { Icon } from "./icons";
import { Live, isLive, live, liveClosed, liveCut, liveGo, liveNav, liveOpen, liveTake, onPageSeen } from "./live";
import { post, reload, use } from "./net";
import { Av, Empty, Fail, Loaded, Skel, Tag } from "./parts";
import { agent, can, lead, setup } from "./setup";
import { TabsBtn, curTab, openTab, tools } from "./space";
import { said, tr, trx } from "./tr";

/* ── Where a tab is ── */
type At = { k: "start" } | { k: "search"; q: string; kind: "web" | "images" } | { k: "page"; url: string };
const at = (t: Tab): At => {
  const h = String(t.hist[t.i]);
  if (h === "start") return { k: "start" };
  if (!h.startsWith("search:")) return { k: "page", url: h };
  const cut = h.lastIndexOf("|");
  return { k: "search", q: h.slice(7, cut), kind: h.slice(cut + 1) === "images" ? "images" : "web" };
};
/** Addresses he wrote without http or https: only for these may the server try the old way where https is refused. */
const bare = new Set<string>();
const pageUrl = (url: string) => `/app/web/page?url=${encodeURIComponent(url)}${bare.has(url) ? "&bare=1" : ""}`;
const pageOf = (url: string) => use<Page>(can("browser") ? pageUrl(url) : null);
const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
const title = (t: Tab): string => { const p = at(t); return p.k === "start" ? tr("New tab") : p.k === "search" ? p.q || tr("Search") : isLive(t) ? live(t)?.title || short(live(t)?.url ?? p.url) : pageOf(p.url).data?.title ?? short(p.url); };
const addr = (t: Tab): string => { const p = at(t); return p.k === "search" ? p.q : p.k === "page" ? short(p.url) : ""; };

/* ── Lately: the pages he opened on this device ── */
const LATELY = "ahi-lately:", latelyKey = () => LATELY + (setup()?.user.id ?? ""); // each person's own, on a shared device
interface Was { url: string; title: string; at: string }
const lately = (): Was[] => { try { return JSON.parse(localStorage.getItem(latelyKey()) ?? "[]"); } catch { return []; } };
const noted = new Set<string>();
const remember = (p: Pick<Page, "url" | "title">) => {
  if (noted.has(p.url)) return;
  noted.add(p.url);
  try { localStorage.setItem(latelyKey(), JSON.stringify([{ url: p.url, title: p.title, at: new Date().toISOString() }, ...lately().filter((x) => x.url !== p.url)].slice(0, 8))); } catch { /* no room: the list is shorter */ }
};
onPageSeen((p) => { if (p.ok && p.title) remember(p); });
/** He signed out here: the list goes with him. */
onUserLeaves(() => { noted.clear(); opened.clear(); for (const k of Object.keys(localStorage)) if (k.startsWith(LATELY)) localStorage.removeItem(k); });

const visit = (t: Tab, where: string, text = false, open = false) => {
  bare[open ? "add" : "delete"](where);
  Object.assign(t, { reader: text, whyReader: "" });
  if (/^https?:/i.test(where) && liveGo(t, where)) return;
  liveCut(t);
  t.hist = [...t.hist.slice(0, t.i + 1), where];
  t.i = t.hist.length - 1;
  document.getElementById("space-body")?.scrollTo(0, 0);
};
// Where he chose the text, its links lead to text. A new address or a search opens the real page again.
act["web-open"] = (d) => { const t = curTab()!; visit(t, d.x, !!t.reader && !t.whyReader && at(t).k === "page"); };
act["web-go"] = () => {
  const el = document.getElementById("addr") as HTMLInputElement, v = el.value.trim(), t = curTab();
  if (!v || !t) return false;
  const site = /^(https?:\/\/\S+|[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?|localhost(:\d+)?(\/\S*)?)$/i.test(v);
  if (!site && !can("search")) return toast(tr("Search is not set up on this server. Type an address, like example.com."));
  if (t.driver) release(t);
  const whole = !site || /^https?:/i.test(v);
  visit(t, !site ? `search:${v}|web` : whole ? v : `https://${v}`, false, !whole);
  el.blur();
};
act["web-nav"] = (d) => {
  const t = curTab()!;
  closePop();
  if (liveNav(t, Number(d.x) < 0 ? -1 : 1)) return void (t.driver && release(t));
  t.i = Math.max(0, Math.min(t.hist.length - 1, t.i + Number(d.x)));
  if (t.driver) release(t);
};
act["web-reload"] = () => {
  const t = curTab()!;
  closePop();
  if (isLive(t)) return void liveNav(t, 0);
  if (t.kind === "preview") return void (t.n = (t.n ?? 0) + 1), reload("/app/previews");
  const p = at(t);
  if (p.k === "page") reload(pageUrl(p.url));
  else if (p.k === "search") reload(searchUrl(p.q, p.kind));
  else reload("/app/previews");
};
act["web-mode"] = (d) => { const t = curTab()!, p = at(t); if (p.k === "search") t.hist[t.i] = `search:${p.q}|${d.x === "img" ? "images" : "web"}`; };
const Ext = ({ href, what }: { href: string | null; what: string }) => (href ? <a className="ib sm" data-a="noop" href={href} target="_blank" rel="noopener noreferrer" id="ext" aria-label={tr("Open {0} in my own browser", what)} title={tr("Open in my own browser")}><Icon name="ext" size={16} /></a> : null);

/* ── The page itself ── */
const Run = ({ s }: { s: Span[] }) => <>{s.map((x, i) => {
  let el: React.ReactNode = x.x;
  if (x.c) el = <code>{el}</code>;
  if (x.b) el = <strong>{el}</strong>;
  if (x.i) el = <em>{el}</em>;
  return x.h ? <button key={i} className="alink" data-a="web-open" data-x={x.h} title={short(x.h)}>{el}</button> : <span key={i}>{el}</span>;
})}</>;
function Blocks({ list }: { list: Block[] }) {
  const out: React.ReactNode[] = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (b.t === "li" || b.t === "tr") {
      let j = i;
      while (list[j + 1]?.t === b.t && (b.t !== "li" || !("n" in b) === !("n" in list[j + 1]))) j++;
      const run = list.slice(i, j + 1);
      if (b.t === "tr") out.push(<div className="ptable" key={i}><table><tbody>{(run as Array<Extract<Block, { t: "tr" }>>).map((r, n) => <tr key={n}>{r.c.map((c, m) => (r.head ? <th key={m}><Run s={c} /></th> : <td key={m}><Run s={c} /></td>))}</tr>)}</tbody></table></div>);
      else { const items = (run as Array<Extract<Block, { t: "li" }>>).map((r, n) => <li key={n}><Run s={r.s} /></li>); out.push("n" in b ? <ol key={i} start={b.n}>{items}</ol> : <ul key={i}>{items}</ul>); }
      i = j;
    } else out.push(b.t === "h" ? (b.l <= 2 ? <h2 className="ph" key={i}><Run s={b.s} /></h2> : <h3 key={i}><Run s={b.s} /></h3>) : b.t === "pre" ? <pre key={i}>{b.x}</pre> : b.t === "img" ? <Pic key={b.src} src={b.src} alt={b.alt} /> : b.t === "quote" ? <blockquote key={i}><Run s={b.s} /></blockquote> : <p key={i}><Run s={b.s} /></p>);
  }
  return <>{out}</>;
}
const Pic = ({ src, alt }: { src: string; alt: string }) => { const [bad, set] = useState(false); return bad ? null : <img className="ppic" src={src} alt={alt} loading="lazy" onError={() => set(true)} />; };
const searchUrl = (q: string, kind: string) => `/app/find/web?q=${encodeURIComponent(q)}&kind=${kind}`;
interface Results { web: Array<{ id: string; title: string; url: string; snippet: string; domain: string }>; images: Array<{ id: string; title: string; url: string; domain: string }> }

/** Whose build it is, where the build says so. */
const buildOf = (who: string) => (who ? tr("{0}’s build", agent(who).name) : tr("Build"));
const Start = () => {
  const list = lately(), up = use<{ previews: PreviewView[] }>(can("previews") ? "/app/previews" : null).data?.previews.filter((p) => p.up) ?? [];
  return <div className="pg"><div className="pg-in">
    <h1>{tr("New tab")}</h1><p className="sub">{trx("{0} {1} can open pages here too, and drive them while you watch.", can("search") ? tr("Type an address or a search above.") : tr("Type an address above."), agent(lead()).name)}</p>
    {list.length + up.length > 0 && <><h2>{tr("Lately")}</h2><div className="pg-list">
      {up.slice(0, 3).map((p) => <button key={p.id} className="res" data-a="preview" data-x={p.id}><b>{p.title}</b><span>{buildOf(p.who)}</span></button>)}
      {list.map((p) => <button key={p.url} className="res" data-a="web-open" data-x={p.url}><b>{p.title}</b><span>{short(p.url)}{DOT}{when(p.at)}</span></button>)}
    </div></>}
  </div></div>;
};
const Results = ({ q, kind }: { q: string; kind: "web" | "images" }) => (
  <div className="pg"><div className="pg-in">
    <div className="seg" role="tablist">{([["web", tr("Web")], ["img", tr("Images")]] as const).map(([k, l]) => <button key={k} role="tab" data-a="web-mode" data-x={k} aria-selected={(k === "img") === (kind === "images")}>{l}</button>)}</div>
    {!q ? <p className="sub">{tr("Type what you are looking for above.")}</p> : <Loaded res={use<Results>(searchUrl(q, kind))}>{(r) => (kind === "images"
      ? r.images.length ? <><div className="pg-imgs">{r.images.map((p, i) => <button key={p.url + i} className="pic" data-a="img-pick" data-x={String(i)} data-k={q} data-id={p.id} disabled={S.sub.picking === i} aria-label={tr("{0}. Add it to your message", p.title)}><img src={`/app/find/img?q=${encodeURIComponent(q)}&id=${p.id}`} alt="" loading="lazy" /></button>)}</div><p className="sub">{tr("Tap a picture to add it to your message.")}</p></> : <p className="sub">{trx("No pictures for “{0}”.", q)}</p>
      : r.web.length ? <div className="pg-list">{r.web.map((w) => <button key={w.url} className="res" data-a="web-open" data-x={w.url}><span>{w.domain}</span><b>{w.title}</b><span>{w.snippet}</span></button>)}</div> : <p className="sub">{trx("Nothing on the web for “{0}”.", q)}</p>)}</Loaded>}
  </div></div>
);
act["img-pick"] = async (d) => {
  S.sub.picking = Number(d.x);
  render();
  try {
    const { media } = await post<{ media: { id: string; originalName: string; mime: string; size: number } }>("/app/find/attach", { q: d.k, id: d.id });
    if (stageHeld(S.chat, { id: media.id, name: media.originalName, mime: media.mime, size: media.size, preview: `/media/${media.id}` })) toast(tr("It is on your message to {0}.", agent(S.chat).name));
  } finally {
    delete S.sub.picking;
  }
};
const PageView = ({ url }: { url: string }) => {
  const res = pageOf(url), p = res.data;
  useEffect(() => {
    if (p && !p.thin) remember(p);
    // It answered only without the lock: from here on that is its address, and it says so.
    if (p?.url.startsWith("http:") && url.startsWith("https:")) { for (const t of S.tabs) if (t.hist?.[t.i] === url) t.hist[t.i] = p.url; render(); }
  }, [p]);
  if (!can("browser")) return <Empty icon="globe" title={tr("Pages open in your own browser here")}><a className="btn primary" href={url} target="_blank" rel="noopener noreferrer">{trx("Open {0}", short(url).slice(0, 40))}</a></Empty>;
  if (!p) return res.error ? <><Fail title={tr("The page did not open")} sub={res.error.replace(/^The page did not open: (.)/, (_m, c: string) => c.toUpperCase())} /><div className="center"><a className="btn ghost" href={url} target="_blank" rel="noopener noreferrer"><Icon name="ext" size={16} />{" "}{tr("Try it in my own browser")}</a></div></> : <div className="pg"><div className="pg-in"><Skel n={8} /></div></div>;
  return <div className="pg"><div className="pg-in article" id="page">
    <span className="sub">{p.site}</span><h1>{p.title}</h1>
    {p.thin ? <><p>{tr("There is nothing to read here. This page only works in a full browser, or it wants you to sign in.")}</p><a className="btn primary" href={p.url} target="_blank" rel="noopener noreferrer"><Icon name="ext" size={16} />{" "}{tr("Open in my own browser")}</a></> : <><Blocks list={p.blocks} />{p.cut && <p className="sub">{tr("The page goes on. Open it in your own browser for all of it.")}</p>}</>}
    <div className="rowx wrap"><button className="btn quiet" data-a="page-ask" data-x={url} data-k={p.title}>{trx("Ask {0} about this page", agent(S.chat).name)}</button><button className="btn ghost" data-a="page-save" data-x={url} data-k={p.title}><Icon name="bookmark" size={16} />{" "}{tr("Save to Library")}</button></div>
  </div></div>;
};
act["page-ask"] = (d) => { closePop(); startMessage(tr("About the page “{0}”: ", d.k), { kind: "page", id: d.x, label: d.k!, action: "ask" }); };
act["page-save"] = async (d) => {
  closePop();
  const { id } = await post<{ id: string }>("/app/saved", { kind: "page", id: d.x, label: d.k });
  reload("/app/library?tab=saved");
  toast(tr("Saved in your Library"), () => void post("/app/saved/remove", { id }).then(() => reload("/app/library?tab=saved"), (e) => toast(e.message)));
};
act["saved-page"] = (d) => void openTab("web", { hist: ["start", d.x], i: 1 });

/* ── Handing it over, and taking it back ── */
const Driver = ({ t }: { t: Tab }) => (t.driver ? <><span className="drive" id="drive"><Av id={t.driver} size="s" />{phone() ? tr("Driving") : tr("{0} is driving", agent(t.driver).name)}</span><button className="btn primary sm" data-a="drive" data-x={t.id}>{tr("Take over")}</button></> : <button className="btn ghost sm" data-a="drive" data-x={t.id} aria-label={tr("Let {0} drive", agent(S.chat).name)}>{phone() && t.kind === "web" ? tr("Hand over") : tr("Let {0} drive", agent(S.chat).name)}</button>);
const hand = (t: Tab, bot: string | null) => { const p = t.kind === "web" ? at(t) : null; return post("/app/panel/drive", { tab: t.id, bot, ...(t.kind === "preview" ? { build: t.of } : p?.k === "page" ? { url: live(t)?.url ?? p.url, title: title(t), live: isLive(t) } : {}) }); };
const release = (t: Tab) => {
  liveTake(t); // first of all: it stops there and then
  t.driver = null;
  t.ptr = null;
  void hand(t, null).catch(() => {});
};
act.drive = async (d) => {
  const t = S.tabs.find((x) => x.id === d.x)!;
  if (t.driver) {
    release(t);
    return toast(tr("You have it."));
  }
  await hand(t, S.chat);
  t.driver = S.chat;
  const name = agent(S.chat).name, p = at({ hist: ["start"], i: 0, ...t } as Tab);
  startMessage(tr("On this page: "), t.kind === "preview" ? { kind: "preview", id: t.of, label: title2(t), action: "ask" } : { kind: "page", id: p.k === "page" ? p.url : "", label: title(t), action: "ask" });
  // The conversation must not cover what he is about to watch.
  toast(tr("Tell {0} what to do there. Take over stops it at once.", name));
};
/** After the gateway restarts it knows of no page that was handed over: each is handed over again. */
export const handAgain = () => { for (const t of S.tabs) if (t.driver) void hand(t, t.driver).catch(() => { t.driver = null; render(); }); };

const Pointer = ({ t }: { t: Tab }) => (t.driver && t.ptr ? <i className="ptr" id="ptr" style={{ left: t.ptr.x, top: t.ptr.y }}><Icon name="cursor" size={20} /><b>{t.ptr.say || agent(t.driver).name}</b></i> : null);

/* ── A step an agent takes, shown here ── */
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Which of his open apps shows it: the one he is looking at first. */
export async function panelStep(id: string): Promise<void> {
  if (document.visibilityState !== "visible") await wait(900);
  const step = (await post<{ do: Record<string, any> | null }>("/app/panel/take", { id, tabs: S.tabs.map((t) => t.id) })).do;
  if (!step) return;
  const did = (r: { ok: boolean; v?: unknown; why?: string }) => post("/app/panel/did", { id, ...r }).catch(() => {});
  try {
    await did({ ok: true, v: await take(step) });
  } catch (e) {
    await did({ ok: false, why: (e as Error).message });
  }
  render();
}
async function take(d: Record<string, any>): Promise<unknown> {
  let t = S.tabs.find((x) => x.id === d.tab);
  if (d.do === "open") {
    const kind = d.build ? "preview" : "web";
    if (!t || t.kind !== kind) {
      const seen = { view: S.phoneView, cur: S.cur, sheet: S.sheet, over: S.over };
      t = openTab(kind, d.build ? { of: d.build } : { hist: ["start"], i: 0 });
      // On a phone it does not take the screen from him: he is told, and it waits in Tabs.
      if (phone() && (seen.view === "line" || seen.over)) {
        Object.assign(S, { phoneView: seen.view, sheet: seen.sheet, over: seen.over });
        toast(tr("{0} opened “{1}”. It is in Tabs.", agent(d.bot).name, d.title));
      }
    } else if (d.build) t.of = d.build;
    if (!d.build) visit(t, d.url);
    t.ptr = null;
    render();
    if (!d.build && d.live) await liveOpen(t);
    t.driver = d.bot;
    await hand(t, d.bot);
    if (d.build) await frameReady(t);
    return {};
  }
  if (!t) throw new Error(tr("That page is closed."));
  if (!t.driver) throw new Error(tr("The page was taken back. It did not happen."));
  if (t.kind === "web") {
    const box = document.getElementById("space-body"), shown = curTab() === t && !!box?.offsetParent;
    if (d.do === "scroll") return void (shown && box!.scrollBy({ top: d.by * box!.clientHeight * 0.8, behavior: "smooth" }));
    if (d.do === "click") {
      const el = shown ? [...box!.querySelectorAll<HTMLElement>(".alink")].find((x) => x.dataset.x === d.link) : null;
      if (el) {
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect(), b = box!.getBoundingClientRect();
        t.ptr = { x: r.left - b.left + Math.min(r.width / 2, 60), y: r.top - b.top + box!.scrollTop + r.height / 2, say: d.say };
        render();
        await wait(1000);
      }
      if (!t.driver) throw new Error(tr("The page was taken back. It did not happen."));
      visit(t, d.link, !!t.reader); // he drives the text, so it stays text
      t.ptr = null;
    }
    return {};
  }
  await frameReady(t);
  if (d.do === "look" || d.do === "scroll") return inFrame(t, d.do, d);
  const p = (await inFrame(t, "point", { n: d.n })) as { x: number; y: number }, k = Number(t.scale ?? 1);
  t.ptr = { x: p.x * k, y: p.y * k, say: d.say };
  render();
  await wait(1000);
  if (!t.driver) throw new Error(tr("The page was taken back. It did not happen."));
  // It answers before the page it leads to takes its place.
  if (d.do === "follow") ready.delete(t.id);
  await inFrame(t, d.do, { n: d.n, text: d.text, ...(d.do === "type" ? {} : { label: d.label, to: d.to, sends: d.sends }) });
  if (d.enter) await inFrame(t, "enter", { n: d.n });
  await wait(500);
  await frameReady(t);
  return {};
}

/* ── A build's preview ── */
const list = () => use<{ previews: PreviewView[] }>(can("previews") ? "/app/previews" : null, 30_000);
const title2 = (t: Tab): string => (t.of && list().data?.previews.find((p) => p.id === t.of)?.title) || tr("Preview");
const frames = new Map<string, HTMLIFrameElement>();
const ready = new Set<string>();
const waits = new Map<string, (r: { ok: boolean; v?: unknown; why?: string }) => void>();
addEventListener("message", (e) => {
  const id = [...frames].find(([, f]) => f.contentWindow === e.source)?.[0];
  if (!id || !e.data) return;
  if (e.data.ahi === "here") ready.add(id);
  else if (e.data.ahi === "did") {
    waits.get(e.data.id)?.(e.data);
    waits.delete(e.data.id);
  }
});
async function frameReady(t: Tab): Promise<void> {
  for (let i = 0; i < 80 && !(ready.has(t.id) && frames.has(t.id)); i++) await wait(100);
  if (!ready.has(t.id) || !frames.has(t.id)) throw new Error(tr("The page is not on screen right now. It did not happen."));
}
let n = 0;
const inFrame = (t: Tab, what: string, extra: object): Promise<unknown> => new Promise((ok, no) => {
  const id = `s${++n}`, timer = setTimeout(() => (waits.delete(id), no(new Error(tr("The page did not answer.")))), 5000);
  waits.set(id, (r) => (clearTimeout(timer), r.ok ? ok(r.v) : no(new Error(r.why))));
  frames.get(t.id)!.contentWindow!.postMessage({ ahi: "do", id, do: what, ...extra }, "*");
});
const WIDE = 1180;
/** The page at the size he picked: a phone's own width, or a desktop's, made to fit. */
function Frame({ t, src, name }: { t: Tab; src: string; name: string }) {
  const box = useRef<HTMLDivElement>(null), page = useRef<HTMLIFrameElement>(null), size = phone() ? "phone" : (t.size as string);
  const [w, setW] = useState(0), [tall, setTall] = useState(0);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => (setW(e.contentRect.width), setTall(document.getElementById("space-body")?.clientHeight ?? 0)));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const id = `${src}|${t.n ?? 0}`;
  useLayoutEffect(() => {
    if (!page.current) return;
    frames.set(t.id, page.current);
    return () => (frames.delete(t.id), void ready.delete(t.id));
  }, [t.id, id, w > 0]);
  const wide = size === "phone" ? w : Math.max(w, WIDE), k = w ? w / wide : 1, h = phone() ? Math.max(420, tall - 84) : size === "phone" ? 680 : 720; // on a phone it fills what the bars leave
  t.scale = k;
  return (
    <div className="pvw-in live" ref={box} style={{ height: h * (size === "phone" ? 1 : Math.max(k, 0.55)) }}>
      {w > 0 && <iframe key={id} ref={page} src={src} title={name} sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads" style={{ width: wide, height: (h * (size === "phone" ? 1 : Math.max(k, 0.55))) / k, transform: k === 1 ? undefined : `scale(${k})`, pointerEvents: t.driver ? "none" : undefined }} />}
      <Pointer t={t} />
    </div>
  );
}
interface Opened { src?: string; error?: string; at: number }
const opened = new Map<string, Opened>();
function ticket(id: string, again: boolean) {
  const had = opened.get(id);
  if (had && !again && Date.now() - had.at < 5 * 3_600_000) return had;
  const it: Opened = { at: Date.now() };
  opened.set(id, it);
  void post<{ src: string }>("/app/previews/open", { id }).then((r) => Object.assign(it, r), (e) => void (it.error = e.message)).finally(render);
  return it;
}
act.preview = (d) => void openTab("preview", { of: d.x });
act["pv-size"] = (d) => void (curTab()!.size = d.x);
act["pv-pick"] = (d) => { const t = curTab()!; if (t.driver) release(t); t.of = d.x; };
act["pv-again"] = (d) => { opened.delete(d.x); reload("/app/previews"); };
act["pv-ask"] = (d) => startMessage(tr("On {0}: ", d.k), { kind: "preview", id: d.x, label: d.k!, action: "fix" });
act["pv-want"] = () => startMessage(tr("Put up a page I can open for "), { kind: "start", id: "preview", label: tr("A page to open here"), action: "ask" }, lead());
function Preview({ t }: { t: Tab }) {
  const res = list(), all = res.data?.previews ?? [], p = t.of ? all.find((x) => x.id === t.of) : undefined;
  useEffect(() => { if (!t.of && all.length === 1) { t.of = all[0].id; render(); } });
  if (!p) return <div className="pad">{t.of && res.data ? <p className="quiet-line">{tr("That build has no page to show any more.")}</p> : null}<Loaded res={res}>{() => (all.length ? <div className="list" id="previews">{all.map((x) => <button key={x.id} className="row" data-a="pv-pick" data-x={x.id}><Icon name="screen" size={20} /><span className="grow"><b>{x.title}</b><span className="t-meta">{buildOf(x.who)}{x.at ? `${DOT}${when(x.at)}` : ""}</span></span>{x.up ? null : <Tag>{tr("Not running")}</Tag>}<Icon name="chev" size={16} /></button>)}</div> : <Empty icon="screen" title={tr("No build has a page to show right now")} sub={tr("When a builder puts one up, it opens here, at phone and desktop size.")}><button className="btn quiet" data-a="pv-want">{trx("Ask {0} for one", agent(lead()).name)}</button></Empty>)}</Loaded></div>;
  const o = ticket(p.id, false);
  return (
    <div className={`pvw ${phone() ? "phone" : t.size}`}>
      {!p.up ? <div className="pvw-in"><Empty icon="screen" title={tr("Its page is not running right now")} sub={tr("It comes back when its builder starts it again.")}><button className="btn quiet" data-a="pv-again" data-x={p.id}><Icon name="refresh" size={16} />{" "}{tr("Look again")}</button></Empty></div>
        : o.error ? <Fail sub={o.error} /> : o.src ? <Frame t={t} src={o.src} name={p.title} /> : <Skel />}
      <div className="pvw-foot"><button className="btn quiet sm" data-a="pv-ask" data-x={p.id} data-k={p.title}>{trx("Tell {0} what to change", agent(S.chat).name)}</button><button className="btn ghost sm" data-a="node" data-x={p.id}>{tr("See the build")}</button></div>
    </div>
  );
}
const closed = (t: Tab) => { if (t.driver) release(t); liveClosed(t); };
tools.web = {
  icon: "globe", open: [tr("Browser"), tr("Pages, with an address bar")], fresh: () => ({ hist: ["start"], i: 0 }), title, closed, on: () => can("browser") || can("search"),
  view: (t) => {
    const p = at(t);
    return <>
      <div className="tbar" id="tbar">
        <button className="ib sm" data-a="web-nav" data-x="-1" aria-label={tr("Back")} disabled={t.i < 1 && !live(t)?.back}><Icon name="back" size={16} /></button>{!phone() && <><button className="ib sm" data-a="web-nav" data-x="1" aria-label={tr("Forward")} disabled={t.i >= t.hist.length - 1 && !live(t)?.fwd}><Icon name="fwd" size={16} /></button><button className="ib sm" data-a="web-reload" aria-label={tr("Reload")}><Icon name="refresh" size={16} /></button></>}
        <input className="addr" id="addr" key={`${t.id}|${t.hist[t.i]}`} defaultValue={addr(t)} placeholder={can("search") ? tr("Search or type an address") : tr("Type an address")} aria-label={tr("Address")} enterKeyHint="go" autoComplete="off" autoCapitalize="off" spellCheck={false} data-enter="web-go" onFocus={(e) => e.target.select()} />
        {p.k === "page" && can("browser") ? <Driver t={t} /> : null}{p.k === "page" && can("realweb") ? <button className="ib sm" data-a="pop" data-x="livemore" aria-haspopup="menu" aria-label={tr("More for this page")} title={tr("More")}><Icon name="more" size={17} /></button> : <Ext href={p.k === "page" ? p.url : p.k === "search" && p.q ? `https://www.google.com/search?${p.kind === "images" ? "tbm=isch&" : ""}q=${encodeURIComponent(p.q)}` : null} what={p.k === "page" ? tr("this page") : tr("this search")} />}<TabsBtn />
      </div>
      <div className={`space-body${t.driver && p.k === "page" ? " driven" : ""}${isLive(t) ? " islive" : ""}`} id="space-body">{isLive(t) ? <><Live key={`${t.id}|${t.i}`} t={t} /><Pointer t={t} /></> : p.k === "start" ? <Start /> : p.k === "search" ? <Results q={p.q} kind={p.kind} /> : <>{t.whyReader ? <p className="quiet-line" role="status">{trx("{0} Here is the page to read.", said(t.whyReader))}</p> : null}<PageView url={p.url} /><Pointer t={t} /></>}</div>
    </>;
  },
};
tools.search = { icon: "search", open: [tr("Search the web"), tr("Results and pictures")], title: () => tr("Search"), view: () => null, on: () => can("search") };
tools.preview = {
  icon: "screen", one: true, open: [tr("Preview"), tr("A build’s own page")], fresh: () => ({ size: "desktop", of: "" }), title: title2, closed, on: () => can("previews"),
  view: (t) => {
    const p = list().data?.previews.find((x) => x.id === t.of), many = (list().data?.previews.length ?? 0) > 1;
    return <>
      <div className="tbar" id="tbar">
        {p && many ? <button className="ib sm" data-a="pv-pick" data-x="" aria-label={tr("All previews")}><Icon name="back" size={16} /></button> : null}<b className="tb-title opt">{p?.title ?? tr("Previews")}</b>{p ? <span className="tag opt">{buildOf(p.who)}</span> : null}<span className="grow" />
        {p && !phone() ? <><div className="seg sm">{([["desktop", tr("Desktop")], ["phone", tr("Phone")]] as const).map(([k, l]) => <button key={k} data-a="pv-size" data-x={k} aria-selected={t.size === k}>{l}</button>)}</div><button className="ib sm" data-a="web-reload" aria-label={tr("Reload")}><Icon name="refresh" size={16} /></button></> : null}
        {p?.up ? <Driver t={t} /> : null}{p ? <Ext href={opened.get(p.id)?.src ?? null} what={tr("this preview")} /> : null}<TabsBtn />
      </div>
      <div className={`space-body${t.driver ? " driven" : ""}`} id="space-body"><Preview t={t} /></div>
    </>;
  },
};
