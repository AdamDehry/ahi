// The work tree's data, for whichever screen the design gives it: projects, the builds under each, the
// fixes under each build, routines in their own lane, and the month's counts. Shapes mirror the gateway's
// src/work-tree/tree.ts. Read-only.

export type WorkState = "queued" | "running" | "review" | "ready" | "live" | "stuck" | "closed";

export interface WorkLeaf {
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
  closed: string | null;
  runs: number;
  /** In-app route to the job (`#/work/builds/…`). */
  link: string;
  fixes?: WorkLeaf[];
}

export interface WorkProject {
  id: string;
  title: string;
  why: string | null;
  doneWhen: string | null;
  /** Placed by job names alone: not filed in the registry yet. */
  derived: boolean;
  builds: WorkLeaf[];
  looseFixes: WorkLeaf[];
  progress: { done: number; total: number };
  whatsLeft: Array<{ id: string; kind: "build" | "fix"; title: string; state: WorkState }>;
  lastMoved: string | null;
}

export interface WorkRoutine {
  id: string;
  title: string;
  schedule: string | null;
  runs: number;
  lastRun: string | null;
  lastResult: WorkState | null;
  link: string | null;
}

export interface WorkTree {
  generatedAt: string;
  month: string;
  projects: WorkProject[];
  routines: WorkRoutine[];
  counts: { projectsMoved: number; buildsShipped: number; fixesShipped: number; routineRuns: number };
  derivedProjects: number;
}

export const WORK_TREE_URL = "/app/work-tree";
