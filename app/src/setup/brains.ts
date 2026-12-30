/**
 * Which brains this install really has: installed, signed in, and able to run here. Checked with each brain's own
 * program, never guessed from a setting, and checked again when its sign-in file changes, when a turn says it was
 * refused, and whenever the last look is old. Nothing here reads or passes on a credential: only that a file is there.
 */
import { isList, showState } from "../state-read.js";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { claudeCommand, whichOnPath } from "../claude-bin.js";
import { atomicWriteJson, gatewayStateRoot } from "../multi-user-paths.js";

export type BrainId = "claude" | "codex" | "gemini";
/** ready = works now · attention = it was linked and needs the owner · off = not linked · unavailable = not in this version. */
export type PartState = "ready" | "attention" | "off" | "unavailable";
/** Why a part is not ready: a word the app has a sentence for, in each language. */
export type Reason = "signed-out" | "not-linked" | "not-installed" | "not-checked" | "no-answer" | "needs-key" | "needs-client" | "needs-tools" | "needs-https" | "not-this-system" | "not-in-this-version";

export interface Brain {
  id: BrainId;
  label: string;
  state: PartState;
  why: Reason | null;
  /** This server can run an agent on it. A brain can be linked and wait for a version that runs it. */
  runs: boolean;
  /** Signed in with the brain's own plan (not a key billed per use). null = not known. */
  plan: boolean | null;
}

interface Spec {
  label: string;
  pkg: string;
  status: string[] | null;
  /** The file the brain's own sign-in writes, below its home. */
  signIn: string;
  signedIn(out: string): boolean;
}
const SPECS: Record<BrainId, Spec> = {
  claude: { label: "Claude", pkg: "@anthropic-ai/claude-code", status: ["auth", "status"], signIn: ".claude/.credentials.json", signedIn: (out) => (JSON.parse(out) as { loggedIn?: boolean }).loggedIn === true },
  codex: { label: "Codex", pkg: "@openai/codex", status: ["login", "status"], signIn: ".codex/auth.json", signedIn: () => true },
  // Gemini has no way to ask: its sign-in file is the only evidence there is.
  gemini: { label: "Gemini", pkg: "@google/gemini-cli", status: null, signIn: ".gemini/oauth_creds.json", signedIn: () => true },
};
const BRAIN_IDS = Object.keys(SPECS) as BrainId[];

/**
 * Brains this server runs agents on (claude-invoke.ts, runtimes/). A brain goes in here only after a real turn passed on
 * it in this app; one that is linked but not here is never offered, and the app says "not in this version" about it.
 * Gemini's side is written and checked against a stand-in model, and waits for that real turn (CAPABILITIES.md).
 */
export const RUNS: ReadonlySet<BrainId> = new Set<BrainId>(["claude", "codex"]);

/** Where AHI Setup keeps a brain's program and sign-in; a server run by hand uses the person's own. */
export const brainHome = (id: BrainId): string => (process.env.AHI_AI_ROOT ? resolve(process.env.AHI_AI_ROOT, "providers", id) : homedir());
export function brainProgram(id: BrainId): { command: string; prefix: string[] } | null {
  if (id === "claude") {
    const c = claudeCommand();
    return whichOnPath(c.prefix[0] ?? c.command) ? c : null;
  }
  // The same order Setup looks in (onboarding/src/service.cjs cli): the copy inside AHI, then the one this computer has.
  // Named: the very program Setup tried, for when this server's PATH is not the one Setup had.
  const named = process.env[`AHI_${id.toUpperCase()}_BIN`], own = managedProgram(id), found = own ? null : ((named && whichOnPath(named)) || whichOnPath(id));
  return own ?? (found ? { command: found, prefix: [] } : null);
}
/** The copy Setup installed inside AHI. */
function managedProgram(id: BrainId): { command: string; prefix: string[] } | null {
  if (!process.env.AHI_AI_ROOT) return null;
  const dir = resolve(process.env.AHI_AI_ROOT, "tools/node_modules", SPECS[id].pkg);
  try {
    const { bin } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { bin: string | Record<string, string> };
    const entry = resolve(dir, typeof bin === "string" ? bin : bin[id]);
    if (!whichOnPath(entry)) return null;
    return /\.[cm]?js$/i.test(entry) ? { command: process.execPath, prefix: [entry] } : { command: entry, prefix: [] };
  } catch {
    return null;
  }
}

type Ask = (command: string, args: string[], home: string) => Promise<{ code: number | null; out: string }>;
const askProgram: Ask = (command, args, home) =>
  new Promise((done) => {
    execFile(command, args, { timeout: 20_000, windowsHide: true, env: { ...process.env, HOME: home, USERPROFILE: home } }, (err, stdout) => {
      // A program that ran and said no has an exit code; one that never answered has none.
      done({ code: err ? (typeof err.code === "number" ? err.code : null) : 0, out: stdout });
    });
  });

/** "Not logged in · Please run /login", an expired or withdrawn sign-in: what a turn on Claude fails with. */
export function isSignedOutError(message: string): boolean {
  return /not logged in|please run \/login|failed to authenticate|oauth token (has )?(expired|been revoked|revoked)|api_error_status=401\b/i.test(message);
}

interface BrainsOptions {
  ask?: Ask;
  program?: typeof brainProgram;
  stateFile?: string;
  now?: () => number;
}

export class Brains {
  private brains: Brain[] = BRAIN_IDS.map((id) => ({ id, label: SPECS[id].label, state: "off", why: "not-checked", runs: RUNS.has(id), plan: null }));
  private checkedAt = 0;
  private running: Promise<void> | null = null;
  private again = false;
  private watchers: FSWatcher[] = [];
  /** A turn was refused although the program still says "signed in" (a withdrawn sign-in): believed until something changes. */
  private readonly refused = new Set<BrainId>();
  private readonly listeners = new Set<() => void>();
  private readonly ask: Ask;
  private readonly program: typeof brainProgram;
  private readonly now: () => number;
  private readonly seenFile: string;

  constructor(o: BrainsOptions = {}) {
    this.ask = o.ask ?? askProgram;
    this.program = o.program ?? brainProgram;
    this.now = o.now ?? Date.now;
    this.seenFile = o.stateFile ?? join(gatewayStateRoot(), "brains-seen.json");
  }

  list(): Brain[] {
    return this.brains;
  }
  /** The first look has been taken: until then "off" only means "not known yet". */
  get known(): boolean {
    return this.checkedAt > 0;
  }
  onChange(fn: () => void): void {
    this.listeners.add(fn);
  }

  /** Look again unless the last look is younger than maxAgeMs. Never throws. */
  refresh(maxAgeMs = 0): Promise<void> {
    if (this.running) {
      if (maxAgeMs === 0) this.again = true; // something changed while looking: look once more after
      return this.running;
    }
    if (this.checkedAt && this.now() - this.checkedAt < maxAgeMs) return Promise.resolve();
    this.running = (async () => {
      do {
        this.again = false;
        const seen = this.seen();
        const found = await Promise.all(BRAIN_IDS.map((id) => this.look(id, seen)));
        const linked = [...new Set([...seen, ...found.filter((b) => b.state === "ready").map((b) => b.id)])];
        // Once, for all of them. A list that cannot be read is left as it is.
        const kept = linked.length > seen.length ? (showState(this.seenFile, isList<string>) ?? (existsSync(this.seenFile) ? null : [])) : null;
        if (kept) atomicWriteJson(this.seenFile, [...new Set([...kept, ...linked])]);
        // Published as things stand now: a turn may have been refused while the slowest one was still answering.
        this.set(found.map((b) => (b.state === "ready" && this.refused.has(b.id) ? { ...b, state: "attention", why: "signed-out" } : b)));
        this.checkedAt = this.now();
      } while (this.again);
    })()
      .catch((err) => console.error("[setup] could not check the brains:", (err as Error).message))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  /** What a turn on this brain just proved. */
  turnSignedOut(id: BrainId = "claude"): void {
    this.refused.add(id);
    this.set(this.brains.map((b) => (b.id === id ? { ...b, state: "attention", why: "signed-out" } : b)));
  }
  /** A turn on it succeeded, or its sign-in was just made and tried in Setup. Nothing else clears a refusal. */
  turnWorked(id: BrainId = "claude"): void {
    if (!this.refused.delete(id)) return;
    void this.refresh();
  }

  /** Look again when a brain is signed in, signed out or installed. */
  watch(): void {
    for (const id of BRAIN_IDS) {
      const file = join(brainHome(id), SPECS[id].signIn);
      let timer: NodeJS.Timeout | null = null;
      const changed = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          this.refused.delete(id);
          void this.refresh();
        }, 400);
        timer.unref();
      };
      // The folder, not the file: sign-ins replace the file. Until the brain's own folder is there, its parent.
      for (const dir of [dirname(file), brainHome(id)]) {
        if (!existsSync(dir)) continue;
        try {
          const names = new Set([".claude", ".codex", ".gemini", file.split(/[\\/]/).pop()!]);
          const w = watch(dir, { persistent: false }, (_e, name) => void ((!name || names.has(String(name))) && changed()));
          w.on("error", () => w.close());
          this.watchers.push(w);
        } catch {
          /* no watching on this disk: the periodic look finds it */
        }
        break;
      }
    }
  }
  close(): void {
    for (const w of this.watchers.splice(0)) w.close();
  }

  private async look(id: BrainId, seen: string[]): Promise<Brain> {
    const spec = SPECS[id];
    const brain = (state: PartState, why: Reason | null, plan: boolean | null = null): Brain => ({ id, label: spec.label, state, why, runs: RUNS.has(id), plan });
    const was = seen.includes(id) || (id === "claude" && !!process.env.AHI_AI_ROOT && !!process.env.AHI_CLAUDE_BIN); // Setup names it once it was linked
    const run = this.program(id);
    if (!run) return was ? brain("attention", "not-installed") : brain("off", "not-installed");
    let ok = false;
    let plan: boolean | null = null;
    if (spec.status) {
      const r = await this.ask(run.command, [...run.prefix, ...spec.status], brainHome(id));
      if (r.code === null) {
        // No answer is not "signed out": keep what was known, or say so.
        const before = this.brains.find((b) => b.id === id)!;
        return before.why === "not-checked" ? brain(was ? "attention" : "off", "no-answer") : before;
      }
      try {
        ok = r.code === 0 && spec.signedIn(r.out);
        if (ok && id === "claude") plan = (JSON.parse(r.out) as { authMethod?: string }).authMethod === "claude.ai" && !process.env.ANTHROPIC_API_KEY;
      } catch {
        ok = false;
      }
    } else ok = existsSync(join(brainHome(id), spec.signIn));
    return ok ? brain("ready", null, plan) : was ? brain("attention", "signed-out") : brain("off", "not-linked");
  }
  private seen(): string[] {
    return showState(this.seenFile, isList<string>)?.filter((x) => typeof x === "string") ?? [];
  }
  private set(next: Brain[]): void {
    const changed = JSON.stringify(next) !== JSON.stringify(this.brains);
    this.brains = next;
    if (changed) for (const fn of this.listeners) fn();
  }
}

/**
 * The brain a turn should run on: the one chosen if it works, else another that works here, else the one chosen, so
 * its own failure is said plainly. `changed` = say so in the reply. `known` false (the first look is not in): as chosen.
 */
export function pickBrain(wanted: BrainId, brains: Brain[], known = true): { id: BrainId; changed: boolean } {
  const works = (b: Brain | undefined) => !!b && b.runs && b.state === "ready";
  if (!known || works(brains.find((b) => b.id === wanted))) return { id: wanted, changed: false };
  const other = brains.find(works);
  return other ? { id: other.id, changed: true } : { id: wanted, changed: false };
}

let shared: Brains | null = null;
/** The one look at this install's brains. */
export function installBrains(): Brains {
  return (shared ??= new Brains());
}
/** Claude does the work here: it is ready, or nothing that runs here is and its own failure is what to say. */
export function claudeWorks(brains: Pick<Brains, "known" | "list"> = installBrains()): boolean {
  return claudeLinked(brains) && pickBrain("claude", brains.list(), brains.known).id === "claude";
}
/** Is Claude linked here at all? Signed out still counts: that is said on the screen and put right. Before the first look nothing is known, so it counts. */
export function claudeLinked(brains: Pick<Brains, "known" | "list"> = installBrains()): boolean {
  const state = brains.list().find((b) => b.id === "claude")?.state;
  return !brains.known || state === "ready" || state === "attention";
}
