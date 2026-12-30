/** Work: what is being built, the tree it hangs on, the ideas waiting to start, and what the team did. */
import type { Act, CategoryList, Idea, Need, WorkNode } from "../../../src/app-next/shapes";
import type { BuildDetail, BuildsView, Card } from "../lib/builds";
import type { FeedView } from "../lib/feed";
import type { WorkLeaf, WorkProject, WorkTree } from "../lib/workTree";
import { S, act, cap, count, day, go, places, pops, sheets, startMessage, time, toast, when } from "./core";
import { FileCards, Linked, Outs } from "./addresses";
import { Icon } from "./icons";
import { NeedCard, finger, openNeeds } from "./needs";
import { post, put, reload, use } from "./net";
import { Pick, Sorted, givesCategories, moveTo } from "./sorted";
import { Av, Brand, Empty, Hero, Loaded, Mi, RowWith, Seg, Tag, confirm, onBusy } from "./parts";
import { agent, agents, can, lead, setup } from "./setup";
import { LOC, rtl, tr, trx } from "./tr";

export const board = (every = 60_000) => use<BuildsView>(can("builds") ? "/app/builds" : null, every);
const tree = () => use<WorkTree>(can("tree") ? "/app/work-tree" : null, 60_000);
interface IdeaList extends CategoryList { ideas: Idea[]; projects: Array<{ id: string; title: string; category: string | null }> }
const ideaList = () => use<IdeaList>(can("ideas") ? "/app/ideas" : null, 60_000);
interface Left { built: Array<{ id: string; title: string; build: string }>; away: Array<{ id: string; title: string; why: string | null }> }
/** What is running this minute: who has it, and what they say they are on. */
export const running = () => (board().data?.sections.moving ?? []).map((c) => ({ id: c.id, agent: c.runs.at(-1)?.agent ?? lead(), title: c.title, now: c.now?.text || c.title }));
onBusy((id) => (running().some((r) => r.agent === id) ? "working" : null));

const mine = () => !!setup()?.user.owner;
/** "claude-opus-5-6[1m]" as the menus call it. */
function modelName(slug: string | null | undefined): string {
  if (!slug) return "";
  const bare = slug.replace(/\[1m\]$/, ""), known = setup()?.brains.flatMap((b) => b.models).find((m) => m.value.replace(/\[1m\]$/, "").endsWith(bare));
  return known?.label ?? bare.replace(/^claude-/, "").replace(/^([a-z]+)-(\d+)-(\d+)$/, "$1 $2.$3").replace(/^gpt-([\d.]+)-?/, "GPT-$1 ").replace(/-/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/^GPT /i, "GPT ").trim();
}
const brandOf = (slug: string | null | undefined) => (!slug ? "" : /^gpt|^o\d|codex/i.test(slug) ? "codex" : /gemini/i.test(slug) ? "gemini" : "claude");
const Model = ({ slug }: { slug: string | null | undefined }) => (slug ? <span className="mdl"><Brand id={brandOf(slug)} />{modelName(slug)}</span> : null);

/* ── What each piece is doing ── */
type State = "done" | "working" | "needs" | "review" | "mapped" | "waiting" | "stopped" | "paused";
const WORDS: Record<State, [string, string]> = { done: [tr("Done"), "ok"], working: [tr("Running"), "petrol"], needs: [tr("Needs you"), "gold"], review: [tr("In review"), ""], mapped: [tr("Planned"), ""], waiting: [tr("Quiet"), ""], stopped: [tr("Stopped"), ""], paused: [tr("Paused"), ""] };
const cardOf = (id: string): Card | undefined => Object.values(board().data?.sections ?? {}).flat().find((c) => c.id === `bld-${id}` || c.id === id || c.track_ids.includes(`bld-${id}`) || c.runs.some((r) => r.build === id));
const needOf = (c: Card | undefined, id: string): Need | undefined => openNeeds().find((n) => n.card && (n.card === c?.id || n.card === `bld-${id}` || c?.track_ids.includes(n.card)));
/** A question he has to answer, or a ship that waits for his yes. That a build is finished and could be closed is Michael's to see to; a card in Review is the server's to weigh. */
const his = (n: Need | undefined) => !!n && (n.kind === "question" || n.id.startsWith("ship:"));
function stateOfLeaf(l: { id: string; state: WorkLeaf["state"] }): State {
  return l.state !== "live" && l.state !== "closed" && his(needOf(cardOf(l.id), l.id)) ? "needs" : ({ live: "done", ready: "needs", review: "review", running: "working", stuck: "waiting", queued: "mapped", closed: "stopped" } as const)[l.state];
}
const GLYPH: Record<State, [string, string]> = { done: ["check", "ok"], working: ["", "live"], needs: ["", "gold"], review: ["eye", ""], mapped: ["", ""], waiting: ["clock", ""], stopped: ["x", ""], paused: ["hold", ""] };
const Glyph = ({ s }: { s: State }) => <span className={`glyph ${GLYPH[s][1]}`}>{GLYPH[s][0] ? <Icon name={GLYPH[s][0]} size={14} /> : <i className="dot" />}</span>;
/** A project as a path: what is behind, what is moving, what waits on him, what is still ahead. */
const RANK: Partial<Record<State, number>> = { done: 0, stopped: 0, working: 1, review: 1, needs: 2 };
const Path = ({ kids }: { kids: State[] }) => <span className="path" aria-hidden="true">{kids.map((k) => RANK[k] ?? 3).sort().map((o, i) => <i key={i} className={["done", "live", "need", ""][o]} />)}</span>;

/** The grey line under a build, everywhere: its code first, so the codes line up down a list, then the model, then where it stands. */
const Under = ({ l, s = stateOfLeaf(l), more }: { l: WorkLeaf; s?: State; more?: string }) => <span className="t-meta under-b">{[l.short && <span className="num" key="c">{l.short}</span>, modelName(l.model), more ?? (s === "done" && l.closed ? tr("done {0}", day(l.closed).toLowerCase()) : WORDS[s][0].toLowerCase())].filter(Boolean).map((x, i) => <span key={i}>{i ? "\u00a0· " : ""}{x}</span>)}</span>;
/** The build on the tree that this run belongs to. */
const leafOf = (run: string) => { const id = run.replace(/^bld-/, ""); return tree().data?.projects.flatMap(allLeaves).find((l) => l.ids.includes(id)); };
const allLeaves = (p: WorkProject): WorkLeaf[] => [...p.builds.flatMap((b) => [b, ...(b.fixes ?? [])]), ...p.looseFixes];
type PStat = "live" | "waiting" | "idle" | "archived";
const PSTAT: Record<PStat, string> = { live: tr("Live"), waiting: tr("Waiting"), idle: tr("Idle"), archived: tr("Archived") };
const FILT: Array<["open" | PStat, string]> = [["open", tr("All open")], ["live", tr("Live")], ["waiting", tr("Waiting")], ["idle", tr("Idle")], ["archived", tr("Archived")]];
const PUT_AWAY = 14 * 86_400_000;
/** live: someone is building, or Michael is checking it · waiting: on him, or gone quiet · idle: nothing moves · archived: finished, and two weeks went by. */
function statOf(p: WorkProject): PStat {
  const s = allLeaves(p).map(stateOfLeaf);
  if (s.includes("working") || s.includes("review")) return "live";
  if (s.includes("needs") || s.includes("waiting")) return "waiting";
  return !p.whatsLeft.length && !planned(p.id).length && Date.now() - Date.parse(p.lastMoved ?? "2000") > PUT_AWAY ? "archived" : "idle";
}
const ideas = () => ideaList().data?.ideas ?? [];
/** Plans and ideas filed under a project that have not become a build. */
const planned = (project: string) => ideas().filter((i) => i.project?.id === project && i.state !== "started");

/* ── The tree ── */
const Steps = ({ c }: { c: Card }) => (c.steps?.length ? <ol className="tsteps" aria-label={tr("Steps of {0}", c.title)}>{c.steps.map((s, i) => <li key={i} className={s.state === "done" ? "done" : s.state === "now" || s.state === "you" ? "now" : ""}>{s.state === "done" ? <Icon name="check" size={13} /> : <i className="dot" />}<span>{s.label}</span></li>)}</ol>
  : c.now ? <ol className="tsteps" aria-label={tr("What {0} is on", c.title)}><li className="now"><i className="dot" /><span><Linked text={c.now.text} /></span></li></ol> : null);
function Kid({ l }: { l: WorkLeaf }) {
  const c = cardOf(l.id), s = stateOfLeaf(l), at = c?.steps?.findIndex((x) => x.state !== "done") ?? -1;
  return (
    <div className={`tnode${l.kind === "fix" ? " fix" : ""}`} id={`tn-${l.id}`}>
      <button className="kid" data-a="node" data-x={l.id}><Glyph s={s} /><span className="grow"><b>{cap(l.title)}</b><Under l={l} s={s} more={s === "working" && at >= 0 ? tr("running, step {0} of {1}", at + 1, c!.steps!.length) : undefined} /></span><span className="kind">{l.kind === "fix" ? tr("Fix") : tr("Build")}</span>{s === "working" ? <Tag tone="petrol">{tr("Running")}</Tag> : s === "needs" ? <Tag tone="gold">{tr("Needs you")}</Tag> : null}<Av id={l.agent} size="s" /></button>
      {s === "working" && c ? <Steps c={c} /> : null}
      {l.fixes?.length ? <div className="fixes">{l.fixes.map((f) => <Kid key={f.id} l={f} />)}</div> : null}
    </div>
  );
}
const Leaf = ({ i }: { i: Idea }) => <div className="tnode"><button className="kid" id={`leaf-${i.id}`} data-a="idea-open" data-x={i.id}><span className="glyph"><Icon name="idea" size={16} /></span><span className="grow"><b>{i.title}</b><span className="t-meta">{i.state === "planned" ? tr("planned, not started") : i.state === "starting" ? tr("starting") : i.state === "failed" ? tr("did not start") : tr("not planned yet")}</span></span><span className="kind">{tr("Idea")}</span></button></div>;
/** Only the last pieces of a long project; the rest are one tap away, never missing. */
const SHOW = 8;
function Tree({ p }: { p: WorkProject }) {
  const tops = [...p.builds, ...p.looseFixes].sort((a, b) => b.opened.localeCompare(a.opened)), key = `all-${p.id}`, open = !!S.sub[key];
  const first = tops.filter((l, i) => i < SHOW || ["working", "review", "needs"].includes(stateOfLeaf(l))), rest = tops.length - first.length;
  return <div className="kids">{(open ? tops : first).map((l) => <Kid key={l.id} l={l} />)}{planned(p.id).map((i) => <Leaf key={i.id} i={i} />)}{rest > 0 && <button className="kid more-kids" data-a="tog" data-x={key} data-k={open ? "0" : "1"}>{open ? tr("Show fewer") : tr("Show {0} earlier", rest)}</button>}</div>;
}
function ProjectCard({ p }: { p: WorkProject }) {
  const st = statOf(p), kids = allLeaves(p).map(stateOfLeaf), open = S.sub[`p-${p.id}`] ?? (st === "live" || kids.includes("needs")), done = kids.filter((k) => k === "done").length, live_ = kids.filter((k) => k !== "stopped");
  return (
    <div className="proj" id={`proj-${p.id}`}>
      <div className="proj-top">
        <button className="grow" data-a="node" data-x={p.id} data-k="project" aria-label={tr("Open {0}", p.title)}><b>{p.title}</b><span className="t-meta">{p.derived ? tr("Not filed yet\u00a0· ") : ""}{p.lastMoved ? tr(st === "archived" ? "finished {0}" : "moved {0}", when(p.lastMoved).replace(/^(Today|Yesterday)/, (w) => w.toLowerCase())) : tr("not started")}</span></button>
        <span className="kind">{tr("Project")}</span><span className="count num">{done}/{live_.length}</span>
        <button className="ib sm" data-a="tog" data-x={`p-${p.id}`} data-k={open ? "0" : "1"} aria-expanded={open} aria-label={tr("{0} the builds of {1}", open ? tr("Hide") : tr("Show"), p.title)}><Icon name={open ? "up" : "down"} size={18} /></button>
      </div>
      <Path kids={live_} />
      {open ? <Tree p={p} /> : null}
    </div>
  );
}
function Projects({ all }: { all: WorkProject[] }) {
  const f = (S.sub.pf ?? "open") as "open" | PStat, pass = (k: string) => (p: WorkProject) => (k === "open" ? statOf(p) !== "archived" : statOf(p) === k), shown = all.filter(pass(f)), name = FILT.find((x) => x[0] === f)![1];
  return (
    <div className="workgrid">
      <button className="pfsel" id="pfsel" data-a="pop" data-x="pfilter" aria-haspopup="menu" aria-label={tr("Showing {0}. Change", name)}>{name}<span className="num">{shown.length}</span><Icon name="down" size={14} /></button>
      <nav className="pfilter" id="pfilter" aria-label={tr("Projects by what they are doing")}>{FILT.map(([k, l]) => <button key={k} className="pf" data-a="sub" data-x="pf" data-k={k} aria-current={f === k}><span className="grow">{l}</span><span className="num">{all.filter(pass(k)).length}</span></button>)}</nav>
      <div className="stack" id="projlist">{shown.map((p) => <ProjectCard key={p.id} p={p} />)}{!shown.length && (all.length ? <p className="quiet-line">{trx("No {0} projects", f === "open" ? tr("open") : PSTAT[f].toLowerCase())}</p> : <Empty icon="work" title={tr("No projects yet.")} sub={tr("Tell {0} what you want built and it appears here.", agent(lead()).name)} />)}</div>
    </div>
  );
}
pops.pfilter = () => ({ title: tr("Show"), body: <>{FILT.map(([k, l]) => <Mi key={k} a="pf-pick" x={k} label={l} on={(S.sub.pf ?? "open") === k} />)}</> });
act["pf-pick"] = (d) => {
  S.sub.pf = d.x;
  S.pop = null;
  if (S.sheet?.type === "pop") S.sheet = null;
};

/* ── Ideas ── */
const IDEA: Record<Idea["state"], string> = { unplanned: tr("Not planned yet"), planned: tr("Planned. Waiting for your yes"), starting: tr("Starting"), started: tr("Being built"), failed: tr("It did not start"), stopped: tr("Its build was stopped"), built: tr("Built") };
function Ideas() {
  const res = ideaList();
  return (
    <Loaded res={res}>{({ ideas: list, ...cats }) => <>
      {list.length ? <Sorted list={list} in={cats} id="idealist">{(i) => <RowWith key={i.id} id={`idea-${i.id}`} lead={<Icon name="idea" size={18} />} title={i.title} sub={[i.project?.title, i.askedAt && i.state === "unplanned" ? tr("Being planned") : IDEA[i.state]].filter(Boolean).join("\u00a0· ")} a="idea-open" x={i.id} trail={<>{i.state === "started" && <Tag tone="petrol">{tr("Running")}</Tag>}{mine() && <button className="ib sm" data-a="idea-menu" data-x={i.id} aria-label={tr("More for {0}", i.title)} aria-haspopup="menu"><Icon name="more" size={16} /></button>}</>} />}</Sorted> : <p className="quiet-line">{tr("No ideas are waiting.")}</p>}
      <LeftIdeas />
      <p className="t-meta">{tr("Opening an idea shows the plan. Nothing starts until you say so.")}</p>
      <button className="btn quiet wide" data-a="idea-tell"><Icon name="plus" size={16} />{" "}{trx("Tell {0} an idea", agent(lead()).name)}</button>
    </>}</Loaded>
  );
}
/** What is not an idea any more: it became a build, or he put it away. Read only when he looks. */
function LeftIdeas() {
  const show = S.sub.ideasLeft as "built" | "away" | undefined, res = use<IdeaList & { left: Left }>(show ? "/app/ideas?all=1" : null, 60_000);
  return <>
    <div className="rowx wrap" id="ideasleft">{([["built", tr("Became builds")], ["away", tr("Put away")]] as const).map(([k, l]) => <button key={k} className="btn ghost sm" data-a="ideas-left" data-x={k} aria-expanded={show === k}>{l}<Icon name={show === k ? "up" : "down"} size={14} /></button>)}</div>
    {show ? <Loaded res={res}>{({ left }) => show === "built"
      ? <div className="list" id="ideasbuilt">{left.built.map((i) => <RowWith key={i.id} lead={<Icon name="check" size={18} />} title={i.title} sub={leafOf(i.build) ? <Under l={leafOf(i.build)!} /> : tr("Built {0}", day(`${i.build.slice(0, 4)}-${i.build.slice(4, 6)}-${i.build.slice(6, 8)}T12:00:00Z`).toLowerCase())} a="node" x={i.build} trail={<Icon name="chev" size={16} />} />)}{!left.built.length && <p className="quiet-line">{tr("None yet.")}</p>}</div>
      : <div className="list" id="ideasaway">{left.away.map((i) => <RowWith key={i.id} lead={<Icon name="idea" size={18} />} title={i.title} sub={i.why ?? tr("You put it away")} trail={mine() ? <button className="btn ghost sm" data-a="idea-back" data-x={i.id}>{tr("Bring back")}</button> : null} />)}{!left.away.length && <p className="quiet-line">{tr("Nothing is put away.")}</p>}</div>}</Loaded> : null}
  </>;
}
function IdeaPage({ id }: { id: string }) {
  const res = ideaList(), i = res.data?.ideas.find((x) => x.id === id), boss = agent(lead()).name;
  if (!res.data) return <div className="pad"><Loaded res={res}>{() => null}</Loaded></div>;
  if (!i) return <div className="pad"><Empty icon="idea" title={tr("That idea is no longer there.")} sub={tr("It was started, or put away.")} /></div>;
  const kind = <span className="kind">{trx("Idea{0}", i.project ? `\u00a0· ${i.project.title}` : "")}</span>;
  if (i.state === "unplanned") return (
    <div className="pad" id="idea">{kind}<h2 className="t-title">{i.title}</h2>{i.body && <p className="t-2 pre"><Linked text={i.body} /></p>}
      {i.plan.length > 0 && <><h3 className="label sec">{tr("First thoughts")}</h3><ol className="steps plan">{i.plan.map((t, n) => <li key={n}><span className="num">{n + 1}</span><span>{t}</span></li>)}</ol></>}
      <p className="t-2">{i.askedAt ? tr("{0} is planning this one since {1}. The plan appears here.", boss, when(i.askedAt)) : tr("{0} has not planned this one yet, so there is nothing to start.", boss)}</p>
      <button className={`btn ${i.askedAt ? "quiet" : "primary"}`} data-a="idea-say" data-x={i.id} data-k="plan">{trx("Ask {0} to plan it", boss)}</button></div>
  );
  const facts: Array<[string, React.ReactNode]> = [[tr("Who"), <span className="rowx" key="w"><Av id={i.who} size="s" />{agent(i.who).name}{i.model ? <>{tr(", on")}{" "}<Model slug={i.model} /></> : null}</span>], [tr("Cost"), i.cost ?? tr("Not worked out for this one")], [tr("Time"), i.time ?? tr("Not worked out for this one")], ...(i.touches ? [[tr("Touches"), i.touches] as [string, string]] : [])];
  const over = i.state === "starting" || i.state === "started" || i.state === "stopped";
  return (
    <div className="pad" id="idea">{kind}<h2 className="t-title">{i.title}</h2>{i.body && <p className="t-2 pre"><Linked text={i.body} /></p>}
      {i.plan.length > 0 && <><h3 className="label sec">{tr("The plan")}</h3><ol className="steps plan">{i.plan.map((t, n) => <li key={n}><span className="num">{n + 1}</span><span>{t}</span></li>)}</ol></>}
      {i.asks.length > 0 && <><h3 className="label sec">{trx("{0} needs to know", boss)}</h3><div className="stack">{i.asks.map((q, n) => <div className="setrow" id={`iq-${n}`} key={n}><b>{q.q}</b><div className="seg">{q.opts.map((o, k) => <button key={k} data-a="idea-pick" data-id={i.id} data-x={n} data-k={k} aria-selected={q.pick === k} disabled={over || !mine()}>{o}</button>)}</div></div>)}</div></>}
      <h3 className="label sec">{tr("What it takes")}</h3>
      <dl className="facts">{facts.map(([k, v]) => [<dt key={k}>{k}</dt>, <dd key={`${k}v`}>{v}</dd>])}</dl>
      {i.state === "stopped" ? <div className="done-line"><Icon name="hold" size={16} /><span><b>{tr("It was started once, and stopped.")}</b>{" "}{tr("Its build says where it stood.")}</span>{i.build && <button className="undo" data-a="node" data-x={i.build}>{tr("See the build")}</button>}</div>
        : i.state === "started" ? <div className="done-line"><Icon name="check" size={16} /><span><b>{tr("Started.")}</b>{" "}{tr("It is on the tree.")}</span>{i.build && <button className="undo" data-a="node" data-x={i.build}>{tr("Watch it")}</button>}</div>
        : i.state === "starting" ? <div className="done-line"><Icon name="clock" size={16} /><span><b>{tr("Starting.")}</b>{" "}{tr("The build opens here in about a minute.")}</span></div>
        : <>
          {i.why && <p className="form-err" role="status">{cap(i.why)}{/[.!?…]$/.test(i.why) ? "" : "."}</p>}
          <div className="rowx wrap">{mine() && <button className="btn primary" data-a="idea-go" data-x={i.id} disabled={!i.canStart}><Icon name="play" size={14} /> {i.state === "failed" ? tr("Try again") : tr("Start the build")}</button>}<button className="btn quiet" data-a="place-back">{tr("Not yet")}</button><button className="btn ghost" data-a="idea-say" data-x={i.id} data-k="change">{tr("Change the plan")}</button></div>
          <p className="t-meta">{tr("Nothing runs until you tap Start. It asks for your fingerprint, and the build then opens here so you can watch it.")}</p></>}
    </div>
  );
}
act["idea-tell"] = () => startMessage(tr("I have an idea: "), { kind: "start", id: "idea", label: tr("A new idea"), action: "ask" }, lead());
act["idea-say"] = (d) => {
  const i = ideas().find((x) => x.id === d.x);
  if (i) startMessage(d.k === "plan" ? tr("Plan this idea so I can start it: {0}", i.title) : tr("Change the plan for “{0}”: ", i.title), { kind: "idea", id: i.id, label: i.title, action: d.k as "plan" }, lead());
};
act["ideas-left"] = (d) => void (S.sub.ideasLeft = S.sub.ideasLeft === d.x ? undefined : d.x);
act["idea-back"] = async (d) => {
  await post("/app/ideas/restore", { id: d.x });
  fresh();
  toast(tr("It is back in the list"));
};
act["idea-open"] = (d) => go("work", { workTab: "ideas", idea: d.x });
const putIdea = (i: Idea) => put<IdeaList>("/app/ideas", (v) => ({ ...v, ideas: v.ideas.map((x) => (x.id === i.id ? i : x)) }));
act["idea-pick"] = async (d) => {
  const i = ideas().find((x) => x.id === d.id);
  if (!i) return;
  putIdea({ ...i, asks: i.asks.map((a, n) => (n === Number(d.x) ? { ...a, pick: Number(d.k) } : a)) });
  try {
    putIdea(await post<Idea>("/app/ideas/pick", { id: i.id, q: Number(d.x), k: Number(d.k) }));
  } catch (e) {
    putIdea(i);
    throw e;
  }
};
const rowUrl = (id: string, verb: string) => `/app/feed/rows/${encodeURIComponent(id)}/${verb}`;
const fresh = () => reload("/app/ideas", "/app/feed", "/app/builds", "/app/work-tree");
act["idea-go"] = (d) => {
  const i = ideas().find((x) => x.id === d.x);
  if (!i) return;
  finger({ title: tr("Start the build"), what: i.title, why: tr("starts paid work"), options: async () => (await post(rowUrl(i.id, "challenge"))).options, done: async (webauthn) => {
    const r = await post<{ launch: { state: string; error: string | null } }>(rowUrl(i.id, "start"), { webauthn });
    fresh();
    if (r.launch.state === "failed") throw new Error(r.launch.error ?? tr("It did not start."));
    toast(tr("{0} is starting on it.", agent(i.who).name));
    // The build's own id lands within a minute; look for it until then.
    for (const s of [4, 10, 20, 40, 70]) setTimeout(fresh, s * 1000);
  } });
};
act["idea-menu"] = (d, el) => {
  const r = el!.getBoundingClientRect();
  S.menu = { x: Math.max(8, rtl ? innerWidth - r.left - 230 : r.right - 230), y: Math.min(r.bottom + 4, innerHeight - 120), items: [{ icon: "folder", label: tr("Move or file it"), a: "sheet", x: "ideafile", d: d.x }, { icon: "trash", label: tr("Delete the idea"), a: "idea-del", x: d.x, bad: true }] };
};
sheets.ideafile = (s) => {
  const i = ideas().find((x) => x.id === s.id), all = ideaList().data, loose = all?.projects.filter((p) => !p.category) ?? [];
  const under = (p: { id: string; title: string }) => <Mi key={p.id} a="idea-file" d={i!.id} x={p.id} icon="folder" label={p.title} on={i!.project?.id === p.id} />;
  return i && all ? { title: tr("File it under"), body: <><p className="t-2">{i.title}</p><Pick list={all} on={i.category} a="idea-cat" under={(c) => {
    const list = all.projects.filter((p) => p.category === c.id);
    return list.length ? <div className="catpick-in">{list.map(under)}<Mi a="idea-file" d={i.id} x="" icon="idea" label={tr("No project yet")} on={!i.project} /></div> : null;
  }} />{loose.length ? <><h3 className="label sec">{tr("Projects not sorted yet")}</h3>{loose.map(under)}{loose.some((p) => p.id === i.project?.id) && <Mi a="idea-file" d={i.id} x="" icon="idea" label={tr("No project")} />}</> : null}</> } : null;
};
givesCategories("ideafile", "idea", () => ideaList().data);
/** The category first; its projects then stand under it, so the sheet stays. */
act["idea-cat"] = async (d) => {
  const i = ideas().find((x) => x.id === S.sheet?.id), all = ideaList().data, c = all?.categories.find((x) => x.id === d.x);
  if (!i || !c || i.category === c.id) return;
  // A project of another category would pull it back there.
  if (i.project && all!.projects.find((p) => p.id === i.project!.id)?.category !== c.id) await post("/app/ideas/file", { id: i.id, project: null });
  putIdea({ ...i, category: c.id });
  await moveTo("idea", i.id, c);
};
act["idea-file"] = async (d) => {
  S.sheet = null;
  const i = await post<Idea>("/app/ideas/file", { id: d.id, project: d.x || null });
  fresh();
  toast(i.project ? tr("Filed under {0}", i.project.title) : tr("Not under a project now"));
};
act["idea-del"] = async (d) => {
  S.menu = null;
  await post("/app/ideas/delete", { id: d.x });
  if (S.sub.idea === d.x) delete S.sub.idea;
  fresh();
  toast(tr("Idea deleted"), () => void post("/app/ideas/restore", { id: d.x }).then(fresh, (e) => toast((e as Error).message)));
};

/* ── What the team did ── */
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function Activity() {
  const back = Number(S.sub.actDay ?? 0), d = new Date(Date.now() - back * 86_400_000), res = use<{ day: string; items: Act[] }>(`/app/activity?day=${isoDay(d)}`, 60_000), who = S.sub.actWho ?? "all", m = tree().data?.counts, month = d.toLocaleDateString(LOC, { month: "long" });
  return <>
    <div className="whos" id="whos" role="tablist" aria-label={tr("Whose activity")}>{[{ id: "all", name: tr("Everyone") }, ...agents()].map((a) => <button key={a.id} role="tab" className="whoi" data-a="sub" data-x="actWho" data-k={a.id} aria-selected={who === a.id} aria-label={a.name} title={a.name}>{a.id === "all" ? <span className="av mark all"><Icon name="team" size={16} /></span> : <Av id={a.id} />}</button>)}
      <span className="t-meta grow">{who === "all" ? tr("Everyone") : agent(who).name}{"\u00a0· "}{day(d).toLowerCase()}</span>
      <button className="ib sm" data-a="act-day" data-x={back + 1} aria-label={tr("The day before")}><Icon name="back" size={16} /></button><button className="ib sm" data-a="act-day" data-x={back - 1} disabled={!back} aria-label={tr("The day after")}><Icon name="chev" size={16} /></button></div>
    <Loaded res={res}>{(v) => { const list = v.items.filter((x) => who === "all" || x.who === who); return <ol className="tline" id="tline">{list.map((x) => <li key={x.id}><Av id={x.who} size="s" />{x.card ? <span className="grow"><button className="tl-b" data-a="node" data-x={x.card}>{x.text}</button><Outs text={x.text} />{leafOf(x.card) && <Under l={leafOf(x.card)!} />}</span> : <span className="grow"><Linked text={x.text} /></span>}<time className="t-meta num">{time(x.at)}</time></li>)}{!list.length && <li className="t-meta">{trx("Nothing from {0} {1}", who === "all" ? tr("the team") : agent(who).name, day(d).toLowerCase())}</li>}</ol>; }}</Loaded>
    {m && !back && <p className="t-meta" id="month">{trx("{0} so far:", month)}{" "}{([[tr("Projects moved"), m.projectsMoved], [tr("Builds shipped"), m.buildsShipped], [tr("Fixes shipped"), m.fixesShipped], [tr("Routine runs"), m.routineRuns]] as const).map(([k, n], i) => <span key={k}>{i ? "\u00a0· " : ""}<b className="num">{n}</b> {k.toLowerCase()}</span>)}</p>}
  </>;
}
act["act-day"] = (d) => void (S.sub.actDay = Math.max(0, Number(d.x)));

/* ── One project, one piece of work ── */
const startable = (project: string) => planned(project).filter((i) => i.state === "planned" || i.state === "failed");
function ProjectPage({ id }: { id: string }) {
  const res = tree(), p = res.data?.projects.find((x) => x.id === id), boss = agent(lead()).name;
  if (!p) return <div className="pad"><Loaded res={res}>{() => <Empty icon="work" title={tr("That project is no longer on the tree.")} />}</Loaded></div>;
  const kids = allLeaves(p).map(stateOfLeaf), ready = startable(id);
  return (
    <div className="pad projpage"><span className="kind">{trx("Project\u00a0· {0}", PSTAT[statOf(p)])}</span><h2 className="t-title">{p.title}</h2>
      <dl className="facts">{p.why && <><dt>{tr("Why")}</dt><dd>{p.why}</dd></>}{p.doneWhen && <><dt>{tr("Done when")}</dt><dd>{p.doneWhen}</dd></>}<dt>{tr("What is left")}</dt><dd>{p.whatsLeft.length ? p.whatsLeft.map((k) => k.title).join("\u00a0· ") : tr("Nothing is open.")}</dd></dl>
      {p.derived && <p className="t-meta">{trx("This one was put together from the names of its builds. {0} has not filed it yet.", boss)}</p>}
      <div className="proj" id="ptree"><Path kids={kids.filter((k) => k !== "stopped")} /><Tree p={p} /></div>
      <div className="stack pacts">{mine() && ready.length > 0 && <button className="btn primary lg wide" data-a="plan-run" data-x={id}><Icon name="play" size={14} />{" "}{tr("Run what is planned")}</button>}
        <button className="btn quiet wide" data-a="about" data-x="project" data-id={id} data-k={p.title}>{trx("Ask {0} about this project", boss)}</button></div></div>
  );
}
act["plan-run"] = (d) => {
  const list = startable(d.x), ids = list.map((i) => i.id);
  if (!ids.length) return;
  finger({ title: tr("Run what is planned"), what: ids.length === 1 ? list[0].title : tr("{0} builds: {1}", ids.length, list.map((i) => i.title).join(", ")), why: tr("starts paid work"), options: async () => (await post("/app/work/plan/challenge", { ids })).options, done: async (webauthn) => {
    const r = await post<{ started: string[]; waiting: Array<{ why: string }> }>("/app/work/plan/start", { ids, webauthn });
    fresh();
    for (const s of [5, 20, 60]) setTimeout(fresh, s * 1000);
    toast(r.waiting.length ? tr("{0} started. {1}: {2}.", count(r.started.length, "build"), count(r.waiting.length, "waits", "wait"), r.waiting[0].why) : tr("Started everything that was planned."));
  } });
};
/** "Ask about this", from any page: the thing travels with the message, whatever he does to the words. */
act.about = (d) => startMessage(tr("About {0}: ", d.k), { kind: d.x, id: d.id, label: d.k, action: "ask" }, d.to || lead());

function NodePage({ id }: { id: string }) {
  const depth = S.sub.depth ?? "summary", res = use<WorkNode & { card: BuildDetail }>(`/app/work/node?id=${encodeURIComponent(id)}${depth === "log" ? "&log=1" : ""}`, 30_000), boss = agent(lead()).name;
  return <div className="pad"><Loaded res={res} n={8}>{(n) => {
    const c = n.card, need = needOf(c, c.runs.at(-1)?.build ?? c.id), last = c.runs.at(-1);
    const s: State = n.stop?.replaced ? "done" : n.paused ? "paused" : n.state === "ready" ? "needs" : n.state === "review" ? "review" : n.run ? "working" : c.section === "queued" ? "mapped" : c.section === "stuck" ? (last?.state === "abandoned" ? "stopped" : "waiting") : last?.state === "abandoned" || last?.state === "failed" ? "stopped" : "done";
    const said = c.timeline.filter((t) => t.counted).flatMap((t) => t.entries.map((e) => ({ ...e, run: t.run }))), steps = c.steps, at = steps?.findIndex((x) => x.state !== "done") ?? -1, passed = c.checks;
    const plan = ideas().find((i) => i.build && c.runs.some((r) => r.build === i.build)) ?? null, row = use<FeedView>(s === "mapped" && mine() ? "/app/feed" : null).data?.rows.find((r) => r.card === c.id);
    const word = n.stop?.replaced ? n.stop.why : s === "done" ? (c.close_note ?? said.find((e) => e.finished)?.finished ?? tr("Finished.")) : s === "paused" ? tr("Paused. Nothing is lost, and it goes on from where it stopped.") : c.now?.text ? `${steps && at >= 0 ? tr("Step {0} of {1}. ", at + 1, steps.length) : ""}${c.now.text}` : said[0]?.finished ?? tr("It has not reported yet.");
    return <>
      <span className="kind">{[n.project?.title, n.kind === "fix" ? tr("Fix") : tr("Build"), n.short].filter(Boolean).join("\u00a0· ")}</span>
      <h2 className="t-title">{c.title}</h2>
      <div className="rowx"><Av id={last?.agent ?? lead()} size="s" />{last?.agent !== "" && <span>{agent(last?.agent ?? lead()).name}</span>}<Tag tone={WORDS[s][1]}>{WORDS[s][0]}</Tag></div>
      <dl className="facts">{(n.why ?? n.project?.why) && <><dt>{tr("Why")}</dt><dd>{n.why ?? n.project?.why}</dd></>}{n.model && <><dt>{tr("Model")}</dt><dd><Model slug={n.model} /></dd></>}<dt>{tr("Started")}</dt><dd>{when(c.opened_at)}{day(c.opened_at) === when(c.opened_at) ? `, ${time(c.opened_at)}` : ""}</dd>{passed && <><dt>{tr("Checks")}</dt><dd className="num">{trx("{0} of {1} passed", passed.passed, passed.total)}</dd></>}{plan?.cost && <><dt>{tr("Cost")}</dt><dd>{plan.cost}</dd></>}{s === "stopped" && n.stop && <><dt>{tr("Why it stopped")}</dt><dd id="nd-stop">{n.stop.why}</dd>{n.stop.hold && <><dt>{tr("Note left on it")}</dt><dd id="nd-hold" className="pre"><Linked text={n.stop.hold} /></dd></>}</>}</dl>
      {need && <NeedCard n={need} ctx="nd" />}
      {s !== "mapped" && <><Seg name="depth" first="summary" tabs={[["summary", "In short"], ["steps", "Steps"], ...(mine() ? [["log", "Raw log"] as [string, string]] : [])]} />
        {depth === "summary" ? <div className="card" id="nd-short">{steps ? <div className={`bar${s === "done" ? " ok" : ""}`}><i style={{ "--v": `${Math.round((s === "done" ? 1 : Math.max(0, at) / steps.length) * 100)}%` } as React.CSSProperties} /></div> : null}<p><Linked text={word} /></p><FileCards text={word} />{said[0] && s !== "done" && <p className="t-meta">{trx("Last word {0}", when(said[0].at))}</p>}</div>
          : depth === "steps" ? (steps ? <ol className="steps">{steps.map((x, i) => <li key={i} className={x.state === "done" ? "done" : i === at ? "now" : ""}>{x.state === "done" ? <Icon name="check" size={14} /> : <i className="dot" />}<span>{x.label}</span></li>)}</ol>
            : <ol className="steps" id="nd-steps">{[...said].reverse().filter((e) => e.finished).map((e, i) => <li key={i} className={e.kind === "failed" ? "" : "done"}><Icon name={e.kind === "failed" ? "alert" : "check"} size={14} /><span><Linked text={e.finished!} /><small className="t-meta">{when(e.at)}</small></span></li>)}{n.run && c.now && !n.paused && <li className="now"><i className="dot" /><span><Linked text={c.now.text} /></span></li>}{!said.some((e) => e.finished) && !c.now && <li><i className="dot" /><span>{tr("It has not reported a step yet.")}</span></li>}</ol>)
          : <pre className="code" id="nd-log">{n.log?.join("\n") || tr("The log is empty.")}</pre>}</>}
      <div className="rowx wrap">
        {mine() && n.run && (n.paused ? <button className="btn primary" data-a="node-do" data-x={c.id} data-k="resume"><Icon name="play" size={14} />{" "}{tr("Resume")}</button> : <button className="btn quiet" data-a="node-do" data-x={c.id} data-k="pause"><Icon name="hold" size={16} />{" "}{tr("Pause")}</button>)}
        {mine() && n.run && <button className="btn danger" data-a="node-stop" data-x={c.id}>{tr("Stop")}</button>}
        {row?.start?.brief && <button className="btn primary" data-a="row-start" data-x={row.id} data-k={c.title} disabled={!row.start.ok} title={row.start.why ?? undefined}><Icon name="play" size={14} />{" "}{tr("Start now")}</button>}
        {s === "done" ? <button className="btn quiet" data-a="node-fix" data-x={c.id} data-k={c.title}><Icon name="plus" size={16} />{" "}{tr("Add a fix")}</button> : s === "stopped" ? <button className="btn quiet" data-a="node-again" data-x={c.id} data-k={c.title}><Icon name="repeat" size={16} />{" "}{tr("Start it again")}</button> : null}
        <button className="btn quiet" data-a="about" data-x="build" data-id={c.id} data-k={c.title}>{trx("Ask {0} about this", boss)}</button>
      </div>
      {row?.start && !row.start.ok && row.start.why && <p className="t-meta">{cap(row.start.why)}.</p>}
      {s === "mapped" && !row?.start?.brief && <p className="t-meta">{trx("It has no plan behind it yet. Ask {0} to plan it.", boss)}</p>}
    </>;
  }}</Loaded></div>;
}
act.node = (d) => go("work", { [d.k === "project" ? "project" : "node"]: d.x });
act["node-fix"] = (d) => startMessage(tr("One fix on {0}: ", d.k), { kind: "build", id: d.x, label: d.k, action: "fix" }, lead());
/** Not a fix: the agent gets why it stopped and the note left on it, and goes on from there. */
act["node-again"] = (d) => startMessage(tr("Start “{0}” again, from where it stopped. ", d.k), { kind: "build", id: d.x, label: d.k, action: "again" }, lead());
act["row-start"] = (d) => finger({ title: tr("Start the build"), what: d.k, why: tr("starts paid work"), options: async () => (await post(rowUrl(d.x, "challenge"))).options, done: async (webauthn) => {
  await post(rowUrl(d.x, "start"), { webauthn });
  fresh();
  toast(tr("Starting. It opens here in about a minute."));
  for (const s of [5, 20, 60]) setTimeout(fresh, s * 1000);
} });
const SAID = { pause: tr("Paused. It stops where it is, and nothing is lost."), resume: tr("It is going again."), stop: tr("Stopped. What it made so far is kept.") };
act["node-do"] = async (d) => {
  await post("/app/work/act", { id: d.x, do: d.k });
  reload("/app/work", "/app/builds", "/app/needs", "/app/feed");
  toast(SAID[d.k as "pause"]);
};
act["node-stop"] = (d) => confirm({ title: tr("Stop this work?"), body: tr("The builder closes. What it made so far is kept, and it can be started again."), yes: tr("Stop it"), bad: true, run: () => act["node-do"]({ x: d.x, k: "stop" }) });

function Work() {
  if (S.sub.project) return <ProjectPage id={S.sub.project} />;
  if (S.sub.node) return <NodePage id={S.sub.node} />;
  if (S.sub.idea) return <IdeaPage id={S.sub.idea} />;
  const tab = S.sub.workTab ?? "projects", res = tree(), b = board().data, kids = (res.data?.projects ?? []).flatMap(allLeaves), run = b?.sections.moving.length ?? kids.filter((k) => k.state === "running").length, him = kids.filter((k) => stateOfLeaf(k) === "needs").length, plans = ideas().filter((i) => i.state === "planned").length;
  return (
    <div className="pad">
      <Hero over={tr("Right now")} fig={res.data || b ? run : "–"} unit={tr("running")} under={tr("{0}. {1} planned", him ? tr("{0} {1} on you", count(him, "piece"), him === 1 ? tr("waits") : tr("wait")) : tr("Nothing waits on you"), plans)} />
      <Seg name="workTab" first="projects" tabs={[["projects", "Projects"], ["ideas", "Ideas"], ["activity", "Activity"]]} />
      {tab === "projects" ? <Loaded res={res} n={7}>{(t) => <Projects all={t.projects} />}</Loaded> : tab === "ideas" ? <Ideas /> : <Activity />}
    </div>
  );
}
places.work = {
  title: tr("Work"),
  on: () => can("tree"),
  back: () => (S.sub.node || S.sub.idea || S.sub.project ? tr("Work") : ""),
  reading: () => { const n = running().length; return n ? [tr("{0} running", n), "petrol", n] : [tr("Quiet"), ""]; },
  view: Work,
};
