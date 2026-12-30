/* ============================================================
   runtimes/types.ts — which brain a turn thinks on.

   A brain is a runtime (the CLI that runs the turn: Claude Code, Codex,
   Gemini) plus, optionally, a model on it. It is written as one string so a
   single Settings select and a single saved field carry it:

     "claude-opus-5-5"         → Claude, that model (every older saved value
                                 is a bare Claude id and still means this)
     "claude"                  → Claude, the caller's model
     "codex:gpt-6.3-astra"     → Codex, that model
     "codex"                   → Codex, its newest listed model
     "gemini:gemini-pro-latest"→ Gemini, that model ("gemini:auto" = the CLI picks)

   LOCAL MODELS (the seam, not built): a runtime is only an id here plus an
   adapter in runtimes/adapters.ts. An offline runtime ("local:<model>", e.g.
   Codex `--oss --local-provider ollama` or Gemini's `gemini gemma` routing)
   is one more id in RUNTIME_IDS, one adapter, one catalog source.
   ============================================================ */

export const RUNTIME_IDS = ["claude", "codex", "gemini"] as const;
export type RuntimeId = (typeof RUNTIME_IDS)[number];

/** Every runtime but Claude: the ones driven through runtimes/adapters.ts. */
export type OtherRuntimeId = Exclude<RuntimeId, "claude">;

export const RUNTIME_LABELS: Record<RuntimeId, string> = {
  claude: "Claude",
  codex: "Codex (OpenAI)",
  gemini: "Gemini",
};

/** Short name for chat lines ("Codex is limited right now"). */
export const RUNTIME_SHORT: Record<RuntimeId, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
};

export interface Brain {
  runtime: RuntimeId;
  /** Absent = the runtime's own default (Claude: the caller's model). */
  model?: string;
}

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-/]{0,79}$/;

export function isRuntimeId(v: unknown): v is RuntimeId {
  return typeof v === "string" && (RUNTIME_IDS as readonly string[]).includes(v);
}

/** Parse a saved/selected brain string. Null = not a brain value. */
export function parseBrain(value: unknown): Brain | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v) return null;
  if (isRuntimeId(v)) return { runtime: v };
  const sep = v.indexOf(":");
  if (sep > 0) {
    const runtime = v.slice(0, sep);
    const model = v.slice(sep + 1);
    if (!isRuntimeId(runtime) || !MODEL_RE.test(model)) return null;
    return { runtime, model };
  }
  // A bare model id is a Claude model (every older saved value).
  return MODEL_RE.test(v) ? { runtime: "claude", model: v } : null;
}

/** The one-string form of a brain (inverse of parseBrain). */
export function brainValue(b: Brain): string {
  if (b.runtime === "claude") return b.model ?? "claude";
  return b.model ? `${b.runtime}:${b.model}` : b.runtime;
}
