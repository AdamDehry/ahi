#!/usr/bin/env node
import { AI_ROOT } from "./ai-root.js";
/**
 * retrieval-cli.ts — UserPromptSubmit hook helper for the AHI gateway.
 *
 * Ship 1 architecture:
 *   - The gateway system prompt is kept stable (soul + foundation + core only)
 *     so Anthropic's prompt cache actually hits turn-over-turn.
 *   - Retrieval context moves OUT of the system prompt and INTO the per-turn
 *     user message via the UserPromptSubmit hook protocol.
 *   - This CLI is what the hook shells out to. It reads the hook stdin JSON
 *     (which includes `prompt` = the user's submitted text), reads
 *     AHI_AGENT from env (set by the gateway when spawning `claude`), calls
 *     recall(), and prints the hook's JSON output to stdout.
 *
 * Protocol (UserPromptSubmit):
 *   stdin: { session_id, transcript_path, cwd, permission_mode,
 *            hook_event_name: "UserPromptSubmit", prompt }
 *   stdout: { hookSpecificOutput: { hookEventName, additionalContext } }
 *   stderr: "[ahi-retrieval] ..." telemetry marker (shown in transcript /
 *           streamed back to the gateway via subprocess stderr).
 *   exit:   0 on success (including the "no context" case — we just emit an
 *           empty additionalContext). Non-zero on unexpected failure; the
 *           gateway treats that as a soft failure — the turn still runs,
 *           just without retrieval.
 */

import { readFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";

import { formatRecalled, recall, type Recalled } from "./retrieval.js";
import { buildTurnTimeContext } from "./time-context.js";
// pre-pass that translates English keywords on the live turn into
// {shaar, shoresh} coordinates so we can (a) surface those gates to the
// agent as machine-readable hints (it can then call `Skill(memory-fetch)`
// to lazy-load deeper material at that address) and (b) bias scoring
// toward sessions sharing the same address. Address book lives in
// `./shaar-shoresh.ts` — a TS port of the canonical JS module at
// `~/ai/infra/sessions/scripts/shaar_shoresh_address_book.mjs`. Both
// versions intentionally redundant so the gateway build doesn't reach
// outside the source tree, and the enrichment script doesn't depend on
// dist artefacts. They MUST be kept in sync; document if you edit one.
// The same pre-pass goes on: after detecting the gates we open the
// distiller's episode index and inject the top-ranked summaries filed at
// those addresses, so relevant memory arrives IN the turn at zero tool cost.
// Still no spawn — a cached local file read.
import {
  gatesForQuery,
  formatGateHints,
  episodesForGates,
  episodeStats,
  EPISODE_INJECTION_AGENTS,
} from "./shaar-shoresh.js";
// the fact layer's error counter. The layer itself is invoked inside
// getRelevantContext, not here, because the detail harness scores that function
// and a layer the ruler cannot see is a layer nobody can justify.
import { factStats } from "./retrieval-facts.js";
import { HOOK_OUTPUT_LIMIT_BYTES, fitToBudget, limitBytes } from "./hook-budget.js";

interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  hook_event_name?: string;
  prompt?: string;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let buf = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (chunk) => {
      buf += chunk;
    });
    process.stdin.on("end", () => resolve(buf));
  });
}

/**
 * Who the gateway says this turn is for. AHI_USER_ID and nothing else: when it is
 * missing or blank there is no person, and everything that needs one is refused.
 * It never falls back to another variable, which an inherited shell could carry.
 */
function turnPrincipal(): string | null {
  return process.env.AHI_USER_ID?.trim() || null;
}

/** Every output leaves through here, so the size limit holds on every path: healthy, degraded and fatal. Returns what was written. */
function emitHookOutput(additionalContext: string): string {
  const limited = limitBytes(additionalContext);
  if (limited !== additionalContext) {
    process.stderr.write(
      `[ahi-retrieval] output-cut bytes=${Buffer.byteLength(additionalContext, "utf-8")} limit=${HOOK_OUTPUT_LIMIT_BYTES}\n`,
    );
  }
  additionalContext = limited;
  const payload = {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext,
    },
  };
  process.stdout.write(JSON.stringify(payload));
  return additionalContext;
}

// Michael's voice/style card — prepended to every michael turn's
// additionalContext. Read FRESH from disk each turn (no caching, no rebuild)
// so edits to STYLE.md take effect on the very next message.
const STYLE_CARD_PATH = resolve(AI_ROOT, "agents/memory/michael/STYLE.md");
const STYLE_CARD_HEADER = "## Michael — Voice & Style (always apply)";

function michaelStyleCard(): string {
  try {
    const text = readFileSync(STYLE_CARD_PATH, "utf-8").trim();
    if (!text) return "";
    return `${STYLE_CARD_HEADER}\n\n${text}`;
  } catch {
    // Fail-open: a missing/unreadable card must never block the turn.
    return "";
  }
}

// Every emit path for a known agent goes through here so the style card is
// present even on degraded turns (stdin errors, retrieval failures) — style
// is orthogonal to retrieval. The includes() guard prevents doubling the
// card if the body already carries it (e.g. a retrieved session quoting it,
// or a future move into the system prompt).
function emitForAgent(agent: string, body: string): string {
  if (agent === "michael" && !body.includes(STYLE_CARD_HEADER)) {
    const card = michaelStyleCard();
    if (card) {
      return emitHookOutput(body ? `${card}\n\n${body}` : card);
    }
  }
  return emitHookOutput(body);
}

/** What the per-turn context may use: the whole limit, less the style card that shares the output. */
function contextBudget(agent: string): number {
  if (agent !== "michael") return HOOK_OUTPUT_LIMIT_BYTES;
  const card = michaelStyleCard();
  return card ? Math.max(0, HOOK_OUTPUT_LIMIT_BYTES - Buffer.byteLength(card, "utf-8") - 2) : HOOK_OUTPUT_LIMIT_BYTES;
}

// Per-turn time context. Legacy "Current Moment" block unless the temporal
// envelope flag (AHI_TEMPORAL_ENVELOPE) covers this agent, in which case the
// event-derived envelope + standing time rules ride along. Every emit path —
// healthy and degraded — goes through here, so time context can never be the
// casualty of a retrieval failure. The stderr marker carries timing facts and
// zone only: no prompt text, no message content.
function timeBlock(userId: string | null, agent: string | null | undefined, input?: HookInput): string {
  const started = Date.now();
  try {
    const ctx = buildTurnTimeContext({
      userId,
      agent: agent ?? null,
      prompt: input?.prompt ?? null,
      sessionId: input?.session_id ?? null,
      transcriptPath: input?.transcript_path ?? null,
    });
    const t = ctx.telemetry;
    process.stderr.write(
      `[ahi-time] ok mode=${ctx.mode} agent=${agent ?? "none"} user=${userId ?? "none"}` +
        (t
          ? ` zone=${t.zone} offset=${t.offsetMinutes} zone_src=${t.zoneSource} continuity=${t.continuity} ` +
            `sources=${t.sources.join(",") || "none"} eta=${t.etaBlock ? 1 : 0} ev_err=${t.eventReadErrors}`
          : "") +
        ` chars=${ctx.text.length} ms=${Date.now() - started}\n`,
    );
    return ctx.text;
  } catch (err) {
    process.stderr.write(`[ahi-time] error agent=${agent ?? "none"} err=${(err as Error).message}\n`);
    return "";
  }
}

// The thread tail (thread-tail.ts): written by the gateway for a turn that
// starts without a resumed Claude session, named by AHI_THREAD_TAIL_FILE.
// Read-only here; absent/empty/unreadable = no tail. The stderr marker carries
// a size only — never message text.
function threadTailBlock(): string {
  const path = process.env.AHI_THREAD_TAIL_FILE?.trim();
  if (!path) return "";
  try {
    const text = readFileSync(path, "utf-8").trim();
    process.stderr.write(`[ahi-thread-tail] ok chars=${text.length}\n`);
    return text;
  } catch (err) {
    process.stderr.write(`[ahi-thread-tail] unreadable err=${(err as NodeJS.ErrnoException).code ?? "?"}\n`);
    return "";
  }
}

// Time block, then the thread tail right after it. Every emit path for a known
// agent — healthy and degraded — goes through here. The agent-less branches
// stay time-only (style-card.test.ts pins their shape); the gateway always
// sets AHI_AGENT, so a gateway turn never takes them.
function momentBlock(userId: string | null, agent: string | null | undefined, input?: HookInput): string {
  return [timeBlock(userId, agent, input), threadTailBlock()].filter(Boolean).join("\n\n");
}

interface Lookup {
  gateBlock: string;
  recalled: Recalled;
  marker: string;
}

/** The lookup itself: gate hints, episodes and the retrieved sessions for these words. */
async function lookUp(agent: string, prompt: string, userId: string | null): Promise<Lookup> {
  const started = Date.now();
  // Pre-pass — substring scan against the address book. Cheap (no
  // spawn, no async), runs ahead of the index-scan so we can log the
  // gate hits even if recent-context retrieval finds nothing.
  const prepassStart = Date.now();
  const gateHits = gatesForQuery(prompt);
  // Episode injection is opt-in per bot (v1: michael only). Wrapped so a
  // bad index degrades to gate-hints-only instead of breaking the turn.
  let episodes: ReturnType<typeof episodesForGates> = [];
  if (EPISODE_INJECTION_AGENTS.has(agent)) {
    try {
      episodes = episodesForGates(gateHits, { agent, principal: userId });
    } catch (err) {
      episodeStats.errors++;
      episodeStats.lastError = (err as Error).message;
      episodes = [];
    }
  }
  const prepassMs = Date.now() - prepassStart;
  const gateBlock = formatGateHints(gateHits, episodes);

  // `userId` is the authenticated principal (AHI_USER_ID — resolved by the
  // gateway from the Telegram sender ID, never from message content). It is
  // REQUIRED for principal-scoped categories: without it, retrieval returns
  // no `personal` sessions rather than falling back to the shared pool.
  const recalled = await recall(agent, prompt, userId);

  const ms = Date.now() - started;
  const gateAddrs = gateHits.map((h) => `${h.shaar}/${h.shoresh}`).join(",") || "none";
  const marker =
    `[ahi-retrieval] fired agent=${agent} sessions=${recalled.sessions.length} ` +
      `chars=${formatRecalled(recalled).length} ms=${ms} ` +
      `prepass_ms=${prepassMs} gates=${gateAddrs} ` +
      `episodes=${episodes.length} ` +
      `idx_err=${episodeStats.errors} ` +
      // The fact layer degrades silently by design (fail-open), so the
      // only way a broken store is ever noticed is this counter.
      `fact_err=${factStats.errors}` +
      (factStats.errors > 0 ? ` fact_last_err=${factStats.lastError}` : "") +
      (episodeStats.errors > 0 ? ` idx_last_err=${episodeStats.lastError}` : "");
  return { gateBlock, recalled, marker };
}

async function main(): Promise<void> {
  const agent = process.env.AHI_AGENT?.trim();
  const userId = turnPrincipal();

  if (!agent) {
    // No agent — we can't do retrieval. Still emit per-turn time context,
    // falling back to the userId-less variant when the gateway did not pass
    // a user id.
    process.stderr.write("[ahi-retrieval] skipped reason=no-AHI_AGENT\n");
    emitHookOutput(timeBlock(userId, null));
    return;
  }

  let raw = "";
  try {
    raw = await readStdin();
  } catch (err) {
    process.stderr.write(
      `[ahi-retrieval] stdin-read-error agent=${agent} err=${(err as Error).message}\n`,
    );
    emitForAgent(agent, momentBlock(userId, agent));
    return;
  }

  let input: HookInput = {};
  try {
    input = raw.trim() ? (JSON.parse(raw) as HookInput) : {};
  } catch (err) {
    process.stderr.write(
      `[ahi-retrieval] stdin-parse-error agent=${agent} err=${(err as Error).message}\n`,
    );
    emitForAgent(agent, momentBlock(userId, agent));
    return;
  }

  const prompt = (input.prompt ?? "").trim();
  if (!prompt) {
    process.stderr.write(
      `[ahi-retrieval] skipped reason=empty-prompt agent=${agent}\n`,
    );
    emitForAgent(agent, momentBlock(userId, agent, input));
    return;
  }

  try {
    const { gateBlock, recalled, marker } = await lookUp(agent, prompt, userId);
    process.stderr.write(`${marker}\n`);

    // Compose the hook output. Order matters: for michael, emitForAgent
    // prepends the always-on style card ahead of everything; then the
    // dynamic Current Moment block, then gate hints, then the retrieved
    // sessions block. Retrieval sections are XML-tagged so the model can
    // distinguish hook-injected material from the user's actual turn.
    const withSessions = (count: number): string => {
      const ctx = formatRecalled(recalled, count);
      return ctx ? `<retrieved-context source="ahi-retrieval-hook">\n${ctx}\n</retrieved-context>` : "";
    };
    // Most important first: when the whole is over the budget, the end goes first.
    const fitted = fitToBudget(
      [
        { name: "moment", text: momentBlock(userId, agent, input) },
        { name: "recalled", text: withSessions(recalled.sessions.length), shorter: recalled.sessions.map((_, i) => withSessions(i)).reverse() },
        { name: "gates", text: gateBlock },
      ],
      contextBudget(agent),
    );
    if (fitted.cut.length) process.stderr.write(`[ahi-retrieval] over-budget cut=${fitted.cut.join(",")}\n`);
    emitForAgent(agent, fitted.text);
  } catch (err) {
    process.stderr.write(
      `[ahi-retrieval] error agent=${agent} err=${(err as Error).message}\n`,
    );
    emitForAgent(agent, momentBlock(userId, agent, input));
  }
}

main().catch((err) => {
  process.stderr.write(
    `[ahi-retrieval] fatal err=${(err as Error).message}\n`,
  );
  // Emit time context rather than crashing the turn.
  const userId = turnPrincipal();
  const agent = process.env.AHI_AGENT?.trim();
  if (agent) {
    emitForAgent(agent, momentBlock(userId, agent));
  } else {
    emitHookOutput(timeBlock(userId, null));
  }
  process.exit(0);
});
