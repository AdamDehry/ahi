/** The small menus of a conversation: who, which model, how hard it thinks, how fast, what they may do, where, and what is left of the plan. */
import { S, act, count, day, phone, pops, sheets, time, toast } from "./core";
import { Icon } from "./icons";
import { get, post, reload, use } from "./net";
import { Av, Brand, Mi } from "./parts";
import { agent, agents, asItIs, change, sessionPart, setup } from "./setup";
import { whyBrain } from "./linked";
import type { ReactNode } from "react";
import type { Setup, SetupBrain } from "../../../src/app-next/shapes";
import { tr, trx } from "./tr";

interface PlanWindow { percent: number; resetsAt: string | null; at: string }
interface Usage { conversationMs: number; plans: Record<string, PlanWindow | null>; gemini?: { turns: number; tokens: number } }
export function usage(bot: string): { percent: number | null; data?: Usage; error?: string } {
  const r = use<Usage>(`/app/usage?bot=${bot}`, 300_000), p = r.data?.plans?.[agent(bot).brain];
  return { percent: p ? p.percent : null, data: r.data, error: r.error };
}

/* One brain's models are open at a time; the rest are one tap away with what each would use. */
/** The newest of each family and the one in use come first; the rest wait behind "Older models". */
export function ModelRows({ list, cur, row }: { list: SetupBrain["models"]; cur?: string; row: (m: SetupBrain["models"][number]) => ReactNode }) {
  const seen = new Set<string>(), first = list.filter((m) => { const f = m.label.replace(/\s+\d.*$/, ""), isNew = !seen.has(f); seen.add(f); return isNew || m.value === cur; });
  if (list.length - first.length < 3) return <>{list.map(row)}</>;
  return <>{first.map(row)}{S.sub.olderModels ? list.filter((m) => !first.includes(m)).map(row) : null}<button className="mi" data-a="tog" data-x="olderModels" aria-expanded={!!S.sub.olderModels}><span className="grow">{tr("Older models")}</span><Icon name={S.sub.olderModels ? "up" : "down"} size={16} /></button></>;
}
const Models = ({ bot }: { bot: string }) => {
  if (!setup()?.user.admin) return <p className="t-meta why">{trx("{0} runs on {1}. The owner picks this.", agent(bot).name, agent(bot).modelLabel)}</p>;
  const a = agent(bot), open = S.sub.popBrain ?? a.brain, brains = (setup()?.brains ?? []).filter((b) => (a.brains as string[]).includes(b.id));
  return <>{brains.map((b) => (
    <div key={b.id} className="brain">
      <button className="mi" data-a="tog-brain" data-x={b.id} aria-expanded={open === b.id}><Brand id={b.id} /><span className="grow">{b.label}</span>{!b.ready ? <small>{tr("Not signed in")}</small> : a.brain === b.id && open !== b.id ? <small>{a.modelLabel}</small> : null}<Icon name={open === b.id ? "up" : "down"} size={16} /></button>
      {open === b.id && (b.ready ? <ModelRows list={b.models} cur={a.value} row={(m) => <Mi key={m.value} a="pick-model" x={m.value} k={bot} lead={<Brand id={b.id} />} label={m.label} on={a.value === m.value} />} /> : <p className="t-meta why">{whyBrain(b.why)}</p>)}
    </div>
  ))}</>;
};
const Radios = ({ list, cur, what, bot }: { list: Array<{ id: string; label: string; sub: string; ready?: boolean }>; cur: string; what: string; bot: string }) => <>{list.map((o) => <Mi key={o.id} a="ses" x={what} k={o.id} d={bot} lead={what === "where" ? <Icon name={o.id === "server" ? "server" : o.ready ? "laptop" : "moon"} size={18} /> : undefined} label={o.label} sub={o.sub} two on={cur === o.id} />)}</>;
const Perm = ({ bot }: { bot: string }) => {
  const s = setup()!, a = agent(bot), b = s.brains.find((x) => x.id === a.brain);
  // Work without asking is offered only where the gateway checks every step.
  return <><Radios list={b?.checked === false ? s.perms.filter((p) => p.id !== "act") : s.perms} cur={a.session?.perm} what="perm" bot={bot} />{b?.checked === false && <p className="t-meta why">{s.permUnchecked}</p>}</>;
};
/** The level this conversation's next answer runs at: his pick where the model has it, else what the gateway says. */
export const effortNow = (bot: string): string => {
  const { effort: e, session } = agent(bot), pick = session?.effort;
  return pick !== "standard" && e.levels.includes(pick) ? pick : pick === "standard" ? (e.own ?? pick) : (e.runs ?? pick);
};
export const effortName = (id: string): string => setup()?.efforts?.find((x) => x.id === id)?.label ?? id;
const Effort = ({ bot }: { bot: string }) => {
  const { effort: e, session } = agent(bot), list = setup()!.efforts.filter((x) => x.id === "standard" || e.levels.includes(x.id));
  return <><Radios list={list.map((x) => (x.id === "standard" && e.own ? { ...x, sub: tr("What this model does on its own: {0}.", effortName(e.own)) } : x))} cur={session.effort === "standard" ? "standard" : effortNow(bot)} what="effort" bot={bot} />{!list.some((x) => x.id === session.effort) && <p className="t-meta why">{e.note}</p>}{e.calls && <p className="t-meta why">{trx("Calls always run at {0}, for quick answers.", effortName(e.calls))}</p>}</>;
};
const Speed = ({ bot }: { bot: string }) => <Radios list={setup()!.speeds.map((x) => (x.id === "fast" ? { ...x, sub: agent(bot).fast ?? x.sub } : x))} cur={agent(bot).session?.speed} what="speed" bot={bot} />;
const min = (ms: number) => (ms < 60_000 ? tr("Under a minute") : ms < 3_600_000 ? count(Math.round(ms / 60_000), "minute") : tr("{0} h {1} min", Math.floor(ms / 3_600_000), Math.round((ms % 3_600_000) / 60_000)));
const Use = ({ bot }: { bot: string }) => {
  const { data, error } = usage(bot), brains = setup()?.brains ?? [], cur = agent(bot).brain, p = data?.plans?.[cur];
  if (!data) return <p className="t-meta why">{error ?? tr("One moment")}</p>;
  const row = (id: string) => {
    const w = data.plans?.[id], label = brains.find((b) => b.id === id)?.label ?? id;
    return <div className="use-row" key={id}><Brand id={id} /><span className="grow">{trx("{0}, this week", label)}</span><span className="num t-meta">{w ? `${w.percent}%` : tr("not reported yet")}</span></div>;
  };
  return (
    <div className="use">
      {p ? <><div className="use-row"><span className="grow">{trx("This week on {0}", brains.find((b) => b.id === cur)?.label)}</span><b className="num">{p.percent}%</b></div><span className="bar"><i style={{ "--v": `${p.percent}%` } as React.CSSProperties} /></span><p className="t-meta">{trx("{0}As it was {1}, {2}.", p.resetsAt ? tr("Starts over {0}, {1}. ", day(p.resetsAt), time(p.resetsAt)) : "", day(p.at).toLowerCase(), time(p.at))}</p></>
        : cur === "gemini" ? <p className="t-meta">{tr("Gemini is billed by what it uses, so it has no weekly share.")}</p> : null}
      {Object.keys(data.plans ?? {}).filter((id) => id !== cur).map(row)}
      {data.gemini && <div className="use-row"><Brand id="gemini" /><span className="grow">{tr("Gemini, this week")}</span><span className="num t-meta">{count(data.gemini.turns, "answer")}</span></div>}
      <div className="use-row"><span className="grow">{tr("This conversation, this week")}</span><span className="num t-meta">{min(data.conversationMs)}</span></div>
    </div>
  );
};

pops.team = () => ({ title: tr("Team"), body: <>{agents().map((x) => <Mi key={x.id} a="chat" x={x.id} lead={<Av id={x.id} size="l" />} label={x.name} sub={x.role} two on={x.id === S.chat} />)}<div className="sep" /><Mi a="go" x="team" icon="team" label={tr("Team settings")} /></> });
pops.model = () => ({ title: tr("{0} thinks on", agent(S.chat).name), body: <Models bot={S.chat} /> });
pops.effort = () => ({ title: tr("How hard {0} thinks", agent(S.chat).name), body: <Effort bot={S.chat} /> });
pops.speed = () => ({ title: tr("Speed"), body: <Speed bot={S.chat} /> });
pops.perm = () => ({ title: tr("What {0} may do", agent(S.chat).name), body: <Perm bot={S.chat} /> });
pops.where = () => ({ title: tr("Where it runs"), body: <Radios list={setup()?.places ?? []} cur={agent(S.chat).session?.where} what="where" bot={S.chat} /> });
pops.usage = () => ({ title: tr("Usage"), body: <><Use bot={S.chat} />{setup()?.can.money && <><div className="sep" /><Mi a="go" x="money" icon="money" label={tr("What the team costs each month")} /></>}</> });
pops.attach = () => ({ title: tr("Add to your message"), body: <><Mi a="attach" x="camera" icon="camera" label={tr("Take a photo")} /><Mi a="attach" x="upload" icon="upload" label={tr("Upload photos or files")} /><div className="sep" /><Mi a="attach" x="paste" icon="copy" label={tr("Paste what you copied")} />{setup()?.can.search && <><Mi a="attach" x="web" icon="globe" label={tr("Search the web")} /><Mi a="attach" x="pic" icon="search" label={tr("Find a picture")} /></>}</> });
pops.session = () => {
  const bot = S.chat, a = agent(bot), places = setup()?.places ?? [];
  return { title: tr("This conversation"), body: <><div className="pop-h">{tr("Model")}</div><Models bot={bot} />{!!a.effort?.levels.length && <><div className="pop-h">{tr("Effort")}</div><Effort bot={bot} /></>}{a.fast && <><div className="pop-h">{tr("Speed")}</div><Speed bot={bot} /></>}<div className="pop-h">{trx("What {0} may do", a.name)}</div><Perm bot={bot} />{places.length > 1 && <><div className="pop-h">{tr("Where it runs")}</div><Radios list={places} cur={a.session?.where} what="where" bot={bot} /></>}<div className="pop-h">{tr("Usage")}</div><Use bot={bot} /></> };
};
sheets.pop = (s) => pops[s.pop]?.() ?? null;

act["tog-brain"] = (d) => void (S.sub.popBrain = S.sub.popBrain === d.x || (S.sub.popBrain === undefined && agent(S.chat).brain === d.x) ? "" : d.x);
const shut = () => {
  if (!phone() && S.pop && S.pop.type !== "session") S.pop = null;
};
act["pick-model"] = async (d) => {
  const bot = d.k || S.chat;
  if (agent(bot).value === d.x) return asItIs(bot, "brain"), shut();
  const b = setup()!.brains.find((x) => x.models.some((m) => m.value === d.x))!;
  const set = change(bot, "brain", { value: d.x, brain: b.id as ReturnType<typeof agent>["brain"], modelLabel: b.models.find((m) => m.value === d.x)!.label }, () => post("/ui/brain", { bot, value: d.x }));
  delete S.sub.popBrain;
  shut();
  try {
    await set;
  } finally {
    reload("/app/setup", "/app/usage");
  }
};
act.ses = async (d) => {
  const bot = d.id || S.chat, what = d.x as "effort" | "speed" | "perm" | "where";
  const place = what === "where" && setup()?.places.find((p) => p.id === d.k);
  if (place && !place.ready) {
    // It may have just woken up: the first look has the server knock, the second hears the answer.
    await get("/app/setup");
    await new Promise((r) => setTimeout(r, 1200));
    const now = await get<Setup>("/app/setup");
    reload("/app/setup");
    if (!now.places.find((p) => p.id === d.k)?.ready) return toast(tr("{0} is asleep. Open it and the work can run there.", place.label));
  }
  const set = change(bot, what, sessionPart(what, d.k), () => post("/app/session", { bot, [what]: d.k }));
  shut();
  try {
    await set;
  } catch (e) {
    reload("/app/setup");
    throw e;
  }
};
