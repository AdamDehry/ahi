/* ============================================================
   runtimes/session-files.ts — where Codex and Gemini keep a session on disk.
   Used to scrub a screen frame out of it after the turn (turn.ts) and to read
   Gemini's per-call token counts while a turn runs (the token ceiling).
   ============================================================ */

import { readdirSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { brainHome } from "../setup/brains.js";
import { codexHome } from "./catalog.js";
import type { OtherRuntimeId } from "./types.js";

/** The session files a runtime wrote for this session id (Codex rollouts, Gemini chats). */
export function runtimeSessionFiles(runtime: OtherRuntimeId, sessionId: string, sinceMs = 0): string[] {
  const out: string[] = [];
  const scan = (root: string, match: (name: string) => boolean, depth: number) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(root, e.name);
      if (e.isDirectory() && depth > 0) scan(p, match, depth - 1);
      else if (e.isFile() && match(e.name)) {
        try {
          if (statSync(p).mtimeMs >= sinceMs) out.push(p);
        } catch {}
      }
    }
  };
  if (runtime === "codex") {
    const root = join(codexHome(), "sessions");
    scan(root, (n) => n.endsWith(`${sessionId}.jsonl`), 3);
  } else {
    // ~/.gemini/tmp/<project>/chats/session-<time>-<first 8 of the id>.jsonl
    const root = join(brainHome("gemini"), ".gemini", "tmp");
    const short = sessionId.slice(0, 8);
    scan(root, (n) => n.startsWith("session-") && (n.includes(sessionId) || n.endsWith(`-${short}.jsonl`) || n.endsWith(`-${short}.json`)), 2);
  }
  return out;
}
