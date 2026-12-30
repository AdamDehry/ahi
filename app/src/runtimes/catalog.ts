/* ============================================================
   runtimes/catalog.ts — the model lists the pickers show, refreshed from
   each runtime itself (no stale hard-coded defaults).

   - Claude: Claude Code's own model catalog cache (~/.claude/cache/
     model-catalog/*-cc.json), which the CLI refreshes on its own runs.
     The curated CLAUDE_MODEL_OPTIONS stay selectable as legacy entries
     (older models stay on purpose) and are the floor when no cache
     exists (a fresh box, the test sandbox).
   - Codex: ~/.codex/models_cache.json, refreshed by the Codex CLI. Only
     models it marks `visibility: "list"`, in its priority order.
   - Gemini: the Gemini API's models list (GEMINI_API_KEY, sent as a header,
     never in a URL), text models only, newest first; cached in memory and
     on disk under the gateway state root, refreshed in the background every
     few hours. "auto" (the Gemini CLI picks) is always first.

   Every reader is cheap and fail-open: a missing or unreadable source gives
   a shorter list, never an error and never a turn that cannot start.
   ============================================================ */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { RUNS, brainHome } from "../setup/brains.js";
import { CLAUDE_EFFORT_LEVELS } from "../claude-effort.js";
import { CLAUDE_MODEL_OPTIONS } from "../claude-models.js";
import { atomicWriteJson, gatewayStateRoot } from "../multi-user-paths.js";
import { RUNTIME_LABELS, type RuntimeId } from "./types.js";

export interface ModelOption {
  /** The brain string (runtimes/types.ts): bare id for Claude, "codex:…", "gemini:…". */
  value: string;
  label: string;
  /** In the chat's quick brain switch (markQuick); every model stays in Settings. */
  quick?: true;
  /** The thinking levels it takes, lowest first. Absent = none, or its provider has not said. */
  efforts?: string[];
  /** The levels its provider said no to, where each was asked. In neither list = not known. */
  refused?: string[];
  /** The level it runs at when no setting says otherwise, where its list says so. */
  own?: string;
  /** Its faster lane on the person's own plan, in plain words. */
  fast?: string;
  /** The model a moving name stands for right now. */
  runs?: string;
  /** Still listed, but its provider no longer answers for it. */
  gone?: true;
}

/** Only the levels that are how hard it thinks. Codex also lists ways of working ("ultra", "persistent") that it sends as another level, or as off. */
const efforts = (list: Array<string | undefined> | undefined): { efforts?: string[] } => {
  const l = CLAUDE_EFFORT_LEVELS.filter((x) => list?.includes(x));
  return l.length ? { efforts: l } : {};
};

export interface ModelGroup {
  runtime: RuntimeId;
  label: string;
  models: ModelOption[];
  /** Where the list came from and when ("claude-code catalog 2026-01-05T22:05Z"). */
  source: string;
}

/* ── Claude ─────────────────────────────────────────────────────────── */

/** Claude Code's config root (CLAUDE_CONFIG_DIR, else .claude where it was signed in). */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(brainHome("claude"), ".claude");
}

function claudeCatalogDir(): string {
  return join(claudeConfigDir(), "cache", "model-catalog");
}

interface ClaudeCatalogModel {
  id?: string;
  name?: string;
  section?: string;
  runtime?: { effort_levels?: string[] };
}

let claudeCache: { file: string; mtimeMs: number; models: ModelOption[]; fetchedAt: string | null } | null = null;

/** Newest Claude Code catalog (`*-cc.json`), or null. */
function newestClaudeCatalog(): { file: string; mtimeMs: number } | null {
  const dir = claudeCatalogDir();
  let best: { file: string; mtimeMs: number } | null = null;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith("-cc.json")) continue;
      const file = join(dir, name);
      const mtimeMs = statSync(file).mtimeMs;
      if (!best || mtimeMs > best.mtimeMs) best = { file, mtimeMs };
    }
  } catch {
    return null;
  }
  return best;
}

export function claudeModels(): { models: ModelOption[]; source: string } {
  const newest = newestClaudeCatalog();
  if (newest && !(claudeCache && claudeCache.file === newest.file && claudeCache.mtimeMs === newest.mtimeMs)) {
    try {
      const raw = JSON.parse(readFileSync(newest.file, "utf-8"));
      const list: ClaudeCatalogModel[] = raw?.catalog?.config?.models ?? [];
      const models: ModelOption[] = [];
      for (const m of list) {
        if (typeof m.id !== "string" || !/^claude-[a-z0-9-]+$/.test(m.id)) continue;
        const name = typeof m.name === "string" && m.name ? m.name : m.id;
        models.push({ value: m.id, label: m.section === "deprecated" ? `${name} (legacy)` : name, ...efforts(m.runtime?.effort_levels) });
      }
      const fetchedAt = typeof raw?.fetchedAt === "number" ? new Date(raw.fetchedAt).toISOString() : null;
      claudeCache = { ...newest, models, fetchedAt };
    } catch {
      claudeCache = null;
    }
  }
  const live = newest && claudeCache ? claudeCache.models : [];
  const seen = new Set(live.map((m) => m.value));
  const labels = new Set(live.map((m) => m.label.replace(/ \(legacy\)$/, "")));
  // Curated entries the catalog does not carry stay selectable (legacy), unless
  // the catalog lists the same model under a dated id (same label).
  const curated = CLAUDE_MODEL_OPTIONS.filter((m) => !seen.has(m.value) && !labels.has(m.label.replace(/ \(legacy\)$/, ""))).map(
    (m) => ({ value: m.value as string, label: live.length && !m.label.endsWith("(legacy)") ? `${m.label} (legacy)` : m.label }),
  );
  const source = live.length ? `claude-code catalog ${claudeCache!.fetchedAt ?? "unknown time"}` : "curated list";
  return { models: [...live, ...curated], source };
}

/** Every Claude id the picker may save. */
export function isKnownClaudeModel(id: string): boolean {
  return claudeModels().models.some((m) => m.value === id);
}

/* ── Codex ──────────────────────────────────────────────────────────── */

export function codexHome(): string {
  return process.env.CODEX_HOME || join(brainHome("codex"), ".codex");
}

/** Codex writes its list on its first run. Until then it runs on its own choice, so a brain just linked can be picked. */
const CODEX_AUTO: ModelOption = { value: "codex:auto", label: "Auto (Codex picks)" };
let codexCache: { mtimeMs: number; models: ModelOption[]; fetchedAt: string | null } | null = null;

export function codexModels(): { models: ModelOption[]; source: string } {
  const file = join(codexHome(), "models_cache.json");
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return { models: [CODEX_AUTO], source: "codex models cache missing" };
  }
  if (!codexCache || codexCache.mtimeMs !== mtimeMs) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf-8"));
      const list: Array<{ slug?: string; display_name?: string; visibility?: string; priority?: number; default_reasoning_level?: string; supported_reasoning_levels?: Array<{ effort?: string }>; service_tiers?: Array<{ id?: string; description?: string }> }> = raw?.models ?? [];
      const models = list
        .filter((m) => typeof m.slug === "string" && m.visibility === "list" && /^[a-z0-9][a-z0-9._-]*$/i.test(m.slug))
        .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
        .map((m) => {
          const fast = m.service_tiers?.find((t) => t.id === "priority"), times = /([\d.]+)x/.exec(fast?.description ?? "")?.[1];
          return {
            value: `codex:${m.slug}`,
            label: m.display_name || m.slug!,
            ...efforts(m.supported_reasoning_levels?.map((l) => l.effort)),
            ...(m.default_reasoning_level ? { own: m.default_reasoning_level } : {}),
            ...(fast ? { fast: `${times ? `About ${times} times as fast` : "Quicker answers"}. ${/increased usage/i.test(fast.description ?? "") ? "Uses the plan faster" : "Can use more of the plan"}.` } : {}),
          };
        });
      codexCache = { mtimeMs, models: models.length ? models : [CODEX_AUTO], fetchedAt: typeof raw?.fetched_at === "string" ? raw.fetched_at : null };
    } catch {
      return { models: codexCache?.models ?? [CODEX_AUTO], source: "codex models cache unreadable" };
    }
  }
  return { models: codexCache.models, source: `codex models cache ${codexCache.fetchedAt ?? "unknown time"}` };
}

/* ── Gemini ─────────────────────────────────────────────────────────── */

const GEMINI_AUTO: ModelOption = { value: "gemini:auto", label: "Auto (Gemini CLI picks)" };
const GEMINI_REFRESH_MS = 6 * 60 * 60 * 1000;
/** Models the API lists that are not chat brains (speech, images, music, robots…). */
const GEMINI_NOT_A_BRAIN =
  /tts|image|banana|lyria|transcribe|robotics|computer-use|customtools|embedding|embed|live|audio|omni|aqa|deep-research|antigravity|veo|imagen/i;

let geminiCache: { models: ModelOption[]; fetchedAt: string; shape?: number } | null = null;
/** Raised when a saved answer comes to mean something else: an older file is asked again at once. */
const GEMINI_SHAPE = 3;
let geminiDiskChecked = false;
let geminiRefreshing: Promise<void> | null = null;

function geminiCacheFile(): string {
  return join(gatewayStateRoot(), "runtime-models-gemini.json");
}

/** Version number in a Gemini id, for newest-first ordering ("gemini-3.5-flash" → 3.5). */
function geminiVersion(id: string): number {
  const m = /^gemini-(\d+(?:\.\d+)?)/.exec(id);
  return m ? Number(m[1]) : -1;
}

/** API list → picker entries (pure; exported for tests). */
export function geminiOptionsFromApi(raw: unknown): ModelOption[] {
  const list = (raw as { models?: Array<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }> })?.models ?? [];
  const out: Array<ModelOption & { v: number; latest: boolean }> = [];
  for (const m of list) {
    const id = typeof m.name === "string" ? m.name.replace(/^models\//, "") : "";
    if (!/^gemini-[a-z0-9.-]+$/.test(id) || GEMINI_NOT_A_BRAIN.test(id)) continue;
    if (!(m.supportedGenerationMethods ?? []).includes("generateContent")) continue;
    out.push({ value: `gemini:${id}`, label: m.displayName || id, v: geminiVersion(id), latest: id.endsWith("-latest") });
  }
  // Google's own "-latest" pointers first (they move with each release), then newest version first.
  // Among the pointers, Pro (the default brain, defaultModelFor) leads, then Flash, then the rest.
  const tier = (o: { value: string }) => (/-pro-/.test(o.value) ? 0 : /-flash-latest$/.test(o.value) ? 1 : 2);
  out.sort((a, b) => Number(b.latest) - Number(a.latest) || (a.latest ? tier(a) - tier(b) : 0) || b.v - a.v || a.value.localeCompare(b.value));
  return out.map(({ value, label }) => ({ value, label }));
}

function loadGeminiDiskCache(): void {
  if (geminiCache || geminiDiskChecked) return;
  geminiDiskChecked = true;
  try {
    const raw = JSON.parse(readFileSync(geminiCacheFile(), "utf-8"));
    if (!Array.isArray(raw?.models) || typeof raw?.fetchedAt !== "string") return;
    // An older file kept a model's answers only when all came, so what is not in its list was refused. An empty list could also mean a model that is gone: not kept.
    if (raw.shape !== GEMINI_SHAPE) for (const m of raw.models) m.efforts?.length ? (m.refused = GEMINI_LEVELS.filter((l) => !m.efforts.includes(l))) : delete m.efforts;
    geminiCache = raw;
  } catch {}
}

const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta/models";
/** "max" is left out on purpose: Google says yes to the word for every model, also where it refuses the level below it. */
const GEMINI_LEVELS = ["low", "medium", "high", "xhigh"];
/** A name Google points at another model with each release. */
const moves = (m: ModelOption): boolean => m.value.endsWith("-latest");
/** What still holds of a model until it answers again: a name that moves may be another model by now, so no yes of it counts. */
const untilAsked = (m: ModelOption): ModelOption => (moves(m) ? { ...m, efforts: undefined, runs: undefined } : m);

/** Google lists no levels, but refuses one a model lacks: a one-word question at each not known yet. Each answer counts by itself; none leaves what `was` known. Gone = all four asked, all four not found; fewer say nothing. */
async function geminiEfforts(m: ModelOption, was: ModelOption | undefined, key: string, fetchImpl: typeof fetch): Promise<Pick<ModelOption, "efforts" | "refused" | "runs" | "gone">> {
  const { efforts = [], refused = [], gone } = was ?? {}, id = m.value.slice("gemini:".length);
  let runs = was?.runs;
  const ask = moves(m) ? GEMINI_LEVELS : gone ? [] : GEMINI_LEVELS.filter((l) => !efforts.includes(l) && !refused.includes(l));
  const said = new Map<string, boolean>();
  let notFound = 0;
  await Promise.all(
    ask.map(async (l) => {
      try {
        const r = await fetchImpl(`${GEMINI_API}/${id}:generateContent`, {
          method: "POST",
          headers: { "x-goog-api-key": key, "content-type": "application/json" },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "ok" }] }], generationConfig: { maxOutputTokens: 1, thinkingConfig: { thinkingLevel: l.toUpperCase() } } }),
          signal: AbortSignal.timeout(20_000),
        });
        const body = (await r.json()) as { modelVersion?: string; error?: { message?: string } };
        if (r.ok) runs = body.modelVersion ?? runs;
        else if (r.status !== 404 && !(r.status === 400 && /thinking/i.test(body.error?.message ?? ""))) throw new Error(`HTTP ${r.status}`);
        if (r.status === 404) notFound++;
        else said.set(l, r.ok);
      } catch (err) {
        console.warn(`[runtimes] gemini: whether ${id} takes ${l} is not known yet: ${(err as Error).message}`);
      }
    }),
  );
  if (notFound === GEMINI_LEVELS.length || (gone && !said.size)) return { gone: true };
  const yes = GEMINI_LEVELS.filter((l) => said.get(l) ?? efforts.includes(l)), no = GEMINI_LEVELS.filter((l) => (said.has(l) ? !said.get(l) : refused.includes(l)));
  return { ...(yes.length ? { efforts: yes } : {}), ...(no.length ? { refused: no } : {}), ...(runs ? { runs } : {}) };
}

/** Fetch the Gemini list now (one at a time). Fail-open: keeps the last good list, less what only a new answer can vouch for. */
export function refreshGeminiModels(fetchImpl: typeof fetch = fetch): Promise<void> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return Promise.resolve();
  if (geminiRefreshing) return geminiRefreshing;
  geminiRefreshing = (async () => {
    const had = geminiCache?.models.map(untilAsked) ?? [];
    let models: ModelOption[] = [];
    try {
      const res = await fetchImpl(`${GEMINI_API}?pageSize=200`, {
        headers: { "x-goog-api-key": key },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        console.warn(`[runtimes] gemini model list: HTTP ${res.status} — keeping the last list`);
        return;
      }
      models = geminiOptionsFromApi(await res.json());
      if (!models.length) return;
      for (const m of models) Object.assign(m, await geminiEfforts(m, had.find((h) => h.value === m.value), key, fetchImpl));
      geminiCache = { models, fetchedAt: new Date().toISOString(), shape: GEMINI_SHAPE };
      console.log(`[runtimes] gemini model list refreshed: ${models.length} models`);
    } catch (err) {
      console.warn(`[runtimes] gemini model list failed (${(err as Error).name}) — keeping the last list`);
    } finally {
      if (!models.length && geminiCache) geminiCache = { ...geminiCache, models: had };
      try {
        if (geminiCache) atomicWriteJson(geminiCacheFile(), geminiCache);
      } catch {}
      geminiRefreshing = null;
    }
  })();
  return geminiRefreshing;
}

export function geminiModels(): { models: ModelOption[]; source: string } {
  loadGeminiDiskCache();
  const stale = !geminiCache || geminiCache.shape !== GEMINI_SHAPE || Date.now() - Date.parse(geminiCache.fetchedAt) > GEMINI_REFRESH_MS;
  if (stale) void refreshGeminiModels();
  return {
    models: [GEMINI_AUTO, ...(geminiCache?.models ?? [])],
    source: geminiCache ? `gemini api ${geminiCache.fetchedAt}` : process.env.GEMINI_API_KEY ? "gemini api (loading)" : "no GEMINI_API_KEY",
  };
}

/* ── Quick list ────────────────────────────────────────── */

/** Most models one brain puts in the chat's quick switch (Gemini's Auto rides on top). */
export const QUICK_MAX = 6;

/**
 * A model id's generation, version, line and revision ("gpt-6.2-sol" → 6, 6.2,
 * "sol"), or null for ids with no version — Google's "-latest" pointers,
 * "gpt-reserve", "gemini-helium" — which therefore never make the quick list.
 * A bare versioned id ("gpt-7", "gemini-5") is its own base line (""). The
 * version is major·1000 + minor, so 6.10 sorts above 6.9; the revision is the
 * digits of a dated or numbered suffix ("-20251001", "-preview-06-05", "-001").
 */
interface Lineage {
  gen: number;
  ver: number;
  line: string;
  preview: boolean;
  rev: number;
}
function modelLineage(runtime: RuntimeId, value: string): Lineage | null {
  const id = {
    claude: /^claude-(?<line>[a-z]+)-(?<maj>\d+)(?:-(?<min>\d{1,2}))?(?<tail>-\d{8})?$/, // claude-opus-5-6, claude-haiku-4-5-20251001
    codex: /^codex:gpt-(?<maj>\d+)(?:\.(?<min>\d+))?(?<tail>-[a-z][a-z0-9-]*)?$/, // codex:gpt-6.3-astra, codex:gpt-7
    gemini: /^gemini:gemini-(?<maj>\d+)(?:\.(?<min>\d+))?(?<tail>-[a-z0-9.-]+)?$/, // gemini:gemini-4-neon, gemini:gemini-3.1-pro-preview
  }[runtime];
  const g = id.exec(value)?.groups;
  const tail = g?.tail ?? "";
  if (!g || tail.endsWith("latest")) return null;
  const suffix = /-(?:preview|exp)(?:-[\d-]+)?$|-\d{3}$|-\d{8}$/.exec(tail)?.[0] ?? "";
  const gen = Number(g.maj);
  return {
    gen,
    ver: gen * 1000 + Number(g.min ?? 0),
    line: g.line ?? tail.slice(1, tail.length - suffix.length),
    preview: /^-(?:preview|exp)/.test(suffix),
    rev: Number(suffix.replace(/\D/g, "") || 0),
  };
}

/** Is a newer pick than b for the same line: higher version, then stable over preview, then later revision. */
const newer = (a: Lineage, b: Lineage) =>
  a.ver !== b.ver ? a.ver > b.ver : a.preview !== b.preview ? !a.preview : a.rev > b.rev;

/**
 * Mark the models the chat's quick switch shows: the newest generation of the
 * brain, the newest model of each line in it (Opus/Sonnet/Fable/Haiku 5.x;
 * GPT-6.x Astra/Sol/Terra/Luna; every Gemini 4), plus Gemini's Auto. Older
 * generations, superseded versions and Google's moving "-latest" pointers stay
 * in Settings. A list the rule cannot read falls back to its first QUICK_MAX
 * entries, so a brain is never missing from the switch. Source order is kept.
 * Pure; exported for tests.
 */
export function markQuick(runtime: RuntimeId, models: ModelOption[]): ModelOption[] {
  const parsed = models.map((m) => ({ m, l: modelLineage(runtime, m.value) }));
  const gen = Math.max(-1, ...parsed.map((p) => p.l?.gen ?? -1));
  const best = new Map<string, Lineage & { value: string }>();
  for (const { m, l } of parsed) {
    if (!l || l.gen !== gen) continue;
    const cur = best.get(l.line);
    if (!cur || newer(l, cur)) best.set(l.line, { ...l, value: m.value });
  }
  const chosen = new Set([...best.values()].map((b) => b.value));
  const pick = models.filter((m) => m.value !== GEMINI_AUTO.value && (!chosen.size || chosen.has(m.value))).slice(0, QUICK_MAX);
  const quick = new Set([GEMINI_AUTO.value, ...pick.map((m) => m.value)]);
  return models.map((m) => (quick.has(m.value) ? { ...m, quick: true } : m));
}

/* ── All runtimes ───────────────────────────────────────────────────── */

const READERS: Record<RuntimeId, () => { models: ModelOption[]; source: string }> = {
  claude: claudeModels,
  codex: codexModels,
  gemini: geminiModels,
};

/** One runtime's picker entries. */
export function modelsFor(runtime: RuntimeId): ModelOption[] {
  return READERS[runtime]().models;
}

/** The brains this server runs agents on, each with its models. */
export function modelGroups(): ModelGroup[] {
  return (Object.keys(READERS) as RuntimeId[]).filter((r) => RUNS.has(r)).map((runtime) => {
    const s = READERS[runtime]();
    return { runtime, label: RUNTIME_LABELS[runtime], models: markQuick(runtime, s.models), source: s.source };
  });
}

/**
 * The model a runtime runs when none is named: Codex's top-priority listed
 * model; Gemini's "gemini-pro-latest" pointer when the API lists it (Google
 * moves it to its best model), else the CLI's auto. Claude has none here —
 * a Claude turn without a model keeps the caller's.
 */
export function defaultModelFor(runtime: RuntimeId): string | undefined {
  if (runtime === "codex") return modelsFor("codex")[0]?.value.slice("codex:".length);
  if (runtime === "gemini") {
    const ids = modelsFor("gemini").map((m) => m.value.slice("gemini:".length));
    return ids.includes("gemini-pro-latest") ? "gemini-pro-latest" : "auto";
  }
  return undefined;
}

/** Human label for a brain's model ("GPT-6.3-Astra"), falling back to the id. */
export function modelLabel(runtime: RuntimeId, model: string | undefined): string | undefined {
  if (!model) return undefined;
  const value = runtime === "claude" ? model : `${runtime}:${model}`;
  return modelsFor(runtime).find((m) => m.value === value)?.label ?? model;
}

/** Is this brain value one the pickers offer right now? */
export function isOfferedModel(value: string): boolean {
  return modelGroups().some((g) => g.models.some((m) => m.value === value));
}

/** Test hook: forget every cached list. */
export function resetCatalogCachesForTests(): void {
  claudeCache = null;
  codexCache = null;
  geminiCache = null;
  geminiDiskChecked = false;
  geminiRefreshing = null;
}
