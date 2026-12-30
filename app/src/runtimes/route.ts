/* ============================================================
   runtimes/route.ts — decide which brain answers this turn, and handle a
   spoken/typed switch ("use Codex now") before any model is spawned.

   Every turn on every surface passes through invokeAgent, so routing here
   covers the app, Telegram, calls, the phone leg and a turn resumed after a
   restart (the choice is on disk, so a resumed turn lands on the same brain).

   Stays on Claude, whatever was picked (said in the chat once, never silent):
   - a contained turn (--restricted is a Claude Code rail);
   - a turn that widens Claude's tools (the studio worker's Higgsfield MCP);
   - a turn carrying a surface's tool rails (the phone leg's denied commands),
     which no other CLI here can enforce per tool.
   ============================================================ */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { RUNS, brainProgram, installBrains } from "../setup/brains.js";
import { codexHome, defaultModelFor, modelLabel, modelsFor } from "./catalog.js";
import { chatKey, resolveBrain, runtimesFor, setChatBrain, type ResolvedBrain } from "./prefs.js";
import { effortNote } from "./effort.js";
import { matchModelHint, messageWithoutSwitch, parseSwitchCommand } from "./switch.js";
import { RUNTIME_SHORT, type Brain, type RuntimeId } from "./types.js";

/** Can this runtime start a turn here right now? (program and sign-in; no model call) */
export function runtimeReady(runtime: RuntimeId): { ok: boolean; why?: string } {
  if (runtime === "claude") return { ok: true };
  if (!RUNS.has(runtime)) return { ok: false, why: "isn't in this version yet" };
  if (!brainProgram(runtime)) return { ok: false, why: "isn't installed here" };
  // A turn that was refused is believed over a sign-in file that is still there.
  const looked = installBrains().list().find((b) => b.id === runtime);
  if (looked?.state === "attention" && looked.why === "signed-out") return { ok: false, why: "isn't signed in" };
  // Its own program says it is signed in, as the menus show it: the sign-in need not be a file (Codex can keep it in the system's keychain).
  if (looked?.state === "ready") return { ok: true };
  const signedIn = runtime === "codex" ? existsSync(join(codexHome(), "auth.json")) : !!process.env.GEMINI_API_KEY;
  return signedIn ? { ok: true } : { ok: false, why: runtime === "codex" ? "isn't signed in" : "needs its own key" };
}

/** "Codex · GPT-6.3-Astra" / "Claude · Opus 5.5" (the Claude model is the caller's when none is chosen). */
export function brainLabel(b: Brain, claudeModel?: string): string {
  const model = b.runtime === "claude" ? b.model ?? claudeModel : b.model ?? defaultModelFor(b.runtime);
  const label = model ? modelLabel(b.runtime, model) : undefined;
  return label ? `${RUNTIME_SHORT[b.runtime]} · ${label}` : RUNTIME_SHORT[b.runtime];
}

/** A non-Claude brain with its model filled in (the runtime's default when none was named). */
export function withModel(b: Brain): Brain {
  return b.runtime === "claude" || b.model ? b : { ...b, model: defaultModelFor(b.runtime) };
}

export interface RouteInput {
  botName: string;
  chatId: number;
  message: string;
  principal: string | null;
  /** May this person switch the brain? (admins only — a switch can bill an API key) */
  canSwitch: boolean;
  /** The Claude model the caller would use. */
  claudeModel?: string;
  /** Turn carries Claude-only rails (contained, widened tools, or surface tool denials). */
  claudeOnlyReason?: string | null;
  /** The effort he picked for this chat: a switch says when the new brain does not have it. */
  effort?: string;
}

export interface TurnRoute extends ResolvedBrain {
  key: string;
  message: string;
  /** A pure switch: this is the whole reply, nothing is spawned. */
  reply?: string;
  /** Leads the reply (a switch that came with a request). */
  notice?: string;
  /** Picked a non-Claude brain, but this turn must stay on Claude (and why). */
  heldOnClaude?: string;
}

/** The line a switch leaves in the chat (typed, spoken or from the brain chip). `label` is the brain now in use. */
export function switchConfirmation(label: string, runtime: RuntimeId | null, hintMissed?: string, note = ""): string {
  const also = note && ` ${note}`;
  if (runtime === null) return `Back to my default brain: ${label}.${also}`;
  const missed = hintMissed ? ` I couldn't find a model called “${hintMissed}”, so I picked the default.` : "";
  const back = runtime === "claude" ? "" : " Say “use Claude” to switch back.";
  return `Switched — I'm thinking on ${label} in this chat now.${missed}${also}${back}`;
}

export function routeTurn(input: RouteInput): TurnRoute {
  const key = chatKey(input.botName, input.principal, input.chatId);
  const cmd = input.canSwitch ? parseSwitchCommand(input.message) : null;
  let notice: string | undefined;
  let message = input.message;

  if (cmd) {
    const allowed = runtimesFor(input.botName);
    if (cmd.runtime && !allowed.includes(cmd.runtime)) {
      const name = input.botName.charAt(0).toUpperCase() + input.botName.slice(1);
      const reply = `${name} only thinks on Claude.`;
      return { ...resolveBrain(input.botName, key), key, message, reply };
    }
    const ready = cmd.runtime ? runtimeReady(cmd.runtime) : { ok: true };
    if (!ready.ok) {
      const stay = resolveBrain(input.botName, key);
      const reply = `${RUNTIME_SHORT[cmd.runtime!]} ${ready.why}, so I'm staying on ${brainLabel(stay.brain, input.claudeModel)}.`;
      return cmd.rest ? { ...stay, key, message: messageWithoutSwitch(input.message, cmd.rest), notice: reply } : { ...stay, key, message, reply };
    }
    let target: Brain | null = null;
    let missed: string | undefined;
    if (cmd.runtime) {
      const hit = matchModelHint(cmd.modelHint, modelsFor(cmd.runtime));
      if (cmd.modelHint && !hit) missed = cmd.modelHint;
      const model = hit ? (cmd.runtime === "claude" ? hit.value : hit.value.slice(cmd.runtime.length + 1)) : undefined;
      target = withModel({ runtime: cmd.runtime, ...(model ? { model } : {}) });
    }
    setChatBrain(key, target);
    console.log(`[runtimes] chat ${key} brain → ${target ? `${target.runtime}:${target.model ?? "default"}` : "agent default"}`);
    const now = target ?? resolveBrain(input.botName, key).brain;
    const text = switchConfirmation(brainLabel(now, input.claudeModel), target?.runtime ?? null, missed, effortNote(withModel(now), input.effort, input.claudeModel));
    if (!cmd.rest) return { ...resolveBrain(input.botName, key), key, message, reply: text };
    notice = text;
    message = messageWithoutSwitch(input.message, cmd.rest);
  }

  const resolved = resolveBrain(input.botName, key);
  if (resolved.brain.runtime !== "claude" && input.claudeOnlyReason) {
    const heldOnClaude = `${RUNTIME_SHORT[resolved.brain.runtime]} can't keep ${input.claudeOnlyReason}, so Claude is answering here.`;
    return { ...resolved, brain: { runtime: "claude" }, key, message, notice, heldOnClaude };
  }
  return { ...resolved, brain: withModel(resolved.brain), key, message, notice };
}
