/* ============================================================
   runtimes/switch.ts — "use Codex now" in a chat.

   Recognised only as a deliberate switch, never as a task that names a
   runtime ("use Gemini to make an image" is work, not a switch):
     /brain codex · /brain gemini 3.5 flash · /brain default
     switch to codex · switch (your brain) to gemini · think on claude
     use codex now · use gemini · use claude from now on · go back to your default brain
   The switch may lead a longer message ("use codex now and check the logs"):
   the rest is answered on the new brain in the same turn.
   Spoken lines arrive transcribed, so "codecs" counts as Codex.
   ============================================================ */

import type { ModelOption } from "./catalog.js";
import type { RuntimeId } from "./types.js";

export interface SwitchCommand {
  /** null = back to the agent's default. */
  runtime: RuntimeId | null;
  /** A model named after the runtime ("gemini 3.5 flash"), as typed. */
  modelHint?: string;
  /** What the message asks beyond the switch ("" when it was only the switch). */
  rest: string;
}

const RUNTIME_WORDS: Record<string, RuntimeId> = {
  codex: "codex",
  codecs: "codex",
  openai: "codex",
  gpt: "codex",
  chatgpt: "codex",
  gemini: "gemini",
  google: "gemini",
  claude: "claude",
  anthropic: "claude",
};

const RT = "(codex|codecs|code x|open ?ai|chatgpt|gpt|gemini|google|claude|anthropic)";
const TAIL = "(?:\\s+(?:brain|model))?";
const WHEN = "(?:\\s+(?:now|right now|from now on|for (?:this|the) (?:chat|conversation|thread)|here|instead|again|please))*";
const END = "\\s*(?:[.!,;:]+|\\s+and\\s+(?:then\\s+)?|\\s*[-—]\\s*|$)";

/** "/brain codex gpt-6.2-sol" — explicit, may name a model. */
const SLASH = new RegExp(`^/brain\\s+(default|${RT.replace("(", "(?:")})(?:\\s+([^\\n]+?))?\\s*$`, "i");
/** "switch to codex", "switch your brain to gemini", "think on claude", "run on codex" (may name a model after). */
const SWITCH = new RegExp(
  `^(?:ok(?:ay)?[,\\s]+|hey[,\\s]+\\w+[,\\s]+|please\\s+)*(?:switch|change|move|flip)(?:\\s+(?:your|the|this chat'?s?)\\s+(?:brain|model))?\\s+(?:over\\s+)?to\\s+${RT}${TAIL}((?:\\s+[\\w.-]+){0,3}?)${WHEN}${END}`,
  "i",
);
const THINK = new RegExp(`^(?:please\\s+)?(?:think|run|answer)\\s+(?:on|with|using)\\s+${RT}${TAIL}${WHEN}${END}`, "i");
/** "use codex now" — "use X" alone is ambiguous ("use gemini to…"), so it must end there or carry a when/brain word. */
const USE = new RegExp(
  `^(?:ok(?:ay)?[,\\s]+|hey[,\\s]+\\w+[,\\s]+|please\\s+|let'?s\\s+)*use\\s+${RT}((?:\\s+(?:brain|model))|(?:\\s+(?:now|right now|from now on|for (?:this|the) (?:chat|conversation|thread)|instead|again))+)?${END}`,
  "i",
);
const DEFAULT = /^(?:please\s+)?(?:go\s+)?back\s+to\s+(?:your|the)\s+default\s+(?:brain|model)\s*[.!]?\s*(?:and\s+)?/i;

/** "code x" / "open ai" (spoken) land on the same key as "codex" / "openai". */
function runtimeOf(word: string): RuntimeId {
  return RUNTIME_WORDS[word.toLowerCase().replace(/\s+/g, "")];
}

/** The person's own words: drop the gateway's identity tag line ("[from: sam]"). */
function body(message: string): { head: string; text: string } {
  const m = /^\[from: [^\]\n]*\]\n/.exec(message);
  return m ? { head: m[0], text: message.slice(m[0].length) } : { head: "", text: message };
}

export function parseSwitchCommand(message: string): SwitchCommand | null {
  const { text } = body(message);
  const trimmed = text.trimStart();
  const slash = SLASH.exec(trimmed);
  if (slash) {
    const word = slash[1];
    return word.toLowerCase() === "default"
      ? { runtime: null, rest: "" }
      : { runtime: runtimeOf(word), ...(slash[2]?.trim() ? { modelHint: slash[2].trim() } : {}), rest: "" };
  }
  const def = DEFAULT.exec(trimmed);
  if (def) return { runtime: null, rest: trimmed.slice(def[0].length).trim() };
  for (const re of [SWITCH, THINK, USE]) {
    const m = re.exec(trimmed);
    if (!m) continue;
    const runtime = runtimeOf(m[1]);
    if (!runtime) return null;
    const hint = re === SWITCH ? m[2]?.trim() : undefined;
    return { runtime, ...(hint ? { modelHint: hint } : {}), rest: trimmed.slice(m[0].length).trim() };
  }
  return null;
}

/** Rebuild the message with the switch taken out (identity tag kept). */
export function messageWithoutSwitch(message: string, rest: string): string {
  return body(message).head + rest;
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9.]+/g, "");

/** Find the model a spoken/typed hint names ("3.5 flash" → gemini-3.5-flash). */
export function matchModelHint(hint: string | undefined, options: ModelOption[]): ModelOption | null {
  if (!hint) return null;
  const h = norm(hint);
  if (!h) return null;
  const byValue = options.find((o) => norm(o.value.replace(/^[a-z]+:/, "")) === h || norm(o.label) === h);
  if (byValue) return byValue;
  return options.find((o) => norm(o.label).includes(h) || norm(o.value).includes(h)) ?? null;
}
