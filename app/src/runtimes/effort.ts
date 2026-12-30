/**
 * How hard a model thinks and how fast it answers: what each model takes, what a pick runs at, and what runs when
 * nothing is picked. The levels come from the provider (catalog.ts). The default is what the program itself says it
 * would run at here, because which setting wins changes from model to model.
 */
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { claudeCommand, resolveClaudeBin, whichOnPath } from "../claude-bin.js";
import { CLAUDE_EFFORT_LEVELS, normalizeEffort } from "../claude-effort.js";
import { gatewayStateRoot } from "../multi-user-paths.js";
import { smallModelEnv } from "../small-model.js";
import { claudeConfigDir, modelLabel, modelsFor, type ModelOption } from "./catalog.js";
import { codexSetting, program, tryHook } from "./hooked.js";
import type { Brain } from "./types.js";

export type Speed = "standard" | "fast";
export const EFFORT_NAMES: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };

/** `claudeModel`: the agent's own, for a Claude brain that names none. */
const modelOf = (b: Brain, claudeModel?: string): string => (b.runtime === "claude" ? (b.model ?? claudeModel ?? "").replace(/\[1m\]$/, "") : (b.model ?? ""));
const entry = (b: Brain, claudeModel?: string): ModelOption | undefined => {
  const id = modelOf(b, claudeModel), value = b.runtime === "claude" ? id : `${b.runtime}:${id}`;
  return modelsFor(b.runtime).find((m) => m.value === value);
};

/** Every Gemini model there is takes this one (each was asked), so it goes also where Google has not answered yet. */
const GEMINI_ALL = "low";
/** Known to refuse it: said so, or no longer answering at all. */
const refusesLow = (m: ModelOption | undefined): boolean => !!m?.gone || !!m?.refused?.includes(GEMINI_ALL);
/** A level goes to Gemini in a home that signs in with the key. */
const geminiTakes = (): boolean => !!process.env.GEMINI_API_KEY;

/** The levels this model takes, lowest first; none = it has no such setting, or its provider has not said yet. */
export function levelsFor(b: Brain, claudeModel?: string): string[] {
  if (b.runtime === "gemini" && !geminiTakes()) return [];
  if (b.runtime === "gemini" && b.model === "auto") {
    // Whichever model it picks: only what every one of them is known to take.
    const all = modelsFor("gemini").filter((m) => m.value !== "gemini:auto" && !m.gone).map((m) => (refusesLow(m) || m.efforts?.includes(GEMINI_ALL) ? (m.efforts ?? []) : [GEMINI_ALL, ...(m.efforts ?? [])]));
    return (all[0] ?? [GEMINI_ALL]).filter((l) => all.every((e) => e.includes(l)));
  }
  return entry(b, claudeModel)?.efforts ?? [];
}

/** The picked level, or the nearest one below it (Claude Code's own rule), or the lowest there is, but never up to one of the owner's: a gap in what is known must not cost more. */
const nearest = (levels: string[], pick: string): string | undefined => {
  const rank = (l: string) => (CLAUDE_EFFORT_LEVELS as readonly string[]).indexOf(l);
  return levels.filter((l) => rank(l) <= rank(pick)).pop() ?? levels.slice(0, 1).find((l) => !OWNERS_LEVELS.includes(l));
};

/** What a pick runs at on this brain; undefined = nothing is sent and the model decides. */
export function effortFor(b: Brain, pick: string | null | undefined, claudeModel?: string): string | undefined {
  const want = normalizeEffort(pick);
  if (!want) return undefined;
  if (b.runtime !== "gemini" && !entry(b, claudeModel)) return want;
  // Google refuses the whole turn for a level a model lacks, so only what it said yes to is sent.
  if (b.runtime === "gemini" && want === GEMINI_ALL && b.model !== "auto" && geminiTakes() && !refusesLow(entry(b))) return want;
  return nearest(levelsFor(b, claudeModel), want);
}

/** One line when a pick does not hold on this brain; empty when it does. */
export function effortNote(b: Brain, pick: string | null | undefined, claudeModel?: string): string {
  const want = normalizeEffort(pick), runs = effortFor(b, pick, claudeModel);
  if (!want || runs === want) return "";
  const name = modelLabel(b.runtime, modelOf(b, claudeModel)) || "This model", picked = EFFORT_NAMES[want];
  if (runs) return `You picked ${picked}. ${name} does not have it, so it runs at ${EFFORT_NAMES[runs]}.`;
  return levelsFor(b, claudeModel).length ? `${name} does not offer ${picked} here, so it decides by itself how hard to think.` : `${name} has no effort setting here, so your ${picked} does not apply to it.`;
}

/** What the provider's faster lane does and costs, in his words; null = none that his plan covers. (Claude's is billed beside the plan.) */
export const fastFor = (b: Brain, claudeModel?: string): string | null => entry(b, claudeModel)?.fast ?? null;
/** The lane a turn runs in. A model known to have no faster one is told so, picked or not, or Codex takes the server's own setting; about one not in the list nothing is claimed. */
export const speedFor = (b: Brain, pick: Speed | undefined, claudeModel?: string): Speed | undefined => {
  const m = entry(b, claudeModel);
  return !m || m.fast ? pick : pick || b.runtime === "codex" ? "standard" : undefined;
};

/** What only the owner may pick, because it spends his plan: these levels, and the faster lane. */
export const OWNERS_LEVELS: readonly string[] = ["xhigh", "max"];
/** The same turn for anybody else: High at most, and never the faster lane, also where that is the server's own setting. */
export const forOthers = <T extends { effort?: string; speed?: Speed }>(o: T): T => ({ ...o, ...(OWNERS_LEVELS.includes(normalizeEffort(o.effort) ?? "") ? { effort: "high" } : {}), speed: "standard" });

/** The speed a Codex turn has when nothing is picked. */
export const ownSpeed = (): Speed => (/^(priority|fast)$/.test(codexSetting("service_tier") ?? "") ? "fast" : "standard");

/* ── What runs when nothing is picked ── */

const known = new Map<string, { stamp: string; level: string | null; at: number }>(), asking = new Set<string>(), RETRY_MS = 5 * 60_000;
let told: () => void = () => {};
/** Told when a default became known or changed. */
export const onEffortKnown = (fn: () => void): void => void (told = fn);

/** The last answer now; asked again behind the scenes when `stamp` changed, or when there was no answer. */
function ask(key: string, stamp: string, how: () => Promise<string | null>): string | null {
  const k = known.get(key), level = k?.level ?? null;
  if (!asking.has(key) && (k?.stamp !== stamp || (level === null && Date.now() - k.at > RETRY_MS))) {
    asking.add(key);
    void how()
      .catch(() => null)
      .then((now) => {
        asking.delete(key);
        known.set(key, { stamp, level: now, at: Date.now() });
        if (now !== level) told();
      });
  }
  return level;
}

const changedAt = (file: string | null): number => {
  try {
    return statSync(file ?? "").mtimeMs;
  } catch {
    return 0;
  }
};
/** Claude Code answers this one itself: no model is called and nothing is spent. */
const askClaude = (model: string): Promise<string | null> =>
  new Promise((done) => {
    const args = ["-p", "/effort status", "--model", model, "--settings", '{"disableAllHooks":true}', "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--max-budget-usd", "0.01", "--output-format", "json"];
    const claude = claudeCommand();
    const child = execFile(claude.command, [...claude.prefix, ...args], { timeout: 60_000, windowsHide: true, env: smallModelEnv() }, (_err, out) => {
      try {
        const said = String(JSON.parse(out).result);
        done(normalizeEffort((/currently (\w+)/.exec(said) ?? /effort level: (\w+)/i.exec(said))?.[1]));
      } catch {
        done(null);
      }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end();
  });
/** The program adds a level of its own for some models; for the rest Google's published table says what the model does. */
async function askGemini(model: string, runs: string | undefined): Promise<string | null> {
  const { level } = await tryHook("gemini", { allow: true, root: join(gatewayStateRoot(), "app", "hook-try"), model });
  if (level) return normalizeEffort(level);
  const page = await fetch("https://ai.google.dev/gemini-api/docs/thinking.md.txt", { signal: AbortSignal.timeout(10_000) });
  const row = page.ok ? (await page.text()).split("\n").find((l) => l.startsWith(`| ${runs ?? model} |`)) : undefined;
  return normalizeEffort(/\| On \((\w+)\)/.exec(row ?? "")?.[1]);
}

/** The level this brain runs at when nothing is picked; null while it is being asked, or when it cannot be known. */
export function ownLevel(b: Brain, claudeModel?: string): string | null {
  const levels = levelsFor(b, claudeModel), model = modelOf(b, claudeModel);
  if (!levels.length) return null;
  let level: string | null;
  if (b.runtime === "claude") {
    const files = [whichOnPath(resolveClaudeBin()), join(claudeConfigDir(), "settings.json"), ...["settings.json", "settings.local.json"].map((f) => join(process.cwd(), ".claude", f))];
    level = ask(`claude:${model}`, files.map(changedAt).join(), () => askClaude(model));
  } else if (b.runtime === "codex") level = normalizeEffort(codexSetting("model_reasoning_effort") ?? entry(b)?.own);
  else {
    const runs = entry(b)?.runs;
    level = ask(`gemini:${model}`, `${program("gemini")} ${runs}`, () => askGemini(model, runs));
  }
  return level && (nearest(levels, level) ?? null);
}
