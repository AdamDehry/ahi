/* ============================================================
   runtimes/adapters.ts — how each non-Claude CLI is driven and read.

   An adapter turns one gateway turn into argv for its CLI, and each JSON
   line the CLI prints into the gateway's own stream events (the same ones
   the Claude path emits, so the app, Telegram and the voice path cannot tell
   which brain answered except by the brain chip). Spawning, Stop, the
   ceiling and settling live in cli-turn.ts; this file is pure and tested
   against the CLIs' real output (test/runtimes-adapters.test.ts, lines
   captured from codex-cli 0.179.0 and gemini 0.61.0).

   Capability mapping (no CLI here has Claude Code's per-tool allowlist, so
   the agent's Claude tool set maps to the nearest whole-runtime mode):
     agent has Bash               → Codex danger-full-access · Gemini yolo
     agent writes but has no Bash → Codex workspace-write    · Gemini auto_edit
     agent only reads / no tools  → Codex read-only          · Gemini plan
   ============================================================ */

import { readFileSync } from "node:fs";
import { brainHome, brainProgram } from "../setup/brains.js";
import { codexHome } from "./catalog.js";
import { codexHookArgs, geminiHookHome } from "./hooked.js";
import { runtimeSessionFiles } from "./session-files.js";
import type { OtherRuntimeId } from "./types.js";

export type ToolMode = "full" | "write" | "read";

export interface AdapterTurn {
  model?: string;
  /** The base system prompt: only for a fresh session (both CLIs keep it in the session after). */
  systemPrompt: string | null;
  /** The prompt text sent on stdin (context + per-turn notes + the message). */
  prompt: string;
  resumeId: string | null;
  toolMode: ToolMode;
  addDirs: string[];
  images: string[];
  ephemeral: boolean;
  /** How hard it thinks: a level this model takes (effort.ts). Absent = its own default. */
  effort?: string;
  /** Codex's lane. Absent = what its settings file says. */
  speed?: "standard" | "fast";
  /** The check in front of every tool, for this launch only (hooked.ts). */
  hook?: { command: string; home?: string };
}

export interface UsageNumbers {
  input?: number;
  output?: number;
  cached?: number;
  /** Set when the turn was stopped at its token ceiling: what it had spent by then. */
  total?: number;
}

/** What one parsed line means to the gateway. */
export type AdapterAction =
  | { kind: "session"; id: string }
  | { kind: "model"; model: string }
  | { kind: "text"; text: string; delta: boolean; final?: boolean }
  | { kind: "tool"; name: string; id?: string; input?: unknown }
  /** That tool did not work. */
  | { kind: "failed"; id: string; text: string }
  | { kind: "usage"; usage: UsageNumbers }
  | { kind: "error"; message: string }
  | { kind: "done"; ok: boolean; message?: string };

/** What is started: a program, and what comes before its own arguments (a script run by this server's Node). */
export interface Program {
  command: string;
  prefix: string[];
}

const withId = (id: unknown) => (typeof id === "string" ? { id } : {});

export interface RuntimeAdapter {
  id: OtherRuntimeId;
  /**
   * True when the CLI has no system-prompt option that keeps its own tool
   * instructions (Gemini): the base prompt then leads the first message of a
   * fresh session, and images ride as @path references in the prompt.
   */
  promptCarriesSystem: boolean;
  /** The program as AHI Setup installed it, or the person's own on a server run by hand. */
  bin(): Program;
  args(turn: AdapterTurn): string[];
  /** Child env beyond the stripped base (cli-turn.ts): the runtime's own sign-in, nothing else. */
  extraEnv(turn?: AdapterTurn): Record<string, string>;
  parse(line: Record<string, unknown>): AdapterAction[];
  /**
   * Tokens this session has spent since `sinceMs`, read while the turn runs —
   * for the per-turn token ceiling on API-billed runtimes. Absent = this
   * runtime is not capped (Codex on the flat ChatGPT plan).
   */
  tokenSpend?(sessionId: string, sinceMs: number): number;
}

/**
 * Gemini's chat file records every model call with its token counts (one JSON
 * line per message; a message can be rewritten, so the last line per id wins).
 * The stream itself carries totals only at the end, too late for a ceiling.
 */
export function geminiTokensSince(sessionId: string, sinceMs: number): number {
  const perCall = new Map<string, number>();
  for (const f of runtimeSessionFiles("gemini", sessionId, sinceMs)) {
    let raw: string;
    try {
      raw = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split("\n")) {
      if (!line.includes('"tokens"')) continue;
      try {
        const r = JSON.parse(line) as { id?: string; type?: string; timestamp?: string; tokens?: { total?: number } };
        if (r.type !== "gemini" || typeof r.tokens?.total !== "number" || Date.parse(r.timestamp ?? "") < sinceMs) continue;
        perCall.set(r.id ?? `${perCall.size}`, r.tokens.total);
      } catch {}
    }
  }
  let sum = 0;
  for (const n of perCall.values()) sum += n;
  return sum;
}

/* ── Codex ──────────────────────────────────────────────────────────── */

/** A TOML basic string (JSON's escapes are TOML's; lone surrogates are not, so they go). */
export function tomlString(s: string): string {
  return JSON.stringify(s.replace(/[\uD800-\uDFFF]/g, (c, i, all) => {
    const code = c.charCodeAt(0);
    const next = all.charCodeAt(i + 1);
    const prev = all.charCodeAt(i - 1);
    const paired = code < 0xdc00 ? next >= 0xdc00 && next <= 0xdfff : prev >= 0xd800 && prev < 0xdc00;
    return paired ? c : "";
  }));
}

const CODEX_TOOL_NAMES: Record<string, string> = {
  command_execution: "Bash",
  file_change: "Edit",
  web_search: "WebSearch",
};

export const codexAdapter: RuntimeAdapter = {
  id: "codex",
  promptCarriesSystem: false,
  bin: () => brainProgram("codex") ?? { command: "codex", prefix: [] },
  args(turn) {
    const sandbox = turn.toolMode === "full" ? "danger-full-access" : turn.toolMode === "write" ? "workspace-write" : "read-only";
    const a = [
      "exec",
      "--json",
      "--skip-git-repo-check",
      // The owner's own Codex hooks are for their Codex
      // sessions, not for an agent's gateway turn — the gateway brings that
      // agent's own context (the AHI retrieval hook, run by cli-turn.ts).
      ...(turn.hook ? codexHookArgs(turn.hook.command) : ["--disable", "hooks"]),
      // Fan-out children bypass the turn's process group and the spawn cap
      // (one turn can become many); connectors reach outside accounts.
      "--disable", "multi_agent",
      "--disable", "apps",
      "-s", sandbox,
      "-c", 'approval_policy="never"',
    ];
    if (turn.model && turn.model !== "auto") a.push("-m", turn.model);
    if (turn.effort) a.push("-c", `model_reasoning_effort=${tomlString(turn.effort)}`);
    if (turn.speed) a.push("-c", `service_tier=${turn.speed === "fast" ? '"fast"' : '"default"'}`);
    if (turn.systemPrompt) a.push("-c", `developer_instructions=${tomlString(turn.systemPrompt)}`);
    if (turn.ephemeral) a.push("--ephemeral");
    if (turn.toolMode !== "read") for (const d of turn.addDirs) a.push("--add-dir", d);
    for (const img of turn.images) a.push("-i", img);
    if (turn.resumeId) a.push("resume", turn.resumeId, "-");
    else a.push("-");
    return a;
  },
  // Its own folder, where Setup signed it in. No key: it reads its sign-in there itself.
  extraEnv: () => ({ CODEX_HOME: codexHome() }),
  parse(ev) {
    const type = ev.type as string;
    if (type === "thread.started" && typeof ev.thread_id === "string") return [{ kind: "session", id: ev.thread_id }];
    if (type === "item.started" || type === "item.completed") {
      const item = (ev.item ?? {}) as Record<string, unknown>;
      const it = item.type as string;
      if (type === "item.started") {
        if (CODEX_TOOL_NAMES[it]) return [{ kind: "tool", name: CODEX_TOOL_NAMES[it], ...withId(item.id), input: { command: item.command, query: item.query, file_path: (item.changes as Array<{ path?: string }> | undefined)?.[0]?.path } }];
        if (it === "mcp_tool_call") return [{ kind: "tool", name: `mcp:${String(item.server ?? "")}.${String(item.tool ?? "")}`, ...withId(item.id) }];
        // `tool_call` wraps the concrete item for exec/patch (named above); anything else it names is its own tool.
        if (it === "tool_call" && typeof item.tool === "string" && !["exec", "shell", "apply_patch"].includes(item.tool)) {
          return [{ kind: "tool", name: item.tool, ...withId(item.id) }];
        }
        return [];
      }
      if (it === "agent_message" && typeof item.text === "string") {
        return [{ kind: "text", text: item.text, delta: false, final: item.phase === "final_answer" }];
      }
      if (item.status === "failed" && typeof item.id === "string") return [{ kind: "failed", id: item.id, text: String(item.aggregated_output ?? "") }];
      // `error` items are warnings ("model metadata not found"); a real failure ends the turn below.
      return [];
    }
    if (type === "turn.completed") {
      const u = (ev.usage ?? {}) as Record<string, number>;
      return [
        { kind: "usage", usage: { input: u.input_tokens, output: u.output_tokens, cached: u.cached_input_tokens } },
        { kind: "done", ok: true },
      ];
    }
    if (type === "turn.failed") {
      const err = (ev.error ?? {}) as Record<string, unknown>;
      return [{ kind: "done", ok: false, message: String(err.message ?? "turn failed") }];
    }
    if (type === "error") return [{ kind: "error", message: String(ev.message ?? "error") }];
    return [];
  },
};

/* ── Gemini ─────────────────────────────────────────────────────────── */

const GEMINI_TOOL_NAMES: Record<string, string> = {
  run_shell_command: "Bash",
  write_file: "Write",
  replace: "Edit",
  read_file: "Read",
  read_many_files: "Read",
  list_directory: "Glob",
  glob: "Glob",
  search_file_content: "Grep",
  google_web_search: "WebSearch",
  web_fetch: "WebFetch",
};

export const geminiAdapter: RuntimeAdapter = {
  id: "gemini",
  promptCarriesSystem: true,
  bin: () => brainProgram("gemini") ?? { command: "gemini", prefix: [] },
  args(turn) {
    const mode = turn.toolMode === "full" ? "yolo" : turn.toolMode === "write" ? "auto_edit" : "plan";
    // The prompt rides on stdin; -p "" switches the CLI to headless and appends stdin to it.
    const a = ["-p", "", "--output-format", "stream-json", "--approval-mode", mode, "--skip-trust"];
    if (turn.model && turn.model !== "auto") a.push("-m", turn.model);
    if (turn.resumeId) a.push("--resume", turn.resumeId);
    if (turn.addDirs.length) a.push("--include-directories", turn.addDirs.join(","));
    // An extension can bring hooks and tools of its own.
    if (turn.hook) a.push("-e", "none");
    return a;
  },
  // Gemini's headless sign-in is the API key; it is the only secret the child gets.
  extraEnv: (turn): Record<string, string> => {
    // Signed in without a key: that sign-in lives in his own home, so a level never moves the turn out of it.
    const key = process.env.GEMINI_API_KEY, effort = key ? turn?.effort : undefined;
    return { ...(key ? { GEMINI_API_KEY: key } : {}), ...(turn?.hook || effort ? { GEMINI_CLI_HOME: geminiHookHome(turn?.hook?.command, turn?.hook?.home, effort) } : { GEMINI_CLI_HOME: brainHome("gemini") }) };
  },
  tokenSpend: geminiTokensSince,
  parse(ev) {
    const type = ev.type as string;
    if (type === "init") {
      const out: AdapterAction[] = [];
      if (typeof ev.session_id === "string") out.push({ kind: "session", id: ev.session_id });
      if (typeof ev.model === "string") out.push({ kind: "model", model: ev.model });
      return out;
    }
    if (type === "message" && ev.role === "assistant" && typeof ev.content === "string") {
      return [{ kind: "text", text: ev.content, delta: ev.delta === true }];
    }
    if (type === "tool_use" && typeof ev.tool_name === "string") {
      return [{ kind: "tool", name: GEMINI_TOOL_NAMES[ev.tool_name] ?? ev.tool_name, ...withId(ev.tool_id), input: ev.parameters }];
    }
    if (type === "tool_result" && ev.status === "error" && typeof ev.tool_id === "string") return [{ kind: "failed", id: ev.tool_id, text: String((ev.error as { message?: string } | undefined)?.message ?? ev.output ?? "") }];
    if (type === "error") {
      const sev = String(ev.severity ?? "error");
      return sev === "warning" ? [] : [{ kind: "error", message: String(ev.message ?? "error") }];
    }
    if (type === "result") {
      const s = (ev.stats ?? {}) as Record<string, unknown>;
      // The CLI makes side calls (routing, summaries) on other models: report the one that did the most.
      const byUse = Object.entries((s.models ?? {}) as Record<string, { total_tokens?: number }>).sort(
        (a, b) => (b[1]?.total_tokens ?? 0) - (a[1]?.total_tokens ?? 0),
      );
      const models = byUse.map(([m]) => m).reverse();
      const out: AdapterAction[] = [
        { kind: "usage", usage: { input: s.input_tokens as number, output: s.output_tokens as number, cached: s.cached as number } },
      ];
      if (models.length) out.push({ kind: "model", model: models[models.length - 1] });
      const ok = ev.status === "success";
      const err = (ev.error ?? {}) as Record<string, unknown>;
      out.push({ kind: "done", ok, message: ok ? undefined : String(err.message ?? ev.status ?? "error") });
      return out;
    }
    return [];
  },
};

export const ADAPTERS: Record<OtherRuntimeId, RuntimeAdapter> = {
  codex: codexAdapter,
  gemini: geminiAdapter,
};

/* ── Failure reading ────────────────────────────────────────────────── */

export type FailureKind = "missing" | "limited" | "auth" | "model" | "timeout" | "budget" | "error";

/** What a CLI's failure text means, for the chat line and the fallback. */
export function classifyFailure(detail: string): FailureKind {
  const d = detail.toLowerCase();
  if (/enoent|not found: (codex|gemini)|command not found|spawn .* enoent/.test(d)) return "missing";
  if (/429|rate.?limit|usage.?limit|quota|resource.?exhausted|too many requests|limit reached|hit your .*limit|credits/.test(d)) return "limited";
  if (/model.{0,40}(not (found|supported|available))|model_not_found|unknown model|invalid model|not in (the )?accessible catalog/.test(d)) return "model";
  if (/\b401\b|\b403\b|unauthori[sz]ed|not logged in|log ?in required|please (log|sign) ?in|authenticat|api key/.test(d)) return "auth";
  return "error";
}

export function failurePhrase(kind: FailureKind): string {
  switch (kind) {
    case "missing":
      return "isn't installed here";
    case "limited":
      return "is limited right now";
    case "auth":
      return "isn't signed in";
    case "model":
      return "can't run that model";
    case "timeout":
      return "took too long";
    case "budget":
      return "hit this turn's token ceiling";
    default:
      return "is down right now";
  }
}
