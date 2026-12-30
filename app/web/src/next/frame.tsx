/** The frame: sidebar, conversation, panel, the phone's tab bar, everything that floats above, and the keys, swipes and Back that work anywhere. */
import { useEffect, useLayoutEffect } from "react";
import { updateWaits } from "../lib/releaseCheck";
import { subscribeToast, toastState } from "../lib/toast";
import { getState } from "../store";
import { CallPill, Elsewhere, Stage, callElsewhere } from "./calls";
import { callView } from "./callState";
import { stage as stageFiles, UpdateWaits } from "./composer";
import { DETAIL, S, act, buzz, closeSheet, control, layout, lineW, mmss, mod, overLine, panelOpen, phone, places, pops, render, run, save, sheets, takeFocus, toast, useUI } from "./core";
import { Icon } from "./icons";
import { DriveBar } from "./live";
import { openNeeds } from "./needs";
import { Av, Mi } from "./parts";
import { played, playing } from "./playing";
import { recMs, recording } from "./recorder";
import { agent, can, lead } from "./setup";
import { Space, deck, reading } from "./space";
import { Line } from "./thread";
import { running } from "./work";
import { rtl, tr, trx } from "./tr";

/** What is on screen: the conversation, the panel, or both. On a phone it is one or the other. */
const frame = () => {
  const ph = phone(), has = !!S.place || S.tabs.length > 0, line = ph ? S.phoneView === "line" || !has : !(panelOpen() && S.full), space = ph ? !line : panelOpen();
  return { ph, line, space, ask: space && !line && !overLine() };
};
const Side = () => {
  const cur = panelOpen() && S.cur === "place" ? S.place : null, now = running();
  const pl = (id: string) => { const [txt, tone, n] = reading(id), name = places[id].title, say = `${name}${txt ? `: ${txt}` : ""}`; return <button key={id} className="pl" data-a="go" data-x={id} aria-current={cur === id} aria-label={say} title={say}><Icon name={id} size={18} /><span className="grow">{name}</span>{n ? <span className={`n num ${tone}`}>{n}</span> : null}</button>; };
  return (
    <aside className="side" id="side" aria-label={tr("Places")}>
      <div className="side-top"><span className="wordmark">{tr("ahi")}<i>.</i></span><span className="grow" /><button className="ib sm" data-a="side" aria-label={tr("Put the sidebar away")} title={tr("Put the sidebar away")}><Icon name="side" size={18} /></button></div>
      <button className="side-search" data-a="search" aria-label={tr("Search")}><Icon name="search" size={16} /><span className="grow">{tr("Search")}</span><span className="kbd">{mod()} K</span></button>
      <nav className="pls" aria-label={tr("Places")}>{deck().map((id, i) => [i % 3 === 0 && i ? <i key={`g${i}`} className="gap" /> : null, pl(id)])}</nav>
      <span className="grow" />
      {now.length > 0 && <button className="side-now" data-a="go" data-x="work" aria-label={tr("Right now: {0}. Open Work", now.map((k) => `${agent(k.agent).name}, ${k.now}`).join(". "))}><span className="label">{tr("Right now")}</span>{now.slice(0, 4).map((k) => <span className="rn" key={k.id}><Av id={k.agent} size="s" /><span>{k.now}</span></span>)}</button>}
      <nav className="pls foot" aria-label={tr("Settings")}>{places.settings && pl("settings")}</nav>
    </aside>
  );
};
/** Phone: the same places, the ones he uses most under his thumb and the rest one tap away. */
const Tabbar = () => {
  const open = openNeeds().length, onLine = S.phoneView === "line", onPlace = !onLine && S.cur === "place", main = deck().filter((id) => ["today", "work", "review"].includes(id)), first = lead();
  return (
    <nav className="tabbar" id="tabbar" aria-label={tr("Main")}>
      <button className="tab" data-a="chat" data-x={first} aria-current={onLine && S.chat === first}><Av id={first} /><span>{agent(first).name}</span></button>
      {["today", "work", "review"].filter((id) => main.includes(id)).map((id) => <button key={id} className="tab" id={`tab-${id}`} data-a="go" data-x={id} aria-current={onPlace && S.place === id}><Icon name={id} size={24} /><span>{places[id].title}</span>{id === "today" && open > 0 && <span className="badge">{open > 99 ? "99+" : open}</span>}</button>)}
      <button className="tab" id="tab-all" data-a="sheet" data-x="deck" aria-current={!onLine && !(onPlace && main.includes(S.place ?? ""))} aria-haspopup="dialog"><Icon name="grid" size={24} /><span>{tr("All")}</span></button>
    </nav>
  );
};
const RecRow = () => { const r = recording()!; return <button className="mini" data-a="chat" data-x={r.bot}><i className="recdot" /><span className="grow">{r.state !== "sending" && updateWaits() ? tr("{0}. An update waits", r.state === "on" ? tr("Recording") : tr("Not sent")) : r.state === "on" ? tr("Still recording for {0}", agent(r.bot).name) : r.state === "sending" ? tr("Saving your recording") : tr("Your recording for {0} is waiting", agent(r.bot).name)}{"\u00a0· "}<span className="num" data-rec="">{mmss(recMs(r) / 1000)}</span></span><Icon name="chev" size={16} /></button>; };
const Player = () => { const p = playing()!; return <div className="mini" id="miniplayer"><button className="ib sm fill" data-a="vn-toggle" aria-label={p.paused ? tr("Play") : tr("Pause")}><Icon name={p.paused ? "play" : "pause"} size={15} /></button><span className="grow">{p.from === "me" ? tr("Your note") : agent(p.from).name}{"\u00a0· "}<span className="num" data-played="">{mmss(played())}</span>{" "}{trx("of {0}", mmss(p.dur))}</span><button className="ib sm" data-a="vn-stop" aria-label={tr("Stop playing")}><Icon name="x" size={15} /></button></div>; };
/** The line never leaves. When the panel has the screen, one row stays under it; a call, a recording or a playing note takes that same row. */
const Askbar = () => {
  const c = callView(), a = lead(), n = agent(a).name;
  return (
    <><UpdateWaits /><div className="askbar" id="askbar">
      {c && c.size !== "full" ? <CallPill c={c} /> : recording() ? <RecRow /> : callElsewhere() ? <Elsewhere /> : playing() ? <Player /> : <><button className="askbtn" data-a="ask" aria-label={tr("Ask {0}", n)}><Av id={a} size="s" st={""} /><span className="grow">{trx("Ask {0}", n)}</span></button>{getState().voiceBots.includes(a) && <button className="ib" data-a="ask-call" aria-label={tr("Call {0}", n)}><Icon name="handset" /></button>}{can("listen") && <button className="ib fill" data-a="ask-rec" data-x={a} aria-label={tr("Record a voice note for {0}", n)}><Icon name="mic" /></button>}</>}
    </div></>
  );
};
/** Floating only while the conversation shows somebody else, or the call is shrunk; otherwise the row above carries it. */
const Floating = ({ ask }: { ask: boolean }) => {
  const c = callView(), p = playing(), r = recording();
  if (ask) return null;
  if (c && c.size !== "full" && (c.bot !== S.chat || c.size === "pill")) return <CallPill c={c} />;
  if (r && r.bot !== S.chat) return <RecRow />;
  if (!c && callElsewhere()) return <Elsewhere />;
  return p && p.bot !== S.chat ? <Player /> : null;
};

function OverLine() {
  const out = S.over === "out" ? " out" : "";
  useTrap("over");
  return <div className="overline" {...(S.sheet ? { inert: "" } : {})}><div className={`scrim${out}`} data-a="sheet-close" /><div className={`sheet tall${out}`} id="over" role="dialog" aria-modal="true" aria-label={agent(S.chat).name} tabIndex={-1}><Line inSheet /></div></div>;
}
function SheetLayer() {
  const s = S.sheet!, out = s.out ? " out" : "";
  useTrap("sheet");
  const d = sheets[s.type]?.(s);
  if (!d) return null;
  return (
    <>
      <div className={`scrim${out}`} data-a={d.lock ? "noop" : "sheet-close"} />
      <div className={`sheet${d.wide ? " wide" : ""}${d.tall ? " full" : ""}${out}`} id="sheet" role="dialog" aria-modal="true" aria-label={d.title} tabIndex={-1}>
        <div className="sheet-head"><h2>{d.title}</h2>{!d.lock && <button className="ib" data-a="sheet-close" aria-label={tr("Close")}><Icon name="x" /></button>}</div>
        <div className="sheet-body" id="sheet-body">{d.body}</div>
        {d.foot && <div className="sheet-foot">{d.foot}</div>}
      </div>
    </>
  );
}
const MenuLayer = () => {
  const m = S.menu!;
  useTrap("menu");
  return <><div className="scrim clear" data-a="menu-close" /><div className="menu" id="menu" role="menu" tabIndex={-1} style={{ insetInlineStart: m.x, top: m.y }}>{m.items.map((it, i) => (it === "-" ? <div key={i} className="sep" /> : <Mi key={i} {...it} trail={it.hint ? <small>{it.hint}</small> : undefined} />))}</div></>;
};
const PopLayer = () => {
  const p = S.pop!, d = pops[p.type]();
  useTrap("pop");
  return <><div className="scrim clear" data-a="pop-close" /><div className="menu pop" id="pop" role="menu" tabIndex={-1} aria-label={d.title} style={{ insetInlineStart: p.x, [p.up ? "bottom" : "top"]: p.y, maxHeight: `calc(100% - ${p.y + 12}px)` }}><div className="pop-t">{d.title}</div>{d.body}</div></>;
};
/** Focus goes into a layer when it opens and back to where it was when it closes; Tab stays inside. */
function useTrap(id: string): void {
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null, el = document.getElementById(id);
    if (el && !el.contains(document.activeElement) && !(document.activeElement as HTMLElement)?.closest?.(".sheet")) el.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      const box = document.getElementById(id);
      if (!box) return;
      const items = [...box.querySelectorAll<HTMLElement>("button:not(:disabled),input,textarea,select,a[href],[tabindex='0']")].filter((x) => x.offsetParent);
      if (e.key === "Tab" && items.length) {
        const first = items[0], last = items[items.length - 1], at = document.activeElement;
        if (e.shiftKey ? at === first || at === box : at === last) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !["sheet", "over"].includes(id)) {
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      // Unless what closed it already put him somewhere, the way a picture sent to a message puts him in its box.
      const free = !document.activeElement || document.activeElement === document.body;
      if (free && from?.isConnected && !phone()) from.focus({ preventScroll: true });
    };
  }, [id]);
}

/* ── Back closes the top layer instead of leaving the app ── */
const layered = () => !!(S.menu || S.pop || S.sheet || overLine() || callView()?.size === "full" || DETAIL.some((k) => S.sub[k]) || (phone() && S.phoneView === "place"));
let hist = false;
addEventListener("popstate", () => {
  hist = false;
  if (S.menu) S.menu = null;
  else if (S.pop) S.pop = null;
  else if (S.sheet) S.sheet = null;
  else if (overLine()) S.over = false;
  else if (callView()?.size === "full") act["call-size"]({ x: "bar" });
  else if (DETAIL.some((k) => S.sub[k])) act["place-back"]({});
  else if (phone()) S.phoneView = "line";
  render();
});

/* ── Keys, long press, swipes, dropping files, the divider ── */
document.addEventListener("keydown", (e) => {
  const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  if (e.key === "Escape") {
    if (S.menu) S.menu = null;
    else if (S.pop) S.pop = null;
    else if (S.sheet || overLine()) return closeSheet();
    else if (callView()?.size === "full") act["call-size"]({ x: "bar" });
    else return;
    return render();
  }
  if (!getState().user) return;
  if (mod && (k === "k" || k === "j")) {
    e.preventDefault();
    return run(k === "k" ? "search" : "ask");
  }
  // A field that has one obvious button presses it with Enter.
  const field = e.key === "Enter" && !e.shiftKey ? control(e, "[data-enter]") : null;
  if (field) {
    e.preventDefault();
    run(field.dataset.enter!, field.dataset, field, e);
  }
  if (control(e, "#seam")) {
    const step = { ArrowLeft: rtl ? 0.02 : -0.02, ArrowRight: rtl ? -0.02 : 0.02 }[e.key as "ArrowLeft"];
    if (step === undefined && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    split(step ? S.split + step : e.key === "Home" ? 0.2 : 0.8);
    save();
  }
});
const onMsg = (e: Event) => {
  const m = (e.target as HTMLElement).closest?.<HTMLElement>(".msg[data-m]");
  return m?.querySelector(".acts") ? m : null;
};
document.addEventListener("contextmenu", (e) => {
  const m = onMsg(e);
  // Selected words and links keep the browser's own menu.
  if (!m || phone() || String(getSelection()) || (e.target as HTMLElement).closest("a,textarea,input")) return;
  e.preventDefault();
  run("msg-menu", { x: m.dataset.m }, m, e);
});
let press: ReturnType<typeof setTimeout>;
let swipe: number | null = null;
document.addEventListener("touchstart", (e) => {
  swipe = (e.target as HTMLElement).closest(".shelf-row") ? e.touches[0].clientY : null;
  const m = onMsg(e);
  if (m && !(e.target as HTMLElement).closest("button,textarea,input,a")) press = setTimeout(() => (buzz(12), run("msg-menu", { x: m.dataset.m }, m, e)), 480);
}, { passive: true });
for (const n of ["touchmove", "touchend", "touchcancel"] as const) document.addEventListener(n, () => clearTimeout(press), { passive: true });
document.addEventListener("touchend", (e) => {
  if (swipe !== null && swipe - e.changedTouches[0].clientY > 28) run("shelf-hide");
  swipe = null;
}, { passive: true });
document.addEventListener("dragover", (e) => (e.target as HTMLElement).closest(".line") && e.dataTransfer?.types.includes("Files") && e.preventDefault());
document.addEventListener("drop", (e) => {
  if (!(e.target as HTMLElement).closest(".line") || !e.dataTransfer?.files.length) return;
  e.preventDefault();
  void stageFiles(S.chat, [...e.dataTransfer.files]);
});
const split = (v: number) => {
  S.split = Math.max(0.2, Math.min(0.8, v));
  document.getElementById("app")?.style.setProperty("--line-w", `${lineW(S.width)}px`);
};
let drag = false;
document.addEventListener("pointerdown", (e) => {
  const s = control(e, "#seam");
  if (!s) return;
  e.preventDefault();
  drag = true;
  s.setPointerCapture(e.pointerId);
  document.getElementById("app")!.dataset.drag = "1";
});
document.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const r = document.getElementById("work")!.getBoundingClientRect();
  split((rtl ? r.right - e.clientX : e.clientX - r.left) / r.width);
});
const drop = () => {
  if (!drag) return;
  drag = false;
  delete document.getElementById("app")!.dataset.drag;
  save();
  render();
};
document.addEventListener("pointerup", drop);
document.addEventListener("pointercancel", drop);
document.addEventListener("dblclick", (e) => {
  if (!(e.target as HTMLElement).closest("#seam")) return;
  split(0.44);
  save();
  render();
});
addEventListener("resize", render);
addEventListener("online", render);
addEventListener("offline", render);
subscribeToast(() => {
  const t = toastState();
  if (t) toast(t.text);
});
/** Clocks that move by themselves are written straight to the page, not drawn again. */
setInterval(() => {
  const p = document.querySelector("[data-played]"), r = document.querySelector("[data-rec]");
  if (p && playing()) p.textContent = mmss(played());
  if (r && recording()) r.textContent = mmss(recMs(recording()!) / 1000);
}, 400);

export function Frame() {
  useUI();
  const { style, ...data } = layout(), { ph, line, space, ask } = frame(), c = callView();
  useLayoutEffect(() => {
    takeFocus();
    if (layered() && !hist) {
      history.pushState({ ahi: 1 }, "");
      hist = true;
    }
  });
  return (
    <div id="app" {...data} style={style}>
      <div className="shell" id="shell" {...(S.sheet || overLine() || c?.size === "full" ? { inert: "" } : {})}>
        {!ph && S.side && <Side />}
        <div className="work" id="work">
          {line && <Line />}
          {!ph && line && space && <div className="seam" id="seam" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={tr("Divider. Drag, or use the arrow keys, to size the conversation and the panel")} aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round(S.split * 100)}><i /></div>}
          {space && <Space />}
          {ask && !ph && <Askbar />}
        </div>
        {ask && ph && <Askbar />}
        {ph && <Tabbar />}
      </div>
      <Floating ask={ask} />
      {c && c.size === "full" && <Stage c={c} />}
      <DriveBar covered={c?.size === "full" || !!overLine()} />
      {overLine() && <OverLine />}
      {S.sheet && <SheetLayer key={S.sheet.type} />}
      {S.menu && <MenuLayer />}
      {S.pop && <PopLayer key={S.pop.type} />}
      {S.toast && <div className={`toast${S.toast.out ? " out" : ""}`} key={S.toast.id} role="status">{S.toast.text}{S.toast.undo && <button data-a="toast-undo">{S.toast.label}</button>}</div>}
    </div>
  );
}
