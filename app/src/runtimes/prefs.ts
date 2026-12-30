/* ============================================================
   runtimes/prefs.ts — which brain a turn uses.

   Two layers, the narrower one wins:
   1. per chat: the person said "use Codex now" (or picked it on the chat's brain
      chip). Kept for that thread until changed — keyed by agent + person, so
      the app, Telegram and a call with the same agent share it. Stored in
      the gateway state root (runtime-overrides.json); survives restarts.
   2. per agent: the default picked in Settings (bot-settings.json `brain`,
      loaded at boot by applySavedSettings → setAgentBrain).
   Neither set → Claude with the caller's model: exactly as before there was a choice.

   Some agents only ever think on Claude (CLAUDE_ONLY_AGENTS), where
   their rails are Claude Code features.
   ============================================================ */

import { isMaps, readState, showState } from "../state-read.js";
import { join } from "node:path";
import { atomicWriteJson, gatewayStateRoot } from "../multi-user-paths.js";
import { RUNS } from "../setup/brains.js";
import { brainValue, parseBrain, type Brain, type RuntimeId } from "./types.js";

export const CLAUDE_ONLY_AGENTS = new Set<string>();

export function runtimesFor(botName: string): RuntimeId[] {
  return CLAUDE_ONLY_AGENTS.has(botName.toLowerCase()) ? ["claude"] : [...RUNS];
}

/* ── Per agent ──────────────────────────────────────────────────────── */

const agentBrains = new Map<string, Brain>();

/** Set (or clear, with null/claude) an agent's default brain. */
export function setAgentBrain(botName: string, value: string | null | undefined): void {
  const b = value ? parseBrain(value) : null;
  if (!b || b.runtime === "claude" || !runtimesFor(botName).includes(b.runtime)) agentBrains.delete(botName);
  else agentBrains.set(botName, b);
}

/** The agent's non-Claude default, if one is set. */
export function agentBrain(botName: string): Brain | null {
  return agentBrains.get(botName) ?? null;
}

/* ── Per chat ───────────────────────────────────────────────────────── */

interface OverrideEntry {
  value: string;
  at: string;
}

type OverrideStore = Record<string, OverrideEntry>;

let store: OverrideStore | null = null;
let storeFile: string | null = null;

function overridesFile(): string {
  return join(gatewayStateRoot(), "runtime-overrides.json");
}

function load(change = false): OverrideStore {
  const file = overridesFile();
  // The state root can move under tests (AHI_GATEWAY_STATE_DIR): reload when it does.
  if (store && storeFile === file) return store;
  // One that cannot be read is no choice for now; it is asked again, and a change stops at it.
  store = change ? (readState<OverrideStore>(file, isMaps) ?? {}) : (showState<OverrideStore>(file, isMaps) ?? null);
  storeFile = file;
  return store ?? {};
}

function save(): void {
  atomicWriteJson(overridesFile(), store ?? {});
}

/**
 * The thread a turn belongs to, for the per-chat brain: the person when the
 * turn has one (app, Telegram, a call — all one thread), else the raw chat.
 */
export function chatKey(botName: string, userId: string | null | undefined, chatId: number): string {
  return userId ? `${botName}:${userId}` : `${botName}:chat:${chatId}`;
}

export function chatBrain(key: string): Brain | null {
  const e = load()[key];
  return e ? parseBrain(e.value) : null;
}

type ChatBrainListener = (botName: string, userId: string | null) => void;
const listeners: ChatBrainListener[] = [];

/** Told whenever a chat's brain changes (the app's brain chip refreshes on every device). */
export function onChatBrainChange(fn: ChatBrainListener): void {
  listeners.push(fn);
}

/** Set the chat's brain, or clear it (back to the agent default) with null. */
export function setChatBrain(key: string, brain: Brain | null): void {
  const s = (store = load(true));
  if (brain) s[key] = { value: brainValue(brain), at: new Date().toISOString() };
  else delete s[key];
  save();
  const [botName, ...rest] = key.split(":");
  const userId = rest[0] === "chat" ? null : rest.join(":");
  for (const fn of listeners) {
    try {
      fn(botName, userId);
    } catch {}
  }
}

/* ── Resolution ─────────────────────────────────────────────────────── */

export interface ResolvedBrain {
  brain: Brain;
  source: "chat" | "agent" | "none";
}

export function resolveBrain(botName: string, key: string): ResolvedBrain {
  const allowed = runtimesFor(botName);
  const chat = chatBrain(key);
  if (chat && allowed.includes(chat.runtime)) return { brain: chat, source: "chat" };
  const agent = agentBrain(botName);
  if (agent && allowed.includes(agent.runtime)) return { brain: agent, source: "agent" };
  return { brain: { runtime: "claude" }, source: "none" };
}
