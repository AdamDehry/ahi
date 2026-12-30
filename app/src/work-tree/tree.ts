/**
 * The work tree: every job hangs under a Project.
 *
 *   Project  the goal ("CRM overhaul"), with why and done-when
 *   Build    one main piece of a project
 *   Fix      a leftover or tweak, under the build it is known to belong to
 *   Routine  a scheduled or triggered background job; never counts as a build
 *
 * This file is the pure shaping: foreman ledger rows in, tree out. Where a job belongs comes, in order,
 * from the job itself (meta.json `project` / `level`, once the foreman writes them), from the registry
 * files Michael keeps, and last from the job's name. Anything placed by name alone is marked `derived`,
 * so it is plain what still needs filing. No screen reads this yet; the app can.
 */
import { runGroupKey, withoutCode, type BuildSummary } from "../review/ledger.js";
import { uncountedReason, type SectionKey } from "../review/builds.js";

/** A node's state in plain words. ready: only the owner can move it on · review: built, and Michael is looking at it. */
export type WorkState = "queued" | "running" | "review" | "ready" | "live" | "stuck" | "closed";
export type WorkLevel = "build" | "fix" | "routine";

/** One ledger run plus the few meta.json fields the tree shows. */
export interface WorkRun extends BuildSummary {
  short?: string | null;
  title?: string | null;
  why?: string | null;
  model?: string | null;
  project?: string | null;
  level?: WorkLevel | null;
  /** The build this one fixes, by its id or its code, when the job says so. */
  fixes?: string | null;
}

export interface WorkLeaf {
  /** Newest run's build id (what the Builds page opens). */
  id: string;
  /** Every run of it, oldest first. */
  ids: string[];
  short: string | null;
  kind: "build" | "fix";
  title: string;
  why: string | null;
  state: WorkState;
  agent: string;
  model: string | null;
  opened: string;
  /** When it reached its last state, when it is no longer open. */
  closed: string | null;
  /** How many times it was run (a redo or resume is the same job). */
  runs: number;
  /** In-app route to the job. */
  link: string;
  /** Build only: the fixes under it, oldest first. */
  fixes?: WorkLeaf[];
}

export interface WorkProject {
  id: string;
  title: string;
  why: string | null;
  doneWhen: string | null;
  /** Placed by job names alone: not in the registry yet. */
  derived: boolean;
  builds: WorkLeaf[];
  /** Fixes that no build here is known to be the one for. */
  looseFixes: WorkLeaf[];
  /** Main builds finished of main builds in all. */
  progress: { done: number; total: number };
  /** Open builds and fixes: where the project stands. */
  whatsLeft: Array<{ id: string; kind: "build" | "fix"; title: string; state: WorkState }>;
  lastMoved: string | null;
}

export interface WorkRoutine {
  id: string;
  title: string;
  schedule: string | null;
  /** Runs this month. */
  runs: number;
  lastRun: string | null;
  lastResult: WorkState | null;
  /** In-app route to the newest run, when there is one. */
  link: string | null;
}

export interface WorkTree {
  generatedAt: string;
  /** The month the counts cover, Eastern time (YYYY-MM). */
  month: string;
  projects: WorkProject[];
  routines: WorkRoutine[];
  counts: { projectsMoved: number; buildsShipped: number; fixesShipped: number; routineRuns: number };
  /** Projects placed by name only. */
  derivedProjects: number;
}

export interface ProjectEntry {
  id: string;
  title: string;
  why?: string;
  doneWhen?: string;
  /** Job-name patterns (`*` wildcard) that belong to this project. */
  match: string[];
  /** Of those, the ones that are fixes rather than main builds. */
  fixes?: string[];
}

export interface RoutineEntry {
  id: string;
  title: string;
  schedule?: string;
  match: string[];
}

export interface WorkRegistry {
  projects: ProjectEntry[];
  routines: RoutineEntry[];
}

const FIX_NAME = /(^|-)(fix|fixes|hotfix|tweak|tweaks|audit|followup|leftover|notes|round-[a-z0-9]+)(-|$)/;

export function matches(patterns: string[] | undefined, name: string): boolean {
  return !!patterns?.some((p) => new RegExp(`^${p.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(name));
}

function titleOf(name: string): string {
  const words = name.replace(/-\d{8}$/, "").split("-").filter(Boolean).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function monthET(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit" }).formatToParts(d);
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}

/**
 * Where one job stands. A run that never launched, or that a later one replaced, says nothing about it: if the
 * later one finished, the job is done. Stopped for good is closed, whatever else still lists it as open.
 */
export function stateOf(run: WorkRun, section: SectionKey | undefined, group: WorkRun[] = [run]): WorkState {
  if (run.superseded?.done) return "live";
  if (uncountedReason(run, group) || (run.state === "abandoned" && section !== "needs_you" && section !== "ready")) return "closed";
  switch (section) {
    case "needs_you": return "ready";
    // Closed in its own record: nothing is left to look at.
    case "ready": return run.state === "done" ? "live" : "review";
    case "moving": return "running";
    case "stuck": return "stuck";
    case "queued": return "queued";
    case "closed_week": return run.state === "done" ? "live" : "closed";
  }
  if (run.state === "done") return "live";
  if (run.state === "running") return run.startedAt ? "running" : "queued";
  if (run.state === "stalled") return "stuck";
  return "closed";
}

/** The section as it stands for this run: a card left in Review about a run that was closed since is no question of that run. */
export const sectionOfRun = (card: { kicker: string }, section: SectionKey, run: { state: string } | undefined): SectionKey => (section === "needs_you" && card.kicker === "in-review" && run?.state === "done" ? "ready" : section);

/**
 * The build a fix belongs to: the one it names, or the one whose name it carries on ("crm-login-fix" → "crm-login").
 * What merely came before it is no reason; then it stands on its own.
 */
function fixed(fix: { key: string; run: WorkRun }, builds: Array<{ key: string; leaf: WorkLeaf }>): WorkLeaf | null {
  const said = fix.run.fixes;
  if (said) return builds.find((b) => b.leaf.short === said || b.leaf.ids.includes(said))?.leaf ?? null;
  return builds.filter((b) => fix.key.startsWith(`${b.key}-`) && b.leaf.opened <= fix.run.created.toISOString()).sort((a, b) => b.key.length - a.key.length)[0]?.leaf ?? null;
}

const isOpen = (s: WorkState) => s !== "live" && s !== "closed";
const linkTo = (buildId: string) => `#/work/builds/${encodeURIComponent(`bld-${buildId}`)}`;

export interface WorkTreeInput {
  runs: WorkRun[];
  /** Where the Builds page puts each open run today (run id → section). */
  sections: Map<string, SectionKey>;
  registry: WorkRegistry;
  now: Date;
}

export function deriveWorkTree({ runs, sections, registry, now }: WorkTreeInput): WorkTree {
  const month = monthET(now);
  const inMonth = (d: Date | null | undefined) => !!d && monthET(d) === month;

  // Runs of one job (a redo, a resume) are one node.
  const jobs = new Map<string, WorkRun[]>();
  for (const run of [...runs].sort((a, b) => a.created.getTime() - b.created.getTime())) {
    const key = runGroupKey(run.name).replace(/-\d{8}$/, "");
    (jobs.get(key) ?? jobs.set(key, []).get(key)!).push(run);
  }
  // Replaced under another name: still the one job.
  for (const [key, group] of jobs) {
    const by = group.at(-1)!.superseded?.by, to = by ? [...jobs].find(([k, g]) => k !== key && g.some((r) => r.id === by)) : null;
    if (!to) continue;
    to[1].unshift(...group);
    jobs.delete(key);
  }

  const routines = new Map<string, { entry: RoutineEntry; runs: WorkRun[] }>(registry.routines.map((entry) => [entry.id, { entry, runs: [] }]));
  const projects = new Map<string, { entry: ProjectEntry | null; id: string; leaves: Array<{ key: string; run: WorkRun; leaf: WorkLeaf }>; moved: Date | null }>();
  let buildsShipped = 0, fixesShipped = 0;

  for (const [key, group] of jobs) {
    const last = group.filter((r) => !uncountedReason(r, group)).at(-1) ?? group[group.length - 1];
    // What the job says of itself wins over what its name looks like: a job marked build or fix is never
    // a routine, and one marked routine still gets its registry entry (title, schedule) when one matches.
    const named = registry.routines.find((r) => matches(r.match, key));
    if (last.level === "routine" || (!last.level && named)) {
      const id = named?.id ?? key;
      if (!routines.has(id)) routines.set(id, { entry: { id, title: titleOf(key), match: [key] }, runs: [] });
      routines.get(id)!.runs.push(...group);
      continue;
    }

    const filed = last.project ? registry.projects.find((p) => p.id === last.project) ?? null : registry.projects.find((p) => matches(p.match, key)) ?? null;
    const projectId = last.project ?? filed?.id ?? key.split("-")[0];
    const kind: "build" | "fix" = last.level === "fix" || last.level === "build" ? last.level : last.short ? (last.short.startsWith("F-") ? "fix" : "build") : matches(filed?.fixes, key) || FIX_NAME.test(key) ? "fix" : "build";
    const state = stateOf(last, sections.get(last.id), group);
    const leaf: WorkLeaf = {
      id: last.id,
      ids: group.map((r) => r.id),
      short: last.short ?? null,
      kind,
      title: withoutCode(last.title ?? "") || titleOf(key),
      why: last.why ?? null,
      state,
      agent: last.agent,
      model: last.model ?? null,
      opened: group[0].created.toISOString(),
      closed: isOpen(state) ? null : (last.stateAt ?? last.lastEventAt)?.toISOString() ?? null,
      runs: group.length,
      link: linkTo(last.id),
    };
    if (state === "live" && inMonth(last.stateAt)) kind === "build" ? buildsShipped++ : fixesShipped++;

    const project = projects.get(projectId) ?? projects.set(projectId, { entry: filed, id: projectId, leaves: [], moved: null }).get(projectId)!;
    project.entry ??= filed;
    project.leaves.push({ key, run: last, leaf });
    const moved = group.reduce<Date | null>((at, r) => (r.lastEventAt && (!at || r.lastEventAt > at) ? r.lastEventAt : at), null);
    if (moved && (!project.moved || moved > project.moved)) project.moved = moved;
  }

  const outProjects: WorkProject[] = [...projects.values()].map(({ entry, id, leaves, moved }) => {
    const main = leaves.filter((l) => l.leaf.kind === "build").map((l) => ({ key: l.key, leaf: { ...l.leaf, fixes: [] as WorkLeaf[] } })), builds = main.map((b) => b.leaf), looseFixes: WorkLeaf[] = [];
    for (const l of leaves) if (l.leaf.kind === "fix") (fixed(l, main)?.fixes ?? looseFixes).push(l.leaf);
    return {
      id,
      title: entry?.title ?? titleOf(id),
      why: entry?.why ?? null,
      doneWhen: entry?.doneWhen ?? null,
      derived: !entry,
      builds,
      looseFixes,
      progress: { done: builds.filter((b) => b.state === "live").length, total: builds.length },
      whatsLeft: leaves.map((l) => l.leaf).filter((l) => isOpen(l.state)).map(({ id: leafId, kind, title, state }) => ({ id: leafId, kind, title, state })),
      lastMoved: moved?.toISOString() ?? null,
    };
  });
  // Projects with open work first, then by what moved last.
  outProjects.sort((a, b) => Number(b.whatsLeft.length > 0) - Number(a.whatsLeft.length > 0) || (b.lastMoved ?? "").localeCompare(a.lastMoved ?? ""));

  const outRoutines: WorkRoutine[] = [...routines.values()].map(({ entry, runs: all }) => {
    // Several job names can feed one routine: the latest run is the latest by time, not the last added.
    const last = all.reduce<WorkRun | undefined>((newest, r) => (!newest || r.created > newest.created ? r : newest), undefined);
    return {
      id: entry.id,
      title: entry.title,
      schedule: entry.schedule ?? null,
      runs: all.filter((r) => inMonth(r.created)).length,
      lastRun: last?.created.toISOString() ?? null,
      lastResult: last ? stateOf(last, sections.get(last.id)) : null,
      link: last ? linkTo(last.id) : null,
    };
  });

  return {
    generatedAt: now.toISOString(),
    month,
    projects: outProjects,
    routines: outRoutines,
    counts: {
      projectsMoved: outProjects.filter((p) => p.lastMoved && inMonth(new Date(p.lastMoved))).length,
      buildsShipped,
      fixesShipped,
      routineRuns: outRoutines.reduce((n, r) => n + r.runs, 0),
    },
    derivedProjects: outProjects.filter((p) => p.derived).length,
  };
}
