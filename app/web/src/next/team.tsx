/** Team: who is here, what each thinks on and sounds like, where they work, and what they did before. */
import { copyText } from "../lib/messageActions";
import { getState } from "../store";
import { alerts, setAlerts } from "./alerts";
import { S, act, cap, closeSheet, count, openSheet, places, render, sheets, startMessage, toast, when } from "./core";
import { Crumbs } from "./files";
import { Icon } from "./icons";
import { Words } from "./message";
import { post, put, reload, use } from "./net";
import { Av, Brand, Empty, Loaded, Row, StateTag, Switch, confirm, stateOf } from "./parts";
import { ModelRows } from "./menus";
import { agent, agents, lead, putAgent, setup } from "./setup";
import { tr, trx } from "./tr";

/* ── The page ── */
const callable = (id: string) => getState().voiceBots.includes(id);
function List() {
  return (
    <div className="pad">
      <div className="list" id="teamlist">{agents().map((a) => (
        <div className="row" id={`ag-${a.id}`} key={a.id}>
          <button className="rowx grow" data-a="sub" data-x="agent" data-k={a.id} style={{ textAlign: "start" }}><Av id={a.id} size="l" /><span className="grow"><b>{a.name}</b><span className="t-meta">{a.role}</span></span></button>
          <StateTag st={stateOf(a.id)} />
          <button className="ib" data-a="chat" data-x={a.id} aria-label={tr("Message {0}", a.name)} title={tr("Message")}><Icon name="reply" size={18} /></button>
          {callable(a.id) && <button className="ib" data-a="call-agent" data-x={a.id} aria-label={tr("Call {0}", a.name)} title={tr("Call")}><Icon name="call" size={18} /></button>}
        </div>
      ))}</div>
      {agents().length > 1 && <p className="t-meta lead">{trx("Most things reach the team through {0}. You can still talk to anyone directly.", agent(lead()).name)}</p>}
    </div>
  );
}
interface Folders { enabled: boolean; root: string | null; pin: string | null }
const folderUrl = (id: string) => `/app/folders/status?bot=${encodeURIComponent(id)}`;
const Who = ({ id }: { id: string }) => {
  const a = agent(id), s = setup(), admin = !!s?.user.admin, prefs = alerts().data?.settings, f = use<Folders>(admin && folderUrl(id)).data;
  const mine = (s?.brains ?? []).filter((b) => a.brains.includes(b.id)), cur = mine.find((b) => b.id === a.brain), group = S.sub.voices ?? a.voices.find((g) => g.voices.includes(a.voice))?.label ?? a.voices[0]?.label;
  return (
    <div className="pad">
      <div className="agent-hero"><Av id={id} size="xl" /><div><h2 className="t-title">{a.name}</h2><p className="t-2">{a.role}</p><StateTag st={stateOf(id)} /></div></div>
      <div className="rowx"><button className="btn primary" data-a="chat" data-x={id}>{tr("Message")}</button>{callable(id) && <button className="btn quiet" data-a="call-agent" data-x={id}><Icon name="call" size={16} />{" "}{tr("Call")}</button>}</div>
      {admin && <>
        <h2 className="label sec">{tr("Thinks on")}</h2>
        <div className="seg" role="group" aria-label={tr("What {0} thinks on", a.name)}>{mine.map((b) => <button key={b.id} data-a="brain" data-x={id} data-k={b.id} aria-selected={a.brain === b.id}><Brand id={b.id} /> {b.label}</button>)}</div>
        <div className="chips">{cur && <ModelRows list={cur.models} cur={a.value} row={(m) => <button key={m.value} className={`chip${a.value === m.value ? " on" : ""}`} aria-pressed={a.value === m.value} data-a="pick-model" data-x={m.value} data-k={id}><Brand id={cur.id} /> {m.label}</button>} />}</div>
        {a.voices.length > 0 && <>
          <h2 className="label sec">{tr("Voice")}</h2>
          {a.voices.length > 1 && <div className="seg sm">{a.voices.map((g) => <button key={g.label} data-a="sub" data-x="voices" data-k={g.label} aria-selected={g.label === group}>{g.label}</button>)}</div>}
          <div className="chips">{a.voices.find((g) => g.label === group)?.voices.map((v) => <button key={v} className={`chip${a.voice === v ? " on" : ""}`} aria-pressed={a.voice === v} data-a="voice" data-x={id} data-k={v}>{v}</button>)}</div>
          <p className="t-meta">{tr("Read aloud and calls use this voice.")}</p>
        </>}
      </>}
      <div className="list">
        {prefs && <Row title={tr("Alerts from {0}", a.name)} sub={tr("When {0} replies or needs you", a.name)} trail={<Switch a="agent-notify" x={id} on={prefs.perAgent[id] !== false} label={tr("Alerts from {0}", a.name)} />} />}
        {f?.enabled && <Row title={tr("Working folder")} sub={f.pin === null ? tr("Automatic. {0} picks the right one.", a.name) : f.pin ? `${f.root} / ${f.pin.split("/").join(" / ")}` : f.root} a="folder-pick" x={id} />}
        {admin && <Row title={tr("Who {0} is", a.name)} sub={tr("Ask {0} to change it", agent(lead()).name)} a="agent-change" x={id} />}
        {admin && <Row title={tr("Past sessions")} sub={tr("Read earlier work, word for word")} a="sessions" x={id} />}
        <Row title={tr("Start fresh")} sub={tr("Clears the working memory of this conversation. Your messages stay.")} a="fresh" x={id} />
      </div>
    </div>
  );
};
places.team = {
  title: tr("Team"),
  view: () => (S.sub.agent && agents().some((a) => a.id === S.sub.agent) ? <Who id={S.sub.agent} /> : <List />),
  back: () => (S.sub.agent ? agent(S.sub.agent).name : ""),
  reading: () => {
    const n = agents().filter((a) => ["working", "answering", "has"].includes(stateOf(a.id))).length;
    return n ? [tr("{0} working", n), "gold"] : ["", ""];
  },
};
act.brain = (d) => {
  const a = agent(d.x), b = setup()?.brains.find((x) => x.id === d.k);
  if (!b || a.brain === b.id) return;
  if (!b.ready || !b.models.length) return toast(b.why ?? tr("{0} is not ready here.", b.label));
  return act["pick-model"]({ x: b.models[0].value, k: d.x });
};
act.voice = async (d) => {
  const was = agent(d.x).voice;
  if (was === d.k) return;
  putAgent(d.x, { voice: d.k });
  try {
    await post("/ui/settings", { bot: d.x, voice: d.k });
    toast(tr("{0} speaks as {1} from now on.", agent(d.x).name, d.k));
  } catch (e) {
    putAgent(d.x, { voice: was });
    throw e;
  } finally {
    reload("/app/setup");
  }
};
act["agent-notify"] = (d) => setAlerts({ perAgent: { [d.x]: alerts().data?.settings.perAgent[d.x] === false } });
act["agent-change"] = (d) => startMessage(tr("Change who {0} is: ", agent(d.x).name), { kind: "agent", id: d.x, label: agent(d.x).name, action: "change" }, lead());
act.fresh = (d) => {
  const all = d.x === "all", name = all ? "" : agent(d.x).name;
  confirm({
    title: tr("Start fresh?"), yes: tr("Start fresh"), body: tr("{0} is cleared. Your messages and files stay, and what the team keeps for good stays too.", all ? tr("Everyone’s working memory of your conversations") : tr("{0}’s working memory of this conversation", name)),
    run: async () => {
      const r = await post<{ done: string[]; busy: string[] }>("/app/session/fresh", { bot: d.x });
      toast(r.busy.length ? tr("Done, but {0} is in the middle of an answer. Try that one again after.", r.busy.map((b) => agent(b).name).join(tr(" and "))) : all ? tr("Everyone starts fresh with your next message.") : tr("{0} starts fresh with your next message.", name));
    },
  });
};

/* ── Where an agent puts new work ── */
interface Dir { path: string; name: string; hasChildren?: boolean }
act["folder-pick"] = (d) => openSheet("workfolder", { id: d.x, at: use<Folders>(folderUrl(d.x)).data?.pin ?? "" });
sheets.workfolder = (s) => {
  const st = use<Folders>(folderUrl(s.id)).data, res = use<{ folders: Dir[] }>(`/app/folders?parent=${encodeURIComponent(s.at)}`), a = agent(s.id);
  return {
    title: tr("Working folder"),
    body: <>
      <p className="t-meta">{trx("Where {0} puts new files and work from this conversation. What is already made stays where it is.", a.name)}</p>
      <Crumbs path={s.at} go="wf-to" root={st?.root ?? tr("All folders")} />
      <Loaded res={res} n={4}>{(v) => (v.folders.length ? <div className="list flush" id="wflist">{v.folders.map((f) => <Row key={f.path} lead={<Icon name="folder" size={18} />} title={f.name} a="wf-to" x={f.path} />)}</div> : <p className="quiet-line">{tr("No folders inside this one.")}</p>)}</Loaded>
      <form className="rowx" onSubmit={(e) => { e.preventDefault(); void act["wf-new"]({}); }}><input className="field grow" id="wf-name" placeholder={tr("New folder here")} aria-label={tr("Name of a new folder")} autoComplete="off" /><button className="btn quiet" type="submit">{tr("Add")}</button></form>
      {s.error && <p className="form-err" role="alert">{s.error}</p>}
    </>,
    foot: <><button className="btn quiet" data-a="wf-set" data-x="auto">{tr("Automatic")}</button><button className="btn primary" data-a="wf-set" data-x="this">{tr("Use this folder")}</button></>,
  };
};
act["wf-to"] = (d) => void Object.assign(S.sheet!, { at: d.x, error: "" });
act["wf-new"] = async () => {
  const s = S.sheet!, box = document.getElementById("wf-name") as HTMLInputElement, name = box.value.trim();
  if (!name) return;
  try {
    const r = await post<{ path: string }>("/app/folders", { parent: s.at, name });
    box.value = "";
    reload("/app/folders?");
    Object.assign(s, { at: r.path, error: "" });
  } catch (e) {
    s.error = (e as Error).message;
  }
  render();
};
act["wf-set"] = async (d) => {
  const s = S.sheet!, path = d.x === "auto" ? null : s.at, r = await post<{ pin: string | null }>("/app/folders/pin", { bot: s.id, path });
  put<Folders>(folderUrl(s.id), (v) => ({ ...v, pin: r.pin }));
  closeSheet();
  toast(path === null ? tr("{0} picks the folder again.", agent(s.id).name) : tr("New work from this conversation goes to {0}.", path || tr("the top folder")));
};

/* ── What was done before, word for word ── */
interface Past { session_id: string; agent: string | null; started_at: string | null; episode_name: string | null; summary: string | null; message_count: number | null; has_md: boolean; has_jsonl: boolean }
act.sessions = (d) => openSheet("sessions", { who: d.x ?? "", q: "", n: 30 });
const nameOf = (p: Past) => p.episode_name || p.summary?.split(/[.\n]/)[0].slice(0, 90) || tr("A session");
sheets.sessions = (s) => {
  const res = use<Past[]>("/app/sessions/index"), q = String(s.q).toLowerCase();
  return {
    title: s.who ? tr("Past sessions with {0}", agent(s.who).name) : tr("Past sessions"), wide: true, tall: true,
    body: <>
      <input className="field" id="ses-q" placeholder={tr("Find a session")} aria-label={tr("Find a session")} autoComplete="off" value={s.q} onChange={(e) => { Object.assign(s, { q: e.target.value, n: 30 }); render(); }} />
      <Loaded res={res} n={6}>{(all) => {
        const hits = all.filter((p) => p.session_id && (p.has_md || p.has_jsonl) && (!s.who || p.agent === s.who) && (!q || `${p.episode_name} ${p.summary} ${p.agent}`.toLowerCase().includes(q))).sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""));
        if (!hits.length) return <Empty icon="clock" title={q ? tr("No session matches that.") : tr("No past sessions yet.")} />;
        return <><div className="list flush" id="seslist">{hits.slice(0, s.n).map((p) => <Row key={p.session_id} title={nameOf(p)} sub={`${p.started_at ? when(p.started_at) : tr("Earlier")}\u00a0· ${cap(p.agent ?? "")}${p.message_count ? `\u00a0· ${count(p.message_count, "message")}` : ""}`} a="session-open" x={p.session_id} />)}</div>
          {hits.length > s.n && <button className="btn quiet wide" data-a="ses-more">{trx("Show more, {0} left", hits.length - s.n)}</button>}</>;
      }}</Loaded>
    </>,
  };
};
act["ses-more"] = () => void (S.sheet!.n += 60);
act["session-open"] = (d) => openSheet("session", { id: d.x, from: S.sheet });
/** Where only the raw log was kept: who said what, without the machinery. */
function fromLog(jsonl: string): string {
  const out: string[] = [];
  for (const line of jsonl.split("\n")) {
    try {
      const e = JSON.parse(line), m = e.message ?? e, role = m.role ?? e.role, c = m.content ?? e.text;
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x: { type?: string }) => x?.type === "text").map((x: { text: string }) => x.text).join("\n") : "";
      if (text.trim() && (role === "user" || role === "assistant")) out.push(`**${role === "user" ? tr("You") : tr("The team")}**\n\n${text.trim()}`);
    } catch {
      /* a cut line */
    }
  }
  return out.join("\n\n");
}
const transcript = (id: string) => use<{ md: string | null; jsonl: string | null }>(`/app/sessions/transcript?id=${encodeURIComponent(id)}`);
const wordsOf = (v: { md: string | null; jsonl: string | null }) => v.md ?? (v.jsonl ? fromLog(v.jsonl) : "");
const PAGE = 60_000;
sheets.session = (s) => {
  const p = use<Past[]>("/app/sessions/index").data?.find((x) => x.session_id === s.id), res = transcript(s.id), n = s.shown ?? PAGE;
  return {
    title: p ? nameOf(p) : tr("A session"), wide: true, tall: true,
    body: <Loaded res={res} n={8}>{(v) => {
      const t = wordsOf(v);
      return t ? <><Words text={t.slice(0, n)} id="session-words" />{t.length > n && <button className="btn quiet wide" data-a="session-more">{trx("Read on, {0}% shown", Math.round((n / t.length) * 100))}</button>}</> : <Empty icon="file" title={tr("Its words were not kept.")} />;
    }}</Loaded>,
    foot: <><button className="btn quiet" data-a="session-back">{tr("Back")}</button><button className="btn primary" data-a="session-copy" data-x={s.id}><Icon name="copy" size={16} />{" "}{tr("Copy")}</button></>,
  };
};
act["session-more"] = () => void (S.sheet!.shown = (S.sheet!.shown ?? PAGE) + PAGE);
act["session-back"] = () => void (S.sheet = S.sheet?.from ? { ...S.sheet.from, out: false } : null);
act["session-copy"] = async (d) => {
  const v = transcript(d.x).data, t = v && wordsOf(v);
  toast(t && (await copyText(t)) ? tr("Copied, all of it.") : tr("There was nothing to copy."));
};
