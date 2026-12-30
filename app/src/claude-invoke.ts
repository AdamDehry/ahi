import { AI_ROOT } from "./ai-root.js";
import type { RawStep } from "./app-next/steps.js";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "child_process";

import { newFrameNonce, scrubScreenFrames, streamJsonUserMessage, type ScreenFrame } from "./voice/screen-frame.js";
import { readFileSync, existsSync, mkdirSync, readdirSync } from "fs";
import { delimiter, dirname, join, resolve } from "path";
import { homedir } from "os";
import type { SessionMap } from "./session-map.js";
import type { GatewayConfig } from "./config.js";
import { logSession, transcriptPath } from "./session-logger.js";
import { getRelevantContext } from "./retrieval.js";
import { acquireGlobalSpawnSlot } from "./concurrency.js";
import { claudeCommand } from "./claude-bin.js";
import { withServerSettings, writeClaudeSettings } from "./claude-settings.js";
import { assembleStableSystemPrompt } from "./prompt-assembly.js";
import { lookupByUserId, resolveUserId } from "./users.js";
import { languageLine } from "./time-context.js";
import { billsAgentHint } from "./bills.js";
import { vaultAgentHint } from "./vault/hint.js";
import { agentFilesHint } from "./chat-files/sentinel.js";
import { searchAgentHint } from "./search/sentinel.js";
import { studio as liveStudio, studioAgentHint } from "./studio/sentinel.js";
import { jobsOf } from "./studio/jobs.js";
import { normalizeEffort } from "./claude-effort.js";
import { noteClaudeLimit } from "./app-next/usage.js";
import { prefsOf } from "./app-next/prefs.js";
import { freshFrom } from "./app-next/session.js";
import { recordConversationEvent } from "./temporal-events.js";
import { getMessagesForUser } from "./message-store.js";
import { callRecapFor, removeThreadTailFile, threadTailEnabled, threadTailFor, writeThreadTailFile } from "./thread-tail.js";
import {
  GatewayDegradedError,
  isDiskFullError,
  notifyDegraded,
  notifyRecovered,
  readFreshDiskSnapshot,
} from "./degraded-notifier.js";
import { isVoiceScopedChatId } from "./voice/session-scope.js";
import { unshieldChild } from "./lifecycle.js";
import { claudeWorks, installBrains, isSignedOutError, pickBrain } from "./setup/brains.js";
import { userLanguage } from "./ui-prefs.js";
import { failurePhrase, type ToolMode } from "./runtimes/adapters.js";
import { hookHolds } from "./runtimes/hooked.js";
import { isOwner } from "./app-next/kit.js";
import { effortFor, forOthers, speedFor } from "./runtimes/effort.js";
import { runtimesFor } from "./runtimes/prefs.js";
import { routeTurn, runtimeReady, withModel } from "./runtimes/route.js";
import { runRuntimeTurn } from "./runtimes/turn.js";
import { RUNTIME_SHORT, type Brain, type OtherRuntimeId, type RuntimeId } from "./runtimes/types.js";
import { claudeConfigDir } from "./runtimes/catalog.js";
import { recordRuntimeUsage, turnTokenCeiling } from "./runtimes/usage.js";
import { isPerson } from "./person-names.js";

// The runtime root (skills, documents) is AI_ROOT (ai-root.ts); the agents' generated documents go to
// <AI_ROOT>/documents.

// Generate the Claude settings at startup (claude-settings.ts) so the hook and
// permission paths are correct for this host. Runs synchronously before any
// subprocess is spawned. On failure: warn and continue without them.
// Not under the test runner (NODE_TEST_CONTEXT, inherited by the drivers tests
// spawn): every suite run used to rewrite the CHECKOUT's settings.json, which
// in a foreman build worktree silently strips the foreman's merged overlay —
// its PreToolUse gate guard included (restart-resume build).
//
// Nor in a foreman build worktree at all (phone-leg): an isolated
// gateway booted from a build checkout rewrote its settings.json and stripped
// the foreman's Stop hook, so the build's closing record never woke Michael
// and the heartbeat called the build dark. A checkout carrying `.foreman/` or
// the foreman's `settings.json.pre-foreman` backup keeps its settings as-is.
export function foremanOwnsSettings(gatewayRoot: string): boolean {
  return (
    existsSync(resolve(gatewayRoot, ".foreman")) ||
    existsSync(resolve(gatewayRoot, ".claude", "settings.json.pre-foreman"))
  );
}

// import.meta.dirname here is dist/ (built output lives in dist/).
// Target is gateway/.claude/, which is one level up from dist/.
// Previously used "../../.claude" which resolved one level too high
// and silently wrote the file outside the gateway directory.
const GATEWAY_ROOT = resolve(import.meta.dirname, "..");
// The memory-search hook runs as `node <hook>` inside every claude subprocess (which inherits this env): make
// that `node` the one running this server — on an AHI Setup install the bundled runtime, on any OS.
if (!(process.env.PATH ?? "").split(delimiter).includes(dirname(process.execPath))) {
  process.env.PATH = [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter);
}
// The --settings file each turn is handed when the settings could not go to this checkout's own .claude/
// (claude-settings.ts); null = claude reads them from its cwd as before.
let settingsFile: string | null = null;
/** Called at startup, once the home is ours (index.ts): the file can lie in the home's own state folder. */
export function prepareClaudeSettings(): void {
  if (process.env.NODE_TEST_CONTEXT) return;
  if (foremanOwnsSettings(GATEWAY_ROOT)) {
    console.log("[gateway] foreman build checkout — leaving .claude/settings.json as the foreman wrote it");
    return;
  }
  try {
    settingsFile = writeClaudeSettings({ gatewayRoot: GATEWAY_ROOT, aiRoot: AI_ROOT });
  } catch (err) {
    console.warn("[gateway] Failed to generate the Claude settings (no memory hook or skill permissions this run):", err);
  }
}

export interface InvokeOptions {
  chatId: number;
  botName: string;
  message: string;
  sessionMap: SessionMap;
  config: GatewayConfig;
  model?: string;
  onStreamEvent?: (event: GatewayStreamEvent) => void;
  /** Resolved friendly name for the sender ("owner", "family", "unknown"). */
  telegramUser?: string;
  /** Optional external cancellation hook for speculative voice turns. */
  abortSignal?: AbortSignal;
  /**
   * The turn's words, when he is still saying them (echo/live.ts): the process
   * starts now, loads its session and waits, so none of that is left to do once
   * he stops. `message` is then unused. Aborting ends the process unasked.
   */
  messageLater?: Promise<string>;
  /** The id those words get in the session's transcript, so the caller can find them there. */
  messageId?: string;
  /** He turns to a tool: called as the call begins, before its input is written (`stream-tool-use` comes after). */
  onToolStart?: (toolName: string) => void;
  /** Each tool as it is called, with its input, and whether it worked (app-next/steps.ts). Not a stream event: a raw input is never sent to a screen. */
  onStep?: (step: RawStep) => void;
  /**
   * Resume the session at this message of Michael's (InvokeResult.lastMessageId),
   * as if nothing came after it: a turn that was dropped half-said stays out of
   * his memory. Ignored when the chat has moved to another session.
   */
  resumeAt?: { sessionId: string; messageId: string } | null;
  /**
   * Only read the chat's session, so Claude keeps it in its cache for another
   * hour. Leaves nothing anywhere: no transcript, no session change, no
   * timeline, no hooks, no tools, and never a fresh session in its place.
   */
  warmUp?: boolean;
  /** Extra Claude Code settings for this turn only (`--settings`), on top of the project's. */
  settings?: Record<string, unknown>;
  /**
   * Optional surface-specific instruction appended to the assembled system
   * prompt (e.g. the glasses HUD's "reply in 1–2 sentences" cap). Kept out
   * of `message` so the session transcript stays clean.
   */
  extraSystemHint?: string;
  /**
   * Tool patterns denied for this turn on top of the bot's own denials — a
   * surface's rails (the phone leg keeps destructive commands off a call).
   */
  disallowedTools?: string[];
  /**
   * Tools allowed for this turn ON TOP of the bot's own allowlist. Only the
   * live studio's background worker sets it (src/studio/: a background Avi
   * that may use the Higgsfield MCP and run the video pipeline); every
   * other turn leaves it unset and is unchanged.
   */
  extraAllowedTools?: string[];
  /** Apps the person connected, reached through this gateway (app-next/turn.ts). Claude only. */
  apps?: { config: string; tools: string[] };
  /** Why this turn may only run on Claude, whatever brain the chat is on: a job that needs the check before each step. */
  claudeOnly?: string;
  /** Extra `--add-dir` folders for this turn (the studio worker's job folder). */
  extraAddDirs?: string[];
  /** Present when the turn is inside immersive voice mode. */
  voiceStreamId?: string;
  /**
   * `--effort` for this spawn. Absent = the CLI's configured default (what
   * chat uses). Voice mode passes its own, lower level — see
   * VOICE_MODE_EFFORT_DEFAULT in config.ts. A brain that lacks the level runs
   * at the nearest one it has (runtimes/effort.ts; Claude Code does so itself).
   */
  effort?: string;
  /** Codex's lane for this turn. Absent = what its settings file says; the other brains have none. */
  speed?: "standard" | "fast";
  /**
   * The authenticated principal, for turns whose chatId is not a person's
   * Telegram chat. A voice call runs under a synthetic per-call chatId
   * (voiceScopedChatId), which `resolveUserId` cannot map to anyone — so
   * without this a call reached retrieval and the time block as nobody: no
   * personal sessions, no timezone. The caller passes the user its socket
   * authenticated, never anything taken from message content. A chatId that
   * DOES resolve always wins.
   */
  principalUserId?: string;
  /**
   * Extra env vars for the spawned `claude`, applied AFTER the gateway's own
   * (so a caller can deliberately override AHI_AGENT), e.g. to give each outside account its own
   * per-account state.
   */
  childEnv?: Record<string, string>;
  /**
   * One-shot turn: no `--resume`, no sessionMap write, no session-index row,
   * no context-bloat session eviction. For surfaces that carry their own
   * conversation history (replayed per request), where a resumed session would double-count context and a
   * shared sessionMap key would braid two surfaces into one conversation.
   * Also passes `--no-session-persistence`, so Claude itself writes no
   * transcript under ~/.claude/projects/ for the distiller to ingest.
   */
  ephemeral?: boolean;
  /**
   * Asked once it is known which brain really runs the turn (he can switch in the message itself, and one that cannot
   * answer is replaced): what that brain is told, and whether it may only read (src/app-next/turn.ts).
   */
  runsOn?: (runtime: RuntimeId) => { hint?: string; readOnly: boolean };
  /** Codex and Gemini run this turn read-only, by their own sandbox (src/app-next/turn.ts). Claude has its gate instead. */
  readOnly?: boolean;
  /** The check in front of every tool, for Codex and Gemini (src/runtimes/hooked.ts). Claude's is in `settings`. */
  toolHook?: string;
  /**
   * No tools at all for this turn (`--tools ""`, MCP servers off): a turn that
   * may only talk — the call's talk lane (voice/eleven/brain.ts). A tool use
   * event can then only mean something slipped through; the caller decides.
   */
  noTools?: boolean;
  /**
   * Customer-facing containment, enforced by the CLI rather than the prompt. When set, the spawn runs `--restricted`: user, project and
   * local settings files are ignored, so no inherited allow rules and no hooks
   * (no retrieval, no temporal envelope). Only `tools` exist, only
   * `allowedTools` are pre-approved (print mode denies everything else),
   * `disallowedTools` are denied on top of the bot's own skill denials, MCP
   * servers are off and no extra dirs are added. The system prompt is the bot's
   * soul plus `toolScope` — no state pointers, memory index or retrieval context.
   */
  containment?: {
    tools: string[];
    allowedTools: string[];
    disallowedTools: string[];
    toolScope: string;
  };
  /**
   * The person's thread this turn answers in. When the turn
   * starts WITHOUT a resumed Claude session, the last messages of this thread
   * ride into the UserPromptSubmit context verbatim (thread-tail.ts) — a
   * resumed session already has them, so they are not paid for twice.
   * `alwaysTail` forces it (a turn resumed after a gateway restart).
   * `excludeMessageId` names the message being answered, which is the prompt
   * itself; when absent the newest inbound message is assumed.
   */
  thread?: {
    userId: string;
    excludeMessageId?: string | null;
    alwaysTail?: boolean;
    /**
     * False when the prompt is NOT a message in this thread (a voice call's
     * spoken turn). Then nothing is excluded as "the message being answered"
     * — otherwise the newest real inbound message would be dropped from the
     * tail. Default true.
     */
    promptInThread?: boolean;
  };
  /**
   * Screen frames for this turn ("look at my screen" on a call). Sent inline
   * as image blocks over stream-json input, never written by the gateway, and
   * scrubbed from the CLI's own session transcript when the turn ends — see
   * voice/screen-frame.ts.
   */
  images?: ScreenFrame[];
  /**
   * Pictures the user put in this chat message: inline image blocks like
   * `images`, but KEPT in the session — they are already saved in the chat,
   * and a later turn may ask about them.
   */
  pictures?: ScreenFrame[];
}

export interface InvokeResult {
  response: string;
  sessionId?: string;
  cost?: number;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** The session's message this reply is (InvokeOptions.resumeAt). */
  lastMessageId?: string;
  /** `response` is the gateway saying the turn did not finish, not the agent's own words. */
  failed?: true;
}

export interface GatewayStreamEvent {
  [key: string]: unknown;
  type: "stream-start" | "stream-chunk" | "stream-tool-use" | "stream-end" | "stream-error";
  streamId: string;
  botName: string;
  chunk?: string;
  /**
   * Set when a chunk is a FINISHED text block (the assistant message as it stands at its end), not a piece
   * of one being written: which message and which block. A consumer that keeps the text can then place the
   * same block where it already is, without comparing text.
   */
  block?: string;
  toolName?: string;
  error?: string;
  finalText?: string;
  cost?: number;
  durationMs?: number;
}

export interface StreamChunkReemissionGate {
  noteDelta(text: string, index?: number): void;
  shouldEmitAssistantText(blockText: string, blockIndex: number): boolean;
  finishAssistantMessage(): void;
}

/**
 * Claude CLI partial mode emits live text deltas, then a terminal assistant
 * event containing the same fully assembled text block. Some delta events do
 * not carry a numeric block index, so deduping by index alone re-broadcasts
 * whole assistant messages. This gate tracks the current assistant message by
 * text boundary, with index dedupe as an additional fast path.
 */
export function createStreamChunkReemissionGate(): StreamChunkReemissionGate {
  let streamed = "";
  let messageStart = 0;
  let assistantConsumed = 0;
  const indexedBlocks = new Set<number>();

  return {
    noteDelta(text: string, index?: number): void {
      if (!text) return;
      streamed += text;
      if (typeof index === "number") indexedBlocks.add(index);
    },
    shouldEmitAssistantText(blockText: string, blockIndex: number): boolean {
      if (!blockText) return false;
      const remaining = streamed.slice(messageStart + assistantConsumed);
      const textMatched = remaining.startsWith(blockText);
      const indexed = indexedBlocks.has(blockIndex);
      if (textMatched || indexed) {
        if (textMatched) assistantConsumed += blockText.length;
        return false;
      }
      return true;
    },
    finishAssistantMessage(): void {
      if (assistantConsumed > 0 || indexedBlocks.size > 0) messageStart = streamed.length;
      assistantConsumed = 0;
      indexedBlocks.clear();
    },
  };
}

interface ClaudeJsonResult {
  type: string;
  subtype: string;
  is_error: boolean;
  errors?: string[];
  api_error_status?: string | null;
  result: string;
  session_id: string;
  total_cost_usd: number;
  duration_ms: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  /**
   * NOT from the CLI. The context size of the turn's LAST model call
   * (input + cache read + cache create of its final `assistant` message),
   * set by streamClaude. `usage` above is the SUM over every call in the
   * turn — a 17-tool-call turn reads its ~60k context 17 times and reports
   * ~1M cached tokens. Only this number says how big the session is.
   */
  last_call_context_tokens?: number;
  /** Set by streamClaude: his last message in the session. */
  last_message_id?: string;
}

const SOUL_DIR = resolve(AI_ROOT, "agents/soul");

function loadSharedAHICore(): string {
  const corePath = resolve(AI_ROOT, "mission-control/AHI_NESHAMA.md");
  try {
    const content = readFileSync(corePath, "utf-8");
    console.log(`[claude-invoke] Shared AHI Core loaded (${content.length} chars)`);
    return content;
  } catch {
    console.warn(`[claude-invoke] AHI_NESHAMA.md not found at ${corePath} — proceeding without shared core`);
    return "";
  }
}

// Cache shared core at module load — file doesn't change mid-session.
const SHARED_AHI_CORE = loadSharedAHICore();

function loadAHIFoundation(): string {
  const foundationPath = resolve(AI_ROOT, "soul/AHI-FOUNDATION.md");
  try {
    const content = readFileSync(foundationPath, "utf-8");
    console.log(`[claude-invoke] AHI Foundation loaded (${content.length} chars)`);
    return content;
  } catch {
    console.warn(`[claude-invoke] AHI-FOUNDATION.md not found at ${foundationPath} — proceeding without foundation`);
    return "";
  }
}

const AHI_FOUNDATION = loadAHIFoundation();

// Fallback text when Claude CLI returns an empty result (happens when the
// agent's final action is a tool use with no trailing text — e.g., Agent or
// Bash as the last step). An empty string propagating to ctx.reply() causes
// Telegram to 400 with "message text is empty", so we substitute sentinel
// text here before it can ever leak into the send path.
const EMPTY_RESULT_FALLBACK =
  "Done. (The agent completed the action but didn't send a text response this turn.)";

const CLAUDE_ENOSPC_REASON = "claude-spawn-enospc";
const LOW_DISK_REASON = "pre-flight-low-disk";
const CLAUDE_DISK_FULL_MESSAGE =
  "I tried to respond but my disk is full. Cleanup in progress — please retry your message in a few minutes.";

function lowDiskMessage(freeGb: number): string {
  return `Disk is critically low (${freeGb}GB free). Skipping this turn to avoid silent failure. Please free space and retry.`;
}

async function markClaudeDiskDegraded(detail: string): Promise<GatewayDegradedError> {
  await notifyDegraded(CLAUDE_ENOSPC_REASON, `claude --print failed: ${detail.slice(0, 1200)}`);
  console.error("[claude-invoke] DEGRADED — ENOSPC detected, alerted the owner");
  return new GatewayDegradedError(CLAUDE_ENOSPC_REASON, CLAUDE_DISK_FULL_MESSAGE, detail);
}

// When the Claude CLI hits `--max-budget-usd` mid-turn it exits
// code=1 with an empty `result` field but still emits a terminal `result`
// event carrying total_cost_usd. Without this branch the empty result trips
// EMPTY_RESULT_FALLBACK and Telegram shows "Done." for what was actually a
// silent kill. We detect the case by checking cost vs the configured ceiling
// (95% threshold absorbs the small overshoot the CLI rounds in) and surface
// a clear message instead.
const BUDGET_EXHAUSTION_THRESHOLD = 0.95;
const DEFAULT_BUDGET_USD = 1.5;
/** Signed in with a Claude plan. Most of its use is covered by the plan, so there is room for longer work; but a plan can
 * have paid extra usage switched on, so this still limits real money. The owner's own figure (BOT_MAX_BUDGET_USD, or
 * one per agent) wins over both defaults. */
const PLAN_BUDGET_USD = 10;
const defaultBudgetUsd = (): number => (installBrains().list().find((b) => b.id === "claude")?.plan ? PLAN_BUDGET_USD : DEFAULT_BUDGET_USD);
function parsePositiveNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}
/** `<KEY>_<BOT>` wins over `<KEY>`; null when neither is a positive number. */
function perBotNumber(key: string, botName: string): number | null {
  return parsePositiveNumber(process.env[`${key}_${botName.toUpperCase()}`]) ?? parsePositiveNumber(process.env[key]);
}
function configuredBudgetUsd(botName: string): number {
  return perBotNumber("BOT_MAX_BUDGET_USD", botName) ?? defaultBudgetUsd();
}
function configuredBudgetHint(botName: string): string {
  return `BOT_MAX_BUDGET_USD_${botName.toUpperCase()}`;
}
function isBudgetExhaustion(cost: number | undefined, botName: string): boolean {
  if (typeof cost !== "number" || !Number.isFinite(cost)) return false;
  return cost >= configuredBudgetUsd(botName) * BUDGET_EXHAUSTION_THRESHOLD;
}
function budgetExhaustionMessage(cost: number, botName: string): string {
  // Only Michael talks to the operator. Anyone else's agent is talking to the
  // person who wrote, who should never hear an operator settings note. The
  // detail stays in the log line.
  if (botName.toLowerCase() !== "michael") {
    return "Sorry, I lost the thread on that one. Could you send it to me again?";
  }
  return (
    `⚠️ Hit the per-turn budget ceiling at $${cost.toFixed(2)} before finishing. ` +
    `the owner — the turn was cut short. Bump \`${configuredBudgetHint(botName)}\` if this is recurring.`
  );
}

const DEFAULT_CACHE_READ_RESET_TOKENS = 750_000;
// The degraded notifier matches this exact string, so it keeps its old name.
const CONTEXT_BLOAT_REASON = "michael-context-bloat";

/**
 * What the agent is told about being on a CALL.
 *
 * Applied wherever `voiceStreamId` is set rather than passed per call site, so
 * it cannot be forgotten on one path — the cold turn and the speculative turn
 * both get it, which matters because a speculated turn that answers in a
 * different register is a different agent, and committing it would show.
 *
 * The replay clause exists because "repeat that" is ambiguous to a model with
 * the transcript in context: reading a log back is reasonable in TEXT, where
 * it can be skimmed, but spoken it is unbearable. On a call "say that again"
 * means the last thing said, never the whole conversation.
 */
/**
 * The call hint for one caller: their own name and neutral pronouns.
 */
export function voiceCallSystemHint(user = "the person you're with"): string {
  const [he, him, his, is, asks, approves] = ["they", "them", "their", "are", "ask", "approve"];
  return [
  "[MODE: VOICE CALL]",
  `You are on a phone call with ${user} right now. Every line of this reply is`,
  `spoken aloud, except work lines (below); ${he} ${is} listening, not reading, and`,
  "cannot skim, scroll back, or skip ahead.",
  "Answer in 1-3 short sentences, the answer first, then stop. Plain spoken",
  "prose only: no markdown, no headers, no bullet points, no dashes, no code,",
  "no URLs, no implementation briefs. Write exactly what should be said aloud.",
  "NEVER read back the transcript, the message log, or the conversation so far.",
  `If ${he} ${asks} you to repeat, to say that again, or to remind ${him} what you said,`,
  "restate ONLY your last point in one fresh sentence — never replay the",
  "history, and never recite more than one earlier turn.",
  "If the matter genuinely needs depth, give the one-line spoken answer and say",
  "you will put the detail in the chat.",
  `If ${he} ${approves} something you just offered ("go ahead", "do it"), do it`,
  "and confirm in a few words.",
  // Part five: technical narration was being read aloud.
  "WORK LINES: while you work (tools, checks, builds), anything technical is",
  `shown on ${his} screen, NOT spoken: file names, paths, commands, flags, code,`,
  "error text, test counts, ids, build or tool details. Put each such line on its",
  "own line starting with \"» \" (for example: \"» suite: 1107 of 1117 pass, same 10",
  "failures as base\"). Lines without \"» \" are spoken, so keep those short and",
  "human: \"Checking now.\", \"Found it.\", \"Done, the details are on your screen.\"",
  "Never put technical detail in a spoken line; when unsure, use \"» \".",
].join(" ");
}

export const VOICE_CALL_SYSTEM_HINT = voiceCallSystemHint();

function configuredCacheReadResetTokens(botName: string): number {
  // Every agent: a long-running session grows to hundreds of thousands of
  // tokens of context with nothing resetting it, and every cold turn then
  // blows the per-turn budget (one session reached 47 MB).
  // Recent turns still ride in via the thread tail and memory retrieval.
  return perBotNumber("BOT_MAX_CACHE_READ_TOKENS", botName) ?? DEFAULT_CACHE_READ_RESET_TOKENS;
}

function shouldResetSessionForCacheRead(botName: string, cacheRead: number | undefined): boolean {
  return typeof cacheRead === "number" && cacheRead > configuredCacheReadResetTokens(botName);
}

/**
 * What happens to the session after a turn whose summed cache reads crossed
 * the ceiling. "keep-voice-call": the chat is a per-call voice session
 * (negative, synthetic chatId) — it ends with the call, so it is never
 * cleared under a live call. Exported for its test.
 */
export function sessionResetAfterTurn(turn: {
  botName: string;
  chatId: number;
  ephemeral?: boolean;
  cacheRead: number | undefined;
}): "keep" | "clear" | "keep-voice-call" {
  if (turn.ephemeral || !shouldResetSessionForCacheRead(turn.botName, turn.cacheRead)) return "keep";
  return isVoiceScopedChatId(turn.chatId) ? "keep-voice-call" : "clear";
}

const SIGNED_OUT = {
  en: "Claude is signed out here, so I can't answer. Your message is saved. Sign in to Claude again in AHI Setup, then send it once more.",
  he: "החיבור ל-Claude נותק כאן, ולכן אין באפשרותי לענות. ההודעה שלך נשמרה. יש להתחבר שוב ל-Claude דרך ההתקנה של AHI, ואז לשלוח אותה שוב.",
};

function claudeResultErrorDetail(result: ClaudeJsonResult, stderr: string): string {
  const parts = [
    result.errors?.join("; "),
    result.result?.trim(),
    result.api_error_status ? `api_error_status=${result.api_error_status}` : "",
    result.subtype ? `subtype=${result.subtype}` : "",
    stderr.trim(),
  ].filter(Boolean);
  return parts.join(" | ").slice(0, 1000) || "Claude returned an error result with no detail";
}

// Per-bot wall-clock ceiling. The 300s default is the runaway-detector put in
// during crash hardening. Avi's room-redesign render flow
// legitimately exceeds 300s (read 12 input photos → reason → fal.ai gpt-image-2
// at 30–60s → compose commentary), so the ceiling is now per-bot-overridable.
//
// Pattern (read at call time so a value change doesn't need a rebuild):
//   1. BOT_MAX_TURN_SECONDS_<UPPER_BOT_NAME> if set (e.g. BOT_MAX_TURN_SECONDS_AVI=600)
//   2. else BOT_MAX_TURN_SECONDS (global default override)
//   3. else 300
//
// The financial safety floor is the BOT_MAX_BUDGET_USD ceiling; this
// time wall is just an extra "definitely runaway" backstop. Long-research bots
// can be granted larger per-bot windows without loosening everyone else.
const DEFAULT_TURN_CEILING_SECONDS = 300;
function configuredTurnCeilingSeconds(botName: string): number {
  const perBotKey = `BOT_MAX_TURN_SECONDS_${botName.toUpperCase()}`;
  const candidates = [process.env[perBotKey], process.env.BOT_MAX_TURN_SECONDS];
  for (const raw of candidates) {
    if (!raw) continue;
    const n = parseFloat(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return DEFAULT_TURN_CEILING_SECONDS;
}

// One-time startup log of resolved per-bot turn ceilings so a misnamed env
// var (e.g. BOT_MAX_TURN_SECS_AVI) is visible in gateway.log on boot rather
// than only on the rare SIGTERM line. Reads process.env at module load — if
// the env file changes, restart the gateway.
(function logTurnCeilings() {
  const bots = ["michael", "zali", "avi", "miriam"];
  const resolved = bots.map((b) => `${b}=${configuredTurnCeilingSeconds(b)}s`).join(" ");
  console.log(`[claude-invoke] turn-ceilings (default=${DEFAULT_TURN_CEILING_SECONDS}s): ${resolved}`);
})();

(function logBudgetCeilings() {
  const bots = ["michael", "zali", "avi", "miriam"];
  const resolved = bots.map((b) => `${b}=$${configuredBudgetUsd(b).toFixed(2)}`).join(" ");
  console.log(`[claude-invoke] budget-ceilings (default=$${DEFAULT_BUDGET_USD.toFixed(2)}): ${resolved}`);
})();

function loadSoulContent(botName: string): string {
  const soulFile = resolve(SOUL_DIR, `${botName.toUpperCase()}.md`);
  if (!existsSync(soulFile)) {
    console.warn(`[claude] No soul file found at ${soulFile}, using minimal prompt`);
    return `You are ${botName}, an AHI agent.`;
  }
  return readFileSync(soulFile, "utf-8");
}

const RETRIEVAL_ENABLED = process.env.GATEWAY_RETRIEVAL_ENABLED === "true";

// per-bot allowed-tools allowlist.
// Replaces the prior unified list. Each bot now sees only the tools its
// kavana actually requires. Agent is deliberately unavailable to Michael's
// interactive gateway turns: Agent children
// are separately metered and bypass both the parent --max-budget-usd ceiling
// and this gateway's spawn semaphore. Foreman remains the supervised path for
// delegated/fan-out work. Zali keeps Agent for explicitly assigned builds.
// Lookup is by `botName` lowercase; unknown bots get Michael's conservative
// set rather than inheriting recursive delegation.
const PER_BOT_ALLOWED_TOOLS: Record<string, string[]> = {
  michael:  ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "WebFetch", "WebSearch",          "Skill", "TodoWrite"],
  zali:    ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "WebFetch", "WebSearch", "Agent", "Skill", "TodoWrite"],
  avi:      ["Read", "Write",         "Glob", "Grep",         "WebFetch", "WebSearch",          "Skill", "TodoWrite"],
  miriam:   ["Read", "Write",         "Glob", "Grep", "Bash", "WebFetch", "WebSearch",          "Skill", "TodoWrite"],
};

function allowedToolsFor(botName: string): string {
  const key = botName.toLowerCase();
  const list = PER_BOT_ALLOWED_TOOLS[key];
  if (!list) {
    console.warn(`[claude-invoke] No allowlist for bot=${botName} — falling back to Michael/Zali set`);
    return PER_BOT_ALLOWED_TOOLS.michael.join(",");
  }
  return list.join(",");
}

// per-bot Skill scoping via --disallowed-tools.
// The 3 user-scope skills at ~/.claude/skills/ (avi-video-pipeline,
// video-prompt-builder, youtube-lessons) auto-load into every spawned
// claude. We gate them with Skill(name) patterns in --disallowed-tools so
// only the right bot can invoke each:
//   - avi-video-pipeline → Avi only
//   - video-prompt-builder → Avi only
//   - youtube-lessons → Michael only
// Anthropic file-handling skills (anthropic-skills:pdf/xlsx/docx/pptx)
// remain available to any bot whose allowlist includes Skill (Miriam needs
// these for file handling).
const HEAVY_SKILLS = ["avi-video-pipeline", "video-prompt-builder", "youtube-lessons"] as const;
const PER_BOT_ALLOWED_SKILLS: Record<string, ReadonlyArray<string>> = {
  michael: ["youtube-lessons"],
  zali:   [],
  avi:     ["avi-video-pipeline", "video-prompt-builder"],
  miriam:  [],
};

// A bot listed here is skill-EXCLUSIVE: every other skill installed at ~/.claude/skills is disallowed by
// name, scanned at startup (restart after installing skills). None in this release.
const SKILL_EXCLUSIVE_BOTS: Record<string, ReadonlyArray<string>> = {};

const USER_SKILLS_DIR = resolve(homedir(), ".claude/skills");
const installedUserSkills: string[] = (() => {
  try {
    return readdirSync(USER_SKILLS_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch {
    return [];
  }
})();

function disallowedToolsFor(botName: string): string {
  const key = botName.toLowerCase();
  const exclusive = SKILL_EXCLUSIVE_BOTS[key];
  if (exclusive) {
    const blocked = installedUserSkills.filter((s) => !exclusive.includes(s));
    return blocked.map((s) => `Skill(${s})`).join(" ");
  }
  const allowed = PER_BOT_ALLOWED_SKILLS[key] ?? [];
  const blocked = HEAVY_SKILLS.filter((s) => !allowed.includes(s));
  // CLI pattern syntax: "Skill(name1) Skill(name2)" — space-separated tokens.
  return blocked.map((s) => `Skill(${s})`).join(" ");
}

// A failed resumed turn is safe to repeat only when the CLI explicitly says
// the saved session itself is invalid or missing. Retrying every other error
// can duplicate a runaway turn after it was externally killed. Rate limits, budget exits, OOM kills, cancellations, and generic
// failures must fail closed rather than silently starting the work again.
export function shouldRetryWithoutSessionResume(errorMessage: string): boolean {
  const msg = errorMessage.toLowerCase();
  return [
    "no conversation found",
    "conversation not found",
    "invalid session id",
    "invalid session_id",
    "session does not exist",
    "session not found",
  ].some((signature) => msg.includes(signature));
}

// Ship 1 — when true, retrieval moves to the UserPromptSubmit hook so the
// system prompt stays stable turn-over-turn and Anthropic's prompt cache can
// actually hit. The hook is wired via the app folder's .claude/settings.json →
// hooks/ahi-retrieval.mjs → dist/retrieval-cli.js. Setting this
// flag to "false" reverts to the legacy path where retrieval is baked into
// the system prompt (breaks caching but is preserved as a safety net).
const RETRIEVAL_VIA_HOOK = process.env.AHI_RETRIEVAL_HOOK === "true";

// when true, the stable preamble drops from ~28K tokens (full soul +
// AHI Foundation + AHI_NESHAMA on every turn) to ~1.5–2K tokens (identity
// paragraph + universal core + methodology pointer + tool scope + state
// pointer). Everything else lazy-loads via the `memory-fetch` skill and the
// UserPromptSubmit hook. Default OFF during the rollout so we can A/B with
// the legacy hook path until token-reduction telemetry confirms the win.
// Set `AHI_STABLE_PROMPT=true` to opt in. Requires AHI_RETRIEVAL_HOOK=true
// (the stable preamble assumes the hook handles recent context).
const STABLE_PROMPT = process.env.AHI_STABLE_PROMPT === "true";

async function assembleSystemPrompt(
  botName: string,
  message: string,
  // Authenticated principal for principal-scoped retrieval categories. Same
  // resolver that feeds AHI_USER_ID on the hook path, so the live path and this
  // flip-back path cannot disagree about who is asking.
  userId: string | null = null,
): Promise<string> {
  // The stable path: ~1.5–2K-token stable preamble. Identity + universal core +
  // methodology pointer + tool scope + state pointer. Everything else
  // lazy-loads via memory-fetch / hook. Byte-stable per bot (precondition
  // for prompt-cache hits) and ~85–90% smaller than the previous hook path.
  if (STABLE_PROMPT) {
    const t0 = Date.now();
    const stable = assembleStableSystemPrompt(botName);
    console.log(
      `[claude-invoke] assembleSystemPrompt (h034-stable): ${Date.now() - t0}ms, ` +
        `chars=${stable.lengthChars} (~${Math.round(stable.lengthChars / 4)} tokens)`,
    );
    return stable.full;
  }

  // Hook-path (legacy Ship 1): system prompt is soul + Foundation + Shared
  // AHI Core ONLY. Retrieval is injected into the user turn by the
  // UserPromptSubmit hook, so this function stays cheap (a sync disk read)
  // and — more importantly — its output is byte-identical across turns for
  // a given bot, which is the precondition for prompt cache hits.
  if (RETRIEVAL_VIA_HOOK) {
    const t0 = Date.now();
    const soul = loadSoulContent(botName);
    const parts: string[] = [soul];
    if (AHI_FOUNDATION) parts.push(`---\n\n## AHI Foundation\n\n${AHI_FOUNDATION}`);
    if (SHARED_AHI_CORE) parts.push(`---\n\n## Shared AHI Core\n\n${SHARED_AHI_CORE}`);
    console.log(
      `[claude-invoke] assembleSystemPrompt (hook-path): ${Date.now() - t0}ms, retrieval deferred to UserPromptSubmit hook`,
    );
    return parts.join("\n\n");
  }

  // Legacy path — retrieval baked into the system prompt. Kept as a
  // the way back. The soul is read
  // (sync disk) and retrieval (async, may spawn Haiku if summaries are
  // missing) run concurrently.
  const t0 = Date.now();
  const [soul, ctxRaw] = await Promise.all([
    Promise.resolve().then(() => loadSoulContent(botName)),
    getRelevantContext(botName, message, userId ?? null).catch((err) => {
      console.warn(`[retrieval] Error during context retrieval for ${botName}:`, (err as Error).message);
      return "";
    }),
  ]);

  let recentContext = "";
  if (ctxRaw) {
    const lines = ctxRaw.split("\n").filter((l) => l.startsWith("###"));
    const sessionTitles = lines.map((l) => l.slice(4).split("—")[0].trim()).join(" | ");
    if (RETRIEVAL_ENABLED) {
      recentContext = ctxRaw;
      console.log(`[retrieval] Injecting ${lines.length} session(s) for ${botName}: ${sessionTitles}`);
    } else {
      console.log(`[retrieval] Shadow (flag off): would inject ${lines.length} session(s) for ${botName} — ${sessionTitles}`);
    }
  }
  console.log(`[claude-invoke] assembleSystemPrompt (legacy-path): ${Date.now() - t0}ms (soul + retrieval concurrent)`);

  // Assembly order: soul → recent context → Foundation → Shared AHI Core
  const parts: string[] = [soul];
  if (recentContext) parts.push(recentContext);
  if (AHI_FOUNDATION) parts.push(`---\n\n## AHI Foundation\n\n${AHI_FOUNDATION}`);
  if (SHARED_AHI_CORE) parts.push(`---\n\n## Shared AHI Core\n\n${SHARED_AHI_CORE}`);

  return parts.join("\n\n");
}

/**
 * Write this spawn's thread tail when it is owed (see InvokeOptions.thread).
 * Fail-open: any error means no tail, never a failed turn. Logs counts only.
 */
function prepareThreadTail(opts: InvokeOptions, streamId: string, fresh: boolean): string | null {
  const thread = opts.thread;
  if (!thread || opts.ephemeral || opts.containment || !threadTailEnabled()) return null;
  if (!isPerson(thread.userId)) return null;
  // A resumed session already has the thread — but not a voice call that ran
  // in its own session since. A resumed CHAT turn gets just those calls (the
  // recap); a resumed voice turn is inside the call and needs nothing.
  const recapOnly = !fresh && !thread.alwaysTail;
  if (recapOnly && opts.voiceStreamId) return null;
  try {
    const user = lookupByUserId(thread.userId);
    const agentName = opts.botName.charAt(0).toUpperCase() + opts.botName.slice(1);
    const tailOpts = {
      userName: user?.name ?? thread.userId,
      agentName,
      timeZone: user?.timezone ?? null,
      excludeMessageId: thread.excludeMessageId ?? null,
      promptInThread: thread.promptInThread,
    };
    const from = freshFrom(opts.botName, thread.userId), read: typeof getMessagesForUser = (bot, userId, limit) => getMessagesForUser(bot, userId, limit).filter((m) => m.timestamp >= from);
    const text = recapOnly
      ? callRecapFor(read, opts.botName, thread.userId, tailOpts)
      : threadTailFor(read, opts.botName, thread.userId, tailOpts);
    if (!text) return null;
    const path = writeThreadTailFile(streamId, text);
    console.log(`[thread-tail] bot=${opts.botName} chat=${opts.chatId} kind=${recapOnly ? "call-recap" : "tail"} fresh=${fresh ? 1 : 0} forced=${thread.alwaysTail ? 1 : 0} chars=${text.length}`);
    return path;
  } catch (err) {
    console.warn(`[thread-tail] skipped bot=${opts.botName} err=${(err as Error).message}`);
    return null;
  }
}

/**
 * A turn whose `claude` died under it (SIGTERM, a crash exit) waits this long
 * before its fallback line is returned. On a gateway restart systemd SIGTERMs
 * the whole cgroup at once; if the child's death is handled before the
 * gateway's own signal, the "cut short" line would be delivered and the turn's
 * in-flight marker cleared — and the turn would never be resumed. The grace
 * lets the process exit first. Normal replies never wait.
 */
function envMs(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
const failureGrace = (): Promise<void> => new Promise((r) => setTimeout(r, envMs("TURN_FAILURE_GRACE_MS", 2_500)));

/**
 * A turn is settled on its `result` event, not on the process exit
 * (a background task once kept `claude -p` alive after the reply was
 * written, the turn hit the ceiling and the reply was dropped). After the
 * result the process gets this long to exit by itself before it is
 * terminated. A normal exit follows the result within ~0.3s.
 * TURN_SETTLE_ON_RESULT=0 turns this off (back to settling on exit).
 */
function settleOnResultEnabled(): boolean {
  return !/^(0|false|off)$/i.test(process.env.TURN_SETTLE_ON_RESULT ?? "");
}
/** A process that ignores SIGTERM after its result is SIGKILLed this much later. */
const RESULT_FORCE_KILL_MS = 5_000;

/**
 * A reply goes out at its result while its process may still be exiting (up
 * to the grace plus the SIGKILL delay). A follow-up that resumes the same
 * session waits for that exit, so two CLIs never hold one session at once.
 */
const sessionProcessExits = new Map<string, Promise<void>>();
function holdSession(sessionId: string): () => void {
  let done!: () => void;
  const exited = new Promise<void>((r) => (done = r));
  sessionProcessExits.set(sessionId, exited);
  return () => {
    done();
    if (sessionProcessExits.get(sessionId) === exited) sessionProcessExits.delete(sessionId);
  };
}
/** Settles when the last finished turn's process on this session is gone. */
export const sessionProcessExit = async (sessionId: string | undefined): Promise<void> => sessionProcessExits.get(sessionId ?? "");

/** Bounded and fail-open (the old process is SIGKILLed by the limit); returns early on Stop. */
async function waitForSessionProcess(sessionId: string, streamId: string, signal?: AbortSignal): Promise<void> {
  const exited = sessionProcessExits.get(sessionId);
  if (!exited || signal?.aborted) return;
  const limitMs = envMs("TURN_RESULT_EXIT_GRACE_MS", 3_000) + RESULT_FORCE_KILL_MS + 2_000;
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const outcome = await new Promise<"closed" | "timeout" | "aborted">((r) => {
    timer = setTimeout(() => r("timeout"), limitMs);
    onAbort = () => r("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    void exited.then(() => r("closed"));
  });
  clearTimeout(timer);
  signal?.removeEventListener("abort", onAbort!);
  const waited = Date.now() - started;
  if (outcome === "closed") console.log(`[claude] ${streamId} waited ${waited}ms for the previous process on session ${sessionId} to exit`);
  else if (outcome === "timeout") console.warn(`[claude] ${streamId} previous process on session ${sessionId} still running after ${waited}ms — resuming anyway`);
}

/**
 * Who this turn is for, as far as retrieval and the time block are concerned.
 * A chatId that maps to a user always wins; the explicit principal only fills
 * in for synthetic chatIds (voice calls) — see InvokeOptions.principalUserId.
 */
export function principalFor(chatId: number, principalUserId?: string | null): string | null {
  return resolveUserId(chatId) ?? (principalUserId?.trim() || null);
}

interface TurnFiles {
  path: string | null;
  prompt: string | null;
}

/** The system prompt as an argument, or from a private file where it would not fit: Windows allows about 32,000
 * characters for a whole command line (ENAMETOOLONG: the agent never answered), Linux 128 KB for one argument. */
export function systemPromptArgs(systemPrompt: string, streamId: string, files: TurnFiles, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32" || systemPrompt.length > 40_000) files.prompt = writeThreadTailFile(`${streamId}-system`, systemPrompt);
  return files.prompt ? ["--system-prompt-file", files.prompt] : ["--system-prompt", systemPrompt];
}

/**
 * Turns that must stay on Claude whatever brain was picked (runtimes/route.ts):
 * the rails they carry are Claude Code features no other CLI here enforces.
 */
function claudeOnlyReason(opts: InvokeOptions): string | null {
  if (opts.containment) return "the customer-facing containment";
  if (opts.claudeOnly) return opts.claudeOnly;
  if (opts.extraAllowedTools?.length) return "this job's Claude-only tools";
  if (opts.disallowedTools?.length) return "this line's tool rails";
  return null;
}

/** "held on Claude" is said once per chat per gateway run, not on every turn of a call (bounded: calls mint chat ids). */
const heldNoticeSaid = new Set<string>();
const HELD_NOTICE_MEMORY = 1_000;

/** Lead lines on top of a finished reply. */
function withLead(result: InvokeResult, lead: string[]): InvokeResult {
  return lead.length ? { ...result, response: `${lead.join("\n\n")}\n\n${result.response}` } : result;
}

/** Did another brain answer this chat last? (Absent = Claude, as in every older entry.) */
function answeredLastByOther(entry: { lastRuntime?: string } | undefined, runtime: string): boolean {
  return !!entry && (entry.lastRuntime ?? "claude") !== runtime;
}

/**
 * Lead lines (a switch confirmation, a fallback notice) go in front of the
 * reply everywhere it shows: streamed first, ahead of the answer's first words
 * (so a call hears it too), and at the top of the final text.
 */
function withLeadStream(opts: InvokeOptions, lead: string[]): InvokeOptions {
  if (!lead.length || !opts.onStreamEvent) return opts;
  const text = lead.join("\n\n");
  const inner = opts.onStreamEvent;
  const said = new Set<string>();
  return {
    ...opts,
    onStreamEvent: (e) => {
      // Before the answer's first words — or before its end, if it streamed none.
      if ((e.type === "stream-chunk" || e.type === "stream-end") && !said.has(e.streamId)) {
        said.add(e.streamId);
        inner({ type: "stream-chunk", streamId: e.streamId, botName: e.botName, chunk: `${text}\n\n` });
      }
      if (e.type === "stream-end" && e.finalText) inner({ ...e, finalText: `${text}\n\n${e.finalText}` });
      else inner(e);
    },
  };
}

export async function invokeAgent(opts: InvokeOptions): Promise<InvokeResult> {
  const principal = opts.containment ? null : principalFor(opts.chatId, opts.principalUserId);
  // The thread's person, for the per-chat brain: an app-only user's chat id maps
  // to nobody, but the thread the server attached to the turn names them.
  const person = opts.containment ? null : principal ?? (isPerson(opts.thread?.userId) ? opts.thread.userId : null);
  // The deepest levels and the faster lane spend the owner's plan: held here, where every turn starts.
  const known = lookupByUserId(person);
  if (person && !(known && isOwner(known))) opts = forOthers(opts);
  const route = routeTurn({
    botName: opts.botName,
    chatId: opts.chatId,
    message: opts.message,
    principal: person,
    canSwitch: known?.admin === true,
    claudeModel: opts.model,
    claudeOnlyReason: claudeOnlyReason(opts),
    // A call runs at its own level, which is nobody's pick.
    effort: opts.voiceStreamId ? undefined : opts.effort,
  });
  if (route.reply) return { response: route.reply };
  const lead: string[] = route.notice ? [route.notice] : [];
  if (route.heldOnClaude) {
    console.log(`[runtimes] ${route.key} held on Claude: ${route.heldOnClaude}`);
    // Said to a person (a thread or a call), once; a background job just logs it.
    const onceKey = `${route.key}:${opts.chatId}:${route.heldOnClaude}`;
    if ((opts.thread || opts.voiceStreamId) && !heldNoticeSaid.has(onceKey)) {
      if (heldNoticeSaid.size >= HELD_NOTICE_MEMORY) heldNoticeSaid.clear();
      heldNoticeSaid.add(onceKey);
      lead.push(route.heldOnClaude);
    }
  }
  let brain = route.brain;
  if (brain.runtime === "claude" && !claudeOnlyReason(opts)) {
    // Claude cannot answer right now and another brain here can: it does, and says so.
    const brains = installBrains(), pick = pickBrain("claude", brains.list().filter((b) => b.id === "claude" || runtimesFor(opts.botName).includes(b.id)), brains.known);
    if (pick.changed) {
      brain = withModel({ runtime: pick.id });
      lead.push(`Claude isn't signed in, so ${RUNTIME_SHORT[pick.id]} answered this one.`);
    }
  }
  let turnOpts: InvokeOptions = route.message === opts.message ? opts : { ...opts, message: route.message };
  if (brain.runtime === "claude" && brain.model) turnOpts = { ...turnOpts, model: brain.model };

  // The tail file and the system prompt's live exactly as long as the turn that reads them.
  const tail: TurnFiles = { path: null, prompt: null };
  const forBrain = (o: InvokeOptions, id: RuntimeId): InvokeOptions => {
    const now = o.runsOn?.(id);
    return now ? { ...o, readOnly: now.readOnly, extraSystemHint: [o.extraSystemHint, now.hint].filter(Boolean).join("\n\n") || undefined } : o;
  };
  if (brain.runtime !== "claude") {
    const r = await invokeRuntimeTurn(withLeadStream(forBrain(turnOpts, brain.runtime), lead), brain as Brain & { runtime: OtherRuntimeId }, tail, principal);
    removeThreadTailFile(tail.path);
    tail.path = null;
    if (!("fallback" in r)) return withLead(r, lead);
    lead.push(r.fallback);
  }
  turnOpts = forBrain(turnOpts, "claude");
  // Another brain answered this chat since Claude last did: its session missed
  // those turns, so this one carries the thread's tail even though it resumes.
  const prior = turnOpts.ephemeral ? undefined : turnOpts.sessionMap.get(turnOpts.chatId, turnOpts.botName);
  if (prior?.claudeSessionId && answeredLastByOther(prior, "claude") && turnOpts.thread) {
    turnOpts = { ...turnOpts, thread: { ...turnOpts.thread, alwaysTail: true } };
  }
  const result = await invokeClaudeAgent(withLeadStream(turnOpts, lead), tail);
  return withLead(result, lead);
}

/* ── Codex / Gemini turns (runtimes/) ─────────────────────── */

/** What the agent's Claude tool set maps to on a runtime with no per-tool allowlist (runtimes/adapters.ts). */
function toolModeFor(opts: InvokeOptions): ToolMode {
  if (opts.noTools || opts.readOnly) return "read";
  const tools = PER_BOT_ALLOWED_TOOLS[opts.botName.toLowerCase()] ?? PER_BOT_ALLOWED_TOOLS.michael;
  if (tools.includes("Bash")) return "full";
  return tools.includes("Write") || tools.includes("Edit") ? "write" : "read";
}

/**
 * Michael's Claude turns load Claude Code's auto-memory for the gateway cwd
 * (his ops index). The same index rides a Codex/Gemini Michael's system prompt,
 * so the brain switch does not cost him his memory. Michael only.
 */
function autoMemoryIndex(botName: string): string {
  if (botName !== "michael") return "";
  const slug = process.cwd().replace(/[^A-Za-z0-9]/g, "-");
  const file = join(claudeConfigDir(), "projects", slug, "memory", "MEMORY.md");
  try {
    const text = readFileSync(file, "utf-8").split("\n").slice(0, 200).join("\n").trim();
    return text ? `## Your memory index (auto-memory, ${file})\n\n${text}` : "";
  } catch {
    return "";
  }
}

/** Where the runtime is and what it can reach, for its system prompt. */
function runtimeNote(runtime: OtherRuntimeId): string {
  const name = runtime === "codex" ? "Codex (OpenAI)" : "Gemini";
  return [
    `## Runtime`,
    `This turn runs on ${name} inside the AHI gateway, not Claude Code. Your reply text goes to the chat (or is spoken on a call) exactly as you write it.`,
    `Skills here: ${resolve(AI_ROOT, "skills")}/<category>/<name>/SKILL.md (index: README.md in that folder). Read the SKILL.md and follow it.`,
    `Never print, echo or send a key, token or password.`,
  ].join("\n");
}

const SESSION_GONE = /no (saved )?(session|conversation|thread)|(session|conversation|thread)[^.]{0,40}not found|invalid (session|thread)/i;

/**
 * One turn on Codex or Gemini. Returns the reply, or `{ fallback }` — a chat
 * line saying why Claude answers instead — when the runtime failed before it
 * did anything (no tool ran), so nothing it started can be done twice. Where no
 * Claude works, the reply says what is wrong with the one that was asked.
 */
async function invokeRuntimeTurn(
  opts: InvokeOptions,
  brain: Brain & { runtime: OtherRuntimeId },
  tail: TurnFiles,
  principal: string | null,
): Promise<InvokeResult | { fallback: string }> {
  const { chatId, botName, sessionMap, ephemeral } = opts;
  const runtime = brain.runtime;
  const name = RUNTIME_SHORT[runtime];
  const emit = opts.onStreamEvent ?? (() => {});
  const fallback = (why: string, detail: string): InvokeResult | { fallback: string } => {
    if (!claudeWorks()) {
      console.warn(`[runtimes] ${runtime} failed, and no Claude here to answer instead bot=${botName} chat=${chatId}: ${detail.slice(0, 300)}`);
      return { response: `⚠️ ${name} ${why}. Nothing was done. Try again in a moment.`, failed: true };
    }
    console.warn(`[runtimes] ${runtime} fallback to Claude bot=${botName} chat=${chatId}: ${detail.slice(0, 300)}`);
    return { fallback: `${name} ${why}, so Claude answered this one.` };
  };
  const ready = runtimeReady(runtime);
  if (!ready.ok) return fallback(ready.why!, `not ready: ${ready.why}`);

  const { callerName, basePrompt, turnNotes, studioHint } = await buildTurnPrompt(opts);
  const memory = autoMemoryIndex(botName);
  const systemPrompt = [basePrompt, memory, runtimeNote(runtime)].filter(Boolean).join("\n\n");
  const addDirs = [resolve(AI_ROOT, "skills"), resolve(AI_ROOT, "documents"), ...(opts.extraAddDirs ?? [])];
  const st = studioHint && principal ? liveStudio() : null;
  if (st) addDirs.push(st.guidesDir, jobsOf(st.root, principal!));

  const run = async (resumeId: string | null) => {
    const existing = ephemeral ? undefined : sessionMap.get(chatId, botName);
    // First turn on this brain after another answered: the new session needs the thread.
    const switched = answeredLastByOther(existing, runtime);
    const streamId = `${botName}-${chatId}-${Date.now()}`;
    removeThreadTailFile(tail.path);
    const tailOpts = switched && opts.thread ? { ...opts, thread: { ...opts.thread, alwaysTail: true } } : opts;
    tail.path = prepareThreadTail(tailOpts, streamId, !resumeId);
    console.log(`[runtimes] Invoking ${runtime}:${brain.model ?? "default"} for ${botName}:${chatId} (session: ${resumeId ?? "new"}, streamId: ${streamId})`);
    return runRuntimeTurn({
      runtime,
      model: brain.model,
      botName,
      streamId,
      message: opts.message,
      systemPrompt,
      turnNotes,
      resumeId,
      // Asked again right here: the program may have been updated since the turn was planned.
      toolMode: opts.toolHook && !hookHolds(runtime) ? "read" : toolModeFor(opts),
      hook: opts.toolHook,
      addDirs,
      ephemeral: !!ephemeral,
      frames: [...(opts.pictures ?? []), ...(opts.images ?? [])].map((frame) => ({ frame, nonce: newFrameNonce() })),
      callerName,
      turnEnv: { AHI_AGENT: botName, AHI_USER_ID: principal ?? "", AHI_THREAD_TAIL_FILE: tail.path ?? "", ...(opts.childEnv ?? {}) },
      emit,
      onStep: opts.onStep,
      abortSignal: opts.abortSignal,
      ceilingSec: configuredTurnCeilingSeconds(botName),
      tokenCeiling: turnTokenCeiling(runtime),
      effort: effortFor(brain, opts.effort),
      speed: speedFor(brain, opts.speed),
    });
  };

  // Every attempt is counted, finished or not: a failed or stopped turn still spent tokens.
  const attempt = async (resumeId: string | null) => {
    const o = await run(resumeId);
    const result = o.ok ? "ok" : o.aborted ? "aborted" : (o.failure?.kind ?? "error");
    recordRuntimeUsage({ runtime, model: o.model ?? brain.model, bot: botName, durationMs: o.durationMs, usage: o.usage, result });
    return o;
  };
  const priorSession = ephemeral ? null : sessionMap.get(chatId, botName)?.runtimeSessions?.[runtime] ?? null;
  recordConversationEvent(principal, botName, "user_message_received", priorSession);
  let out = await attempt(priorSession);
  // A saved session the CLI no longer has: start fresh once (nothing ran, so nothing repeats).
  if (!out.ok && !out.aborted && priorSession && !out.toolUsed && out.failure && SESSION_GONE.test(out.failure.detail)) {
    console.log(`[runtimes] ${runtime} session ${priorSession} is gone — starting fresh`);
    sessionMap.setRuntimeSession(chatId, botName, runtime, undefined);
    out = await attempt(null);
  }

  if (out.aborted) throw new Error(`AbortError: ${runtime} aborted by signal`);
  if (!out.ok) {
    const f = out.failure ?? { kind: "error" as const, detail: "no result" };
    if (f.kind === "auth") installBrains().turnSignedOut(runtime);
    if (f.kind === "timeout") {
      await failureGrace();
      return { response: "That one cut short — try again.", failed: true };
    }
    if (f.kind === "budget") {
      console.warn(`[runtimes] ${runtime} stopped at the token ceiling bot=${botName} chat=${chatId}: ${f.detail}`);
      return { response: `⚠️ ${name} hit this turn's token ceiling (${turnTokenCeiling(runtime)?.toLocaleString("en-US")} tokens), so I stopped it. Say the word if it should keep going.`, failed: true };
    }
    // Replay on Claude only when nothing reached anyone: a tool that ran would run twice, and
    // words already streamed (a call has already said them) would be followed by a second answer.
    if (!out.toolUsed && !out.textEmitted) return fallback(failurePhrase(f.kind), `${f.kind}: ${f.detail}`);
    console.warn(`[runtimes] ${runtime} failed partway (tools=${out.toolUsed ? 1 : 0} text=${out.textEmitted ? 1 : 0}) bot=${botName} chat=${chatId}: ${f.kind}: ${f.detail.slice(0, 300)}`);
    const started = out.toolUsed ? "It had already started working" : "It had already started answering";
    return {
      response: `⚠️ ${name} ${failurePhrase(f.kind)} and stopped partway. ${started}, so I didn't start it over — say the word and I'll pick it up from here.`,
    };
  }

  installBrains().turnWorked(runtime);
  if (!ephemeral) sessionMap.setRuntimeSession(chatId, botName, runtime, out.sessionId);
  recordConversationEvent(principal, botName, "assistant_response_emitted", out.sessionId ?? null);
  const usage = `input=${out.usage.input ?? "?"} cached=${out.usage.cached ?? "?"} output=${out.usage.output ?? "?"}`;
  console.log(`[runtime-telemetry] runtime=${runtime} model=${out.model ?? brain.model ?? "default"} bot=${botName} dur=${out.durationMs}ms ${usage} tools=${out.toolUsed ? 1 : 0}`);
  return {
    response: out.text || EMPTY_RESULT_FALLBACK,
    sessionId: out.sessionId,
    durationMs: out.durationMs,
    inputTokens: out.usage.input,
    outputTokens: out.usage.output,
  };
}

async function invokeClaudeAgent(opts: InvokeOptions, tail: TurnFiles): Promise<InvokeResult> {
  // Screen frames live exactly as long as the turn that sees them.
  const frames = (opts.images ?? []).map((frame) => ({ frame, nonce: newFrameNonce() }));
  // Only a frame turn looks up the session it will scrub. An ephemeral or
  // contained turn must not even read the shared session key, and a
  // turn without frames has nothing to scrub.
  const readSession = (): string | null =>
    frames.length && !opts.ephemeral ? opts.sessionMap.get(opts.chatId, opts.botName)?.claudeSessionId ?? null : null;
  const sessionIds: Array<string | null> = [readSession()];
  let result: InvokeResult | undefined;
  try {
    const pictures = (opts.pictures ?? []).map((frame) => ({ frame, nonce: newFrameNonce() }));
    result = await invokeAgentTurn(opts, tail, [...pictures, ...frames]);
    return result;
  } finally {
    removeThreadTailFile(tail.path);
    removeThreadTailFile(tail.prompt);
    // A contained turn is ephemeral by flag: the CLI writes no transcript, so there is nothing to scrub.
    if (frames.length && !(opts.ephemeral && opts.containment)) {
      sessionIds.push(result?.sessionId ?? null, readSession());
      try {
        const scrub = scrubScreenFrames(frames.map((f) => f.nonce), { sessionIds });
        console.log(`[voice-screen] scrubbed ${scrub.images}/${frames.length} frame(s) from ${scrub.files} session transcript(s)`);
        if (scrub.images < frames.length) {
          console.warn(`[voice-screen] a frame was not found to scrub; it may remain in a session transcript`);
        }
      } catch (err) {
        console.error(`[voice-screen] scrub FAILED, a frame may remain in a session transcript: ${(err as Error).message}`);
      }
    }
  }
}

/**
 * The system prompt a turn runs under, whichever brain thinks: the assembled
 * soul/foundation plus the surface hints. `systemPrompt` is what Claude gets
 * (the order is cache-keyed, so it stays as it is); `basePrompt` and
 * `turnNotes` split the same pieces for runtimes that keep the system prompt
 * in the session and need per-turn notes in each prompt (runtimes/turn.ts).
 */
async function buildTurnPrompt(opts: InvokeOptions) {
  const { chatId, botName, message, extraSystemHint, voiceStreamId, ephemeral, containment } = opts;
  // A contained turn is a customer's, not a gateway principal's.
  const principal = containment ? null : principalFor(chatId, opts.principalUserId);

  const assembled = containment
    ? `${loadSoulContent(botName)}\n\n## Tool Scope\n\n${containment.toolScope}`
    : await assembleSystemPrompt(botName, message, principal);
  const principalUser = principal ? lookupByUserId(principal) : null;
  const callerName = principalUser?.name ?? principal ?? "you";
  // Bills (bills.ts): the agent may keep THIS user's private bills tab.
  const billsHint = containment ? "" : billsAgentHint(botName, principal, callerName);
  const filesHint = containment ? "" : agentFilesHint(botName, principal, callerName);
  // Vault (vault/hint.ts): how Michael reads the owner's masked picture — never the picture itself.
  const vaultHint = containment ? "" : vaultAgentHint(botName, principal, callerName);
  // Inline search (search/sentinel.ts): pictures and links as a card in the chat.
  const searchHint = containment ? "" : searchAgentHint(botName, principal, callerName);
  // Live studio (studio/sentinel.ts): Avi's background jobs and decision cards.
  // Not on an ephemeral turn: the call's talk lane has no tools and must not
  // start work, and the studio's own background worker must not start more.
  const studioHint = containment || ephemeral ? "" : studioAgentHint(botName, principal, callerName);
  // Settings → Language in the system prompt, not only in the per-turn hook: the hook's line is lost whenever
  // the hook is (a timeout, a slow first start), and the soul files' "English by default" sits here.
  const languageHint = principalUser ? languageLine(principalUser) ?? "" : "";
  const voiceHint = voiceStreamId ? voiceCallSystemHint(callerName) : "";
  const hints = [extraSystemHint, voiceHint, languageHint, billsHint, filesHint, vaultHint, searchHint, studioHint].filter(Boolean);

  const systemPrompt = hints.length ? `${assembled}\n\n${hints.join("\n\n")}` : assembled;
  const stable = [languageHint, billsHint, filesHint, vaultHint, searchHint, studioHint].filter(Boolean);
  return {
    principal,
    callerName,
    studioHint,
    systemPrompt,
    basePrompt: stable.length ? `${assembled}\n\n${stable.join("\n\n")}` : assembled,
    turnNotes: [extraSystemHint, voiceHint].filter((h): h is string => !!h),
  };
}

async function invokeAgentTurn(
  opts: InvokeOptions,
  tail: TurnFiles,
  frames: Array<{ frame: ScreenFrame; nonce: string }> = [],
): Promise<InvokeResult> {
  const { chatId, botName, message, sessionMap, config, model = "claude-sonnet-5", onStreamEvent, telegramUser, abortSignal, childEnv, ephemeral, containment, effort, disallowedTools: surfaceDenied } = opts;
  const { principal, callerName, studioHint, systemPrompt } = await buildTurnPrompt(opts);
  // An ephemeral turn never resumes and never writes — it must not even LOOK
  // at the shared session key, or a future refactor could resume the owner's
  // Telegram thread into a customer-facing surface.
  const existingSession = ephemeral ? undefined : sessionMap.get(chatId, botName);
  const previousSessionId = existingSession?.claudeSessionId ?? null;
  const streamId = `${botName}-${chatId}-${Date.now()}`;
  const invokedAt = new Date().toISOString();
  tail.path = prepareThreadTail(opts, streamId, !existingSession?.claudeSessionId);
  // Always set (empty = none) so a value can never leak in from a parent env.
  const effortLevel = normalizeEffort(effort);
  // CLAUDE_CODE_EFFORT_LEVEL would win over the flag, so where the gateway has it, it says the same.
  const effortEnv: Record<string, string> = effortLevel && process.env.CLAUDE_CODE_EFFORT_LEVEL ? { CLAUDE_CODE_EFFORT_LEVEL: effortLevel } : {};
  const tailEnv = (): Record<string, string> => ({ AHI_THREAD_TAIL_FILE: tail.path ?? "", ...effortEnv, ...(childEnv ?? {}) });

  const args: string[] = [
    "-p",
    "--verbose",
    "--output-format", "stream-json",
    // emit partial content_block_delta events so the gateway
    // can forward text as it streams from the model, not as one block at end.
    "--include-partial-messages",
    // Ship 1 — surface hook lifecycle events on the stdout stream so the
    // gateway can log whether the UserPromptSubmit retrieval hook fired, how
    // long it took, and what it injected. Hook stderr comes through the
    // hook_response event's "stderr" field; it does NOT appear on the
    // subprocess's own stderr stream.
    "--include-hook-events",
    "--model", model,
    ...systemPromptArgs(systemPrompt, streamId, tail),
    // Per-invocation dollar ceiling. `--max-budget-usd` is the only CLI-native
    // ceiling that bounds subagent/child fan-out (no --max-children flag).
    // Resolve per-bot first so Michael can handle larger research/ops turns
    // without loosening the default rails for smaller agents.
    "--max-budget-usd", configuredBudgetUsd(botName).toFixed(2),
  ];
  if (effortLevel) args.push("--effort", effortLevel);
  // A turn carrying screen frames sends one stream-json user message (image
  // blocks + text) instead of plain text; everything else is unchanged.
  if (frames.length || opts.messageLater) args.push("--input-format", "stream-json");
  // "ask": print mode has nobody to ask, so every tool is refused, and unlike a tool list or a deny rule it
  // leaves the request as it was: 136k tokens from the cache, 0 written (denying them all: 0 and 116k).
  const settings = opts.warmUp ? { disableAllHooks: true, permissions: { ask: ["*"] } } : opts.settings;
  // One --settings only: a turn's own rules are laid over the server's file, never instead of it.
  if (settings) args.push("--settings", JSON.stringify(settingsFile ? withServerSettings(settingsFile, settings) : settings));
  else if (settingsFile) args.push("--settings", settingsFile);
  const heard = (): void => recordConversationEvent(principal, botName, "user_message_received", previousSessionId);
  const stdinInput = opts.messageLater
    ? opts.messageLater.then((text) => {
        heard();
        return streamJsonUserMessage(text, frames, callerName, opts.messageId);
      })
    : frames.length ? streamJsonUserMessage(message, frames, callerName) : message;

  if (containment) {
    // See InvokeOptions.containment. No --add-dir: a contained turn has no
    // file tools, and widening its working set would only matter if it did.
    args.push(
      "--restricted",
      "--strict-mcp-config",
      "--tools", containment.tools.join(","),
      "--allowed-tools", containment.allowedTools.join(","),
    );
  } else {
    args.push(
      "--allowed-tools", [allowedToolsFor(botName), ...(opts.extraAllowedTools ?? []), ...(opts.apps?.tools ?? [])].join(","),
      ...(opts.apps ? ["--mcp-config", opts.apps.config] : []),
      // Grant cross-directory read/write access for shared AHI resources outside
      // the gateway project root. Miriam needs the skills dir for her generation
      // scripts (gen_pdf.py, gen_excel.py, gen_booklet.py, vision/ocr.py) and
      // the documents dir as the output destination for generated files.
      // Applied globally — all bots in this gateway are trusted, and the dirs
      // are AHI-internal (not user data outside the ecosystem).
      "--add-dir", `${AI_ROOT}/skills`,
      "--add-dir", `${AI_ROOT}/documents`,
    );
    // The studio agent reads its guides and looks at its job folders.
    const st = studioHint && principal ? liveStudio() : null;
    if (st) {
      // His own job folders only (never another user's).
      const mine = jobsOf(st.root, principal!);
      try {
        mkdirSync(mine, { recursive: true });
        args.push("--add-dir", st.guidesDir, "--add-dir", mine);
      } catch {
        args.push("--add-dir", st.guidesDir);
      }
    }
    for (const d of opts.extraAddDirs ?? []) args.push("--add-dir", d);
  }

  // gate heavy user-scope skills per-bot (only emit if
  // there's something to disallow; empty string would be a CLI parse error).
  const disallowed = [disallowedToolsFor(botName), ...(containment?.disallowedTools ?? []), ...(surfaceDenied ?? [])]
    .filter(Boolean)
    .join(",");
  if (disallowed) {
    args.push("--disallowed-tools", disallowed);
  }

  // A talk-only turn: no built-in tools, no MCP servers. (Last --tools wins.)
  if (opts.noTools && !containment) {
    args.push("--tools", "", "--strict-mcp-config");
  }

  // Ephemeral means ephemeral on Claude's side too: no transcript on disk, so
  // nothing for the hourly distiller to pick up.
  if (ephemeral || opts.warmUp) {
    args.push("--no-session-persistence");
  }

  // Resume existing session if we have one
  const resumeArgs: string[] = [];
  if (existingSession?.claudeSessionId) {
    resumeArgs.push("--resume", existingSession.claudeSessionId);
    if (opts.resumeAt?.sessionId === existingSession.claudeSessionId) resumeArgs.push("--resume-session-at", opts.resumeAt.messageId);
    args.push(...resumeArgs);
  }

  // Temporal timeline (AHI_TEMPORAL_ENVELOPE): the moment this turn reached the
  // agent, written BEFORE the spawn so the UserPromptSubmit hook can tell this
  // message apart from the previous one. Timing only; fail-open.
  if (!opts.messageLater && !opts.warmUp) heard();

  // Log the ceiling read at invoke time, not module load — the module-load
  // "budget-ceilings" banner prints env defaults when claude-invoke is
  // imported before dotenv runs (config.js is a type-only import here), which
  // can misreport the budget caps in force. This line is the
  // authoritative per-turn value actually passed via --max-budget-usd.
  console.log(`[claude] Invoking for ${botName}:${chatId} (session: ${existingSession?.claudeSessionId || "new"}, streamId: ${streamId}, budget: $${configuredBudgetUsd(botName).toFixed(2)})`);

  const emit = onStreamEvent ?? (() => {});

  try {
    // A contained turn is a customer's, not a gateway principal's: it runs no
    // hooks and must not be attributed to any user in config/users.json.
    const result = await streamClaude(args, stdinInput, streamId, botName, emit, abortSignal, principal, tailEnv(), opts.onToolStart, opts.onStep);

    if (opts.warmUp) return { response: "" };

    installBrains().turnWorked();
    // Update session map with the session ID for continuity
    if (!ephemeral) sessionMap.set(chatId, botName, result.session_id);

    // Log new sessions only (not resumes — same session_id means it's a continuation)
    if (!ephemeral && result.session_id && result.session_id !== previousSessionId) {
      const resolvedUser = telegramUser ?? config.userIdentityMap[chatId] ?? null;
      logSession({
        session_id: result.session_id,
        agent: botName,
        channel: "telegram",
        telegram_chat_id: chatId,
        telegram_user: resolvedUser,
        started_at: invokedAt,
        episode_name: null,
        category: null,
        transcript_path: transcriptPath(result.session_id),
      });
    }

    console.log(`[claude] Response for ${botName}:${chatId} — ${result.duration_ms}ms, $${result.total_cost_usd?.toFixed(4)}`);

    const cacheRead = result.usage?.cache_read_input_tokens;
    const context = result.last_call_context_tokens;
    // Ephemeral turns store no session, so there is nothing to evict — and
    // deleting the shared key here would silently clear the owner's live Telegram
    // session because a CRM request happened to run long.
    const verdict = prefsOf(principal ?? "").selfclear ? sessionResetAfterTurn({ botName, chatId, ephemeral, cacheRead }) : "keep";
    if (verdict !== "keep") {
      const ceiling = configuredCacheReadResetTokens(botName);
      const figures = `cache_read=${cacheRead} context=${context ?? "n/a"} ceiling=${ceiling}`;
      if (verdict === "keep-voice-call") {
        // A call's session dies with the call (voice/session-scope.ts: one
        // chatId per call). Clearing it mid-call made Michael start the next
        // turn cold — "forgetting" mid-conversation — over a figure that is
        // the turn's summed cache reads, not its context.
        console.log(
          `[claude-context-bloat] bot=${botName} chat=${chatId} session=${result.session_id} ` +
          `${figures} — voice call: session kept until the call ends`,
        );
      } else {
        console.warn(
          `[claude-context-bloat] bot=${botName} chat=${chatId} session=${result.session_id} ` +
          `${figures} — clearing session before next turn`,
        );
        sessionMap.delete(chatId, botName);
        await notifyDegraded(
          CONTEXT_BLOAT_REASON,
          `Cleared ${botName} session ${result.session_id} for chat=${chatId}; cache_read=${cacheRead}, context=${context ?? "n/a"}, ceiling=${ceiling}, cost=$${result.total_cost_usd?.toFixed(4)}`,
        );
      }
    }

    const trimmed = result.result?.trim();
    let response: string;
    if (trimmed) {
      response = result.result;
    } else if (isBudgetExhaustion(result.total_cost_usd, botName)) {
      const ceiling = configuredBudgetUsd(botName);
      console.warn(
        `[claude-budget-exhaustion] bot=${botName} chat=${chatId} session=${result.session_id} ` +
        `cost=$${result.total_cost_usd.toFixed(4)} ceiling=$${ceiling.toFixed(2)} dur=${result.duration_ms}ms`,
      );
      response = budgetExhaustionMessage(result.total_cost_usd, botName);
    } else {
      response = EMPTY_RESULT_FALLBACK;
    }

    recordConversationEvent(principal, botName, "assistant_response_emitted", result.session_id);

    return {
      response,
      sessionId: result.session_id,
      cost: result.total_cost_usd,
      durationMs: result.duration_ms,
      inputTokens: result.usage?.input_tokens,
      outputTokens: result.usage?.output_tokens,
      lastMessageId: result.last_message_id,
    };
  } catch (err) {
    console.error(`[claude] Error for ${botName}:${chatId}:`, err);

    const errMsg = err instanceof Error ? err.message : String(err);
    if (errMsg.includes("AbortError") || errMsg.includes("aborted by signal")) {
      throw err;
    }

    if (err instanceof GatewayDegradedError) {
      return { response: err.userMessage, failed: true };
    }

    // Signed out: say so, and where to sign in. Nothing was run, the message is kept in the thread, and every menu
    // that reads GET /app/setup shows it too. The session is kept, so the conversation goes on after the sign-in.
    if (isSignedOutError(errMsg)) {
      installBrains().turnSignedOut();
      return { response: SIGNED_OUT[userLanguage(principal) ?? "en"] };
    }

    // SIGTERM / timeout — don't retry, just report
    if (errMsg.includes("SIGTERM") || errMsg.includes("timeout")) {
      await failureGrace();
      return {
        response: "That one cut short — try again.",
      };
    }

    // Retry only a confirmed stale/missing session. All other failures are
    // non-replayable: a fresh retry could duplicate expensive or destructive
    // work and can defeat a human emergency stop.
    if (existingSession?.claudeSessionId && !opts.warmUp && shouldRetryWithoutSessionResume(errMsg)) {
      console.log(`[claude] Retrying without session resume...`);
      const freshArgs = args.filter((a) => !resumeArgs.includes(a));
      const retryStreamId = `${botName}-${chatId}-${Date.now()}-retry`;
      // The retry IS a fresh session, so it is owed the full tail — a resumed
      // turn may have written only the call recap, which a fresh session's
      // tail already includes.
      removeThreadTailFile(tail.path);
      tail.path = prepareThreadTail(opts, retryStreamId, true);
      try {
        const result = await streamClaude(freshArgs, stdinInput, retryStreamId, botName, emit, abortSignal, principal, tailEnv(), opts.onToolStart, opts.onStep);
        sessionMap.set(chatId, botName, result.session_id);
        if (result.session_id && result.session_id !== previousSessionId) {
          const resolvedUser = telegramUser ?? config.userIdentityMap[chatId] ?? null;
          logSession({
            session_id: result.session_id,
            agent: botName,
            channel: "telegram",
            telegram_chat_id: chatId,
            telegram_user: resolvedUser,
            started_at: invokedAt,
            episode_name: null,
            category: null,
            transcript_path: transcriptPath(result.session_id),
          });
        }
        const trimmedRetry = result.result?.trim();
        let retryResponse: string;
        if (trimmedRetry) {
          retryResponse = result.result;
        } else if (isBudgetExhaustion(result.total_cost_usd, botName)) {
          const ceiling = configuredBudgetUsd(botName);
          console.warn(
            `[claude-budget-exhaustion] bot=${botName} chat=${chatId} session=${result.session_id} ` +
            `cost=$${result.total_cost_usd.toFixed(4)} ceiling=$${ceiling.toFixed(2)} dur=${result.duration_ms}ms (retry)`,
          );
          retryResponse = budgetExhaustionMessage(result.total_cost_usd, botName);
        } else {
          retryResponse = EMPTY_RESULT_FALLBACK;
        }
        recordConversationEvent(principal, botName, "assistant_response_emitted", result.session_id);
        return {
          response: retryResponse,
          sessionId: result.session_id,
          cost: result.total_cost_usd,
          durationMs: result.duration_ms,
          inputTokens: result.usage?.input_tokens,
          outputTokens: result.usage?.output_tokens,
        };
      } catch (retryErr) {
        console.error(`[claude] Retry also failed:`, retryErr);
        if (retryErr instanceof GatewayDegradedError) {
          return { response: retryErr.userMessage, failed: true };
        }
      }
    }

    // surface actual failure mode rather than the misleading "Done."
    // path. errMsg from streamClaude contains "claude exited with code N: <stderr-tail>"
    // for non-zero exits. We log it fully and give the user a short hint.
    const exitMatch = errMsg.match(/claude exited with code (\d+)/);
    if (exitMatch) {
      await failureGrace();
      return {
        response: `⚠️ Claude CLI exited with code ${exitMatch[1]} before finishing the turn. The owner — check \`${AI_ROOT}/logs/gateway.log\` for stderr.`,
        failed: true,

      };
    }

    return {
      response: "I'm having trouble connecting right now. Try again in a moment.",
      failed: true,
    };
  }
}

async function streamClaude(
  args: string[],
  stdinInput: string | Promise<string>,
  streamId: string,
  botName: string,
  emit: (event: GatewayStreamEvent) => void,
  abortSignal?: AbortSignal,
  userId?: string | null,
  childEnv?: Record<string, string>,
  onToolStart?: (toolName: string) => void,
  onStep?: (step: RawStep) => void,
): Promise<ClaudeJsonResult> {
  const snapshot = readFreshDiskSnapshot(2);
  if (snapshot && snapshot.freeGb < 2) {
    const detail = `Free: ${snapshot.freeGb}GB (snapshot age ${snapshot.ageHours.toFixed(1)}h)`;
    await notifyDegraded(LOW_DISK_REASON, detail);
    throw new GatewayDegradedError(LOW_DISK_REASON, lowDiskMessage(snapshot.freeGb), detail);
  }

  // Global spawn-semaphore (protection #2b). This is the ONLY path that
  // spawns `claude -p` in the gateway. Acquiring here means no subprocess
  // can bypass the global cap — including future callsites, direct test
  // harnesses, or anything that forgets to wrap with withBotSlot.
  const resumeAt = args.indexOf("--resume");
  if (resumeAt >= 0) await waitForSessionProcess(args[resumeAt + 1], streamId, abortSignal);

  // A Stop or barge-in during the waits above starts nothing: it ends the way
  // a stopped turn does (stream-start, then stream-error steered/stopped).
  const stoppedBeforeSpawn = (): Error => {
    console.warn(`[claude] ${streamId} aborted by signal before spawn — nothing started`);
    emit({ type: "stream-start", streamId, botName });
    emit({ type: "stream-error", streamId, botName, error: abortSignal?.reason === "steered" ? "steered" : "stopped" });
    return new Error("AbortError: claude aborted by signal");
  };
  if (abortSignal?.aborted) throw stoppedBeforeSpawn();
  const slot = await acquireGlobalSpawnSlot(botName);
  const { spawnId, release } = slot;
  if (abortSignal?.aborted) {
    release();
    throw stoppedBeforeSpawn();
  }

  return await new Promise<ClaudeJsonResult>((resolvePromise, rejectPromise) => {
    let spawnedAt = Date.now();
    console.log(`[claude-spawn] SPAWN spawn#${spawnId} bot=${botName} streamId=${streamId}`);
    const claude = claudeCommand();
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(claude.command, [...claude.prefix, ...args], {
        stdio: ["pipe", "pipe", "pipe"],
        // Give every turn its own process group. Agent children and shell
        // descendants inherit it, so Stop can terminate the whole turn rather
        // than leaving separately metered work alive behind a dead parent.
        detached: process.platform !== "win32",
        env: {
          ...process.env,
          // AHI_AGENT lets the UserPromptSubmit hook know which agent's corpus
          // to retrieve from. Set in both paths for consistency — it's harmless
          // when the hook isn't wired (env var is just ignored).
          AHI_AGENT: botName,
          // AHI_USER_ID lets the same hook resolve the user's timezone /
          // location / last-message timestamp for the Current Moment block
          // built by src/time-context.ts. Empty string when no user is
          // resolvable (the hook falls back to the userId-less variant).
          AHI_USER_ID: userId ?? "",
          // Claude Code's auto-memory is keyed to the cwd (this gateway dir),
          // i.e. Michael's ops log. Only Michael may load it; for every other
          // agent it leaked Michael's notes into their turns (privacy).
          ...(botName === "michael" ? {} : { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }),
          // No background tasks (Bash run_in_background and the like): an open
          // one keeps `claude -p` alive after its reply until the turn ceiling
          //. Waits on long jobs belong in detached scripts.
          CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
          // Caller-supplied overrides go LAST so a surface can deliberately
          // re-scope AHI_AGENT (see InvokeOptions.childEnv).
          ...(childEnv ?? {}),
        },
      }) as ChildProcessWithoutNullStreams;
      unshieldChild(proc.pid);
    } catch (err) {
      release();
      void (async () => {
        if (isDiskFullError(err)) {
          rejectPromise(await markClaudeDiskDegraded(err instanceof Error ? err.message : String(err)));
          return;
        }
        rejectPromise(new Error(`Failed to spawn claude: ${err instanceof Error ? err.message : String(err)}`));
      })();
      return;
    }

    // The global slot follows the PROCESS, not the reply: it is released in
    // `close` (every exit path) and on a spawn `error`, never on settle — a
    // reply can go out at its result while the process is still exiting.
    const resolve = resolvePromise;
    const reject = rejectPromise;

    // Per-bot wall-clock ceiling. Resolved at call time from
    // BOT_MAX_TURN_SECONDS_<UPPER_BOT_NAME> > BOT_MAX_TURN_SECONDS > 300s default.
    // Financial protection is BOT_MAX_BUDGET_USD; this is the runaway
    // backstop. Avi's render flow needs 600; others stay at 300.
    const ceilingSec = configuredTurnCeilingSeconds(botName);
    const terminateTurn = (sig: NodeJS.Signals = "SIGTERM") => {
      if (process.platform !== "win32" && proc.pid) {
        try {
          process.kill(-proc.pid, sig);
          return;
        } catch {
          // The group may already be gone; fall through to the direct child.
        }
      }
      proc.kill(sig);
    };
    /** Anything left in the turn's process group (ESRCH = empty). */
    const groupAlive = (): boolean => {
      if (process.platform === "win32" || !proc.pid) return false;
      try {
        process.kill(-proc.pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    /** How many processes are in the turn's group (a count only, never a listing; async, off the hot path). */
    const withGroupCount = (fn: (count: string) => void): void => {
      execFile("pgrep", ["-c", "-g", String(proc.pid)], { timeout: 2_000 }, (_err, out) => fn(String(out ?? "").trim() || "some"));
    };
    const killTimer = setTimeout(() => {
      console.warn(`[claude] ${streamId} bot=${botName} hit ${ceilingSec}s ceiling — sending SIGTERM`);
      terminateTurn();
    }, ceilingSec * 1000);
    const onAbort = () => {
      console.warn(`[claude] ${streamId} aborted by signal`);
      terminateTurn();
    };
    if (abortSignal?.aborted) {
      onAbort();
    } else {
      abortSignal?.addEventListener("abort", onAbort, { once: true });
    }

    let stdoutBuf = "";
    let stderr = "";
    let finalResult: ClaudeJsonResult | null = null;
    let settled = false;
    let firstChunkAt: number | null = null;
    let hookMarkerSeen: string | null = null;
    let lastCallContextTokens: number | null = null;
    let lastMessageId: string | undefined;
    let resultAt: number | null = null;
    let lingerTerminated = false;
    let lingerTimer: NodeJS.Timeout | undefined;
    let releaseSession: (() => void) | null = null;

    function settle(fn: () => void): void {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      abortSignal?.removeEventListener("abort", onAbort);
      fn();
    }

    // Deliver a finished, non-error (or budget) result.
    function deliverResult(r: ClaudeJsonResult): void {
      for (const reason of [CLAUDE_ENOSPC_REASON, LOW_DISK_REASON]) {
        notifyRecovered(reason).catch((err) =>
          console.error(`[claude] ${streamId} recovery notice for ${reason} failed: ${err instanceof Error ? err.message : String(err)}`),
        );
      }
      // Ship 1 telemetry: TTFT + cache metrics + hook marker. If prompt
      // caching is working, cache_read_input_tokens should be large on
      // turn 2+ within the 5m TTL window.
      const ttft = firstChunkAt !== null ? firstChunkAt - spawnedAt : null;
      const cacheRead = r.usage?.cache_read_input_tokens ?? 0;
      const cacheCreate = r.usage?.cache_creation_input_tokens ?? 0;
      const inputTok = r.usage?.input_tokens ?? 0;
      const outputTok = r.usage?.output_tokens ?? 0;
      if (lastCallContextTokens !== null) r.last_call_context_tokens = lastCallContextTokens;
      r.last_message_id = lastMessageId;
      // cache_read/cache_create/input are SUMMED over the turn's model
      // calls; `context` is the last call's actual context size.
      console.log(
        `[claude-telemetry] ${streamId} ttft=${ttft === null ? "n/a" : `${ttft}ms`} ` +
        `cache_read=${cacheRead} cache_create=${cacheCreate} ` +
        `input=${inputTok} output=${outputTok} ` +
        `context=${lastCallContextTokens ?? "n/a"} ` +
        `hook=${hookMarkerSeen ?? "none"}`,
      );
      settle(() => {
        emit({
          type: "stream-end",
          streamId,
          botName,
          finalText: r.result?.trim() || undefined,
          cost: r.total_cost_usd,
          durationMs: r.duration_ms,
        });
        resolve(r);
      });
    }

    // The result is in: a finished reply is delivered now, and the process
    // gets a short grace to exit before its group is terminated (SIGKILL if
    // it ignores that). An error result, or one racing a Stop/barge-in, is
    // still judged at `close`.
    function onResult(r: ClaudeJsonResult): void {
      if (!r.is_error && !abortSignal?.aborted) deliverResult(r);
      lingerTimer = setTimeout(() => {
        lingerTerminated = true;
        terminateTurn();
        lingerTimer = setTimeout(() => terminateTurn("SIGKILL"), RESULT_FORCE_KILL_MS);
      }, envMs("TURN_RESULT_EXIT_GRACE_MS", 3_000));
    }

    if (typeof stdinInput === "string") {
      proc.stdin.write(stdinInput);
      proc.stdin.end();
    } else {
      // Started ahead of its words: the clock and the ceiling start when they come.
      proc.stdin.on("error", () => {}); // ended while waiting: `close` says how
      stdinInput.then(
        (words) => {
          spawnedAt = Date.now();
          killTimer.refresh();
          proc.stdin.end(words);
        },
        () => terminateTurn(),
      );
    }

    emit({ type: "stream-start", streamId, botName });

    // When --include-partial-messages is on, the CLI sends granular
    // content_block_delta events AND a terminal `assistant` event carrying the
    // same text. Some deltas have no numeric index, so dedupe by message text
    // boundary and keep index as a bonus signal.
    const streamChunkGate = createStreamChunkReemissionGate();
    /**
     * Finished blocks already handled, by message id and place in it. The same block arriving again is not
     * new text and not a new tool call; a message that arrives again with one MORE block still delivers it.
     */
    const blocksSeen = new Set<string>();
    let messageCount = 0;

    function processLine(line: string): void {
      // After the result, anything more is a turn nobody asked for (the CLI
      // starts one when a background task finishes): never stream it.
      if (resultAt !== null) return;
      const trimmed = line.trim();
      if (!trimmed) return;

      let event: Record<string, unknown>;
      try {
        event = JSON.parse(trimmed);
      } catch {
        return; // non-JSON debug output — ignore
      }

      const evType = event.type as string;

      if (evType === "stream_event") {
        // Partial streaming path — emit chunks the moment they arrive.
        const inner = event.event as
          | { type: string; index?: number; delta?: { type: string; text?: string }; content_block?: { type: string; name?: string } }
          | undefined;
        if (!inner) return;
        if (inner.type === "content_block_start" && inner.content_block?.type === "tool_use") onToolStart?.(inner.content_block.name ?? "");
        if (inner.type === "content_block_delta" && inner.delta?.type === "text_delta" && inner.delta.text) {
          if (firstChunkAt === null) firstChunkAt = Date.now();
          emit({ type: "stream-chunk", streamId, botName, chunk: inner.delta.text });
          streamChunkGate.noteDelta(inner.delta.text, inner.index);
        }
        // content_block_start / content_block_stop / message_* are dropped — we
        // only need text deltas + the final `assistant` event (for tool_use +
        // deduped text) + the `result` event (for session/cost metadata).
      } else if (evType === "assistant") {
        const msg = event.message as {
          content: Array<{ type: string; text?: string; name?: string; id?: string; input?: unknown }>;
          usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
        } | undefined;
        if (!event.parent_tool_use_id && typeof event.uuid === "string") lastMessageId = event.uuid; // a subagent's are not in this session
        const blockOf = typeof event.uuid === "string" ? event.uuid : `n${messageCount++}`; // no id (a stand-in): each message is its own
        // Each assistant message carries ITS call's usage; the last one is
        // the session's real context size (see last_call_context_tokens).
        if (msg?.usage) {
          const u = msg.usage;
          const ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          if (ctx > 0) lastCallContextTokens = ctx;
        }
        if (msg?.content) {
          for (let i = 0; i < msg.content.length; i++) {
            const block = msg.content[i];
            const blockId = `${blockOf}:${i}`;
            if (blocksSeen.has(blockId)) continue;
            blocksSeen.add(blockId);
            if (block.type === "text" && block.text) {
              // If partial deltas already streamed this assistant message,
              // don't re-emit the terminal copy. This works even when the
              // deltas lacked `index`, which is the root bug.
              if (streamChunkGate.shouldEmitAssistantText(block.text, i)) {
                if (firstChunkAt === null) firstChunkAt = Date.now();
                emit({ type: "stream-chunk", streamId, botName, chunk: block.text, block: blockId });
              }
            } else if (block.type === "tool_use" && block.name) {
              emit({ type: "stream-tool-use", streamId, botName, toolName: block.name });
              if (!event.parent_tool_use_id) onStep?.({ kind: "tool", id: block.id, name: block.name, input: block.input }); // a helper's own steps are not this turn's
            }
          }
          streamChunkGate.finishAssistantMessage();
        }
      } else if (evType === "user" && onStep && !event.parent_tool_use_id) {
        const content = (event.message as { content?: unknown } | undefined)?.content;
        for (const b of Array.isArray(content) ? (content as Array<{ type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }>) : [])
          if (b?.type === "tool_result" && b.is_error && b.tool_use_id) onStep({ kind: "result", id: b.tool_use_id, failed: true, text: typeof b.content === "string" ? b.content : Array.isArray(b.content) ? b.content.map((x: { text?: string }) => x?.text ?? "").join("\n") : "" });
      } else if (evType === "result") {
        // The first result is the turn's; everything after it is ignored (see
        // the top of processLine), with or without settle-on-result.
        finalResult = event as unknown as ClaudeJsonResult;
        resultAt = Date.now();
        if (finalResult.session_id) releaseSession = holdSession(finalResult.session_id);
        if (settleOnResultEnabled()) onResult(finalResult);
      } else if (evType === "rate_limit_event") {
        noteClaudeLimit(event); // what the plan has left, as Claude itself says it
      } else if (evType === "system") {
        // Ship 1 — hook telemetry. The `hook_response` system event carries
        // the UserPromptSubmit hook's stdout/stderr and exit code. We pull
        // the `[ahi-retrieval]` marker line out of hook stderr so it can be
        // logged with the per-turn cache metrics at result time.
        const subtype = (event as { subtype?: string }).subtype;
        if (subtype === "hook_response") {
          const hookEvent = event as {
            hook_name?: string;
            stderr?: string;
            exit_code?: number;
            outcome?: string;
          };
          if (hookEvent.hook_name === "UserPromptSubmit") {
            const hookStderr = hookEvent.stderr ?? "";
            const m = hookStderr.match(/\[ahi-retrieval\][^\n]*/g);
            if (m && m.length > 0) {
              hookMarkerSeen = m[m.length - 1];
            } else if (hookEvent.outcome) {
              hookMarkerSeen = `outcome=${hookEvent.outcome} exit=${hookEvent.exit_code}`;
            }
          }
        }
      }
      // other events are silently dropped — we don't need them
    }

    proc.stdout.on("data", (data: Buffer) => {
      if (resultAt !== null) return; // see processLine
      stdoutBuf += data.toString();
      // Split on newlines; keep any incomplete trailing line in the buffer
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) processLine(line);
    });

    proc.stderr.on("data", (data: Buffer) => {
      const chunk = data.toString();
      stderr += chunk;
      // Hook telemetry: any line starting with `[ahi-retrieval]` is emitted
      // by hooks/ahi-retrieval.mjs via its CLI. We keep the most
      // recent one so it can be logged together with the turn's cache metrics
      // at result time.
      const marker = chunk.match(/\[ahi-retrieval\][^\n]*/g);
      if (marker && marker.length > 0) {
        hookMarkerSeen = marker[marker.length - 1];
      }
    });

    proc.on("close", async (code, signal) => {
      const durMs = Date.now() - spawnedAt;
      console.log(`[claude-spawn] EXIT spawn#${spawnId} bot=${botName} code=${code ?? "n/a"} signal=${signal ?? "n/a"} dur=${durMs}ms`);
      release();
      // Drain any remaining buffered output
      if (stdoutBuf.trim()) processLine(stdoutBuf);
      releaseSession?.();
      // After a linger SIGTERM the pending SIGKILL still fires: a descendant
      // that ignored SIGTERM must not outlive the turn.
      if (lingerTerminated) {
        console.warn(
          `[claude] ${streamId} bot=${botName} settled on result; process lingered ${Date.now() - resultAt!}ms — terminated`,
        );
      } else {
        clearTimeout(lingerTimer);
        // The CLI exited by itself after its result: what is left in its group
        // is deliberate work (nohup, `&` jobs) and keeps running. Logged only
        // (swappable).
        if (resultAt !== null && groupAlive()) {
          withGroupCount((n) =>
            console.warn(`[claude] ${streamId} bot=${botName} ${n} process(es) still in the turn's group after a clean exit — left running`),
          );
        }
      }
      if (settled) return;

      // A Stop or barge-in never delivers, whatever the exit looked like.
      if (abortSignal?.aborted) {
        settle(() => {
          const intentionalState = abortSignal.reason === "steered" ? "steered" : "stopped";
          emit({ type: "stream-error", streamId, botName, error: intentionalState });
          reject(new Error("AbortError: claude aborted by signal"));
        });
        return;
      }

      // Killed by a signal we did not send after its result (the ceiling, a restart).
      const killedEarly = (signal === "SIGTERM" || code === 143) && !lingerTerminated;
      if (finalResult) {
        // Budget-vs-time ordering guard. If by the time SIGTERM landed we'd
        // already received a `result` event AND cost crossed the budget
        // threshold, the financial cap is the truer reason — resolve with
        // the result so invokeAgent's isBudgetExhaustion branch can surface
        // the budget message instead of "That one cut short — try again."
        // In practice the CLI exits before this on budget hits (preemptive
        // check at tool boundaries), but this is the belt-and-braces.
        if (killedEarly && isBudgetExhaustion(finalResult.total_cost_usd, botName)) {
          console.warn(
            `[claude] ${streamId} bot=${botName} SIGTERM raced budget — preferring budget message ` +
            `(cost=$${finalResult.total_cost_usd.toFixed(4)}, ceiling=${ceilingSec}s)`,
          );
          settle(() => {
            emit({
              type: "stream-end",
              streamId,
              botName,
              finalText: finalResult!.result?.trim() || undefined,
              cost: finalResult!.total_cost_usd,
              durationMs: finalResult!.duration_ms,
            });
            resolve(finalResult!);
          });
          return;
        }
        // An error result keeps its own reason, even when the ceiling fired after it.
        if (finalResult.is_error && !isBudgetExhaustion(finalResult.total_cost_usd, botName)) {
          const detail = claudeResultErrorDetail(finalResult, stderr);
          settle(() => {
            emit({ type: "stream-error", streamId, botName, error: "result_error" });
            reject(new Error(`claude result error: ${detail}`));
          });
          return;
        }
        // A written reply is never dropped at the ceiling. Only reachable with
        // TURN_SETTLE_ON_RESULT off; otherwise it went out at the result.
        if (killedEarly) console.warn(`[claude] ${streamId} bot=${botName} timed out but a finished reply existed — delivered`);
        deliverResult(finalResult);
      } else if (signal === "SIGTERM" || code === 143) {
        settle(() => {
          emit({ type: "stream-error", streamId, botName, error: "timeout_sigterm" });
          reject(new Error(`claude timed out after ${ceilingSec}s (SIGTERM)`));
        });
      } else if (code === 0) {
        settle(() => {
          emit({ type: "stream-error", streamId, botName, error: "no_result_event" });
          reject(new Error("claude exited 0 but produced no result event"));
        });
      } else {
        const stderrTail = stderr.slice(0, 500);
        const enospcExit =
          ((code ?? 0) !== 0 && isDiskFullError(stderr)) ||
          (signal === "SIGPIPE" && isDiskFullError(stderr));
        if (enospcExit) {
          const degradedErr = await markClaudeDiskDegraded(stderrTail || `code=${code ?? "n/a"} signal=${signal ?? "n/a"}`);
          settle(() => {
            emit({ type: "stream-error", streamId, botName, error: "enospc" });
            reject(degradedErr);
          });
          return;
        }
        settle(() => {
          emit({ type: "stream-error", streamId, botName, error: `exit_${code ?? "unknown"}` });
          reject(new Error(`claude exited with code ${code}: ${stderrTail}`));
        });
      }
    });

    proc.on("error", (err) => {
      // Only a spawn that never started (no pid) ends the turn here. Any other
      // error (a failed kill, EPERM) leaves a live process: its result or
      // `close` decides the outcome and releases the slot and session.
      if (proc.pid !== undefined) {
        console.warn(`[claude] ${streamId} bot=${botName} process error after spawn (${err.message}) — waiting for its result or exit`);
        return;
      }
      release();
      releaseSession?.();
      settle(() => {
        emit({ type: "stream-error", streamId, botName, error: err.message });
        if (isDiskFullError(err)) {
          void (async () => reject(await markClaudeDiskDegraded(err.message)))();
          return;
        }
        reject(new Error(`Failed to spawn claude: ${err.message}`));
      });
    });
  });
}
