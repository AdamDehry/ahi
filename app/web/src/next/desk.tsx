/** Two more tools for the panel: what a build is doing, line by line, and a second conversation. */
import { useEffect } from "react";
import type { WorkNode } from "../../../src/app-next/shapes";
import { flushOutbox } from "../lib/outbox";
import { actions, getState } from "../store";
import { leftOver } from "../lib/draft";
import type { MessageAbout } from "../lib/types";
import { S, act, focus, onUserLeaves, phone, render, toast, type Tab } from "./core";
import { Icon } from "./icons";
import { aboutIcon } from "./message";
import { post, reload, use } from "./net";
import { Av, Empty, Fail, Skel } from "./parts";
import { agent, agents, can, once, whenReady } from "./setup";
import { TabsBtn, tools } from "./space";
import { List } from "./thread";
import { board, running } from "./work";
import { tr, trx } from "./tr";

/* ── Terminal: a build's own log. What he types goes to its builder as words. ── */
interface Build { id: string; agent: string; title: string }
/** The build this terminal is on. It stays on that one, also after it ended: his words never go to another by themselves. */
const cur = (t: Tab): (Build & { ended?: boolean }) | undefined => {
  const all = running(), b = t.of ? all.find((x) => x.id === t.of) : all[0];
  if (b) return (t.of = b.id), (t.was = { id: b.id, agent: b.agent, title: b.title });
  return t.was && { ...t.was, ended: true };
};
/** What he is typing to each build. */
const typed: Record<string, string> = {};
const logUrl = (id: string) => `/app/work/node?id=${encodeURIComponent(id)}&log=1`;
function Term({ t }: { t: Tab }) {
  const all = running(), b = cur(t), res = use<WorkNode>(b ? logUrl(b.id) : null, 3000), log = res.data?.log ?? [];
  board(8000); // an ended build is known here within seconds, not at the next slow look
  // It is live only while it is looked at.
  useEffect(() => { const i = setInterval(render, 3100); return () => clearInterval(i); }, []);
  const from = t.cleared?.[b?.id ?? ""] ? log.lastIndexOf(t.cleared[b!.id]) + 1 : 0, lines = log.slice(from), last = lines.at(-1);
  useEffect(() => { const box = document.getElementById("space-body"); if (box) box.scrollTop = box.scrollHeight; }, [last, b?.id]);
  if (!b) return <Empty icon="term" title={tr("No build is running")} sub={tr("When one is, what it does shows here as it happens.")} />;
  return <>
    {(all.length > 1 || (b.ended && all.length > 0)) && <div className="chips termpick">{all.map((x) => <button key={x.id} className={`chip${x.id === b.id ? " on" : ""}`} data-a="term-of" data-x={x.id}>{x.title}</button>)}</div>}
    {res.data ? <pre id="term-out" data-words="">{lines.join("\n") || (from ? tr("Cleared. New lines show here as they come.") : tr("Nothing yet."))}{(t.sent?.[b.id] ?? []).map((x: string) => `\n› ${x}`).join("")}</pre> : res.error ? <Fail sub={res.error} /> : <Skel />}
    {b.ended ? <p className="quiet-line" id="term-ended" role="status">{trx("{0} is not running any more.{1}", b.title, all.length ? tr(" Pick another one above.") : "")}</p> : <div className="term-in"><span aria-hidden="true">›</span><input id="term-cmd" key={b.id} data-x={b.id} defaultValue={typed[b.id]} onInput={(e) => void (typed[b.id] = e.currentTarget.value)} placeholder={tr("Tell {0} what to do", agent(b.agent).name)} aria-label={tr("Tell {0}, who is building this", agent(b.agent).name)} autoComplete="off" enterKeyHint="send" data-enter="term-run" /><button className="btn quiet sm" data-a="term-run" data-x={b.id}>{tr("Send")}</button></div>}
  </>;
}
act["term-of"] = (d) => void (S.tabs.find((t) => t.kind === "term")!.of = d.x);
act["term-clear"] = () => {
  const t = S.tabs.find((x) => x.kind === "term")!, b = cur(t), last = b && use<WorkNode>(logUrl(b.id)).data?.log?.at(-1);
  if (!b || !last) return toast(tr("Nothing to clear."));
  const was = { cleared: t.cleared, sent: t.sent };
  t.cleared = { ...t.cleared, [b.id]: last };
  t.sent = { ...t.sent, [b.id]: [] };
  toast(tr("Cleared here. The build keeps its whole log."), () => void Object.assign(t, was));
};
/** What was sent leaves its box; other words that stand there by now stay. */
function leave(boxes: Record<string, string>, id: string, sent: string, input: string): void {
  const now = leftOver(boxes[id] ?? "", sent), el = document.getElementById(input) as HTMLInputElement | null;
  if (now) boxes[id] = now;
  else delete boxes[id];
  if (el?.dataset.x === id && el.value !== now) el.value = now;
}
act["term-run"] = async (d) => {
  const box = typed[d.x] ?? "", v = box.trim(), t = S.tabs.find((x) => x.kind === "term")!, b = running().find((x) => x.id === d.x);
  if (!v) return toast(tr("Write something first."));
  if (!b) return toast(tr("That build is not running any more. Nothing was sent."));
  if (!(await once(`term ${b.id}`, () => post("/app/work/say", { id: b.id, text: v })))) return;
  leave(typed, b.id, box, "term-cmd");
  t.sent = { ...t.sent, [b.id]: [...(t.sent?.[b.id] ?? []), v] };
  reload(logUrl(b.id));
  toast(tr("Handed to {0}.", agent(b.agent).name));
};
tools.term = {
  icon: "term", one: true, open: [tr("Terminal"), tr("What a build is doing")], fresh: () => ({ of: "", cleared: {}, sent: {} }), title: () => tr("Terminal"), on: () => can("terminal"),
  view: (t) => { const b = cur(t); return <><div className="tbar" id="tbar"><b className="tb-title">{tr("Terminal")}</b><span className="t-meta grow">{b ? `${agent(b.agent).name}\u00a0· ${b.title}` : ""}</span>{b && <button className="btn ghost sm" data-a="term-clear">{tr("Clear")}</button>}<TabsBtn /></div><div className="space-body term" id="space-body"><Term t={t} /></div></>; },
};

/* ── Side chat: talk to someone else without leaving this conversation ── */
const others = () => agents().filter((a) => a.id !== S.chat);
const who = (t: Tab) => others().find((a) => a.id === t.agent) ?? others()[0];
function Side({ t }: { t: Tab }) {
  const a = who(t), n = (getState().threads[a.id] ?? []).length, live = Object.values(getState().streams).filter((s) => s.bot === a.id).map((s) => s.text?.length ?? 0).join();
  useEffect(() => { const box = document.getElementById("space-body"); if (box) box.scrollTop = box.scrollHeight; }, [a.id, n, live]);
  return <div className="thread-in" id="sc-thread"><List bot={a.id} /></div>;
}
act["sc-who"] = (d) => void (S.tabs.find((t) => t.kind === "chat")!.agent = d.x);
const drafts: Record<string, string> = {}, abouts: Record<string, MessageAbout | undefined> = {};
onUserLeaves(() => {
  for (const o of [typed, drafts, abouts]) for (const k of Object.keys(o)) delete o[k];
});
/** A reply to a message that is shown in the side chat is written in the side chat. */
export function replyAside(bot: string, about: MessageAbout): void {
  abouts[bot] = about;
  focus("sc-in");
}
act["sc-about-clear"] = (d) => (delete abouts[d.x], focus("sc-in"));
act["sc-send"] = async (d) => {
  const bot = d.x, box = drafts[bot] ?? "", v = box.trim(), about = abouts[bot], user = getState().user;
  if (!v) return toast(tr("Write something first."));
  if (user) await whenReady(`side ${bot}`, bot, () => {
    actions.enqueueSend(bot, v, user, [], [], { about });
    flushOutbox();
    leave(drafts, bot, box, "sc-in");
    if (abouts[bot] === about) delete abouts[bot];
    if (!phone()) focus("sc-in");
  });
};
tools.chat = {
  icon: "chat", one: true, open: [tr("Side chat"), tr("Talk to someone else without leaving this one")], fresh: () => ({ agent: "" }), title: (t) => tr("Side chat\u00a0· {0}", who(t)?.name ?? ""), on: () => others().length > 0,
  view: (t) => {
    const a = who(t), about = a && abouts[a.id];
    if (!a) return <Empty icon="chat" title={tr("Nobody else is here")} />;
    return <>
      <div className="tbar" id="tbar"><div className="chips">{others().map((x) => <button key={x.id} className={`chip${x.id === a.id ? " on" : ""}`} data-a="sc-who" data-x={x.id}><Av id={x.id} size="s" /> {x.name}</button>)}</div><TabsBtn /></div>
      <div className="space-body sc" id="space-body"><Side t={t} /></div>
      {about && <div className="replying" id="sc-about"><Icon name={aboutIcon(about.kind)} size={15} /><span className="grow">{about.label}</span><button className="ib sm" data-a="sc-about-clear" data-x={a.id} aria-label={tr("Cancel reply")}><Icon name="x" size={15} /></button></div>}
      <div className="sc-box"><input className="field" id="sc-in" key={a.id} data-x={a.id} defaultValue={drafts[a.id]} onInput={(e) => void (drafts[a.id] = e.currentTarget.value)} placeholder={tr("Message {0}", a.name)} aria-label={tr("Message {0}", a.name)} dir="auto" autoComplete="off" enterKeyHint="send" data-enter="sc-send" /><button className="sendbtn" data-a="sc-send" data-x={a.id} aria-label={tr("Send to {0}", a.name)}><i className="plane" /></button></div>
    </>;
  },
};
