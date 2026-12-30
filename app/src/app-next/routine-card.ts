/**
 * What a routine brings back, as one card. The agent may put a `card` block in front of its words: a headline, one
 * big figure, a few rows, a short list. Every part is optional and none is about a topic, so the weather, a sales
 * count and a morning brief all use the same card. Without a block, or with one that cannot be read, it is plain
 * words under the routine's name.
 */
import type { RoutineCard } from "./shapes.js";

const CARD_ICONS = ["sun", "cloud", "rain", "snow", "wind", "temp", "money", "calendar", "clock", "check", "alert", "mail", "person", "car", "home", "up", "down", "dot"] as const;

/** Told to the agent with every routine. */
export const CARD_HOW = [
  "It is shown as a card under the routine's name. Plain words are fine. When the answer has one main figure or a few facts, start with one block, every part of it optional:",
  "```card",
  '{"headline":"Warm and dry","big":"84°","note":"feels like 90","rows":[{"icon":"rain","text":"Rain","value":"10%"}],"list":["Take water"],"look":false}',
  "```",
  `Icons: ${CARD_ICONS.join(", ")}. At most 8 rows and 8 lines in the list. "look": true only when it needs attention. What you write after the block shows under it; do not repeat the card there.`,
].join("\n");

const cut = (v: unknown, n: number): string | undefined => {
  const s = typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim() : "";
  return s ? (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s) : undefined;
};

/** The block, cleaned, and the words after it. */
export function readCard(said: string): { card: RoutineCard | null; rest: string } {
  const m = /```card\s*\n([\s\S]*?)\n?```/.exec(said);
  if (!m) return { card: null, rest: said.trim() };
  const rest = `${said.slice(0, m.index)}\n${said.slice(m.index + m[0].length)}`.trim();
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(m[1]) as Record<string, unknown>;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not one card");
  } catch {
    // Its braces are of no use to him; what was in them is.
    const words = m[1].replace(/[{}[\]"]/g, " ").replace(/\s+/g, " ").trim();
    return { card: null, rest: [rest, words].filter(Boolean).join("\n\n") };
  }
  const rows = (Array.isArray(v.rows) ? v.rows : []).slice(0, 8).flatMap((r: unknown) => {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>, text = cut(o.text, 120), value = cut(o.value, 40);
    return text || value ? [{ icon: (CARD_ICONS as readonly string[]).includes(o.icon as string) ? (o.icon as string) : "dot", text: text ?? "", ...(value ? { value } : {}) }] : [];
  });
  const list = (Array.isArray(v.list) ? v.list : []).slice(0, 8).flatMap((x) => cut(x, 240) ?? []);
  const card: RoutineCard = { ...(cut(v.headline, 120) ? { headline: cut(v.headline, 120) } : {}), ...(cut(v.big, 16) ? { big: cut(v.big, 16) } : {}), ...(cut(v.note, 80) ? { note: cut(v.note, 80) } : {}), ...(rows.length ? { rows } : {}), ...(list.length ? { list } : {}), ...(v.look === true ? { look: true as const } : {}) };
  return card.headline || card.big || rows.length || list.length ? { card, rest } : { card: null, rest };
}
/** The same in words: for the alert, a copy, the older app, and an agent reading the conversation. */
export function cardWords(c: RoutineCard | null, rest: string): string {
  return [...(c ? [[c.headline, [c.big, c.note].filter(Boolean).join(", ")].filter(Boolean).join(": "), ...(c.rows ?? []).map((r) => `- ${[r.text, r.value].filter(Boolean).join(": ")}`), ...(c.list ?? []).map((x) => `- ${x}`)] : []), ...(rest ? [c ? `\n${rest}` : rest] : [])].filter(Boolean).join("\n").trim();
}
