import { fork, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unshieldChild } from "../lifecycle.js";
import { defaultForemanBuildsDir } from "../review/ledger.js";
import { ms } from "./turn-taking.js";

/* ============================================================
   talker-lookup.ts — the talker's per-turn context gather (the
   addition, research voice-latency REPORT §3), in a long-lived worker.

   Before every talker reply, one fast lookup: memory address hints and the
   episodes filed there, memory recall scoped to the caller (the same
   getRelevantContext the main brain's hook runs, principal filter on and
   untouched), and the builds touched in the last day, read live.

   Why a worker process and not the gateway's own event loop: the first
   lookup in a fresh process took 0.9–2.4 s (loading the indexes) and every
   later one ~0.05 s, so it must stay loaded; but the main brain's retrieval
   moved OUT of the gateway process (the hook runs it fresh per turn), and
   this must not bring it back in. So: one child, forked lazily the first
   time a talker call opens, kept for the gateway's life, restarted if it
   dies (at most 3 times in 5 minutes, then the talker runs without it).

   Inside the worker (talker-lookup-worker.ts) the network is blocked — the
   one network call recall makes is the query embedding, which alone can
   take 0.6 s; its local cache still answers when it hits — and every file
   write is refused and counted: the lookup only reads.

   Every request is bounded (TALKER_LOOKUP_MS, default 450): a late or dead
   worker costs the turn its context, never its answer. The talker is told
   the builds list could not be read, so a build question hands off.
   ============================================================ */

const DAY_MS = 86_400_000;

/** Each context source's cap, in characters (the talker's message stays ~7–12 k). */
export const CAP = { address: 1_500, memory: 3_000, board: 1_500, last: 1_500 };
export const cap = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)} …` : s);

const talkerLookupMs = (env: NodeJS.ProcessEnv = process.env): number => ms(env.TALKER_LOOKUP_MS, 450) || 450;

/** One gather, asked of the worker. */
export interface LookupRequest {
  /** The caller's words plus the agent's last line: "yeah, do that" alone finds nothing. */
  query: string;
  /** The call's agent id ("michael", "miriam"): the corpus the main brain's own recall reads. */
  agent: string;
  /** The authenticated caller (the principal filter's key); null = no personal memory at all. */
  principal: string | null;
  /** Read the builds list: an admin on an agent that runs builds (agentKnowsBuilds). */
  board: boolean;
  atMs: number;
}

/** The agents that run builds: only their talker gets the builds list (Michael's own work, nobody else's). */
const BUILDS_AGENTS = new Set(["michael"]);
export const agentKnowsBuilds = (agent: string): boolean => BUILDS_AGENTS.has(agent.toLowerCase());

/**
 * The gather for one talker turn on `bot`'s call with `user`: the same agent
 * and principal the main brain's recall uses for that call (retrieval-cli.ts:
 * AHI_AGENT = the bot, the principal = the caller), so one person's call with an
 * agent reads that agent's memory filtered to that person, and nothing of anyone else's.
 */
export function lookupRequestFor(
  bot: string,
  user: { userId: string; admin: boolean },
  heard: string,
  lastAgentLine: string,
  atMs: number,
): LookupRequest {
  return {
    query: `${heard}\n${lastAgentLine.slice(0, 400)}`,
    agent: bot.toLowerCase(),
    principal: user.userId || null,
    board: user.admin && agentKnowsBuilds(bot),
    atMs,
  };
}

export interface LookupResult {
  address: string;
  memory: string;
  /** null: not asked for, or it could not be read. */
  board: string | null;
  ms: number;
}

const readJsonl = (path: string): Record<string, unknown>[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Record<string, unknown>];
      } catch {
        return [];
      }
    });

/** The state an event names, if it names one. */
function stateOf(type: string): string | null {
  if (/^status[:-](done|finished|closed)/.test(type) || type === "archived") return "done";
  if (/^status[:-](failed|abandoned|cancelled)|status-died|^superseded$/.test(type)) return "stopped";
  if (/needs_operator|awaiting/.test(type)) return "waiting on you";
  return null;
}

/**
 * The builds touched in the day before `atMs`, newest first, each with its
 * state then and its last plain-sentence report. A build whose events file
 * was last written over a day earlier is skipped unread.
 */
export function buildBoard(dir: string, atMs: number): string {
  const rows: { ts: number; text: string }[] = [];
  for (const id of readdirSync(dir)) {
    const eventsPath = join(dir, id, "events.jsonl");
    let events: Record<string, unknown>[];
    try {
      if (atMs - statSync(eventsPath).mtimeMs > DAY_MS) continue;
      events = readJsonl(eventsPath);
    } catch {
      continue;
    }
    const seen = events.filter((e) => typeof e.ts === "number" && e.ts * 1000 <= atMs);
    const lastTs = seen.at(-1)?.ts as number | undefined;
    if (lastTs === undefined || atMs - lastTs * 1000 > DAY_MS) continue;
    let state = "running";
    for (const e of seen) state = stateOf(String(e.type)) ?? state;
    let meta: { name?: string; agent?: string; workdir?: string } = {};
    try {
      meta = JSON.parse(readFileSync(join(dir, id, "meta.json"), "utf8"));
    } catch {}
    let report = "";
    try {
      const last = meta.workdir
        ? readJsonl(join(meta.workdir, ".foreman/status.jsonl"))
            .filter((r) => Date.parse(String(r.at)) <= atMs)
            .at(-1)
        : undefined;
      if (last) {
        // The builder's own file: his "closed" ends his round, only the ledger ends the build.
        if (last.kind === "closed" && state !== "done" && state !== "stopped") state = "round finished, Michael is checking it";
        else if (last.kind === "failed") state = "stopped";
        else if (last.kind === "needs_operator") state = "waiting on you";
        // Each line capped, so the list holds more builds than one long report.
        report = ` Last report: ${String(last.finished).slice(0, 160)}. Now: ${String(last.now).slice(0, 100)}.`;
      }
    } catch {}
    const who = meta.agent ? meta.agent[0].toUpperCase() + meta.agent.slice(1) : "?";
    rows.push({ ts: lastTs, text: `- ${meta.name ?? id} (${who}): ${state}.${report}` });
  }
  return rows
    .sort((a, b) => b.ts - a.ts)
    .map((r) => r.text)
    .join("\n");
}

/**
 * The worker's cancel book: a cancel counts only for a request it still
 * holds (a late cancel for one already answered is dropped, so the book
 * never grows), and a finished request leaves no trace.
 */
export class CancelBook {
  private readonly held = new Set<number>();
  private readonly cancelled = new Set<number>();
  start(id: number): void {
    this.held.add(id);
  }
  cancel(id: number): void {
    if (this.held.has(id)) this.cancelled.add(id);
  }
  isCancelled(id: number): boolean {
    return this.cancelled.has(id);
  }
  finish(id: number): void {
    this.held.delete(id);
    this.cancelled.delete(id);
  }
  get size(): number {
    return this.held.size + this.cancelled.size;
  }
}

/* ── The worker, from the gateway's side ─────────────────────────────── */

interface Pending {
  resolve: (r: LookupResult | null) => void;
  timer: NodeJS.Timeout;
}

/** The worker's entry: the compiled .js beside this file, or the .ts under tsx (tests). */
function workerPath(): string {
  const here = fileURLToPath(import.meta.url);
  return here.replace(/talker-lookup\.(js|ts)$/, "talker-lookup-worker.$1");
}

const RESTART_WINDOW_MS = 5 * 60_000;
const MAX_RESTARTS = 3;

export class TalkerLookup {
  private child: ChildProcess | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly exits: number[] = [];
  private closed = false;

  constructor(
    private readonly spawnWorker: () => ChildProcess = () =>
      // Its heap is capped: a runaway index costs the worker, never the gateway.
      fork(workerPath(), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], execArgv: [...process.execArgv, "--max-old-space-size=384"] }),
    private readonly log: (line: string) => void = (l) => console.warn(l),
  ) {}

  /** Start the worker now, so the first turn finds the indexes loaded (a worker already running is warm). */
  warm(): void {
    const running = this.child;
    const child = this.ensure();
    if (child && child !== running) child.send({ id: 0, kind: "warm" });
  }

  private ensure(): ChildProcess | null {
    if (this.closed) return null;
    if (this.child) return this.child;
    const now = Date.now();
    while (this.exits.length && now - this.exits[0] > RESTART_WINDOW_MS) this.exits.shift();
    if (this.exits.length >= MAX_RESTARTS) return null;
    let child: ChildProcess;
    try {
      child = this.spawnWorker();
    } catch (err) {
      this.log(`[talker-lookup] could not start the worker: ${(err as Error).message}`);
      this.exits.push(now);
      return null;
    }
    unshieldChild(child.pid);
    child.on("message", (m: { id?: number; result?: LookupResult }) => {
      const p = m && typeof m.id === "number" ? this.pending.get(m.id) : undefined;
      if (!p) return;
      this.pending.delete(m.id!);
      clearTimeout(p.timer);
      p.resolve(m.result ?? null);
    });
    child.on("error", (err) => this.log(`[talker-lookup] worker error: ${err.message}`));
    child.on("exit", (code, sig) => {
      if (this.child === child) this.child = null;
      if (this.closed) return;
      this.exits.push(Date.now());
      this.log(`[talker-lookup] worker exited (${sig ?? code}); ${this.exits.length >= MAX_RESTARTS ? "the talker runs without context" : "restarting on the next turn"}`);
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.resolve(null);
        this.pending.delete(id);
      }
    });
    this.child = child;
    return child;
  }

  /** One gather; null when the worker is late, dead or disabled. Never throws. */
  gather(req: LookupRequest, timeoutMs = talkerLookupMs(), signal?: AbortSignal): Promise<LookupResult | null> {
    const child = this.ensure();
    if (!child || signal?.aborted) return Promise.resolve(null);
    const id = ++this.seq;
    return new Promise((resolve) => {
      const done = (r: LookupResult | null): void => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        // Nobody waits for it now: the worker skips it rather than hold up the next turn's lookup behind it.
        if (r === null) child.send({ id, kind: "cancel" }, () => {});
        resolve(r);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, timer });
      signal?.addEventListener("abort", () => done(null), { once: true });
      try {
        child.send({ id, kind: "gather", req });
      } catch {
        done(null);
      }
    });
  }

  close(): void {
    this.closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve(null);
    }
    this.pending.clear();
    this.child?.kill();
    this.child = null;
  }
}

let shared: TalkerLookup | null = null;
/** The gateway's one lookup worker, made on first use. */
export function talkerLookup(): TalkerLookup {
  shared ??= new TalkerLookup();
  return shared;
}
