/** Today: what needs him, what was done since he looked, what is coming up. */
import type { MediaRef } from "../lib/types";
import type { Done, TodayView } from "../../../src/app-next/shapes";
import { act, go, mmss, onUserLeaves, places, render, time, toast, when } from "./core";
import { addresses } from "../lib/addresses";
import { Outs } from "./addresses";
import { Icon } from "./icons";
import { NeedCard, needList, openNeeds, withAnswered } from "./needs";
import { era, post, put, reload, use } from "./net";
import { Av, HeadRow, Hero, Loaded, Row, RowWith, Tag } from "./parts";
import { play, playing } from "./playing";
import { agent, can, lead, setup } from "./setup";
import { LOC, tr, trx } from "./tr";

const today = () => use<TodayView>("/app/today", 60_000);
/** The brief is made from what is true now; a new one is made when that changes. */
let brief: { media: MediaRef; bot: string } | null = null;
let making = false;
onUserLeaves(() => void (brief = null));
const mine = () => playing()?.msg === "brief";

function mixOf(list: Array<{ kind: string; review: boolean; bio: string | null }>): string {
  const q = list.filter((n) => n.kind === "question").length, r = list.filter((n) => n.review).length, o = list.length - q - r;
  return [r ? tr("{0} to look at", r) : "", o ? tr("{0} to approve", o) : "", q ? tr("{0} to answer", q) : ""].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase());
}
function view() {
  const res = needList(), open = openNeeds(), list = withAnswered((res.data?.open ?? []).filter((n) => !n.quiet)), t = today(), unseen = t.data?.done.filter((x) => !x.seen) ?? [];
  const date = new Date().toLocaleDateString(LOC, { weekday: "long", month: "long", day: "numeric" }), p = playing(), who = agent(lead()).name;
  return (
    <div className="pad">
      <Hero over={date} lead={open.length > 0} fig={!res.data ? "–" : open.length || tr("Clear")} unit={open.length ? (open.length === 1 ? tr("needs you") : tr("need you")) : undefined}
        under={<>{open.length ? `${mixOf(open)}. ` : ""}{t.data ? <span className="nb">{trx("{0} done in the last day.", t.data.done.length)}</span> : null}</>}
        side={can("speak") && <button className="btn quiet" data-a="brief-play" disabled={making} aria-label={mine() && !p!.paused ? tr("Pause the brief") : tr("Hear the brief from {0}", who)}><Icon name={mine() && !p!.paused ? "pause" : "play"} size={14} /> {making ? tr("One moment") : `${tr("Brief")}${brief?.media.durationSec ? `\u00a0· ${mmss(brief.media.durationSec)}` : ""}`}</button>} />
      <Loaded res={res} n={3}>{() => <div className="stack" id="td-needs">{!open.length && <p className="quiet-line"><Icon name="check" size={16} />{" "}{tr("Nothing needs you right now.")}</p>}{list.map((n) => <NeedCard key={n.id} n={n} ctx="td" />)}</div>}</Loaded>
      <HeadRow title={tr("Done since you last looked")}>{unseen.length > 0 && <button className="btn ghost sm" data-a="seen-all">{tr("Mark all seen")}</button>}</HeadRow>
      <Loaded res={t} n={4}>{(v) => (v.done.length ? <div className="list" id="td-done">{v.done.map((x) => <RowWith key={x.id} id={`dn-${x.id.replace(/\W/g, "-")}`} seen={x.seen} lead={<Av id={x.who} size="s" />} title={x.text} sub={<>{x.sub}{x.sub ? "\u00a0· " : ""}{when(x.at)}{x.bad && <>{"\u00a0· "}<Tag tone="bad">{tr("Failed")}</Tag></>}</>} a="done-open" x={x.id} trail={<Icon name="chev" size={16} />} foot={addresses(x.text).length ? <Outs text={x.text} /> : undefined} />)}</div> : <p className="quiet-line">{tr("Nothing was finished in the last day.")}</p>)}</Loaded>
      {t.data && <>
        <HeadRow title={tr("Coming up")} />
        {t.data.up.length ? <div className="list" id="td-up">{t.data.up.map((u) => <Row key={u.id} id={`up-${u.id.replace(/\W/g, "-")}`} lead={<span className="when num">{u.day ? new Date(u.at).toLocaleDateString(LOC, { weekday: "short", timeZone: "UTC" }) : time(u.at)}</span>} title={u.title} sub={u.sub} a="up-open" x={u.id} />)}</div> : <p className="quiet-line">{tr("Nothing is booked for the next day.")}</p>}
        {setup()?.can.restDays && <p className="quiet-line"><Icon name="moon" size={16} /><span>{tr("Over Shabbat and Yom Tov the team keeps working and this list waits for you.")}</span><button className="btn ghost sm" data-a="set-open" data-x="notifications">{tr("Change")}</button></p>}
      </>}
    </div>
  );
}
act["brief-play"] = async () => {
  if (mine()) return void play(playing()!);
  if (making) return;
  const whose = era();
  making = true;
  render();
  try {
    const r = await post<{ media: MediaRef; bot: string }>("/app/today/brief");
    if (whose !== era()) return;
    brief = r;
    play({ media: r.media.id, msg: "brief", bot: r.bot, from: r.bot, dur: r.media.durationSec ?? 1, read: true });
  } finally {
    making = false;
  }
};
const seen = async (ids: string[]) => {
  put<TodayView>("/app/today", (v) => ({ ...v, done: v.done.map((x) => (ids.includes(x.id) ? { ...x, seen: true } : x)) }));
  await post("/app/today/seen", { ids });
};
act["seen-all"] = () => seen((today().data?.done ?? []).filter((x) => !x.seen).map((x) => x.id));
const follow = (to: Done["to"]) => go(to.place, to.sub ?? {});
act["done-open"] = (d) => {
  const x = today().data?.done.find((i) => i.id === d.x);
  if (!x) return reload("/app/today");
  void seen([x.id]).catch((e) => toast((e as Error).message));
  follow(x.to);
};
act["up-open"] = (d) => {
  const x = today().data?.up.find((i) => i.id === d.x);
  if (x) follow(x.to);
};
act["set-open"] = (d) => go("settings", { set: d.x });

places.today = {
  title: tr("Today"),
  reading: () => { const n = openNeeds().length; return n ? [n === 1 ? tr("One thing needs you") : tr("{0} need you", n), "gold", n] : [tr("Clear"), ""]; },
  view,
};
