/** Calendar: his week and the single things on it, a day at a time. */
import type { CalDay, CalItem, CalView } from "../../../src/app-next/shapes";
import { DOT, S, act, closeSheet, count, openSheet, places, render, sheets, startMessage, time, toast } from "./core";
import { Linked } from "./addresses";
import { Icon } from "./icons";
import { ask, post, reload, use } from "./net";
import { Av, Empty, Fail, Hero, Loaded, Seg, form } from "./parts";
import { agent, can, lead } from "./setup";
import { LOC, tr, trx } from "./tr";

const week = () => Number(S.sub.calWeek ?? 0);
const url = (w: number) => `/app/calendar?week=${w}`;
const fresh = () => reload("/app/calendar", "/app/today", "/app/schedule");
const noon = (date: string) => new Date(`${date}T12:00:00`);
const dayName = (date: string, long = true) => long ? noon(date).toLocaleDateString(LOC, { weekday: "long", month: "long", day: "numeric" }) : `${noon(date).toLocaleDateString(LOC, { weekday: "short" })} ${noon(date).getDate()}`;
const items = () => [week(), 0, 1].flatMap((w) => use<CalView>(url(w)).data?.days ?? []).flatMap((d) => d.items);
const find = (id: string) => items().find((i) => i.id === id);
const moved = (i: CalItem) => i.moved && tr("{0} moved this from {1}", agent(i.moved.by).name, time(i.moved.from));

function Day({ v }: { v: CalView }) {
  const d = v.days.find((x) => x.date === (S.sub.calDay ?? v.today)) ?? v.days[0], now = Date.now();
  const nx = d.today ? d.items.find((i) => i.status === "later" && Date.parse(i.start) > now) : null, on = d.today ? d.items.find((i) => i.status === "now") : null;
  return <>
    {nx ? <Hero over={tr("Next")} fig={time(nx.start).replace(/ [AP]M/, "")} unit={/[AP]M$/.exec(time(nx.start))?.[0]} under={`${tr(nx.title)}.${nx.sub ? ` ${nx.sub}` : ""}`} /> : <Hero over={d.today ? tr("Today") : dayName(d.date)} fig={d.today ? (on ? tr("On now") : tr("Clear")) : d.items.length ? count(d.items.length, "thing") : tr("Clear")} under={on ? on.title : d.items.length && !d.today ? tr("From {0}", time(d.items[0].start)) : tr("Nothing else is booked.")} />}
    <div className="rowx daynav"><button className="ib sm" data-a="cal-step" data-x="-1" aria-label={tr("The day before")}><Icon name="back" size={16} /></button><b className="grow">{d.today ? `${tr("Today")}${DOT}${dayName(d.date)}` : dayName(d.date)}</b>{d.today ? null : <button className="btn ghost sm" data-a="cal-today">{tr("Today")}</button>}<button className="ib sm" data-a="cal-step" data-x="1" aria-label={tr("The day after")}><Icon name="chev" size={16} /></button></div>
    {d.items.length ? <div className="list" id="dayline">{d.items.map((i) => (
      <button key={i.id} className={`row${i.status === "past" || i.seen ? " seen" : ""}`} id={`blk-${i.id}`} data-a="cal-open" data-x={i.id} aria-current={i.status === "now"}><span className="when num">{i.approx ? "~" : ""}{time(i.start)}</span><span className="grow"><b>{tr(i.title)}</b>{i.sub ? <span className="t-meta">{i.sub}</span> : null}{i.moved ? <span className="t-meta gold">{moved(i)}</span> : null}</span>{i.unread ? <span className="badge">{i.unread}</span> : null}<Av id={i.kind === "event" && i.by && i.by !== "owner" ? i.by : lead()} size="s" /></button>
    ))}</div> : <Empty icon="calendar" title={tr("Nothing on this day")} sub={tr("Add something with New, or ask for it.")} />}
  </>;
}
const Week = ({ v }: { v: CalView }) => <>
  <div className="rowx daynav"><button className="ib sm" data-a="cal-week" data-x={String(week() - 1)} disabled={week() <= -8} aria-label={tr("The week before")}><Icon name="back" size={16} /></button><b className="grow">{week() ? tr("Week of {0}", dayName(v.weekStart).replace(/^\w+, /, "")) : tr("This week")}</b><button className="ib sm" data-a="cal-week" data-x={String(week() + 1)} disabled={week() >= 8} aria-label={tr("The week after")}><Icon name="chev" size={16} /></button></div>
  <div className="week">{v.days.map((d: CalDay) => { const n = d.items.filter((i) => !i.sacred).length, rest = d.items.find((i) => i.sacred); return <button key={d.date} className={`wk${d.today ? " now" : ""}`} id={`wk-${d.date}`} data-a="cal-day" data-x={d.date}><b>{dayName(d.date, false)}</b><span className="bar ink"><i style={{ ["--v" as string]: `${Math.min(100, n * 12)}%` }} /></span><span className="t-meta">{n ? count(n, "thing") : rest ? tr(rest.title) : tr("Free")}</span></button>; })}</div>
</>;
act["cal-day"] = (d) => void Object.assign(S.sub, { calDay: d.x, calTab: "day" });
act["cal-week"] = (d) => void (S.sub.calWeek = Number(d.x));
act["cal-today"] = () => void (delete S.sub.calDay, delete S.sub.calWeek);
act["cal-step"] = (d) => {
  const v = use<CalView>(url(week())).data;
  if (!v) return;
  const t = noon(S.sub.calDay ?? v.today);
  t.setDate(t.getDate() + Number(d.x));
  const to = t.toLocaleDateString("en-CA");
  // Past either end of the week, the week turns with him.
  if (!v.days.some((x) => x.date === to)) {
    if (Math.abs(week() + Number(d.x)) > 8) return;
    S.sub.calWeek = week() + Number(d.x);
  }
  S.sub.calDay = to;
};

act["cal-open"] = (d) => openSheet("event", { id: d.x });
interface Brief { lines: Array<{ id: string; text: string }>; attention: Array<{ id: string; text: string; unread: boolean }>; quiet: string | null }
sheets.event = (s) => {
  const i = find(s.id), b = use<Brief>(i?.kind === "block" ? `/app/schedule/blocks/${encodeURIComponent(i.id)}` : null).data;
  if (!i) return { title: tr("Calendar"), body: items().length ? <p className="quiet-line">{tr("That is not on the calendar any more.")}</p> : <Loaded res={use<CalView>(url(week()))}>{() => null}</Loaded> };
  const fresh = i.kind === "block" ? i.unread > 0 : !!i.moved && !i.seen;
  return {
    title: tr(i.title),
    body: <>
      <div className="rowx"><Av id={i.by && i.by !== "owner" ? i.by : lead()} size="s" /><span className="grow">{trx("{0}{1}{2}{3} to {4}", dayName(i.start.slice(0, 10) === new Date(i.start).toLocaleDateString("en-CA") ? i.start.slice(0, 10) : new Date(i.start).toLocaleDateString("en-CA")), DOT, i.approx ? tr("about ") : "", time(i.start), time(i.end))}</span></div>
      {i.sub ? <p className="t-2">{i.sub}</p> : null}
      {i.moved ? <div className="card"><span className="state gold">{trx("{0} decided", agent(i.moved.by).name)}</span><p>{moved(i)}{i.moved.why ? `. ${i.moved.why}` : ""}</p><div className="card-acts"><button className="btn quiet" data-a="overrule" data-x={i.id}>{tr("Overrule: put it back")}</button></div></div> : null}
      {b?.attention.length ? <><h3 className="label sec">{tr("Waiting on you")}</h3><div className="list">{b.attention.map((a) => <div className="row" key={a.id}><span className="grow"><Linked text={a.text} /></span></div>)}</div></> : null}
      {b?.lines.length ? <><h3 className="label sec">{tr("From the team")}</h3><div className="list">{b.lines.slice(0, 8).map((l) => <div className="row" key={l.id}><span className="grow"><Linked text={l.text} /></span></div>)}</div></> : null}
      {i.kind === "block" && !i.sacred ? <p className="t-meta">{tr("Part of your repeating week. Deleting it here takes it off this day only.")}</p> : null}
    </>,
    foot: <><button className="btn quiet" data-a="event-ask" data-x={i.id}>{trx("Ask {0} to move it", agent(lead()).name)}</button>{i.kind === "event" ? <button className="btn quiet" data-a="event-edit" data-x={i.id}><Icon name="edit" size={16} />{" "}{tr("Change")}</button> : null}<button className="btn quiet" data-a="event-seen" data-x={i.id} disabled={!fresh}>{fresh ? tr("Mark seen") : tr("Seen")}</button>{i.sacred ? null : <button className="btn danger" data-a="event-del" data-x={i.id} aria-label={tr("Delete")} title={tr("Delete")}><Icon name="trash" size={16} /></button>}</>,
  };
};
act["event-ask"] = (d) => {
  const i = find(d.x);
  if (i) startMessage(tr("Move “{0}” to ", i.title), { kind: "event", id: i.id, label: i.title, action: "move" }, lead());
};
act.overrule = async (d) => {
  const i = find(d.x);
  await post("/app/calendar/overrule", { id: d.x });
  closeSheet();
  fresh();
  toast(tr("Put back to {0}. {1} knows.", i?.moved ? time(i.moved.from) : tr("where it was"), agent(i?.moved?.by ?? lead()).name));
};
act["event-seen"] = async (d) => {
  await post("/app/calendar/seen", { id: d.x });
  closeSheet();
  fresh();
};
act["event-del"] = async (d) => {
  await post("/app/calendar/remove", { id: d.x });
  closeSheet();
  fresh();
  toast(tr("Removed from your calendar"), () => void post("/app/calendar/restore", { id: d.x }).then(fresh, (e) => toast(e.message)));
};
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const edit = (i?: CalItem) => form({
  title: i ? tr("Change it") : tr("New on the calendar"), save: i ? tr("Save") : tr("Add it"),
  fields: [
    { key: "title", label: tr("What"), value: i?.title }, { key: "date", label: tr("Day"), type: "date", value: i ? new Date(i.start).toLocaleDateString("en-CA") : (S.sub.calDay ?? new Date().toLocaleDateString("en-CA")) },
    { key: "start", label: tr("From"), type: "time", value: i ? hhmm(i.start) : "" }, { key: "end", label: tr("Until"), type: "time", value: i ? hhmm(i.end) : "" }, { key: "note", label: tr("Note"), value: i?.sub, rows: 2, hint: tr("Only if it helps") },
  ],
  run: async (v) => {
    if (!v.title) return tr("Say what it is.");
    if (!v.date || !v.start) return tr("Pick a day and a time.");
    if (i) await ask("PUT", `/app/calendar/events/${i.id}`, v);
    else await post("/app/calendar/events", v);
    // He sees it where he put it.
    const v0 = use<CalView>(url(0)).data;
    if (v0) S.sub.calWeek = Math.max(-8, Math.min(8, Math.floor((noon(v.date).getTime() - noon(v0.weekStart).getTime()) / (7 * 86_400_000) + 0.01)));
    Object.assign(S.sub, { calDay: v.date, calTab: "day" });
    fresh();
    toast(i ? tr("Saved") : tr("On your calendar"));
  },
});
act["event-new"] = () => edit();
act["event-edit"] = (d) => edit(find(d.x));

places.calendar = {
  title: tr("Calendar"),
  on: () => can("calendar"),
  reading: () => {
    const nx = use<CalView>(url(0)).data?.days.find((d) => d.today)?.items.find((i) => Date.parse(i.start) > Date.now());
    return [nx ? tr("Next {0}", time(nx.start)) : "", ""];
  },
  view: () => {
    // Opened from somewhere else at one thing: the day is behind it, the thing in front.
    if (S.sub.block) {
      const id = String(S.sub.block);
      delete S.sub.block;
      queueMicrotask(() => (openSheet("event", { id }), render()));
    }
    const res = use<CalView>(url(week()), 60_000);
    return (
      <div className="pad"><div className="rowx"><Seg name="calTab" tabs={[["day", "Day"], ["week", "Week"]]} first="day" /><span className="grow" /><button className="btn quiet sm" data-a="event-new"><Icon name="plus" size={14} />{" "}{tr("New")}</button></div>
        <Loaded res={res}>{(v) => v.days.length ? <>{v.error ? <p className="quiet-line stale" role="status">{tr("The newest week could not be read, so this is the last good one.")}</p> : null}{S.sub.calTab === "week" ? <Week v={v} /> : <Day v={v} />}</> : <Fail sub={tr("There is no week here yet.")} />}</Loaded>
      </div>
    );
  },
};
