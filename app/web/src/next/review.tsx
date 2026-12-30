/** Review: finished work that waits for his yes, what he put off, and what he decided. */
import { ago } from "../lib/schedule";
import type { SystemAlert } from "../lib/review";
import { S, act, places, time, toast, when } from "./core";
import { Icon } from "./icons";
import { NeedCard, finished, forgetAnswered, needList, who, withAnswered } from "./needs";
import { post, reload, use } from "./net";
import { Av, HeadRow, Hero, Loaded, RowWith, Seg, Tag } from "./parts";
import { can, setup } from "./setup";
import { tr } from "./tr";

const desk = () => use<{ alerts?: SystemAlert[] }>(can("review") ? "/app/review" : null, 60_000);
const alerts = () => (desk().data?.alerts ?? []).filter((a) => !a.resolved_at && !a.acked_at);
function view() {
  const tab = S.sub.rvTab ?? "waiting", res = needList(), open = finished(), later = res.data?.later ?? [], sys = alerts();
  return (
    <div className="pad">
      <Hero over={tr("Finished work")} fig={!res.data ? "–" : open.length || tr("Clear")} unit={open.length ? tr("waiting for your yes") : undefined} />
      <Seg name="rvTab" first="waiting" tabs={[["waiting", <>{tr("Waiting")}{open.length ? <span className="n mono">{open.length}</span> : null}</>], ["holding", <>{tr("Holding")}{later.length ? <span className="n mono">{later.length}</span> : null}</>], ["done", "Decided"]]} />
      <Loaded res={res} n={4}>{(v) => tab === "waiting" ? <>
        <div className="stack">{withAnswered(v.open.filter((n) => n.review)).filter((n) => n.review).map((n) => <NeedCard key={n.id} n={n} ctx="rv" />)}{!open.length && <p className="quiet-line"><Icon name="check" size={16} />{" "}{tr("Nothing is waiting for your yes.")}</p>}</div>
        <p className="t-meta lead">{tr("Approve does everything: it ships the work, closes the job and cleans up. There is no separate Ship or Close.")}</p>
        {sys.length > 0 && <><HeadRow title={tr("From the system")} /><div className="list" id="rv-sys">{sys.map((a) => <RowWith key={a.class} id={`sys-${a.class}`} lead={<Icon name="alert" size={18} />} title={a.title} sub={tr("Since {0}\u00a0· last seen {1}{2}", when(a.first_seen), ago(a.last_seen), a.count > 1 ? tr("\u00a0· {0} times", a.count) : "")} trail={<button className="btn quiet sm" data-a="sys-ack" data-x={a.class}>{tr("Got it")}</button>} />)}</div></>}
      </> : tab === "holding" ? (
        later.length ? <div className="list">{later.map((n) => <RowWith key={n.id} id={`hd-${n.id.replace(/\W/g, "-")}`} lead={<Av id={who(n)} size="s" />} title={n.title} sub={n.until === "desk" ? tr("Until you are at your desk") : n.until ? tr("Comes back {0}{1}", when(n.until), when(n.until).includes(":") ? "" : `, ${time(n.until)}`) : tr("Held until you say")} trail={<><button className="btn quiet sm" data-a="held-release" data-x={n.id}>{tr("Release")}</button>{n.kind === "approve" && <button className="btn ghost sm" data-a="held-drop" data-x={n.id}>{tr("Drop")}</button>}</>} />)}</div> : <p className="quiet-line">{tr("Nothing is on hold.")}</p>
      ) : v.done.length ? <div className="list">{v.done.map((n) => <RowWith key={n.id + (n.doneAt ?? "")} id={`dc-${n.id.replace(/\W/g, "-")}`} lead={<Av id={who(n)} size="s" />} title={n.title} sub={`${n.result && !/^(Approved|You said no|Closed)$/.test(n.result) ? `${n.result}\u00a0· ` : ""}${n.doneAt ? when(n.doneAt) : ""}`} {...(n.card ? { a: "node", x: n.card } : {})} trail={<Tag tone={n.state === "done" ? "ok" : ""}>{n.state === "done" ? tr("Approved") : tr("Declined")}</Tag>} />)}</div> : <p className="quiet-line">{tr("Nothing was decided in the last week.")}</p>}</Loaded>
    </div>
  );
}
act["held-release"] = async (d) => {
  await post("/app/needs/undo", { id: d.x });
  forgetAnswered(d.x);
  reload("/app/needs");
  toast(tr("Released. It is back on your list."));
};
act["held-drop"] = async (d) => {
  await post("/app/needs/answer", { id: d.x, answer: "no" });
  reload("/app/needs");
  toast(tr("Dropped"), () => void post("/app/needs/undo", { id: d.x }).then(() => reload("/app/needs"), (e) => toast((e as Error).message)));
};
act["sys-ack"] = async (d) => {
  await post(`/app/review/alerts/${encodeURIComponent(d.x)}/ack`);
  reload("/app/review");
  toast(tr("Noted"));
};
places.review = {
  title: tr("Review"),
  on: () => !!setup(),
  reading: () => { const n = finished().length; return n ? [tr("{0} waiting", n), "gold", n] : [tr("Clear"), ""]; },
  view,
};
