/**
 * What the plans have left, from the figures the brains themselves report: Claude says its week with every
 * turn, Codex writes it in its own session log. Gemini is billed by use and publishes no percent, so the app
 * shows its tokens instead. Nothing here is estimated.
 */
import { existsSync, readFileSync, readdirSync, statSync, statfsSync, openSync, readSync, closeSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { codexHome } from "../runtimes/catalog.js";
import { ensureDir, gatewayStateRoot } from "../multi-user-paths.js";
import { StateFile, type Route } from "./kit.js";
import { userCanAccessAgent } from "../users.js";

export interface PlanWindow {
  /** 0–100 */
  percent: number;
  resetsAt: string | null;
  /** When the brain said so. */
  at: string;
}
const file = new StateFile<{ claude?: PlanWindow }>("plan-usage.json", () => ({}));

/** A `rate_limit_event` from a Claude turn. */
export function noteClaudeLimit(event: unknown): void {
  try {
    const info = (event as { rate_limit_info?: { resetsAt?: number; utilization?: number; rateLimitType?: string; unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }> } }).rate_limit_info;
    const week = info?.unifiedWindows?.seven_day ?? (info?.rateLimitType === "seven_day" ? info : undefined);
    if (typeof week?.utilization !== "number") return;
    const percent = Math.round(week.utilization * 100);
    const resetsAt = typeof week.resetsAt === "number" ? new Date(week.resetsAt * 1000).toISOString() : null;
    file.change((s) => void (s.claude = { percent, resetsAt, at: new Date().toISOString() }));
  } catch (err) {
    console.warn(`[usage] Claude plan figure not kept: ${(err as Error).message}`);
  }
}

/** The newest weekly figure in Codex's newest session logs. */
function codexWeek(home = codexHome()): PlanWindow | null {
  const root = join(home, "sessions");
  const newest = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort().reverse() : []);
  const logs: Array<{ f: string; m: number }> = [];
  for (const y of newest(root).slice(0, 2)) for (const m of newest(join(root, y)).slice(0, 2)) for (const d of newest(join(root, y, m)).slice(0, 3)) {
    if (logs.length > 60) break;
    for (const f of readdirSync(join(root, y, m, d))) if (f.endsWith(".jsonl")) logs.push({ f: join(root, y, m, d, f), m: statSync(join(root, y, m, d, f)).mtimeMs });
  }
  for (const { f, m } of logs.sort((a, b) => b.m - a.m).slice(0, 6)) {
    const size = statSync(f).size, n = Math.min(size, 256 * 1024), buf = Buffer.alloc(n), fd = openSync(f, "r");
    try {
      readSync(fd, buf, 0, n, size - n);
    } finally {
      closeSync(fd);
    }
    for (const line of buf.toString("utf8").split("\n").reverse()) {
      if (!line.includes('"rate_limits"')) continue;
      try {
        const r = JSON.parse(line)?.payload?.rate_limits;
        const w = [r?.primary, r?.secondary].filter((x) => typeof x?.used_percent === "number").sort((a, b) => (b.window_minutes ?? 0) - (a.window_minutes ?? 0))[0];
        if (w) return { percent: Math.round(w.used_percent), resetsAt: w.resets_at ? new Date(w.resets_at * 1000).toISOString() : null, at: new Date(m).toISOString() };
      } catch {
        /* a cut first line */
      }
    }
  }
  return null;
}
let codexSeen: { at: number; v: PlanWindow | null } | null = null;

const turnsLog = () => join(gatewayStateRoot(), "app", "turn-times.jsonl");
export function noteTurnTime(t: { userId: string; bot: string; ms: number }): void {
  try {
    ensureDir(dirname(turnsLog()));
    appendFileSync(turnsLog(), `${JSON.stringify({ at: new Date().toISOString(), ...t })}\n`);
  } catch (err) {
    console.warn(`[usage] turn time not kept: ${(err as Error).message}`);
  }
}
const lines = (p: string): Array<Record<string, unknown>> => {
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").flatMap((l) => {
    try {
      return l ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
};

export function usageRoutes(on: Route): void {
  on("get", "/app/server", "admin", () => {
    const d = statfsSync("/");
    return { usedPct: Math.round((1 - d.bavail / d.blocks) * 100) };
  });
  on("get", "/app/usage", "user", ({ c, user }) => {
    const bot = c.req.query("bot") ?? "";
    const since = Date.now() - 7 * 86_400_000;
    const ms = userCanAccessAgent(user, bot) ? lines(turnsLog()).filter((t) => t.userId === user.userId && t.bot === bot && Date.parse(String(t.at)) >= since).reduce((n, t) => n + (Number(t.ms) || 0), 0) : 0;
    if (!user.admin) return { conversationMs: ms, plans: {} };
    if (!codexSeen || Date.now() - codexSeen.at > 60_000) {
      let v: PlanWindow | null = null;
      try {
        v = codexWeek();
      } catch {
        /* no Codex here, or a log it is writing right now */
      }
      codexSeen = { at: Date.now(), v };
    }
    const gemini = lines(join(gatewayStateRoot(), "runtime-usage.jsonl")).filter((u) => u.runtime === "gemini" && Date.parse(String(u.at)) >= since);
    return {
      conversationMs: ms,
      plans: { claude: file.read().claude ?? null, codex: codexSeen.v },
      gemini: { turns: gemini.length, tokens: gemini.reduce((n, u) => n + (Number(u.total_tokens) || (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0)), 0) },
    };
  });
}
