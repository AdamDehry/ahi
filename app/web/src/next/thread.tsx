/** The conversation: its header, what was said, and where it rests. */
import { useLayoutEffect, useMemo, useRef } from "react";
import type { LocalMessage } from "../lib/types";
import { actions, getState, localMessageId, useAppState, type VoiceOutboxItem } from "../store";
import { CallBar, hue } from "./calls";
import { callView } from "./callState";
import { Composer } from "./composer";
import { S, act, bottom, day, mmss, mod, onBottom, onUserLeaves, panelOpen, phone, render, sameDay, showLine } from "./core";
import { Icon } from "./icons";
import { Live, Msg, msgId, type Standing } from "./message";
import { NeedCard, needsOf, openNeeds, type Need } from "./needs";
import { era, get } from "./net";
import { Av, StateTag, link, stateOf, stateWord } from "./parts";
import { makingVoice, playing, speed } from "./playing";
import { recording } from "./recorder";
import { agent, lead, unset } from "./setup";
import { stepsShown } from "./steps";
import { tr, trx } from "./tr";

/* ── Headers ── */
export const horizon = (id: string) => {
  const c = callView();
  if (c?.bot === id) return hue(c);
  if (recording()?.state === "on") return "recording";
  const p = playing();
  if (p && !p.paused && p.from !== "me") return "reading";
  if (link() === "reconnecting") return "reconnecting";
  const st = stateOf(id);
  return st === "has" || st === "answering" || (st === "working" && getState().awaiting[id]) ? "working" : "";
};
const Who = ({ size }: { size: string }) => {
  const a = agent(S.chat), st = stateOf(a.id), c = callView();
  return (
    <button className="who" data-a="pop" data-x="team" aria-haspopup="menu" aria-label={tr("{0}, {1}. Switch to someone else on the team", a.name, stateWord(st))}>
      <Av id={a.id} size={size} st={st} />
      {size ? <span><span className="nm">{a.name}<Icon name="down" size={14} /></span><span className="st"><StateTag st={st} /></span></span> : <><span className="nm">{a.name}<Icon name="down" size={14} /></span><StateTag st={st} />{c?.bot === a.id && <time className="num">{mmss(c.api.elapsedSec)}</time>}</>}
    </button>
  );
};
function Head({ inSheet }: { inSheet?: boolean }) {
  const a = agent(S.chat), open = openNeeds().length, c = callView();
  if (phone()) {
    return (
      <header className="head" id="line-head">
        {inSheet && <button className="ib" data-a="sheet-close" aria-label={tr("Close")}><Icon name="down" /></button>}
        <Who size="l" /><span className="grow" />
        {a.id === lead() && open > 0 && S.shelfHidden && <button className="needchip" data-a="shelf-show" aria-label={tr("{0} need you. Show them", open)}><i className="dot" /><b className="num">{open}</b></button>}
        <button className="ib" data-a="ws-open" data-x="gallery" aria-label={tr("Everything shared with {0}", a.name)}><Icon name="image" /></button>
        <button className="ib" data-a="search" aria-label={tr("Search")}><Icon name="search" /></button>
      </header>
    );
  }
  return (
    <header className="lhead" id="lhead">
      {!S.side && <button className="ib sm" id="side-open" data-a="side" aria-label={tr("Show the sidebar{0}", open ? `. ${open === 1 ? tr("One thing needs you") : tr("{0} need you", open)}` : "")} title={tr("Show the sidebar")}><Icon name="side" size={18} />{open > 0 && <i className="dot" />}</button>}
      <Who size="" /><span className="grow" />
      {!S.side && <button className="ib sm" data-a="search" aria-label={tr("Search")} title={tr("Search ({0} K)", mod())}><Icon name="search" size={18} /></button>}
      <button className="ib sm" data-a="ws-open" data-x="gallery" aria-label={tr("Everything shared with {0}", a.name)} title={tr("Shared in this conversation")}><Icon name="image" size={18} /></button>
      {!c && getState().voiceBots.includes(a.id) && <button className="btn quiet sm" id="callbtn" data-a="call-start" aria-label={tr("Call {0}", a.name)}><Icon name="handset" size={16} /><span>{tr("Call")}</span></button>}
      {!panelOpen() && <button className="ib sm" data-a="panel" aria-label={tr("Show the panel")} title={tr("Show the panel")}><Icon name="panel" size={18} /></button>}
    </header>
  );
}
/** What needs him, at the top of the phone conversation. Swipe it up or tap the cross to put it away. */
const Shelf = ({ open }: { open: Need[] }) => (
  <section className="shelf" id="shelf">
    <div className="shelf-row"><button className="shelf-top" data-a="shelf" aria-expanded={S.shelfOpen}><i className="dot" style={{ color: "var(--gold)" }} /><b>{open.length === 1 ? tr("One thing needs you") : tr("{0} need you", open.length)}</b><span className="grow" /><Icon name={S.shelfOpen ? "up" : "down"} size={18} /></button><button className="ib" data-a="shelf-hide" aria-label={tr("Put this away. The gold count at the top brings it back")}><Icon name="x" size={18} /></button></div>
    {S.shelfOpen && <div className="shelf-list">{open.map((n) => <NeedCard key={n.id} n={n} ctx="sh" />)}</div>}
  </section>
);

/* ── The list ── */
/** A recorded note the gateway has not confirmed yet, as the message it will become. */
const localNote = (v: VoiceOutboxItem): LocalMessage => ({
  type: "message", bot: v.bot, direction: "in", contentType: "voice", text: "", timestamp: new Date(v.createdAt).toISOString(), chatId: 0, userId: getState().user?.userId ?? "", senderName: "", source: "app",
  localId: v.id, pending: v.state !== "failed", failed: v.state === "failed", meta: { voiceDuration: v.durationSec, ...(v.about ? { about: v.about } : {}) },
  media: { id: v.id, type: "voice", path: "", originalName: "voice-note", mime: "audio/webm", size: v.sizeBytes, durationSec: v.durationSec },
});
const noteCache = new WeakMap<VoiceOutboxItem, LocalMessage>();
const PAGE = 60;
/** How far back each conversation is drawn, and whether the gateway has more than that. */
const drawn: Record<string, number> = {};
const more: Record<string, boolean | undefined> = {};
let fetching = false;
onUserLeaves(() => {
  for (const o of [drawn, more]) for (const bot of Object.keys(o)) delete o[bot];
  jumpTo = null;
});
let jumpTo: string | null = null;
/** Until when a tap on "go to the newest" is still carrying him down. */
let going = 0;

export async function earlier(bot = S.chat): Promise<void> {
  const have = getState().threads[bot] ?? [], n = (drawn[bot] ?? PAGE) + PAGE;
  if (n > have.length && more[bot] !== false && !fetching) {
    fetching = true;
    try {
      const mine = era(), oldest = have.find((m) => !m.pending);
      const page = await get<{ messages: LocalMessage[]; more: boolean }>(`/app/messages?bot=${bot}${oldest ? `&before=${encodeURIComponent(oldest.timestamp)}&id=${encodeURIComponent(msgId(oldest))}` : ""}`);
      if (mine !== era()) return;
      more[bot] = page.more;
      actions.mergeMessages(page.messages);
    } finally {
      fetching = false;
    }
  }
  drawn[bot] = n;
}
act.earlier = (d) => earlier(d.x || S.chat);
/** Go to one message, however old it is. */
export async function jump(id: string, bot = S.chat): Promise<void> {
  const has = () => (getState().threads[bot] ?? []).findIndex((m) => msgId(m) === id);
  if (has() < 0) {
    const mine = era(), { messages } = await get<{ messages: LocalMessage[] }>(`/app/messages/around?bot=${bot}&id=${encodeURIComponent(id)}`);
    if (mine !== era()) return;
    actions.mergeMessages(messages);
  }
  const at = has();
  if (at < 0) throw new Error(tr("That message is no longer there."));
  drawn[bot] = Math.max(drawn[bot] ?? PAGE, getState().threads[bot].length - at + 10);
  S.sheet = null;
  showLine(bot);
  if (getState().threads[bot][at].media?.type === "voice") S.sub[`tr-${id}`] = true; // what he was looking for is in its words
  jumpTo = id;
  going = 0;
}
act.jump = (d) => jump(d.x, d.k || S.chat);

/** `bot`: someone else's conversation, in the panel beside this one. */
export function List({ bot = S.chat }: { bot?: string }) {
  const { threads, streams, delivery, voiceOutbox, connection } = useAppState();
  const stored = threads[bot] ?? [];
  const all = useMemo(() => {
    const waiting = voiceOutbox.filter((v) => v.bot === bot && !stored.some((m) => m.meta?.clientMessageId === v.id));
    return waiting.length ? [...stored, ...waiting.map((v) => noteCache.get(v) ?? (noteCache.set(v, localNote(v)), noteCache.get(v)!))] : stored;
  }, [stored, voiceOutbox, bot]);
  const notes = new Map(voiceOutbox.map((v) => [v.id, v.state]));
  const stopped = unset(bot);
  const standing = (m: LocalMessage): Standing | undefined => {
    if (m.direction !== "in") return undefined;
    const id = localMessageId(m), note = notes.get(id);
    if (m.failed || note === "failed") return "failed";
    if (m.pending && stopped) return "choice";
    if (m.pending) return (note ? note === "sending" : connection === "open" && navigator.onLine !== false) ? "sending" : "waiting";
    return delivery[id]?.status;
  };
  const shown = all.slice(-(drawn[bot] ?? PAGE)), p = playing(), a = agent(bot), older = all.length > shown.length || (more[bot] ?? all.length >= PAGE);
  // What needs him sits where it was asked, between the messages of that moment.
  const cards = phone() && bot === lead() && !S.shelfHidden ? [] : needsOf(bot);
  const out: React.ReactNode[] = [];
  let lastDay: Date | null = null, prev: LocalMessage | null = null, c = 0;
  const card = (until: string) => {
    for (; c < cards.length && cards[c].at < until; c++) {
      out.push(<div className="msg them" key={`need-${cards[c].id}`}><Av id={cards[c].from} /><div className="col"><NeedCard n={cards[c]} ctx="th" /></div></div>);
      prev = null;
    }
  };
  while (c < cards.length && shown.length && cards[c].at < shown[0].timestamp && older) c++; // asked before what is on screen: Today has it
  for (const m of shown) {
    const d = new Date(m.timestamp);
    card(m.timestamp);
    if (!lastDay || !sameDay(lastDay, d)) {
      out.push(<div className="label day" key={`d-${d.toDateString()}`}>{day(d)}</div>);
      lastDay = d;
      prev = null;
    }
    const plain = (x: LocalMessage) => !x.meta?.voiceSession && !x.meta?.search && !x.meta?.studio;
    const joined: boolean = !!prev && plain(m) && plain(prev) && prev.direction === m.direction && d.getTime() - Date.parse(prev.timestamp) < 5 * 60_000;
    const id = msgId(m), on = p?.msg === id || p?.msg.startsWith(`${id}-`);
    out.push(<Msg key={localMessageId(m)} m={m} joined={joined} st={standing(m)} live={`${on ? `${p!.paused}${p!.read}` : ""}|${makingVoice() === id}|${S.sub[`tr-${id}`] ?? ""}|${speed()}|${a.name}|${stopped ?? ""}|${m.meta?.voiceSession ? S.sub.v ?? "" : ""}|${stepsShown(id, m.meta?.steps?.id)}`} />);
    prev = m;
  }
  card("~");
  const live = Object.values(streams).filter((s) => s.bot === bot);
  return (
    <>
      {older && all.length > 0 && <button className="chip earlier" data-a="earlier" data-x={bot}><Icon name="up" size={14} />{" "}{tr("Earlier messages")}</button>}
      {out}
      {live.map((s) => <Live key={s.streamId} s={s} />)}
      {!all.length && !live.length && !cards.length && <div className="empty"><p>{trx("No messages with {0} yet.", a.name)}</p>{bot !== lead() && <p className="t-meta">{trx("Most things reach {0} through {1}. You can also talk here.", a.name, agent(lead()).name)}</p>}</div>}
    </>
  );
}

const NEAR = 48;
/**
 * Where the conversation rests. It stays on its newest message while he is there, whatever changes size
 * (words arriving, a picture loading, the keyboard); once he scrolls up it is left alone, and what is added
 * above does not move what he is reading.
 */
export function Thread() {
  const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null);
  const held = useRef({ stuck: true, chat: S.chat, height: 0, first: "", seen: "" });
  const all = useAppState().threads[S.chat] ?? [], newest = all.at(-1)?.meta?.messageId ?? "";
  const h = held.current;
  if (h.chat !== S.chat) Object.assign(h, { stuck: true, chat: S.chat, first: "", seen: newest });
  if (h.stuck || !h.seen) h.seen = newest;

  useLayoutEffect(() => {
    const el = box.current!, app = document.getElementById("app")!;
    let rest = -1, last = 0;
    const uncut = () => {
      if (rest >= 0) app.style.setProperty("--cut", "0px");
      rest = -1;
    };
    /* At its end the conversation rests on the message box; a message the top edge would slice waits out of sight until he scrolls. */
    const settle = () => {
      if (!h.stuck || !inner.current) return;
      uncut();
      el.scrollTop = el.scrollHeight;
      rest = el.scrollTop;
      const b = el.getBoundingClientRect();
      let line = b.top, parts = [...inner.current.children];
      for (let i = 0; i < 6; i++) {
        const cut = parts.find((x) => { const r = x.getBoundingClientRect(); return r.height && r.top < line - 1 && r.bottom > line + 1; });
        if (!cut) break;
        const end = cut.getBoundingClientRect().bottom, col = cut.querySelector(":scope > .col");
        if (end - b.top > 96 && col) parts = [...cut.children, ...col.children].filter((x) => x !== col);
        else line = end;
      }
      if (line > b.top && line - b.top <= b.height * 0.4) app.style.setProperty("--cut", `${Math.ceil(line - b.top)}px`);
      h.height = el.scrollHeight;
    };
    // On the way down the page still grows as it is drawn: it is not "scrolled away" until he moves it himself.
    const his = () => void (going = 0);
    onBottom(() => {
      h.stuck = true;
      going = Date.now() + 900;
      requestAnimationFrame(settle);
    });
    const onScroll = () => {
      if (rest >= 0 && Math.abs(el.scrollTop - rest) > 1) uncut();
      // Only a move up is his leaving the end: words arriving below make it look further away by themselves.
      const up = el.scrollTop < last - 1, stuck = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR || Date.now() < going || (h.stuck && !up);
      last = el.scrollTop;
      if (stuck !== h.stuck) {
        h.stuck = stuck;
        render();
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    for (const e of ["wheel", "touchmove", "keydown"]) el.addEventListener(e, his, { passive: true });
    const ro = new ResizeObserver(settle);
    ro.observe(el);
    ro.observe(inner.current!);
    void document.fonts?.ready.then(settle);
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
      for (const e of ["wheel", "touchmove", "keydown"]) el.removeEventListener(e, his);
      app.style.setProperty("--cut", "0px");
    };
  }, []);

  // Older messages arriving above: what he reads stays under his eyes.
  const first = inner.current?.querySelector<HTMLElement>(".msg,.record");
  const before = { id: first?.id ?? "", top: first?.getBoundingClientRect().top ?? 0 };
  useLayoutEffect(() => {
    const el = box.current!;
    if (!h.stuck && before.id && h.first === before.id) {
      const now = document.getElementById(before.id);
      if (now) el.scrollTop += now.getBoundingClientRect().top - before.top;
    }
    h.first = inner.current?.querySelector(".msg,.record")?.id ?? "";
    if (jumpTo) {
      const hit = document.getElementById(`msg-${jumpTo}`);
      if (hit) {
        jumpTo = null;
        h.stuck = false;
        hit.scrollIntoView({ block: "center" });
        hit.animate([{ background: "var(--gold-wash)" }, { background: "transparent" }], { duration: 1800 });
      }
    }
  });
  const at = h.stuck ? -1 : all.findIndex((m) => m.meta?.messageId === h.seen), unseen = at < 0 ? 0 : all.length - 1 - at;
  return (
    <div className="threadwrap">
      <div className="thread" id="thread" ref={box} tabIndex={-1}><div className="thread-in" ref={inner}><List /></div></div>
      {!h.stuck && <button className="tolast" data-a="to-last" aria-label={unseen ? tr("{0} new. Go to the newest message", unseen) : tr("Go to the newest message")}><Icon name="down" size={20} />{unseen > 0 && <span className="badge">{unseen > 99 ? "99+" : unseen}</span>}</button>}
    </div>
  );
}
act["to-last"] = () => bottom();

export function Line({ inSheet }: { inSheet?: boolean }) {
  const open = openNeeds(), c = callView();
  return (
    <main className="line" id="line">
      <Head inSheet={inSheet} />
      <div className={`horizon${S.boot ? " boot" : ""}`} id="horizon" data-st={horizon(S.chat)} />
      {phone() && S.chat === lead() && open.length > 0 && !S.shelfHidden && <Shelf open={open} />}
      <Thread />
      <Composer dock={c && c.bot === S.chat && c.size === "bar" ? <CallBar c={c} /> : null} />
    </main>
  );
}
