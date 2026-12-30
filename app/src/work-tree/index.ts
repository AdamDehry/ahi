/**
 * The work tree's read side: the foreman ledger and Michael's registry files in, GET /app/work-tree out.
 * Read only, and for admins only: the same rule as the Builds page and the Feed, which show the same
 * ledger (users.json `admin`; the tests include a signed-in user who is not one). The registry is two optional JSON files under <foreman>/work-tree/:
 *
 *   projects.json  { "projects": [{ "id", "title", "why", "doneWhen", "match": ["crm-*"], "fixes": ["crm-*-audit*"] }] }
 *   routines.json  { "routines": [{ "id", "title", "schedule", "match": ["spin-render-*"] }] }
 *
 * Without them the tree is still whole: routines fall back to the desks known today and every other job
 * lands in a project named after the first word of its name, marked `derived`.
 */
import { osPath } from "../ai-root.js";
import type { Context, Hono } from "hono";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { readBuilds } from "../review/ledger.js";
import type { BuildsView, SectionKey } from "../review/builds.js";
import { deriveWorkTree, sectionOfRun, type ProjectEntry, type RoutineEntry, type WorkLevel, type WorkRegistry, type WorkRun, type WorkTree } from "./tree.js";

export type { WorkTree } from "./tree.js";

function readJson(path: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const patterns = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string" && !!p.trim()) : []);

/** The registry from disk; entries without an id or a pattern are skipped, never fatal. */
export function readRegistry(foremanRoot: string): WorkRegistry {
  const projectsFile = process.env.WORK_TREE_PROJECTS_FILE ?? join(foremanRoot, "work-tree", "projects.json");
  const routinesFile = process.env.WORK_TREE_ROUTINES_FILE ?? join(foremanRoot, "work-tree", "routines.json");
  const rows = (file: string, key: string): Array<Record<string, unknown>> => {
    const list = readJson(file)?.[key];
    return Array.isArray(list) ? list.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : [];
  };
  const projects = rows(projectsFile, "projects").flatMap((r): ProjectEntry[] => {
    const id = text(r.id);
    return id ? [{ id, title: text(r.title) ?? id, why: text(r.why), doneWhen: text(r.doneWhen), match: patterns(r.match), fixes: patterns(r.fixes) }] : [];
  });
  const routines = rows(routinesFile, "routines").flatMap((r): RoutineEntry[] => {
    const id = text(r.id), match = patterns(r.match);
    return id && match.length ? [{ id, title: text(r.title) ?? id, schedule: text(r.schedule), match }] : [];
  });
  return { projects, routines };
}

const LEVELS = new Set<string>(["build", "fix", "routine"]);

/** Every run in the ledger, with the meta.json fields the tree shows. */
export function readWorkRuns(buildsDir: string): WorkRun[] {
  return readBuilds(buildsDir, new Date(0), { includeRunning: true }).map((run) => {
    const meta = readJson(join(buildsDir, run.id, "meta.json")) ?? {};
    const level = text(meta.level);
    return { ...run, short: text(meta.short_id) ?? null, title: text(meta.title) ?? null, why: text(meta.why) ?? null, model: text(meta.model) ?? null, project: text(meta.project) ?? null, fixes: text(meta.fixes) ?? null, level: level && LEVELS.has(level) ? (level as WorkLevel) : null };
  });
}

function sectionsOf(view: BuildsView, runs: WorkRun[]): Map<string, SectionKey> {
  const out = new Map<string, SectionKey>(), byId = new Map(runs.map((r) => [r.id, r]));
  for (const [section, cards] of Object.entries(view.sections) as Array<[SectionKey, BuildsView["sections"][SectionKey]]>) {
    for (const card of cards) for (const run of card.runs) out.set(run.build, sectionOfRun(card, section, byId.get(run.build)));
  }
  return out;
}

const HOLD_MS = 10_000;

export function registerWorkTreeRoutes(
  app: Hono<any>,
  deps: { resolveUser(c: Context): { userId: string; admin: boolean } | null; buildsView(owner: string): BuildsView; buildsDir: string; foremanRoot?: string },
): void {
  const foremanRoot = deps.foremanRoot ?? osPath("foreman");
  // The whole ledger is read for this; hold the answer a few seconds so a page that asks twice reads once.
  let held: { at: number; owner: string; tree: WorkTree } | null = null;
  app.get("/app/work-tree", (c) => {
    const u = deps.resolveUser(c);
    if (!u) return c.json({ error: "Unauthorized" }, 401);
    if (!u.admin) return c.json({ error: "Forbidden" }, 403);
    const now = Date.now();
    if (!held || held.owner !== u.userId || now - held.at > HOLD_MS) {
      const runs = readWorkRuns(deps.buildsDir);
      held = { at: now, owner: u.userId, tree: deriveWorkTree({ runs, sections: sectionsOf(deps.buildsView(u.userId), runs), registry: readRegistry(foremanRoot), now: new Date(now) }) };
    }
    c.header("Cache-Control", "no-store");
    return c.json(held.tree);
  });
}
