/* ============================================================
   runtimes/cli-turn.ts — spawn one Codex/Gemini turn the way the Claude
   path spawns `claude -p` (claude-invoke.ts streamClaude), so a Stop, a
   barge-in, the wall-clock ceiling, a gateway restart and the global spawn
   cap behave the same whichever brain is thinking:
     - its own process group (Stop ends the CLI and everything it started);
     - unshielded from the gateway's OOM protection;
     - one of the global spawn slots, held until the PROCESS exits;
     - settled on the CLI's terminal event, not its exit (a lingering child
       never holds a finished reply), then SIGTERM → SIGKILL if it lingers.

   STRIPPED ENVIRONMENT: Codex writes its inherited environment,
   values and all, into plaintext shell snapshots, and the gateway's env
   carries every live key. A child here gets only the variables below plus
   the runtime's own sign-in (adapters.ts extraEnv: Gemini's API key; Codex
   signs in from ~/.codex/auth.json and gets no key at all).
   ============================================================ */

import type { RawStep } from "../app-next/steps.js";
import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { GatewayStreamEvent } from "../claude-invoke.js";
import { acquireGlobalSpawnSlot } from "../concurrency.js";
import { unshieldChild } from "../lifecycle.js";
import { classifyFailure, type AdapterTurn, type FailureKind, type RuntimeAdapter, type UsageNumbers } from "./adapters.js";

const PASSED_ENV = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "TMPDIR",
  "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
  "SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
  "AHI_HOME", "AHI_AI_ROOT", "AHI_GATEWAY_STATE_DIR", "AHI_GATEWAY_BUSINESS_DIR",
] as const;

/** The child's whole environment: the safe base, then the caller's AHI_* turn vars, then the runtime's sign-in. */
export function strippedEnv(turnEnv: Record<string, string>, extra: Record<string, string>, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASSED_ENV) if (from[k]) env[k] = from[k]!;
  return { ...env, ...turnEnv, ...extra };
}

export interface CliTurnInput {
  adapter: RuntimeAdapter;
  turn: AdapterTurn;
  streamId: string;
  botName: string;
  emit: (e: GatewayStreamEvent) => void;
  onStep?: (step: RawStep) => void;
  abortSignal?: AbortSignal;
  ceilingSec: number;
  /** When the turn's ceiling runs out (epoch ms). It started before the prompt hooks, so they count against it. */
  deadlineAt: number;
  /** Tokens this turn may spend (API-billed runtimes only; adapter.tokenSpend reads the spend). Absent = uncapped. */
  tokenCeiling?: number;
  /** AHI_AGENT, AHI_USER_ID, AHI_THREAD_TAIL_FILE and the caller's childEnv. */
  turnEnv: Record<string, string>;
}

export interface CliTurnOutcome {
  ok: boolean;
  text: string;
  sessionId?: string;
  model?: string;
  usage: UsageNumbers;
  /** A tool ran: a failure after this is never replayed on another brain. */
  toolUsed: boolean;
  textEmitted: boolean;
  aborted?: "stopped" | "steered";
  failure?: { kind: FailureKind; detail: string };
  durationMs: number;
  /**
   * Settles when the CLI process has exited (a reply goes out at its terminal
   * event, before that). Bounded: a lingering CLI is SIGTERMed, then SIGKILLed.
   * Wait on it before touching the CLI's own session file.
   */
  exited: Promise<void>;
}

const envMs = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
/** SIGTERM, then this long, then SIGKILL on the whole group — a hung CLI never holds its spawn slot. */
const forceKillMs = () => envMs("RUNTIME_FORCE_KILL_MS", 5_000);

/** The last line of a reply that asks for a yes to the whole job (app-next/turn.ts). It is for the app: never shown, never said. */
export const NEEDS_YES = /\n?\s*\[\[needs_yes:\s*([^\]\n]{1,300})\]\]\s*$/;
const MARK = "[[needs_yes:";
/** Where that line may be starting in what came so far; -1 when it is not. */
function startsMark(t: string): number {
  for (let i = t.indexOf("["); i >= 0; i = t.indexOf("[", i + 1)) {
    const rest = t.slice(i);
    if (rest.startsWith(MARK) ? !/\]\]\s*\S/.test(rest) : MARK.startsWith(rest)) return t.slice(0, i).trimEnd().length;
  }
  return -1;
}

export async function runCliTurn(input: CliTurnInput): Promise<CliTurnOutcome> {
  const { adapter, turn, streamId, botName, emit, abortSignal } = input;
  const started = Date.now();
  const outcome: CliTurnOutcome = { ok: false, text: "", usage: {}, toolUsed: false, textEmitted: false, durationMs: 0, exited: Promise.resolve() };
  const abortReason = (): "stopped" | "steered" => (abortSignal?.reason === "steered" ? "steered" : "stopped");

  // The stream opens on the first thing worth showing: a CLI that fails before
  // saying anything leaves no bubble behind, so a fallback answer is the only one.
  let streamOpen = false;
  const send = (e: GatewayStreamEvent) => {
    if (!streamOpen) {
      streamOpen = true;
      // `runtime` names the brain answering (absent on Claude's own stream).
      emit({ type: "stream-start", streamId, botName, runtime: adapter.id });
    }
    emit(e);
  };
  // A Stop before the spawn ends the way a stopped Claude turn does (start, then stopped/steered).
  const stoppedEarly = (): CliTurnOutcome => {
    send({ type: "stream-error", streamId, botName, error: abortReason() });
    return { ...outcome, aborted: abortReason() };
  };
  if (abortSignal?.aborted) return stoppedEarly();
  const { spawnId, release } = await acquireGlobalSpawnSlot(botName);
  if (abortSignal?.aborted) {
    release();
    return stoppedEarly();
  }

  let markExited!: () => void;
  outcome.exited = new Promise<void>((r) => (markExited = r));
  return await new Promise<CliTurnOutcome>((resolve) => {
    const bin = adapter.bin();
    const args = adapter.args(turn);
    console.log(`[runtime-spawn] SPAWN spawn#${spawnId} runtime=${adapter.id} bot=${botName} streamId=${streamId} model=${turn.model ?? "default"} resume=${turn.resumeId ? 1 : 0} tools=${turn.toolMode} images=${turn.images.length}`);
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(bin.command, [...bin.prefix, ...args], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        env: strippedEnv(input.turnEnv, adapter.extraEnv(turn)),
      }) as ChildProcessWithoutNullStreams;
      unshieldChild(proc.pid);
    } catch (err) {
      release();
      markExited();
      const detail = `spawn ${bin.command}: ${(err as Error).message}`;
      resolve({ ...outcome, failure: { kind: classifyFailure(detail), detail }, durationMs: Date.now() - started });
      return;
    }

    let settled = false;
    let released = false;
    let timedOut = false;
    let overBudget = false;
    let doneAt: number | null = null;
    let lingerTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let budgetTimer: NodeJS.Timeout | undefined;
    // Bytes, decoded across chunk boundaries: a multibyte character split between two reads stays whole.
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    let stdoutBuf = "";
    let stderr = "";
    const errors: string[] = [];
    // Answer text in segments: a tool call closes a segment, the reply is the last one (Claude's `result`).
    const segments: string[] = [];
    let open = false;
    let finalIdx = -1;

    const releaseSlot = () => {
      if (!released) {
        released = true;
        release();
      }
    };
    const terminate = (sig: NodeJS.Signals = "SIGTERM") => {
      if (process.platform !== "win32" && proc.pid) {
        try {
          process.kill(-proc.pid, sig);
          return;
        } catch {}
      }
      proc.kill(sig);
    };
    /** End the turn's whole process group: SIGTERM now, SIGKILL if anything is still there after the grace. */
    const endGroup = () => {
      terminate();
      if (!killTimer) killTimer = setTimeout(() => terminate("SIGKILL"), forceKillMs());
    };
    const ceiling = setTimeout(() => {
      timedOut = true;
      console.warn(`[runtime] ${streamId} runtime=${adapter.id} bot=${botName} hit ${input.ceilingSec}s ceiling — ending its process group`);
      endGroup();
    }, Math.max(0, input.deadlineAt - Date.now()));
    const onAbort = () => {
      console.warn(`[runtime] ${streamId} aborted by signal`);
      endGroup();
    };
    // Per-turn token ceiling (API-billed runtimes): read the spend from the CLI's own session record while it runs.
    if (input.tokenCeiling !== undefined && adapter.tokenSpend) {
      const ceilingTokens = input.tokenCeiling;
      const spend = adapter.tokenSpend.bind(adapter);
      budgetTimer = setInterval(() => {
        if (!outcome.sessionId || doneAt !== null) return;
        const spent = spend(outcome.sessionId, started);
        if (spent <= ceilingTokens) return;
        overBudget = true;
        outcome.usage = { ...outcome.usage, total: spent };
        clearInterval(budgetTimer);
        console.warn(`[runtime] ${streamId} runtime=${adapter.id} bot=${botName} spent ${spent} tokens, over the ${ceilingTokens} ceiling — ending its process group`);
        endGroup();
      }, envMs("RUNTIME_TOKEN_POLL_MS", 2_000));
    }
    if (abortSignal?.aborted) onAbort();
    else abortSignal?.addEventListener("abort", onAbort, { once: true });

    /** The reply: the segment marked final, else the last one with words in it. */
    const replyText = () => ((finalIdx >= 0 ? segments[finalIdx] : [...segments].reverse().find((s) => s.trim())) ?? "").trim();
    const finish = (extra: Partial<CliTurnOutcome>) => {
      if (settled) return;
      settled = true;
      clearTimeout(ceiling);
      clearInterval(budgetTimer);
      abortSignal?.removeEventListener("abort", onAbort);
      resolve({ ...outcome, text: replyText(), ...extra, durationMs: Date.now() - started });
    };

    /** The end of what came that may yet become the line to the app: held back, for nobody reads or hears that one. */
    let maybe = "";
    const chunk = (more: string, last = false) => {
      const all = maybe + more, at = last ? (NEEDS_YES.exec(all)?.index ?? -1) : startsMark(all), text = at < 0 ? all : all.slice(0, at);
      maybe = at < 0 || last ? "" : all.slice(at);
      if (!text) return;
      outcome.textEmitted = true;
      send({ type: "stream-chunk", streamId, botName, chunk: text });
    };

    const handle = (line: string) => {
      if (doneAt !== null) return; // after the terminal event nothing more is this turn's
      const t = line.trim();
      if (!t) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(t);
      } catch {
        return;
      }
      for (const a of adapter.parse(ev)) {
        if (a.kind === "session") outcome.sessionId = a.id;
        else if (a.kind === "model") outcome.model = a.model;
        else if (a.kind === "usage") outcome.usage = a.usage;
        else if (a.kind === "tool") {
          outcome.toolUsed = true;
          open = false;
          send({ type: "stream-tool-use", streamId, botName, toolName: a.name });
          input.onStep?.({ kind: "tool", id: a.id, name: a.name, input: a.input });
        } else if (a.kind === "failed") {
          input.onStep?.({ kind: "result", id: a.id, failed: true, text: a.text });
        } else if (a.kind === "text") {
          if (a.delta && open) {
            segments[segments.length - 1] += a.text;
            chunk(a.text);
          } else {
            // A new message: separate it from what streamed before, as a reader would see it.
            chunk(segments.some((s) => s.trim()) ? `\n\n${a.text}` : a.text);
            segments.push(a.text);
            open = a.delta;
          }
          if (a.final) finalIdx = segments.length - 1;
        } else if (a.kind === "error") errors.push(a.message);
        else if (a.kind === "done") {
          doneAt = Date.now();
          if (a.ok && !abortSignal?.aborted) {
            outcome.ok = true;
            chunk("", true);
            send({ type: "stream-end", streamId, botName, finalText: replyText().replace(NEEDS_YES, "") || undefined });
            finish({});
          } else if (!a.ok && a.message) errors.push(a.message);
          // Give the CLI a moment to exit on its own, then end its group.
          lingerTimer = setTimeout(endGroup, envMs("TURN_RESULT_EXIT_GRACE_MS", 3_000));
        }
      }
    };

    proc.stdout.on("data", (d: Buffer) => {
      stdoutBuf += outDecoder.write(d);
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const l of lines) handle(l);
    });
    proc.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 8_192) stderr += errDecoder.write(d);
    });
    proc.stdin.on("error", () => {}); // a CLI that dies before reading stdin must not crash the gateway
    proc.stdin.end(turn.prompt);

    proc.on("close", (code, signal) => {
      stdoutBuf += outDecoder.end();
      if (stdoutBuf.trim()) handle(stdoutBuf);
      clearTimeout(lingerTimer);
      clearTimeout(killTimer);
      clearInterval(budgetTimer);
      releaseSlot();
      markExited();
      const dur = Date.now() - started;
      console.log(`[runtime-spawn] EXIT spawn#${spawnId} runtime=${adapter.id} bot=${botName} code=${code ?? "n/a"} signal=${signal ?? "n/a"} dur=${dur}ms`);
      if (doneAt === null && proc.pid && process.platform !== "win32") {
        // A turn that ended without its terminal event may leave descendants; count only, never list.
        execFile("pgrep", ["-c", "-g", String(proc.pid)], { timeout: 2_000 }, (_e, out) => {
          const n = String(out ?? "").trim();
          if (n && n !== "0") console.warn(`[runtime] ${streamId} ${n} process(es) left in the turn's group`);
        });
      }
      if (settled) return;
      if (abortSignal?.aborted) {
        send({ type: "stream-error", streamId, botName, error: abortReason() });
        finish({ aborted: abortReason() });
        return;
      }
      if (timedOut) {
        send({ type: "stream-error", streamId, botName, error: "timeout_sigterm" });
        finish({ failure: { kind: "timeout", detail: `timed out after ${input.ceilingSec}s` } });
        return;
      }
      if (overBudget) {
        if (streamOpen) emit({ type: "stream-error", streamId, botName, error: "runtime_budget" });
        finish({ failure: { kind: "budget", detail: `over the ${input.tokenCeiling} token ceiling` } });
        return;
      }
      const detail = (errors.join(" | ") || stderr.trim().split("\n").slice(-3).join(" ") || `exit ${code ?? signal ?? "unknown"}`).slice(0, 600);
      const kind = classifyFailure(detail);
      // A bubble that already shows something is closed as failed; the caller says what happens next.
      if (streamOpen) emit({ type: "stream-error", streamId, botName, error: `runtime_${kind}` });
      finish({ failure: { kind, detail } });
    });

    proc.on("error", (err) => {
      if (proc.pid !== undefined) {
        console.warn(`[runtime] ${streamId} process error after spawn (${err.message}) — waiting for exit`);
        return;
      }
      releaseSlot();
      markExited();
      const detail = `spawn ${bin.command}: ${err.message}`;
      finish({ failure: { kind: classifyFailure(detail), detail } });
    });
  });
}
