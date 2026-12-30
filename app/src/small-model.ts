/**
 * small-model.ts: one short answer from Claude with nothing attached.
 *
 * No tools, no MCP, no settings, hooks or project files, nothing kept on disk,
 * and none of the server's other keys, because the text it reads can come from
 * outside (mail, a call). Used where the app needs a line of words, not an agent:
 * a call "in short", an inbox line, what a routine's sentence means.
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCommand } from "./claude-bin.js";
import { unshieldChild } from "./lifecycle.js";
import { claudeLinked, type Brains } from "./setup/brains.js";

export const SMALL_MODEL = "claude-haiku-5-5";

export type AskModel = (system: string, prompt: string, signal: AbortSignal) => Promise<string>;

/** What the program needs to start and to be signed in, and nothing else of the server's. */
const PASSED = [
  "PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "TMPDIR",
  "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS",
];

export function smallModelEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    LANG: "C.UTF-8",
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
  };
  for (const key of PASSED) if (base[key]) env[key] = base[key];
  return env;
}

export const askClaude =
  (model: string): AskModel =>
  (system, prompt, signal) =>
    new Promise((resolve, reject) => {
      const cwd = join(tmpdir(), "ahi-small-model");
      mkdirSync(cwd, { recursive: true });
      const args = ["-p", "--model", model, "--effort", "low", "--restricted", "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--output-format", "json", "--system-prompt", system];
      const claude = claudeCommand();
      const proc = spawn(claude.command, [...claude.prefix, ...args], { cwd, stdio: ["pipe", "pipe", "ignore"], env: smallModelEnv(), signal, killSignal: "SIGKILL", windowsHide: true });
      unshieldChild(proc.pid);
      let out = "";
      proc.stdout.on("data", (d: Buffer) => (out += d.toString()));
      proc.on("error", reject);
      proc.on("close", () => {
        try {
          const r = JSON.parse(out) as { is_error?: boolean; result?: unknown };
          if (r.is_error || typeof r.result !== "string") throw new Error();
          resolve(r.result);
        } catch {
          reject(new Error("the writer gave no answer"));
        }
      });
      proc.stdin.on("error", () => {});
      proc.stdin.end(prompt);
    });

/**
 * One of the app's small jobs, asked for each time it is wanted. Null while it is switched off, and while Claude is not
 * linked here: only Claude does these, so on a home that runs on another AI nothing waits for an answer that cannot come.
 */
export function smallJob(set: string | undefined, model: string | undefined, brains?: () => Pick<Brains, "known" | "list">): () => AskModel | null {
  const ask = set === "off" ? null : askClaude(model || SMALL_MODEL);
  return () => (claudeLinked(brains?.()) ? ask : null);
}
