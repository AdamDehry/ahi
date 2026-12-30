/**
 * Which build a brief became. A brief is a file and stays in its folder after it was built, so on its own it
 * still looks like a plan waiting for a yes: that is how 165 finished plans stood under Ideas, each with a
 * Start button that would have paid for the same work twice.
 *
 * A run belongs to a brief when it was started from it (its own first words name the file). Older runs, whose
 * folder is gone, are known by name only: same job name, and not from before the brief was written.
 */
import { uncountedReason } from "./builds.js";
import type { BriefFile } from "./brief-header.js";
import { runGroupKey, type BuildSummary } from "./ledger.js";
import type { Track } from "./tracks.js";

export interface Built {
  build: string;
  /** done: finished or closed · running · stopped: it was started, and closed before it finished. */
  state: "done" | "running" | "stopped";
}

const jobOf = (name: string) => runGroupKey(name.toLowerCase().replace(/-(\d{8})$/, "")).replace(/-\d{8}$/, "");
const dayOf = (s: string) => /(?:^|-)(\d{8})(?:-|$)/.exec(s)?.[1] ?? "";

export function builtFrom(briefs: BriefFile[], runs: BuildSummary[], tracks: Track[]): Map<string, Built> {
  const byBrief = new Map<string, BuildSummary[]>(), byName = new Map<string, Array<{ id: string; state: Built["state"] }>>(), known = new Set(runs.map((r) => r.id));
  const put = <T>(m: Map<string, T[]>, k: string, v: T) => void (m.get(k) ?? m.set(k, []).get(k)!).push(v);
  const stateOf = (r: BuildSummary): Built["state"] => (r.superseded?.done || r.state === "done" || r.state === "shipped" ? "done" : r.state === "running" || r.state === "stalled" ? "running" : "stopped");
  for (const r of runs) {
    if (r.brief) put(byBrief, r.brief, r);
    else if (r.startedAt || r.state === "done") put(byName, jobOf(r.name), { id: r.id, state: stateOf(r) });
  }
  // The board remembers builds whose folder was cleared away long ago. He called some of them off: those are settled too.
  for (const t of tracks) for (const id of t.source === "build" ? t.builds : []) if (!known.has(id) && t.closed_at) put(byName, jobOf(id.replace(/^\d{8}-\d{6}-/, "")), { id, state: "done" });

  const out = new Map<string, Built>();
  for (const b of briefs) {
    const own = byBrief.get(b.stem) ?? [], ran = own.filter((r) => r.superseded?.done || !uncountedReason(r, own));
    const last = ran.at(-1), done = [...ran].reverse().find((r) => stateOf(r) === "done");
    if (last) {
      // The newest run speaks, unless an earlier one finished and this one was only stopped.
      const r = stateOf(last) === "stopped" && done ? done : last;
      out.set(b.path, { build: r.superseded?.done && r.superseded.by && known.has(r.superseded.by) ? r.superseded.by : r.id, state: stateOf(r) });
      continue;
    }
    const since = dayOf(b.stem), names = new Set([jobOf(b.stem), ...(b.result.valid ? [jobOf(b.result.header.name)] : [])]);
    const near = [...names].flatMap((n) => byName.get(n) ?? []).filter((x) => x.id.slice(0, 8) >= since).sort((x, y) => x.id.localeCompare(y.id));
    const hit = near.find((x) => x.state !== "stopped") ?? near[0];
    if (hit) out.set(b.path, { build: hit.id, state: hit.state });
  }
  return out;
}
