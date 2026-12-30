/** How an agent got to its answer: the newest step while it works, the whole list on a tap, and "How I got here" on the finished message. */
import type { Step } from "../../../src/app-next/shapes";
import { S, act } from "./core";
import { Icon } from "./icons";
import { use } from "./net";
import { Loaded } from "./parts";
import { tr, trx } from "./tr";

const url = (id: string) => `/app/steps?id=${encodeURIComponent(id)}`;
/** What shows of a finished message's steps right now, so the message is drawn again when it changes. */
export const stepsShown = (id: string, kept?: string): string => {
  if (!kept || !S.sub[`how-${id}`]) return "";
  const r = use(url(kept));
  return `how|${r.at}|${r.error ?? ""}|${S.sub[`how1-${id}`] ?? ""}`;
};

const failed = (s: Step) => (s.failed ? <span className="tag">{tr("Did not work")}</span> : null);
/** Each step on its own line, in order. One opens at a time, to what is known about it. */
function Steps({ list, of }: { list: Step[]; of: string }) {
  const open = S.sub[`how1-${of}`];
  return (
    <ol className="how-steps">
      {list.map((s) => {
        const deep = !!(s.more || s.code || typeof s.failed === "string"), on = deep && open === `${s.n}`;
        return (
          <li key={s.n} className={s.kind}>
            {deep ? <button className="how-step" data-a="step" data-x={of} data-k={`${s.n}`} aria-expanded={on}><span className="grow">{s.line}</span>{failed(s)}<Icon name={on ? "up" : "down"} size={14} /></button> : <p className="how-step"><span className="grow">{s.line}</span>{failed(s)}</p>}
            {on && <div className="how-in">{s.more && <p>{s.more}</p>}{typeof s.failed === "string" && <p>{trx("What came back: {0}", s.failed)}</p>}{s.code && <pre tabIndex={0} aria-label={tr("The command")}>{s.code}</pre>}</div>}
          </li>
        );
      })}
    </ol>
  );
}
act.step = (d) => void (S.sub[`how1-${d.x}`] = S.sub[`how1-${d.x}`] === d.k ? "" : d.k!);
act.how = (d) => void (S.sub[`how-${d.x}`] = !S.sub[`how-${d.x}`]);

/** While it works: one line, replaced by the next one. `writing` = its words are on screen already. */
export function LiveSteps({ list, of, writing }: { list: Step[]; of: string; writing: boolean }) {
  const last = list[list.length - 1], open = !!S.sub[`how-${of}`];
  if (!last) return null;
  return (
    <>
      {open ? <Steps list={list} of={of} /> : !writing && <p className={`how-now ${last.kind}`} key={last.n} role="status">{last.line}{failed(last)}</p>}
      <button className="more how" data-a="how" data-x={of} aria-expanded={open}>{open ? tr("Only the latest") : list.length === 1 ? tr("All steps") : tr("All {0} steps", list.length)}<Icon name={open ? "up" : "down"} size={14} /></button>
    </>
  );
}
/** On the finished message. */
export function HowIGotHere({ id, kept }: { id: string; kept: { id: string; n: number } }) {
  const open = !!S.sub[`how-${id}`];
  return (
    <>
      <button className="more how" data-a="how" data-x={id} aria-expanded={open}>{tr("How I got here")}<Icon name={open ? "up" : "down"} size={14} /></button>
      {open && <Loaded res={use<{ steps: Step[] }>(url(kept.id))} n={2}>{(v) => <Steps list={v.steps} of={id} />}</Loaded>}
    </>
  );
}
