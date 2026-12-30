/* ============================================================
   runtimes/turn.ts — one gateway turn on Codex or Gemini, carrying what a
   Claude turn carries:

   - SAME INJECTED CONTEXT. A Claude turn gets its retrieval, Michael's style
     card, the time block and the thread tail from the UserPromptSubmit hook
     in its settings. That hook is run here, with the same stdin
     and env, and what it adds leads the prompt.
   - SAME SYSTEM PROMPT. The soul/foundation/hints the Claude path assembles:
     Codex takes it as developer instructions, Gemini as the first message's
     preamble — both only when the session starts (both CLIs keep it in the
     session; a resumed Codex session ignores new developer instructions). Per-turn notes (a call's voice rules) ride every prompt.
   - SCREEN FRAMES. Both CLIs read images from files, so each frame is
     written to a private (0700/0600) folder on tmpfs when there is one,
     deleted when the turn ends, and scrubbed from the CLI's own session file
     afterwards — the Claude path's privacy rule (voice/screen-frame.ts),
     with a file that lives for the turn instead of none.
   ============================================================ */

import type { RawStep } from "../app-next/steps.js";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GatewayStreamEvent } from "../claude-invoke.js";
import { atomicWriteFile } from "../multi-user-paths.js";
import { SCRUBBED_FRAME_TEXT, screenFrameNote, type ScreenFrame } from "../voice/screen-frame.js";
import { ADAPTERS, type ToolMode } from "./adapters.js";
import { runtimeSessionFiles } from "./session-files.js";
import { runCliTurn, type CliTurnOutcome } from "./cli-turn.js";
import type { OtherRuntimeId } from "./types.js";

/* ── The memory hook, run for a non-Claude turn ─────────── */

/** The one hook every Claude turn has here (claude-settings.ts), started the same way: this server's Node, no shell. */
const MEMORY_HOOK = resolve(import.meta.dirname, "../../hooks/ahi-retrieval.mjs");
const HOOK_TIMEOUT_MS = 10_000;

/** What one hook adds: its hookSpecificOutput.additionalContext, or plain stdout (Claude Code's two forms). */
export function hookContext(stdout: string): string {
  const t = stdout.trim();
  if (!t) return "";
  try {
    const j = JSON.parse(t) as { hookSpecificOutput?: { additionalContext?: unknown } };
    const c = j?.hookSpecificOutput?.additionalContext;
    return typeof c === "string" ? c : "";
  } catch {
    return t;
  }
}

/** What the memory hook adds to this turn. A hook that errors or times out adds nothing and never blocks the turn. */
export function runPromptHooks(prompt: string, sessionId: string | null, env: Record<string, string>, deadlineAt = Infinity, hook = MEMORY_HOOK): Promise<string> {
  const stdin = JSON.stringify({ session_id: sessionId ?? "", hook_event_name: "UserPromptSubmit", prompt, cwd: process.cwd(), permission_mode: "default" });
  return new Promise((done) => {
    const t0 = Date.now();
    const child = execFile(
      process.execPath,
      [hook],
      // Its own timeout, never past the turn's ceiling (it started before the hook).
      { env: { ...process.env, ...env }, timeout: Math.max(1, Math.min(HOOK_TIMEOUT_MS, deadlineAt - Date.now())), maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        const marker = String(stderr ?? "").match(/\[ahi-retrieval\][^\n]*/g)?.pop();
        if (err) console.warn(`[runtime-hook] hook failed after ${Date.now() - t0}ms (${err.message.split("\n")[0].slice(0, 120)})`);
        else if (marker) console.log(`[runtime-hook] ${marker} (${Date.now() - t0}ms)`);
        done(err ? "" : hookContext(String(stdout ?? "")));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin);
  });
}

/* ── Screen frames ─────────────────────────────────────────────────── */

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Write the frames to a private folder (tmpfs when the box has one). Returns paths and a cleanup. */
export function writeFrames(frames: Array<{ frame: ScreenFrame; nonce: string }>): { paths: string[]; cleanup: () => void } {
  if (!frames.length) return { paths: [], cleanup: () => {} };
  const base = existsSync("/dev/shm") ? "/dev/shm" : tmpdir();
  const dir = mkdtempSync(join(base, "ahi-frames-"));
  chmodSync(dir, 0o700);
  const paths = frames.map(({ frame, nonce }) => {
    const p = join(dir, `${nonce}.${EXT[frame.mime] ?? "jpg"}`);
    writeFileSync(p, frame.data, { mode: 0o600 });
    return p;
  });
  return { paths, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Replace image payloads on the lines that carry one of our nonces. Returns the count. */
export function scrubImagesInFile(file: string, nonces: string[], fromByte = 0): number {
  let raw: Buffer;
  try {
    raw = readFileSync(file);
  } catch {
    return 0;
  }
  // `fromByte` is a file size (bytes), so split the bytes, not the decoded text: earlier
  // non-ASCII text would otherwise shift a string index past this turn's lines.
  const head = raw.subarray(0, fromByte);
  const tail = raw.subarray(fromByte).toString("utf8");
  if (!nonces.some((n) => tail.includes(n))) return 0;
  let removed = 0;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (v.startsWith("data:image/")) {
        removed++;
        return SCRUBBED_FRAME_TEXT;
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const inline = o.inlineData as { mimeType?: string } | undefined;
      if (inline && String(inline.mimeType ?? "").startsWith("image/")) {
        removed++;
        return { text: SCRUBBED_FRAME_TEXT };
      }
      if (o.type === "input_image" || (o.type === "image" && (o.source || o.image_url || o.data))) {
        removed++;
        return { type: o.type === "input_image" ? "input_text" : "text", text: SCRUBBED_FRAME_TEXT };
      }
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(o)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  const lines = tail.split("\n").map((line) => {
    if (!line || !nonces.some((n) => line.includes(n))) return line;
    try {
      return JSON.stringify(walk(JSON.parse(line)));
    } catch {
      return line;
    }
  });
  if (!removed) return 0;
  atomicWriteFile(file, Buffer.concat([head, Buffer.from(lines.join("\n"), "utf8")]), 0o600);
  return removed;
}

/* ── The turn ──────────────────────────────────────────────────────── */

export interface RuntimeTurnArgs {
  runtime: OtherRuntimeId;
  model?: string;
  botName: string;
  streamId: string;
  message: string;
  /** Soul + foundation + the stable hints (what Claude gets as --system-prompt, less the per-turn notes). */
  systemPrompt: string;
  /** Per-turn notes (a call's voice rules, a surface hint): every prompt. */
  turnNotes: string[];
  resumeId: string | null;
  toolMode: ToolMode;
  addDirs: string[];
  ephemeral: boolean;
  frames: Array<{ frame: ScreenFrame; nonce: string }>;
  callerName: string;
  turnEnv: Record<string, string>;
  emit: (e: GatewayStreamEvent) => void;
  onStep?: (step: RawStep) => void;
  abortSignal?: AbortSignal;
  ceilingSec: number;
  /** Tokens this turn may spend (API-billed runtimes only). Absent = uncapped. */
  tokenCeiling?: number;
  effort?: string;
  speed?: "standard" | "fast";
  /** The check in front of every tool (hooked.ts). */
  hook?: string;
}

/** The prompt text: system preamble (Gemini, fresh session) · hook context · per-turn notes · frames · the message. */
export function composePrompt(a: {
  systemInPrompt: string | null;
  context: string;
  turnNotes: string[];
  frameNotes: string[];
  imageRefs: string[];
  message: string;
}): string {
  const parts: string[] = [];
  if (a.systemInPrompt) parts.push(`<system_instructions>\n${a.systemInPrompt}\n</system_instructions>`);
  if (a.context) parts.push(`<context>\n${a.context}\n</context>`);
  if (a.turnNotes.length) parts.push(`<turn_notes>\n${a.turnNotes.join("\n\n")}\n</turn_notes>`);
  for (let i = 0; i < a.frameNotes.length; i++) parts.push(a.imageRefs[i] ? `${a.imageRefs[i]}\n${a.frameNotes[i]}` : a.frameNotes[i]);
  parts.push(a.message);
  return parts.join("\n\n");
}

export async function runRuntimeTurn(a: RuntimeTurnArgs): Promise<CliTurnOutcome> {
  const adapter = ADAPTERS[a.runtime];
  const fresh = !a.resumeId;
  // The ceiling starts now, so slow prompt hooks count against it.
  const deadlineAt = Date.now() + a.ceilingSec * 1000;
  const context = await runPromptHooks(a.message, a.resumeId, a.turnEnv, deadlineAt);
  const files = writeFrames(a.frames);
  const nonces = a.frames.map((f) => f.nonce);
  const turnStart = Date.now();
  // A resumed Codex rollout already holds earlier turns: scrub only what this turn appends.
  const offsets = new Map<string, number>();
  if (nonces.length && a.resumeId) {
    for (const f of runtimeSessionFiles(a.runtime, a.resumeId)) {
      try {
        offsets.set(f, statSync(f).size);
      } catch {}
    }
  }
  try {
    const frameNotes = a.frames.map(({ frame, nonce }) =>
      frame.label ? `[${frame.label} (image ${nonce})]` : screenFrameNote(frame, nonce, Date.now(), a.callerName),
    );
    const prompt = composePrompt({
      systemInPrompt: adapter.promptCarriesSystem && fresh ? a.systemPrompt : null,
      context,
      turnNotes: a.turnNotes,
      frameNotes,
      imageRefs: adapter.promptCarriesSystem ? files.paths.map((p) => `@${p}`) : [],
      message: a.message,
    });
    const out = await runCliTurn({
      adapter,
      turn: {
        model: a.model,
        systemPrompt: !adapter.promptCarriesSystem && fresh ? a.systemPrompt : null,
        prompt,
        resumeId: a.resumeId,
        toolMode: a.toolMode,
        // Gemini reads its @image paths through its workspace; the frame folder is added for the turn.
        addDirs: adapter.promptCarriesSystem && files.paths.length ? [...a.addDirs, join(files.paths[0], "..")] : a.addDirs,
        images: adapter.promptCarriesSystem ? [] : files.paths,
        ephemeral: a.ephemeral,
        effort: a.effort,
        speed: a.speed,
        ...(a.hook ? { hook: { command: a.hook } } : {}),
      },
      streamId: a.streamId,
      botName: a.botName,
      emit: a.emit,
      onStep: a.onStep,
      abortSignal: a.abortSignal,
      ceilingSec: a.ceilingSec,
      deadlineAt,
      tokenCeiling: a.tokenCeiling,
      turnEnv: a.turnEnv,
    });
    if (nonces.length) {
      // The CLI may still be writing its session file after its terminal event: scrub once it has exited.
      // `exited` is bounded by the harness (SIGTERM, then SIGKILL), so this cannot hang the turn.
      await out.exited;
      let images = 0;
      const seen = new Set<string>();
      for (const id of new Set([out.sessionId, a.resumeId].filter((x): x is string => !!x))) {
        for (const f of runtimeSessionFiles(a.runtime, id, offsets.size ? 0 : turnStart - 1_000)) {
          if (seen.has(f)) continue;
          seen.add(f);
          try {
            images += scrubImagesInFile(f, nonces, offsets.get(f) ?? 0);
          } catch (err) {
            console.error(`[voice-screen] ${a.runtime} scrub failed: ${(err as Error).message}`);
          }
        }
      }
      console.log(`[voice-screen] ${a.runtime}: scrubbed ${images} image(s) for ${nonces.length} frame(s) from ${seen.size} session file(s)`);
    }
    return out;
  } finally {
    files.cleanup();
  }
}
