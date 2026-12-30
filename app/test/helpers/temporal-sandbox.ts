/**
 * temporal-sandbox.ts — a throwaway HOME + gateway state for driving the real
 * UserPromptSubmit hook (`src/retrieval-cli.ts`) at a controlled instant.
 *
 * Deliberately imports NOTHING from src/: the success-criteria suite also runs
 * against the pre-change source (the paired "without the change" arm), and a
 * helper that imported a new module would fail that arm for the wrong reason.
 * Every fixture is written as the raw on-disk shape production reads.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

export const GATEWAY_ROOT = resolve(import.meta.dirname, "../..");
const CLI_PATH = resolve(GATEWAY_ROOT, "src/retrieval-cli.ts");
const FAKE_NOW = resolve(GATEWAY_ROOT, "test/helpers/fake-now.mjs");

export interface SandboxUser {
  name: string;
  timezone?: string;
  locationLabel?: string;
  agents?: string[];
  admin?: boolean;
}

export const DEFAULT_USERS: SandboxUser[] = [
  { name: "Omer", timezone: "America/New_York", locationLabel: "Springfield", agents: ["michael", "zali", "avi"], admin: true },
  { name: "Dana", timezone: "America/New_York", locationLabel: "Springfield", agents: ["michael", "miriam"] },
  { name: "Robin", timezone: "America/Los_Angeles", locationLabel: "Los Angeles, CA", agents: ["michael"] },
];

export class Sandbox {
  readonly root: string;
  readonly home: string;
  readonly state: string;
  readonly business: string;
  readonly foreman: string;
  readonly usersFile: string;

  constructor(users: SandboxUser[] = DEFAULT_USERS, opts: { index?: string | null; style?: string | null } = {}) {
    this.root = mkdtempSync(resolve(tmpdir(), "ahi-temporal-"));
    this.home = resolve(this.root, "home");
    this.state = resolve(this.root, "state");
    this.business = resolve(this.root, "business");
    this.foreman = resolve(this.root, "foreman/builds");
    for (const d of [this.home, this.state, this.business, this.foreman]) mkdirSync(d, { recursive: true });
    const michaelDir = resolve(this.home, "ai/agents/memory/michael");
    mkdirSync(michaelDir, { recursive: true });
    const style = opts.style === undefined ? "# Style\nBe brief.\n" : opts.style;
    if (style !== null) writeFileSync(resolve(michaelDir, "STYLE.md"), style);
    const sessions = resolve(this.home, "ai/infra/sessions");
    mkdirSync(sessions, { recursive: true });
    const index = opts.index === undefined ? "[]" : opts.index;
    if (index !== null) writeFileSync(resolve(sessions, "index.json"), index);
    this.usersFile = resolve(this.root, "users.json");
    writeFileSync(
      this.usersFile,
      JSON.stringify(
        users.map((u, i) => ({
          token: `sandbox-token-${u.name.toLowerCase()}-${"0".repeat(16)}`,
          name: u.name,
          telegramChatId: 1000 + i,
          timezone: u.timezone,
          locationLabel: u.locationLabel,
          agents: u.agents ?? ["michael"],
          admin: u.admin ?? false,
        })),
        null,
        2,
      ),
    );
    // The pre-change source has no AHI_USERS_FILE seam; it reads
    // <gateway>/config/users.json. The paired-arm runner copies this file there
    // for the base arm only (never into a real checkout).
  }

  /** Message-store thread, raw on-disk shape (business root / user / sessions / messages / bot / user.json). */
  writeThread(userId: string, bot: string, messages: { direction: "in" | "out"; at: string }[]): void {
    const path = resolve(this.business, userId, "sessions/messages", bot, `${userId}.json`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify(
        messages.map((m, i) => ({
          type: "message",
          bot,
          direction: m.direction,
          contentType: "text",
          text: `[fixture ${i}]`,
          timestamp: m.at,
          chatId: 0,
          userId,
          senderName: userId,
          source: "telegram",
          meta: { messageId: `fixture-${bot}-${userId}-${i}` },
        })),
      ),
    );
  }

  /** Gateway timeline events, raw JSONL shape. */
  writeTimeline(userId: string, events: { type: string; at: string; agent?: string; sessionId?: string; taskId?: string; label?: string }[]): void {
    const dir = resolve(this.state, "temporal");
    mkdirSync(dir, { recursive: true });
    const lines = events.map((e, i) =>
      JSON.stringify({ id: `fixture-${i}-${e.type}`, occurredAtUtc: e.at, userId, agent: e.agent, sessionId: e.sessionId, taskId: e.taskId, type: e.type, source: "gateway", label: e.label }),
    );
    writeFileSync(resolve(dir, `events-${userId}.jsonl`), lines.join("\n") + "\n");
  }

  /** Per-user temporal context record, raw JSON shape. */
  writeContext(userId: string, record: Record<string, unknown>): void {
    const dir = resolve(this.state, "temporal");
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, `context-${userId}.json`), JSON.stringify(record, null, 2));
  }

  /** A Claude transcript whose first record is the session start. */
  writeTranscript(sessionId: string, startedAt: string): string {
    const path = resolve(this.home, ".claude/projects/-sandbox", `${sessionId}.jsonl`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      [
        JSON.stringify({ type: "queue-operation", timestamp: startedAt }),
        JSON.stringify({ type: "user", timestamp: startedAt, message: { role: "user", content: "[fixture]" } }),
      ].join("\n") + "\n",
    );
    return path;
  }

  /** A Foreman build directory (meta.json + events.jsonl with epoch-second ts). */
  writeBuild(id: string, meta: Record<string, unknown>, events: { type: string; at: string }[]): void {
    const dir = resolve(this.foreman, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, "meta.json"), JSON.stringify(meta));
    writeFileSync(
      resolve(dir, "events.jsonl"),
      events.map((e) => JSON.stringify({ ts: Math.floor(Date.parse(e.at) / 1000), type: e.type, detail: "" })).join("\n") + "\n",
    );
  }

  env(extra: Record<string, string | undefined> = {}): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    // Never let a developer's real flags/paths leak into a sandbox run.
    for (const k of Object.keys(env)) if (k.startsWith("AHI_")) delete env[k];
    Object.assign(env, {
      HOME: this.home,
      OPENAI_API_KEY: "",
      AHI_GATEWAY_STATE_DIR: this.state,
      AHI_GATEWAY_BUSINESS_DIR: this.business,
      AHI_USERS_FILE: this.usersFile,
      AHI_FOREMAN_BUILDS_DIR: this.foreman,
      AHI_AGENT: "michael",
      AHI_USER_ID: "omer",
      AHI_TEMPORAL_ENVELOPE: "michael",
      AHI_ETA_CALIBRATION: "on",
    });
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    return env;
  }

  cleanup(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

export interface HookRun {
  status: number | null;
  stderr: string;
  raw: string;
  context: string;
}

/** Run the real hook binary once, as a fresh process (i.e. a fresh "restart"), at `now`. */
export function runHook(
  sb: Sandbox,
  opts: {
    now: string; prompt?: string; stdin?: string; env?: Record<string, string | undefined>; sessionId?: string; transcriptPath?: string;
    /** "context" (default): the per-turn part, as the gateway registers it. "both": the single output with the style card leading. */
    part?: "context" | "both";
  },
): HookRun {
  const input =
    opts.stdin ??
    JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      session_id: opts.sessionId ?? "11111111-2222-3333-4444-555555555555",
      transcript_path: opts.transcriptPath,
      prompt: opts.prompt ?? "status check",
    });
  // `--part context` is what the gateway registers since the hook was split in two
  // (hook-budget.ts), and the per-turn context is what these suites assert on. Source
  // from before the split ignores the argument, so the paired "without the change"
  // arm still runs.
  const part = opts.part === "both" ? [] : ["--part", "context"];
  const res = spawnSync(process.execPath, ["--import", "tsx", "--import", FAKE_NOW, CLI_PATH, ...part], {
    cwd: GATEWAY_ROOT,
    input,
    env: sb.env({ AHI_FAKE_NOW: opts.now, ...(opts.env ?? {}) }),
    encoding: "utf-8",
    timeout: 60_000,
  });
  const raw = res.stdout ?? "";
  let context = "";
  if (raw.trim()) {
    const parsed = JSON.parse(raw) as { hookSpecificOutput?: { additionalContext?: string } };
    context = parsed.hookSpecificOutput?.additionalContext ?? "";
  }
  return { status: res.status, stderr: res.stderr ?? "", raw, context };
}

/** Run a gateway TS entry point (e.g. src/temporal-cli.ts) in the sandbox. */
export function runTs(sb: Sandbox, file: string, args: string[], env: Record<string, string | undefined> = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", resolve(GATEWAY_ROOT, file), ...args], {
    cwd: GATEWAY_ROOT,
    env: sb.env(env),
    encoding: "utf-8",
    timeout: 60_000,
  });
}
