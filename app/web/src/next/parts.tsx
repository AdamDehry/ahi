/** Small pieces every screen is made of. */
import { Fragment, type ReactNode } from "react";
import { getState } from "../store";
import { mute } from "./linked";
import { callView } from "./callState";
import { S, act, cap, onUserLeaves, sheets } from "./core";
import { Icon } from "./icons";
import { retry, type Res } from "./net";
import { recording } from "./recorder";
import { agent } from "./setup";
import { tr, trx } from "./tr";

const faces = import.meta.glob<string>("./img/*.webp", { eager: true, query: "?url", import: "default" });
const marks = import.meta.glob<string>("./img/*.svg", { eager: true, query: "?url", import: "default" });
export const face = (id: string, full = false) => faces[`./img/${id}${full ? "-full" : ""}.webp`];
export const markUrl = (id: string): string | undefined => marks[`./img/${id}.svg`];

export function Av({ id, size = "", st }: { id: string; size?: string; st?: string }) {
  if (!id) return <span className={`av ${size} mark`} style={{ background: "#5b5f97" }} aria-hidden="true"><Icon name="work" size={14} /></span>; // it does not say who
  const a = agent(id), src = face(id, size === "xl") ?? face(id);
  const img = src ? <img className={`av ${size}`} src={src} alt="" width={32} height={32} /> : <span className={`av ${size} mark`} style={{ background: a.hue }}>{a.name[0]}</span>;
  return st === undefined ? img : <span className="av-wrap" data-st={st}>{img}<i className="ring" /></span>;
}
/** Whose model this is, at a glance. */
export const Brand = ({ id }: { id: string }) => (markUrl(id) ? <img className="bmark" src={markUrl(id)} alt="" width={16} height={16} /> : null);

const STATE: Record<string, [string, string]> = {
  ready: [tr("Ready"), "petrol"], mute: [tr("Signed out"), "bad"], offline: [tr("Offline"), "bad"], reconnecting: [tr("Reconnecting"), "ok"], working: [tr("Working"), ""], needs: [tr("Needs you"), "gold"], has: [tr("Has it"), "gold"], answering: [tr("Answering"), "gold"], recording: [tr("Hearing you"), "petrol"],
  ended: [tr("Ended"), ""], connecting: [tr("Connecting"), ""], listening: [tr("Listening"), "petrol"], thinking: [tr("Thinking"), "gold"], yours: [tr("Waiting for you"), "petrol"], speaking: [tr("Speaking"), "gold"], standby: [tr("On standby"), ""],
};
export const stateWord = (key: string) => (STATE[key] ?? STATE.ready)[0];
export const StateTag = ({ st, dot = true }: { st: string; dot?: boolean }) => {
  const [word, tone] = STATE[st] ?? STATE.ready;
  return <span className={`state ${tone}`}>{dot && <i className="dot" />}{word}</span>;
};
export function link(): "open" | "reconnecting" | "offline" {
  const { connection, restartingAt, hadConnection } = getState();
  // The device says at once that it has no line; the connection itself can take a minute to notice.
  if (navigator.onLine === false) return "offline";
  if (connection === "open") return "open";
  // The first seconds of a cold start are not a fault, and a planned restart is short.
  return connection === "connecting" || restartingAt !== null || (!hadConnection && performance.now() < 6000) ? "reconnecting" : "offline";
}
/** What an agent is doing for him right now, from the gateway's own events. */
export function stateOf(id: string): string {
  const net = link(), s = getState(), c = callView();
  if (c && c.bot === id) return c.state;
  const r = recording();
  if (r && r.bot === id && r.state !== "held") return "recording";
  if (net !== "open") return net;
  if (mute(id)) return "mute";
  if (Object.values(s.streams).some((x) => x.bot === id && !x.done)) return "answering";
  if (s.awaiting[id]) return Object.values(s.delivery).some((d) => d.bot === id && d.status !== "sent") ? "has" : "working";
  return busy(id) ?? "ready";
}
/** What the builds and the list of needs say about an agent; set by the work data once it is loaded. */
let busy: (id: string) => string | null = () => null;
export const onBusy = (fn: typeof busy) => void (busy = fn);

/* ── Rows, switches, choices ── */
export function Row({ id, lead, title, sub, trail, a, x, k, d, cur }: { id?: string; lead?: ReactNode; title: ReactNode; sub?: ReactNode; trail?: ReactNode; a?: string; x?: string; k?: string; d?: string; cur?: boolean }) {
  const inner = <>{lead}<span className="grow"><b>{title}</b>{sub ? <span className="t-meta">{sub}</span> : null}</span>{trail ?? (a ? <Icon name="chev" size={16} /> : null)}</>;
  return a ? <button className="row" id={id} data-a={a} data-x={x} data-k={k} data-id={d} aria-current={cur}>{inner}</button> : <div className="row" id={id}>{inner}</div>;
}
export const Switch = ({ a, x, k, on, label, disabled }: { a: string; x?: string; k?: string; on: boolean; label: string; disabled?: boolean }) => <button className="switch" role="switch" aria-checked={on} aria-label={label} data-a={a} data-x={x} data-k={k} disabled={disabled} />;
/** A row of tabs: the choice is kept under `name`. */
export const Seg = ({ name, tabs, first }: { name: string; tabs: Array<[string, ReactNode]>; first: string }) => (
  <div className="seg" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" data-a="sub" data-x={name} data-k={k} aria-selected={(S.sub[name] ?? first) === k}>{typeof l === "string" ? tr(l) : l}</button>)}</div>
);
export const Mi = ({ a, x, k, d, icon, lead, label, sub, on, two, bad, trail, disabled }: { a: string; x?: string; k?: string; d?: string; icon?: string; lead?: ReactNode; label: ReactNode; sub?: ReactNode; on?: boolean; two?: boolean; bad?: boolean; trail?: ReactNode; disabled?: boolean }) => (
  <button className={`mi${two ? " two" : ""}${bad ? " bad" : ""}`} role={on === undefined ? "menuitem" : "menuitemradio"} aria-checked={on} data-a={a} data-x={x} data-k={k} data-id={d} disabled={disabled} style={disabled ? { opacity: 0.55 } : undefined}>
    {lead ?? (icon ? <Icon name={icon} size={18} /> : null)}<span className="grow">{label}{sub ? <small>{sub}</small> : null}</span>{on ? <Icon name="check" size={16} /> : trail}
  </button>
);

/* ── Loading, empty, failed ── */
export const Skel = ({ n = 5 }: { n?: number }) => <div className="skels" aria-label={tr("Loading")} role="status">{Array.from({ length: n }, (_, i) => <div key={i} className="skel" style={{ width: `${[72, 54, 86, 40, 64][i % 5]}%` }} />)}</div>;
export const Empty = ({ icon, title, sub, children }: { icon: string; title: string; sub?: ReactNode; children?: ReactNode }) => <div className="empty"><Icon name={icon} size={28} /><h3>{title}</h3>{sub ? <p className="t-meta">{sub}</p> : null}{children}</div>;
export const Fail = ({ title = tr("This did not load"), sub }: { title?: string; sub: ReactNode }) => (
  <div className="empty bad" role="alert"><Icon name="alert" size={28} /><h3>{title}</h3><p className="t-meta">{sub}</p><button className="btn quiet" data-a="retry-net"><Icon name="refresh" size={16} />{" "}{tr("Try again")}</button></div>
);
act["retry-net"] = () => retry();
/** A page of data: its skeleton, its failure with Try again, or what it holds (with a quiet line when what is held is old). */
export function Loaded<T>({ res, n, children }: { res: Res<T>; n?: number; children: (data: T) => ReactNode }) {
  if (res.data === undefined) return res.error ? <Fail sub={res.error} /> : <Skel n={n} />;
  return <>{res.error ? <p className="quiet-line stale" role="status">{trx("Shown as it was last read. {0}", res.error)} <button className="btn ghost sm" data-a="retry-net">{tr("Try again")}</button></p> : null}{children(res.data)}</>;
}

/* ── Asking once more ── */
let sure: (() => unknown) | null = null;
export function confirm(o: { title: string; body: ReactNode; yes: string; bad?: boolean; run: () => unknown }): void {
  sure = o.run;
  S.menu = S.pop = null;
  S.sheet = { type: "confirm", o };
}
sheets.confirm = ({ o }) => ({ title: o.title, body: <p className="t-2">{o.body}</p>, foot: <><button className="btn quiet" data-a="sheet-close">{tr("Cancel")}</button><button className={`btn ${o.bad ? "danger" : "primary"}`} data-a="confirm-yes">{o.yes}</button></> });
act["confirm-yes"] = () => {
  const go = sure;
  sure = null;
  S.sheet = null;
  return go?.();
};

/* ── One small form, for the places that need two or three words ── */
export interface Field { key: string; label: string; value?: string; hint?: string; type?: string; rows?: number; options?: Array<[string, string]>; /** One more question about it, under it. */ extra?: ReactNode }
let submit: ((v: Record<string, string>) => unknown) | null = null;
onUserLeaves(() => (sure = submit = null));
export function form(o: { title: string; fields: Field[]; save?: string; note?: ReactNode; /** One more thing to do with it, Delete for instance. */ more?: { label: string; a: string; x: string }; run: (v: Record<string, string>) => unknown }): void {
  submit = o.run;
  S.menu = S.pop = null;
  S.sheet = { type: "form", o, error: "" };
}
export const field = (id: string) => ((document.getElementById(id) as HTMLInputElement | null)?.value ?? "").trim();
sheets.form = ({ o, error, busy: wait }) => ({
  title: o.title,
  body: <>
    {o.note ? <p className="t-2">{o.note}</p> : null}
    {(o.fields as Field[]).map((f) => (
      <Fragment key={f.key}><label className="fl"><span className="label">{f.label}</span>
        {f.options ? <select className="field" id={`ff-${f.key}`} defaultValue={f.value}>{f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          : f.rows ? <textarea className="field" id={`ff-${f.key}`} rows={f.rows} defaultValue={f.value} placeholder={f.hint} />
          : <input className="field" id={`ff-${f.key}`} type={f.type ?? "text"} inputMode={f.type === "number" ? "decimal" : undefined} step={f.type === "number" ? "any" : undefined} defaultValue={f.value} placeholder={f.hint} autoComplete="off" />}
        {f.options && f.hint ? <span className="t-meta">{f.hint}</span> : null}
      </label>{f.extra}</Fragment>
    ))}
    {o.more ? <button className="btn ghost wide bad" data-a={o.more.a} data-x={o.more.x}><Icon name="trash" size={16} /> {o.more.label}</button> : null}
    {error ? <p className="form-err" role="alert">{error}</p> : null}
  </>,
  foot: <><button className="btn quiet" data-a="sheet-close">{tr("Cancel")}</button><button className="btn primary" data-a="form-save" disabled={wait}>{wait ? tr("Saving") : (o.save ?? tr("Save"))}</button></>,
});
act["form-save"] = async () => {
  const s = S.sheet;
  if (s?.type !== "form" || s.busy) return;
  const v = Object.fromEntries((s.o.fields as Field[]).map((f) => [f.key, field(`ff-${f.key}`)]));
  s.busy = true;
  s.error = "";
  try {
    // `run` answers words when something he typed is not usable: they show in the form and nothing is lost.
    const said = await submit?.(v);
    if (typeof said === "string") s.error = said;
    else if (S.sheet === s) S.sheet = null;
  } catch (e) {
    s.error = (e as Error).message;
  }
  s.busy = false;
};
export const Dots = () => <span className="dots"><i /><i /><i /></span>;
export const names = (ids: string[]) => ids.map((i) => agent(i).name).join(", ");
export { cap };

/** One figure per place: the thing he needs first is the biggest thing on the screen. */
export const Hero = ({ over, fig, unit, under, side, lead }: { over: string; fig: ReactNode; unit?: ReactNode; under?: ReactNode; side?: ReactNode; lead?: boolean }) => (
  <div className={`hero${lead ? " lead" : ""}`} id="hero"><span className="over">{over}</span><div className="rowx"><p className="fig num grow" data-hero><b>{fig}</b>{unit ? <small>{unit}</small> : null}</p>{side}</div>{under ? <span className="under">{under}</span> : null}</div>
);
/** A row whose words are one button and whose controls stand beside it. */
export const RowWith = ({ id, lead, title, sub, a, x, k, trail, foot, seen }: { id?: string; lead?: ReactNode; title: ReactNode; sub?: ReactNode; a?: string; x?: string; k?: string; trail?: ReactNode; foot?: ReactNode; seen?: boolean }) => {
  const words = <>{lead}<span className="grow"><b>{title}</b>{sub ? <span className="t-meta">{sub}</span> : null}</span></>;
  return <div className={`row${seen ? " seen" : ""}`} id={id}>{a ? <button className="rowx grow" data-a={a} data-x={x} data-k={k}>{words}</button> : words}{trail}{foot ? <span className="rowfoot">{foot}</span> : null}</div>;
};
/** The words of an error under what it belongs to. */
export const Tag = ({ tone = "", children }: { tone?: string; children: ReactNode }) => <span className={`tag ${tone}`}>{children}</span>;
export const Sec = ({ children }: { children: ReactNode }) => <h2 className="label sec">{children}</h2>;
export const HeadRow = ({ title, children }: { title: string; children?: ReactNode }) => <div className="sechead"><h2 className="label sec">{title}</h2>{children}</div>;
