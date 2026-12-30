/** Routines: everything that runs on a clock, and a short form to make one. */
import type { CategoryList, FromRoutine, RoutineRun, RoutineView } from "../../../src/app-next/shapes";
import { DOT, S, act, day, openSheet, places, render, sheets, time, toast, type Dict } from "./core";
import { Linked } from "./addresses";
import { Icon } from "./icons";
import { ask, post, put, reload, use } from "./net";
import { Dots, Hero, Loaded, RowWith, Switch, Tag, confirm, field } from "./parts";
import { agent, can, lead, setup, type Can } from "./setup";
import { said, tr, trx } from "./tr";
import { Pick, Sorted, givesCategories, moveTo } from "./sorted";

const URL_ = "/app/routines";
interface Lists extends CategoryList { mine: RoutineView[]; zone: string }
const lists = () => use<Lists>(URL_, 30_000);
const all = () => lists().data?.mine ?? [];
const find = (id: string) => all().find((r) => r.id === id);
const at = (iso: string) => { const d = day(iso); return `${d === "Today" || d === "Tomorrow" || d === "Yesterday" ? d.toLowerCase() : d} ${time(iso)}`; };
/** A desk that ran an hour ago and failed is news; one that failed last week and is off is not. */
const failed = (r: RoutineView) => r.on && !!r.last && !r.last.ok;

/** Ran and found something, or broke: said in one word before what it says. */
const How = ({ x }: { x: RoutineRun }) => (!x.ok ? <Tag tone="bad">{tr("Failed")}</Tag> : x.look ? <Tag tone="gold">{tr("Needs a look")}</Tag> : null);
const looks = (r: RoutineView) => r.on && !!r.last?.ok && !!r.last.look;

const Line = ({ r }: { r: RoutineView }) => (
  <RowWith id={`rt-${r.id}`} lead={<Icon name="repeat" size={18} />} title={r.title} a="routine-open" x={r.id}
    sub={[r.when, r.on ? (r.next ? tr("next {0}", at(r.next)) : "") : r.note ? "" : tr("Paused")].filter(Boolean).join(DOT)}
    trail={r.canSwitch ? <Switch a="routine-tog" x={r.id} k={r.on ? "0" : "1"} on={r.on} label={r.title} /> : <span className="t-meta">{r.on ? tr("On") : tr("Off")}</span>}
    foot={r.question ? <span className="grow rtq"><b>{trx("{0} asks: {1}", agent(r.bot).name, r.question)}</b><span className="rowx"><input className="field" id={`rq-${r.id}`} key={r.question} aria-label={r.question} placeholder={tr("Your answer")} data-enter="routine-answer" data-x={r.id} data-k={r.question} autoComplete="off" /><button className="btn primary sm" data-a="routine-answer" data-x={r.id} data-k={r.question}>{tr("Answer")}</button></span></span>
      : <><span className="grow">{r.checking ? <>{trx("{0} is reading it", agent(r.bot).name)}<Dots /></> : r.running ? <>{tr("Running now")}<Dots /></> : r.note ? said(r.note) : r.last ? <><How x={r.last} /> {r.last.ok && !r.last.look ? tr("Last: ") : ""}{r.last.said || tr("Ran clean")}{DOT}{at(r.last.at)}</> : tr("Has not run yet")}</span>{r.canRun ? <button className="btn ghost sm" data-a="routine-run" data-x={r.id} disabled={r.running || r.checking}>{tr("Run now")}</button> : null}</>} />
);
const IDEAS: Array<{ say: string; what: string; days?: number[]; time?: string; every?: number; needs?: Can }> = [
  { say: tr("Every morning at 8, send me a brief"), what: tr("Send me a brief: what needs me, what was done since yesterday, and what is ahead today."), days: [0, 1, 2, 3, 4, 5, 6], time: "08:00" },
  { say: tr("Every Friday at noon, clear my inbox"), what: tr("Go through my inbox: say what needs an answer from me today, and prepare drafts for the rest."), days: [5], time: "12:00", needs: "mail" },
  { say: tr("When a build fails twice, stop and tell me"), what: tr("Look for a build that failed twice in a row since the last time you ran. If there is one, pause it and tell me what went wrong."), every: 60, needs: "builds" },
];

act["routine-tog"] = async (d) => {
  const on = d.k === "1", r = find(d.x);
  put<Lists>(URL_, (l) => ({ ...l, mine: l.mine.map((x) => (x.id === d.x ? { ...x, on } : x)) }));
  try {
    await post(`${URL_}/${encodeURIComponent(d.x)}/on`, { on });
    toast(on ? tr("{0} is on", r?.title) : tr("{0} is paused", r?.title));
  } finally {
    reload(URL_);
  }
};
act["routine-run"] = async (d) => {
  await post(`${URL_}/${encodeURIComponent(d.x)}/run`);
  reload(URL_);
  toast(tr("It is running. What it did shows here."));
};
act["routine-answer"] = async (d) => {
  const answer = field(`rq-${d.x}`);
  if (!answer) return toast(tr("Write your answer first."));
  await post(`${URL_}/${encodeURIComponent(d.x)}/answer`, { answer, question: d.k });
  reload(URL_);
};

/* ── The short form ── */
const NAMES = [tr("Sun"), tr("Mon"), tr("Tue"), tr("Wed"), tr("Thu"), tr("Fri"), tr("Sat")];
const EVERY: Array<[number, string]> = [[15, tr("Every 15 minutes")], [30, tr("Every 30 minutes")], [60, tr("Every hour")], [120, tr("Every 2 hours")], [240, tr("Every 4 hours")], [720, tr("Twice a day")]];
const openForm = (v: Partial<RoutineView> & { what?: string }) => openSheet("routineform", { edit: v.id ?? null, rev: v.rev, what: v.what ?? "", why: v.why ?? "", days: v.days ?? [1, 2, 3, 4, 5], time: v.time ?? "09:00", every: v.every ?? null, error: "" });
act["routine-new"] = () => openForm({});
act["routine-idea"] = (d) => openForm(IDEAS[Number(d.x)] as Partial<RoutineView>);
act["routine-edit"] = (d) => {
  const r = find(d.x);
  if (r) openForm(r);
};
sheets.routineform = (s) => {
  const zone = lists().data?.zone ?? setup()?.user.timezone, away = !!zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone, again = s.every !== null;
  return {
    title: s.edit ? tr("Change the routine") : tr("New routine"),
    body: <>
      <label className="fl"><span className="label">{tr("What should happen")}</span><textarea className="field" id="rf-what" rows={3} defaultValue={s.what} placeholder={tr("Say it the way you would tell {0}", agent(lead()).name)} /></label>
      <div className="fl"><span className="label">{tr("When")}</span><div className="seg" role="group"><button data-a="rf-mode" data-x="time" aria-selected={!again}>{tr("At a set time")}</button><button data-a="rf-mode" data-x="every" aria-selected={again}>{tr("Again and again")}</button></div></div>
      {again ? <label className="fl"><span className="label">{tr("How often")}</span><select className="field" id="rf-every" defaultValue={s.every}>{EVERY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label> : <>
        <div className="fl"><span className="label">{tr("Days")}</span><div className="chips days">{NAMES.map((n, i) => <button key={n} className={`chip${s.days.includes(i) ? " on" : ""}`} data-a="rf-day" data-x={String(i)} aria-pressed={s.days.includes(i)}>{n}</button>)}</div></div>
        <label className="fl"><span className="label">{trx("Time{0}", away ? `, ${zone!.split("/").pop()!.replace(/_/g, " ")}` : "")}</span><input className="field" id="rf-time" type="time" defaultValue={s.time} /></label></>}
      <label className="fl"><span className="label">{tr("What it is for")}</span><input className="field" id="rf-why" defaultValue={s.why} placeholder={tr("Only if it helps")} autoComplete="off" /></label>
      {s.error ? <p className="form-err" role="alert">{s.error}</p> : null}
      <p className="t-meta">{trx("It runs by itself. Money, publishing, and a message to someone you have not emailed yourself still wait for your yes.{0}", can("restDays") ? tr(" Nothing runs over Shabbat and Yom Tov.") : "")}</p>
    </>,
    foot: <><button className="btn quiet" data-a="sheet-close">{tr("Cancel")}</button><button className="btn primary" data-a="routine-save" disabled={!!s.busy}>{s.busy ? tr("Saving") : s.edit ? tr("Save") : tr("Start it")}</button></>,
  };
};
const keep = (s: Dict) => {
  for (const [k, id] of [["what", "rf-what"], ["why", "rf-why"], ["time", "rf-time"]]) if (document.getElementById(id)) s[k] = field(id);
  if (s.every !== null && document.getElementById("rf-every")) s.every = Number(field("rf-every"));
};
act["rf-mode"] = (d) => {
  const s = S.sheet!;
  keep(s);
  s.every = d.x === "every" ? (s.every ?? 60) : null;
};
act["rf-day"] = (d) => {
  const s = S.sheet!, n = Number(d.x);
  s.days = s.days.includes(n) ? s.days.filter((x: number) => x !== n) : [...s.days, n];
};
act["routine-save"] = async () => {
  const s = S.sheet!;
  keep(s);
  if (!s.what) return void (s.error = tr("Say what should happen."));
  s.busy = true;
  s.error = "";
  const body = { ...(s.edit ? { rev: s.rev } : {}), what: s.what, why: s.why, ...(s.every !== null ? { every: s.every } : { days: s.days, time: s.time }) };
  try {
    const made = s.edit ? await ask("PUT", `${URL_}/${encodeURIComponent(s.edit)}`, body) : await post<{ routine?: RoutineView }>(URL_, body);
    reload(URL_);
    if (S.sheet === s) S.sheet = null;
    toast(s.edit ? tr("Saved") : tr("It is on.{0}", made.routine?.next ? tr(" Next: {0}", at(made.routine.next)) : ""));
  } catch (e) {
    s.error = (e as Error).message;
  }
  s.busy = false;
};

/* ── One of them ── */
act["routine-open"] = (d) => openSheet("routine", { id: d.x });
sheets.routine = (s) => {
  const r = find(s.id);
  if (!r) return { title: tr("Routine"), body: lists().data ? <p className="quiet-line">{tr("That routine is not here any more.")}</p> : <Loaded res={lists()}>{() => null}</Loaded> };
  return {
    title: r.title,
    body: <>
      <p className="t-2">{r.when}{r.next ? tr("{0}next {1}", DOT, at(r.next)) : r.on ? "" : `${DOT}${tr("paused")}`}</p>
      {r.what && r.what !== r.title ? <p className="pre"><Linked text={r.what} /></p> : null}{r.why ? <p className="t-meta">{trx("For: {0}", r.why)}</p> : null}{r.note ? <p className="quiet-line"><Linked text={said(r.note)} /></p> : null}
      <div className="list rt-set">{r.canSwitch ? <div className="row"><span className="grow">{r.on ? tr("It is on") : tr("It is paused")}</span><Switch a="routine-tog" x={r.id} k={r.on ? "0" : "1"} on={r.on} label={r.title} /></div> : null}
        <button className="row" data-a="sheet" data-x="routinecat" data-id={r.id} id="rt-cat"><span className="grow">{tr("Under")}</span><span className="t-meta">{lists().data?.categories.find((c) => c.id === r.category)?.name ?? tr("Not sorted yet")}</span><Icon name="chev" size={16} /></button></div>
      <h3 className="label sec">{tr("Last runs")}</h3>
      {(r.runs.length ? r.runs : r.last ? [r.last] : []).map((x) => <div className="row" key={x.at}><span className="when num">{at(x.at)}</span><span className="grow"><How x={x} /> {x.said || tr("Ran clean")}</span></div>)}
      {!r.last && <p className="t-meta">{tr("It has not run yet.")}</p>}
    </>,
    foot: r.own ? <><button className="btn danger" data-a="routine-delete" data-x={r.id}><Icon name="trash" size={16} />{" "}{tr("Delete")}</button><button className="btn quiet" data-a="routine-edit" data-x={r.id}><Icon name="edit" size={16} />{" "}{tr("Change")}</button><button className="btn primary" data-a="routine-run" data-x={r.id} disabled={r.running || r.checking || !!r.question}>{tr("Run now")}</button></> : r.canRun ? <button className="btn primary" data-a="routine-run" data-x={r.id} disabled={r.running}>{tr("Run now")}</button> : undefined,
  };
};
sheets.routinecat = (s) => {
  const r = find(s.id), l = lists().data;
  return r && l ? { title: tr("Put it under"), body: <><p className="t-2">{r.title}</p><Pick list={l} on={r.category} a="routine-cat" /></> } : null;
};
givesCategories("routinecat", "routine", () => lists().data);
act["routine-cat"] = async (d) => {
  const id = S.sheet?.id;
  await moveTo("routine", id, lists().data?.categories.find((c) => c.id === d.x));
  openSheet("routine", { id });
};
act["routine-delete"] = (d) => {
  const r = find(d.x);
  if (r) confirm({ title: tr("Delete this routine?"), body: tr("“{0}” stops running and leaves the list.", r.title), yes: tr("Delete"), bad: true, run: async () => {
    await ask("DELETE", `${URL_}/${encodeURIComponent(d.x)}`);
    reload(URL_);
    toast(tr("Routine deleted"), () => void post(`${URL_}/${encodeURIComponent(d.x)}/restore`).then(() => reload(URL_), (e) => toast(e.message)));
  } });
};

places.routines = {
  title: tr("Routines"),
  on: () => can("routines"),
  reading: () => { const l = lists().data && all(), bad = l ? l.filter(failed).length : 0, look = l ? l.filter(looks).length : 0; return l ? [bad ? tr("{0} failed", bad) : look ? tr("{0} to look at", look) : tr("{0} running", l.filter((r) => r.on).length), bad ? "bad" : look ? "gold" : ""] : ["", ""]; },
  view: () => {
    if (S.sub.routine) {
      const id = String(S.sub.routine);
      delete S.sub.routine;
      queueMicrotask(() => (openSheet("routine", { id }), render()));
    }
    return (
      <div className="pad"><Loaded res={lists()}>{(l) => {
        const on = l.mine.filter((r) => r.on), bad = on.filter(failed).length, look = on.filter(looks).length, waits = l.mine.filter((r) => r.question).length;
        return <>
          <Hero over={tr("On a clock")} fig={on.length} unit={tr("running")} under={waits ? waits === 1 ? tr("One waits for your answer") : tr("{0} wait for your answer", waits) : bad ? tr("{0} did not finish last time", bad) : look ? look === 1 ? tr("One needs a look") : tr("{0} need a look", look) : tr("All ran clean")} side={<button className="btn primary" data-a="routine-new"><Icon name="plus" size={16} />{" "}{tr("New routine")}</button>} />
          <Sorted list={l.mine} in={l} id="rtlist">{(r) => <Line key={r.id} r={r} />}</Sorted>
          <h2 className="label sec">{tr("Start one from here")}</h2>
          <div className="list">{IDEAS.map((t, i) => (t.needs && !can(t.needs) ? null : <button key={t.say} className="row" id={`ri-${i}`} data-a="routine-idea" data-x={String(i)}><Icon name="plus" size={18} /><span className="grow"><b>{t.say}</b></span><Icon name="chev" size={16} /></button>))}</div>
          <p className="t-meta">{trx("Routines never count as builds. What they have to tell you lands in your conversation with {0}.", agent(lead()).name)}</p>
        </>;
      }}</Loaded></div>
    );
  },
};

/* ── What one brought back, in a conversation ── */
/** One card for every routine: its name, the time, and whatever parts its answer filled. The words under it are drawn by the caller. */
export function RoutineAnswer({ from: { id, title, card: c, failed }, at: when, children }: { from: FromRoutine; at: string; children: React.ReactNode }) {
  return (
    <section className={`rcard${failed ? " bad" : c?.look ? " look" : ""}`} aria-label={tr("{0}, from a routine", title)}>
      <header><Icon name="repeat" size={16} /><span className="grow"><b>{title}</b><small className="t-meta">{trx("From a routine{0}{1}", DOT, time(when))}</small></span>{failed ? <Tag tone="bad">{tr("Failed")}</Tag> : c?.look ? <Tag tone="gold">{tr("Needs a look")}</Tag> : null}<button className="ib sm" data-a="routine-open" data-x={id} aria-label={tr("Open, pause or change {0}", title)} title={tr("Open, pause or change it")}><Icon name="more" size={16} /></button></header>
      {c ? <div className="rc-body">
        {c.big ? <p className="rc-big"><b className="num">{c.big}</b>{c.note || c.headline ? <span>{c.headline ? <b>{c.headline}</b> : null}{c.note ? <small>{c.note}</small> : null}</span> : null}</p> : c.headline ? <p className="rc-head"><b>{c.headline}</b>{c.note ? <small>{c.note}</small> : null}</p> : null}
        {c.rows?.length ? <ul className="rc-rows">{c.rows.map((r, i) => <li key={i}><Icon name={r.icon} size={18} /><span className="grow">{r.text}</span>{r.value ? <b className="num">{r.value}</b> : null}</li>)}</ul> : null}
        {c.list?.length ? <ul className="rc-list">{c.list.map((x, i) => <li key={i}><Linked text={x} /></li>)}</ul> : null}
      </div> : null}
      {children}
    </section>
  );
}
