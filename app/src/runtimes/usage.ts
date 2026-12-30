/* ============================================================
   runtimes/usage.ts — budget reporting for non-Claude turns.

   Claude turns carry their own dollar figure (--max-budget-usd caps them,
   `result.total_cost_usd` reports them). Codex on a ChatGPT plan and Gemini
   on an API key report tokens, not dollars, so each turn appends one line
   — who, which brain and model, how long, how many tokens — to
   runtime-usage.jsonl in the gateway state root. Counts only, never text.
   The wall-clock ceiling (BOT_MAX_TURN_SECONDS*) bounds every turn; API-billed
   runtimes also get a per-turn token ceiling (turnTokenCeiling).
   ============================================================ */

import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensureDir, gatewayStateRoot } from "../multi-user-paths.js";
import type { UsageNumbers } from "./adapters.js";

/**
 * Tokens one turn may spend on an API-billed runtime before it is stopped
 * (default 2,000,000; RUNTIME_TURN_TOKEN_CEILING overrides).
 * Gemini on an API key is billed per token; Codex on the flat ChatGPT plan is
 * not, and stays uncapped (undefined).
 */
export function turnTokenCeiling(runtime: string, env: NodeJS.ProcessEnv = process.env): number | undefined {
  if (runtime !== "gemini" || !env.GEMINI_API_KEY) return undefined;
  const n = Number(env.RUNTIME_TURN_TOKEN_CEILING);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 2_000_000;
}

/** One line per attempt, finished or not (`result`: ok, aborted, or the failure kind). */
export function recordRuntimeUsage(u: { runtime: string; model?: string; bot: string; durationMs: number; usage: UsageNumbers; result: string }): void {
  try {
    const file = join(gatewayStateRoot(), "runtime-usage.jsonl");
    ensureDir(dirname(file));
    const line = {
      at: new Date().toISOString(),
      runtime: u.runtime,
      model: u.model ?? null,
      bot: u.bot,
      result: u.result,
      duration_ms: u.durationMs,
      input_tokens: u.usage.input ?? null,
      cached_input_tokens: u.usage.cached ?? null,
      output_tokens: u.usage.output ?? null,
      total_tokens: u.usage.total ?? null,
    };
    appendFileSync(file, JSON.stringify(line) + "\n");
  } catch (err) {
    console.warn(`[runtimes] usage line not written: ${(err as Error).message}`);
  }
}
