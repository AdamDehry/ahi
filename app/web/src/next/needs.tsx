/** What waits on him: one list from the gateway (GET /app/needs), one card, the same answers everywhere it shows. */
import { webauthn } from "../lib/feed";
import { fingerprintError } from "../lib/review";
import { flushOutbox } from "../lib/outbox";
import { actions, getState } from "../store";
import type { Need, NeedList } from "../../../src/app-next/shapes";
import { S, act, bioName, buzz, closeSheet, go, onLeave, onUserLeaves, render, sheets, startMessage, time, toast, when } from "./core";
import { FileCards, Linked } from "./addresses";
import { Icon } from "./icons";
import { post, reload, use } from "./net";
import { Av, Dots, Mi, field } from "./parts";
import { agent, agents, can, lead, whenReady } from "./setup";
import { said, tr } from "./tr";

export type { Need, NeedList };
const NONE: NeedList = { open: [], later: [], done: [], restEnds: null, restName: null };
export const needList = () => use<NeedList>(`/app/needs?form=${S.form}`);
const list = () => needList().data ?? NONE;
/** What he answered from here stays where it was, as the line that says what happened, until he leaves. */
const answered = new Map<string, { n: Need; busy: boolean; since: number }>();
onUserLeaves(() => answered.clear());
/** A list read this soon after an answer may have been on its way before it: it proves nothing was taken back. */
const LAG_MS = 1500;

export const openNeeds = () => list().open.filter((n) => !n.quiet && !answered.has(n.id));
export const finished = () => list().open.filter((n) => n.review && !answered.has(n.id));
export const who = (n: Need) => (agents().some((a) => a.id === n.from) ? n.from : lead());
/** For one conversation: the open ones that agent asked, and what he just answered. */
export const needsOf = (bot: string) => withAnswered(list().open.filter((n) => !n.quiet)).filter((n) => who(n) === bot);
/** An open list with the ones just answered still in their place. */
export function withAnswered(open: Need[]): Need[] {
  const now = list(), read = needList().at, ids = new Set(open.map((n) => n.id)), lines: Need[] = [];
  for (const [id, a] of answered) {
    const settled = a.busy ? a.n : (now.done.find((n) => n.id === id) ?? now.later.find((n) => n.id === id));
    if (settled) lines.push(settled);
    else if (ids.has(id) && read >= a.since + LAG_MS) answered.delete(id); // taken back: open again
    else if (ids.has(id)) lines.push({ ...a.n, state: "later", result: a.n.result ?? tr("One moment") });
  }
  return [...open.filter((n) => !answered.has(n.id)), ...lines].sort((a, b) => a.at.localeCompare(b.at));
}
export const forgetAnswered = (id?: string) => void (id ? answered.delete(id) : answered.clear());
onLeave(() => forgetAnswered());
const find = (id: string): Need | undefined => [...list().open, ...list().later].find((n) => n.id === id) ?? answered.get(id)?.n;

const why = (bio: string) => tr("Asks for your {0} because it {1}.", bioName(), bio);
export function NeedCard({ n, ctx }: { n: Need; ctx: string }) {
  const id = `need-${ctx}-${n.id.replace(/\W/g, "-")}`, a = agent(who(n)), key = `pl-${n.id}${ctx}`, open = !!S.sub[key];
  if (n.state !== "open") return (
    <div className="done-line" id={id}><Icon name={n.state === "done" ? "check" : n.state === "no" ? "x" : "clock"} size={16} /><span><b>{n.result ?? (n.until === "desk" ? tr("Waits until you are at your desk") : n.until ? tr("Comes back {0}{1}", when(n.until), when(n.until).includes(":") ? "" : `, ${time(n.until)}`) : tr("Held until you say"))}</b>{"\u00a0· "}{n.title}</span>{(n.canUndo || n.state === "later") && <button className="undo" data-a="need-undo" data-x={n.id}>{tr("Undo")}</button>}</div>
  );
  const busy = answered.get(n.id)?.busy;
  const top = (
    <div className="top"><Av id={a.id} size="s" /><span className="state gold">{a.name} {n.kind === "question" ? tr("asks") : tr("needs your yes")}</span><span className="t-meta">{n.biz}</span>
      {!busy && <button className="ib" data-a="sheet" data-x="needmore" data-id={n.id} aria-label={tr("More choices")} aria-haspopup="dialog"><Icon name="more" /></button>}</div>
  );
  if (busy) return <div className="card" id={id}>{top}<h3>{said(n.title)}</h3><span className="state">{tr("One moment")}<Dots /></span></div>;
  if (n.kind === "question") return (
    <div className="card ask" id={id}>{top}<h3>{said(n.title)}</h3><p><Linked text={n.body} /></p><FileCards text={n.body} />
      {choices(n.body).length > 1 && <div className="chips">{choices(n.body).map((c) => <button key={c} className="chip" data-a="need-pick" data-x={n.id} data-k={c}>{c}</button>)}</div>}
      <div className="card-acts"><button className="btn primary" data-a="sheet" data-x="else" data-id={n.id}>{tr("Answer")}</button><button className="btn quiet" data-a="sheet" data-x="snooze" data-id={n.id}>{tr("Not now")}</button>{n.card && <button className="fold solo" data-a="node" data-x={n.card}><Icon name="work" size={14} />{" "}{tr("See the work")}</button>}</div>
    </div>
  );
  return (
    <div className="card ask" id={id}>{top}<h3>{said(n.title)}</h3><p className="pre"><Linked text={n.body} /></p><FileCards text={n.payload.map(([, v]) => v).concat(n.body).join("\n")} />
      {n.conseq && <p className="conseq"><Linked text={n.conseq} /></p>}
      <div className="card-acts">
        <button className="btn primary" data-a="need-yes" data-x={n.id} title={n.bio ? why(n.bio) : undefined}>{n.bio && <Icon name="finger" size={18} />}{n.action}</button>
        <button className="btn quiet" data-a="sheet" data-x="snooze" data-id={n.id}>{tr("Not now")}</button>
        {n.money && <button className="btn quiet" data-a="need-money" data-x={n.money}>{n.money === "banks" ? tr("Open Banks") : tr("Open Accounts")}</button>}
        {n.payload.length > 0 && <button className="fold" data-a="tog" data-x={key} aria-expanded={open}><Icon name={open ? "up" : "down"} size={14} /> {open ? tr("Hide the details") : tr("Exactly what happens")}</button>}
      </div>
      {open && <dl className="payload">{n.payload.map(([k, v]) => [<dt key={k}>{k}</dt>, <dd key={`${k}v`} className="pre"><Linked text={v} whole /></dd>])}</dl>}
    </div>
  );
}

act["need-money"] = (d) => go("money", { moneyTab: d.x! });

/* ── Answers ── */
async function send(id: string, answer: "yes" | "no", proof?: unknown): Promise<void> {
  const n = find(id);
  if (!n || answered.get(id)?.busy) return;
  answered.set(id, { n, busy: true, since: Date.now() });
  render();
  try {
    await post("/app/needs/answer", { id, answer, webauthn: proof });
    buzz(10);
  } catch (e) {
    answered.delete(id);
    throw e;
  } finally {
    reload("/app/needs", "/app/work", "/app/builds");
    // The line shows once the list has said so.
    setTimeout(() => { const a = answered.get(id); if (a) Object.assign(a, { busy: false, since: Date.now() }); render(); }, 350);
  }
}
/** Ask for the fingerprint, then do `done` with the proof. The circle is his own tap, which is what a phone needs to open it. */
export function finger(o: { title?: string; what: string; why?: string; options: () => Promise<unknown>; done: (proof: unknown) => Promise<unknown> }): void {
  const s: Record<string, any> = { type: "bio", o };
  S.menu = S.pop = null;
  S.sheet = s as typeof S.sheet;
  o.options().then((v) => (s.options = v), (e) => (s.error = (e as Error).message)).finally(render);
}
sheets.bio = (s) => {
  const { o, stage, error, options } = s, how = { ios: tr("Look at your phone"), android: tr("Touch the fingerprint sensor"), mac: tr("Touch the Touch ID key"), win: tr("Look at the camera or use your PIN") }[S.os];
  return {
    title: o.title ?? tr("Confirm it is you"), lock: stage === "reading" || stage === "ok",
    body: <div className={`bio ${stage ?? ""}`} id="bio"><b>{o.what}</b>{o.why && <p className="t-meta">{why(o.why)}</p>}<button className="pad" data-a="bio-go" disabled={!options || !!stage} aria-label={tr("Confirm with {0}", bioName())}><Icon name={stage === "ok" ? "check" : "finger"} size={44} /></button>{error ? <p className="form-err" role="alert">{error}</p> : <b>{stage === "ok" ? tr("Confirmed") : stage === "reading" ? tr("Checking") : options ? how : tr("One moment")}</b>}</div>,
    foot: stage ? undefined : <button className="btn quiet" data-a="sheet-close">{tr("Cancel")}</button>,
  };
};
act["bio-go"] = async () => {
  const s = S.sheet;
  if (s?.type !== "bio" || !s.options || s.stage) return;
  s.stage = "reading";
  s.error = "";
  try {
    const proof = await webauthn.start({ optionsJSON: s.options });
    await s.o.done(proof);
    s.stage = "ok";
    buzz(10);
    setTimeout(() => S.sheet === s && closeSheet(), 650);
  } catch (e) {
    s.stage = undefined;
    s.error = (e as Error).name === "HttpError" || (e as { status?: number }).status !== undefined ? (e as Error).message : fingerprintError(e, "approved");
    // A used challenge is no good twice.
    s.options = null;
    s.o.options().then((v: unknown) => (s.options = v), () => {}).finally(render);
  }
};
act["need-yes"] = (d) => {
  const n = find(d.x);
  if (!n) return reload("/app/needs");
  if (!n.bio) return send(n.id, "yes");
  finger({ what: n.title, why: n.bio, options: async () => (await post("/app/needs/challenge", { id: n.id })).options, done: (proof) => send(n.id, "yes", proof) });
};
act["need-no"] = (d) => ((S.sheet = null), send(d.x, "no"));
act["need-undo"] = async (d) => {
  await post("/app/needs/undo", { id: d.x });
  answered.delete(d.x);
  reload("/app/needs");
  toast(tr("Undone"));
};
const put = async (id: string, until: string | null, said: string) => {
  const n = find(id);
  S.sheet = null;
  await post("/app/needs/later", { id, until });
  if (n) answered.set(id, { n: { ...n, result: said }, busy: false, since: Date.now() });
  reload("/app/needs");
  toast(said, () => void act["need-undo"]({ x: id }));
};
act["need-snooze"] = (d) => put(d.x, d.k, d.said);
act["need-hold"] = (d) => put(d.x, null, "Held until you say. It is under Review, in Holding.");

const at = (days: number, h: number) => {
  const t = new Date();
  t.setDate(t.getDate() + days);
  t.setHours(h, 0, 0, 0);
  return t;
};
sheets.snooze = (s) => {
  const n = find(s.id);
  if (!n) return null;
  const now = new Date(), l = list(), tonight = at(0, 20), rest = l.restEnds ? new Date(l.restEnds) : null;
  const opts: Array<[string, string, string] | null> = [
    now < new Date(tonight.getTime() - 3_600_000) ? [tr("Tonight, 8:00 PM"), "clock", tonight.toISOString()] : null,
    [tr("Tomorrow morning, 9:00 AM"), "sun", at(now.getHours() < 4 ? 0 : 1, 9).toISOString()],
    rest ? [tr("After {0}, {1}", l.restName, time(rest)), "moon", rest.toISOString()] : null,
    S.form === "phone" ? [tr("When I am at my desk"), "laptop", "desk"] : null,
  ];
  return {
    title: tr("Not now"),
    body: <><p className="t-2">{n.title}</p>
      {opts.map((o) => o && <button key={o[0]} className="mi" data-a="need-snooze" data-x={n.id} data-k={o[2]} data-said={o[2] === "desk" ? tr("It comes back when you open AHI on a computer") : tr("It comes back: {0}", o[0].toLowerCase().replace(/ (am|pm)/, (m) => m.toUpperCase()))}><Icon name={o[1]} size={18} /><span className="grow">{o[0]}</span></button>)}
      <div className="sep" /><button className="mi" data-a="need-hold" data-x={n.id}><Icon name="hold" size={18} /><span className="grow">{tr("Hold it until I say")}</span></button>
      {n.kind === "approve" && <button className="mi bad" data-a="need-no" data-x={n.id}><Icon name="x" size={18} /><span className="grow">{tr("No, do not do this")}</span></button>}</>,
  };
};
sheets.needmore = (s) => {
  const n = find(s.id);
  return n ? {
    title: n.title,
    body: <>
      {n.card && <Mi a="node" x={n.card} icon="work" label={tr("See the work behind this")} />}
      <Mi a="need-ask" x={n.id} icon="reply" label={tr("Ask {0} about this", agent(lead()).name)} />
      {n.bio && <div className="mi" style={{ opacity: 0.6 }}><Icon name="finger" size={18} /><span className="grow">{tr("This kind always asks")}</span><small>{n.bio}</small></div>}
      <div className="sep" />
      <button className="mi" data-a="need-hold" data-x={n.id}><Icon name="hold" size={18} /><span className="grow">{tr("Hold it until I say")}</span></button>
      {n.kind === "approve" && <button className="mi bad" data-a="need-no" data-x={n.id}><Icon name="x" size={18} /><span className="grow">{tr("No, do not do this")}</span></button>}
    </>,
  } : null;
};
act["need-ask"] = (d) => {
  const n = find(d.x);
  if (n) startMessage(tr("About “{0}”: ", n.title), { kind: "item", id: n.id, label: n.title, action: "ask" }, lead());
};
/** His own words to a question. On a build's question the answer also clears it there. */
sheets.else = (s) => {
  const n = find(s.id);
  return n ? {
    title: n.kind === "question" ? tr("Your answer") : tr("Something else"),
    body: <><p className="t-2 pre"><Linked text={n.kind === "question" ? n.body : n.title} /></p><textarea className="field" id="else-in" rows={3} placeholder={tr("Say it your way")} aria-label={tr("Your answer")} /></>,
    foot: <>{can("listen") && <button className="btn quiet" data-a="else-rec" data-x={n.id}><Icon name="mic" size={16} />{" "}{tr("Say it")}</button>}<button className="btn primary" data-a="else-send" data-x={n.id}>{tr("Send")}</button></>,
  } : null;
};
act["else-rec"] = (d) => {
  const n = find(d.x);
  if (!n) return;
  startMessage("", { kind: "item", id: n.id, label: n.title, action: "reply" }, lead());
  act["rec-start"]({});
};
/** His words go out as an answer to it, and the server settles the question they answer. What he was writing stays. */
function answer(n: Need, text: string): unknown {
  const user = getState().user, to = lead();
  if (!user) return;
  return whenReady(`answer ${n.id}`, to, () => {
    actions.enqueueSend(to, text, user, [], [], { about: { kind: "item", id: n.id, label: n.title, action: "reply" } });
    flushOutbox();
    S.sheet = null;
    setTimeout(() => reload("/app/needs"), 2500);
    toast(tr("Sent to {0}", agent(to).name));
  });
}
act["else-send"] = (d) => {
  const n = find(d.x), text = field("else-in");
  if (!text) return toast(tr("Write your answer first."));
  return n && answer(n, text);
};
act["need-pick"] = (d) => { const n = find(d.x); return n && answer(n, d.k!); };
/** The choices a question lists itself ("A) … B) …"), as buttons; none when it lists none. */
export const choices = (q: string): string[] => {
  const at = [...q.matchAll(/(?:^|\s)\(?([A-F]|[1-6])[).:]\s+/g)].filter((m, i) => m[1] === "ABCDEF"[i] || m[1] === String(i + 1));
  return at.length < 2 ? [] : at.map((m, i) => q.slice(m.index + m[0].length, at[i + 1]?.index).replace(/[\s,;.?]+$|[,;]?\s+or\s*$/g, "").trim()).filter((c) => c && c.length <= 60);
};
/** Back in the app: something put off "until my computer" may be due, and other devices may have answered. */
export const needAgain = () => reload("/app/needs");
