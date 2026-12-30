/**
 * The panel beside the conversation: the place he is on, and after it the tabs he opened (a browser, a preview,
 * files, a terminal, a side chat, the gallery). On a phone it is the whole screen above the tab bar.
 */
import type { ReactNode } from "react";
import { S, act, count, DETAIL, focus, phone, places, pops, save, sheets, toast, type Place, type Tab } from "./core";
import { Icon } from "./icons";
import { Empty, Mi } from "./parts";
import { agent, setup } from "./setup";
import { tr, trx } from "./tr";

export interface Tool {
  icon: string;
  /** Its line in "Open in the panel", or none. */
  open?: [label: string, sub: string];
  /** Only one of it at a time. */
  one?: boolean;
  fresh?: () => object;
  title: (t: Tab) => string;
  view: (t: Tab) => ReactNode;
  /** Whether it is offered here at all. */
  on?: () => boolean;
  closed?: (t: Tab) => void;
}
export const tools: Record<string, Tool> = {};
export const curTab = () => (S.cur === "place" ? null : (S.tabs.find((t) => t.id === S.cur) ?? null));
let n = 0;
export function openTab(kind: string, extra: object = {}): Tab {
  const tool = tools[kind];
  let t = tool.one ? S.tabs.find((x) => x.kind === kind) : undefined;
  if (!t) S.tabs.push((t = { id: `tab${++n}-${Date.now().toString(36)}`, kind, ...tool.fresh?.() }));
  Object.assign(t, extra);
  Object.assign(S, { cur: t.id, panel: true, phoneView: "place", over: false, sheet: null, pop: null, menu: null });
  return t;
}
export const TabsBtn = () => (phone() ? <button className="ib tabsbtn" data-a="sheet" data-x="tabs" aria-haspopup="dialog" aria-label={tr("Tabs: {0} open", S.tabs.length)} title={tr("Tabs")}><span className="tcount num">{S.tabs.length || "+"}</span></button> : null);

/** A link can lead to a place this install does not have. It says so, where loading would never end. */
const view = (p: Place) => (p.on && !p.saysOff && setup() && !p.on() ? <div className="pad"><Empty icon={S.place!} title={tr("{0} is not set up here", p.title)} sub={tr("What is set up shows in the menu.")}><button className="btn primary" data-a="go" data-x="today">{tr("Open Today")}</button></Empty></div> : p.view());

function PlaceView() {
  const p = places[S.place ?? "today"], deep = p.back?.() ?? "";
  if (phone()) return (
    <>
      <header className="head">{DETAIL.some((k) => S.sub[k]) && deep ? <button className="ib" data-a="place-back" aria-label={tr("Back")}><Icon name="back" /></button> : null}<div className="ttl"><h1 className="t-title">{deep || p.title}</h1></div>{deep ? null : p.tools?.()}<TabsBtn /><button className="ib" data-a="search" aria-label={tr("Search")}><Icon name="search" /></button></header>
      <div className="space-body" id="space-body">{view(p)}</div>
    </>
  );
  return (
    <>
      {(deep || p.tools) && <div className="tbar">{deep ? <button className="btn ghost sm" data-a="place-back"><Icon name="back" size={16} /> {p.title}</button> : null}<b className="tb-title grow">{deep === p.title ? "" : deep}</b>{deep ? null : p.tools?.()}</div>}
      <div className="space-body" id="space-body">{view(p)}</div>
    </>
  );
}
export function Space() {
  const tab = curTab(), full = S.full, p = S.place && places[S.place];
  return (
    <section className="space" id="space" data-kind={tab ? tab.kind : "place"} aria-label={tab ? tools[tab.kind].title(tab) : p ? p.title : tr("Panel")}>
      {!phone() && (
        <div className="wtabs" id="wtabs">
          {!S.side && full && <button className="ib sm" data-a="side" aria-label={tr("Show the sidebar")} title={tr("Show the sidebar")}><Icon name="side" size={18} /></button>}
          <div className="wt-scroll" role="tablist" aria-label={tr("Open in the panel")}>
            {p && <><button className={`wplace${tab ? "" : " on"}`} role="tab" aria-selected={!tab} data-a="tab" data-x="place"><Icon name={S.place!} size={16} /><span>{p.title}</span></button><i className="wsep" /></>}
            {S.tabs.map((t) => { const title = tools[t.kind].title(t); return <span key={t.id} className={`wtab${t === tab ? " on" : ""}`}><button className="t" role="tab" aria-selected={t === tab} data-a="tab" data-x={t.id}><Icon name={tools[t.kind].icon} size={16} /><span>{title}</span></button><button className="x" data-a="tab-close" data-x={t.id} aria-label={tr("Close {0}", title)}><Icon name="x" size={13} /></button></span>; })}
            <button className="ib sm" data-a="pop" data-x="newtab" aria-haspopup="menu" aria-label={tr("Open something new in the panel")} title={tr("New tab")}><Icon name="plus" size={16} /></button>
          </div>
          <button className="ib sm" data-a="place-full" aria-pressed={full} aria-label={full ? tr("Show beside the conversation") : tr("Use the full width")} title={full ? tr("Beside the conversation") : tr("Full width")}><Icon name={full ? "shrink" : "expand"} size={16} /></button><button className="ib sm" data-a="panel" aria-label={tr("Hide the panel")} title={tr("Hide the panel")}><Icon name="panel" size={18} /></button>
        </div>
      )}
      {tab ? <ToolView key={tab.id} t={tab} /> : p ? <PlaceView key={S.place} /> : null}
    </section>
  );
}
const ToolView = ({ t }: { t: Tab }) => <>{tools[t.kind].view(t)}</>;

act.tab = (d) => void Object.assign(S, { cur: d.x, sheet: null, phoneView: "place", over: false });
act["tab-close"] = (d) => {
  if (d.x === "place") {
    S.place = null;
    DETAIL.forEach((k) => delete S.sub[k]);
  } else {
    const t = S.tabs.find((x) => x.id === d.x);
    if (!t) return;
    S.tabs = S.tabs.filter((x) => x !== t);
    tools[t.kind].closed?.(t);
    S.closed = [t, ...S.closed].slice(0, 4);
    toast(tr("Closed “{0}”", tools[t.kind].title(t)), () => reopen(t));
  }
  if (S.cur === d.x || !curTab()) S.cur = d.x !== "place" && S.place ? "place" : (S.tabs.at(-1)?.id ?? "place");
  if (!S.place && !S.tabs.length) {
    S.full = false;
    S.phoneView = "line";
  }
  save();
};
const reopen = (t: Tab) => {
  S.closed = S.closed.filter((x) => x !== t);
  if (tools[t.kind].one) S.tabs = S.tabs.filter((x) => x.kind !== t.kind);
  if (!S.tabs.includes(t)) S.tabs.push(t);
  Object.assign(S, { cur: t.id, panel: true, phoneView: "place", over: false, sheet: null, pop: null });
};
act["tab-reopen"] = (d) => {
  const t = S.closed.find((x) => x.id === d.x);
  if (t) reopen(t);
};
act["ws-open"] = (d) => {
  if (d.x === "search") {
    openTab("web", { hist: ["search:|web"], i: 0 });
    return focus("addr");
  }
  const t = openTab(d.x, d.k ? { of: d.k } : {});
  if (d.x === "web" && t.hist?.[t.i] === "start") focus("addr");
};
const ORDER = ["web", "search", "preview", "files", "term", "chat"];
export const openable = () => ORDER.filter((k) => tools[k]).map((k) => [k, tools[k]] as const).filter(([, t]) => t.open && (t.on?.() ?? true));
const OpenRows = () => <>{openable().map(([k, t]) => <Mi key={k} a="ws-open" x={k} icon={t.icon} label={t.open![0]} sub={t.open![1]} two />)}</>;
const ClosedRows = () => (S.closed.length ? <><div className="pop-h">{tr("Closed lately")}</div>{S.closed.map((t) => <Mi key={t.id} a="tab-reopen" x={t.id} icon={tools[t.kind].icon} label={tools[t.kind].title(t)} trail={<small>{tr("Reopen")}</small>} />)}</> : null);
pops.newtab = () => ({ title: tr("Open in the panel"), body: <><OpenRows /><ClosedRows /></> });
sheets.tabs = () => ({
  title: tr("Tabs"),
  body: <>
    {S.tabs.length ? <div className="list">{S.tabs.map((t) => <div className="row" key={t.id}><button className="rowx grow" data-a="tab" data-x={t.id}><Icon name={tools[t.kind].icon} size={20} /><b className="grow">{tools[t.kind].title(t)}</b>{t.driver && <span className="tag">{trx("{0} is driving", agent(t.driver).name)}</span>}</button><button className="ib" data-a="tab-close" data-x={t.id} aria-label={tr("Close {0}", tools[t.kind].title(t))}><Icon name="x" size={18} /></button></div>)}</div> : <p className="quiet-line">{tr("Nothing is open in a tab")}</p>}
    <ClosedRows /><div className="pop-h">{tr("Open")}</div><OpenRows />
  </>,
});
/** Phone: every place, with what it holds. */
const DECK = ["today", "review", "inbox", "work", "routines", "calendar", "money", "library", "connections"]; // waiting on him · moving · his own things
export const deck = () => DECK.filter((id) => places[id] && (places[id].on?.() ?? true));
export const reading = (id: string): [string, string, number?] => places[id]?.reading?.() ?? ["", ""];
sheets.deck = () => ({
  title: tr("All"),
  body: <>
    <div className="list flush">{[...deck(), "team", "settings"].map((id) => { const [txt, tone] = reading(id); return <button key={id} className="row" data-a="go" data-x={id} aria-current={S.phoneView === "place" && S.cur === "place" && S.place === id}><Icon name={id} size={20} /><span className="grow"><b>{places[id]?.title}</b></span><span className={`t-meta ${tone}`}>{txt}</span><Icon name="chev" size={16} /></button>; })}</div>
    <div className="list flush"><button className="row" data-a="sheet" data-x="tabs"><Icon name="globe" size={20} /><span className="grow"><b>{tr("Tabs")}</b><span className="t-meta">{tr("Browser, previews, files")}</span></span><span className="t-meta">{S.tabs.length ? count(S.tabs.length, "open", "open") : ""}</span><Icon name="chev" size={16} /></button></div>
  </>,
});
