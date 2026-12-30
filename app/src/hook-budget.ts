/**
 * hook-budget.ts — keep a hook's output small enough to reach the agent whole.
 *
 * Claude Code hands an agent a hook's output in full only while it is under
 * about 10 KB. Past that the agent gets a 2 KB preview and a file path: the top
 * of its style card, and none of the time block, thread tail or recalled memory.
 *
 * Two tools, both counting UTF-8 bytes (Hebrew is two bytes a letter):
 *   - `limitBytes`  the last line of defence: nothing longer than the limit
 *     ever leaves, whichever path produced it;
 *   - `fitToBudget` the considered version: drop the least important piece
 *     first, so what is cut is what matters least.
 */

/** Under Claude Code's cut-off. */
const CEILING_BYTES = 9000;
/** The limit from its setting, which can only lower it: anything but a whole number from 1 to the ceiling is the ceiling. */
export function limitFrom(setting: string | undefined): number {
  const n = Number(setting);
  return Number.isInteger(n) && n > 0 && n <= CEILING_BYTES ? n : CEILING_BYTES;
}
export const HOOK_OUTPUT_LIMIT_BYTES = limitFrom(process.env.AHI_HOOK_OUTPUT_LIMIT);
export const CUT_MARK = "\n[cut here: the rest was over the hook's size limit]";

const bytes = (s: string): number => Buffer.byteLength(s, "utf-8");

/** `text` if it fits; otherwise its start, cut on a line where one is near, with a mark saying so if there is room for one. */
export function limitBytes(text: string, limit = HOOK_OUTPUT_LIMIT_BYTES): string {
  if (bytes(text) <= limit) return text;
  const mark = bytes(CUT_MARK) <= limit ? CUT_MARK : "";
  const room = limit - bytes(mark);
  // Cutting bytes can split a character; drop the broken tail it leaves.
  let head = Buffer.from(text, "utf-8").subarray(0, room).toString("utf-8").replace(/\uFFFD+$/, "");
  const lineEnd = head.lastIndexOf("\n");
  if (lineEnd > head.length * 0.6) head = head.slice(0, lineEnd);
  return head + mark;
}

interface Section {
  name: string;
  text: string;
  /** Shorter whole versions of `text`, longest first; "" when it can go entirely. */
  shorter?: string[];
}

/**
 * Keep the per-turn context under the budget by dropping the least important
 * piece first. `sections` is in priority order (most important first). The last
 * one steps down through its `shorter` versions, if it has any, and is then
 * dropped whole. If the single most important piece is itself over the budget
 * it is cut to fit, never passed through whole.
 */
export function fitToBudget(sections: Section[], budget = HOOK_OUTPUT_LIMIT_BYTES): { text: string; cut: string[] } {
  const kept = sections.filter((s) => s.text).map((s) => ({ ...s, shorter: [...(s.shorter ?? [])] }));
  const cut: string[] = [];
  const joined = (): string => kept.map((s) => s.text).join("\n\n");
  while (kept.length && bytes(joined()) > budget) {
    const last = kept[kept.length - 1];
    const next = last.shorter.shift();
    if (next) {
      last.text = next;
      cut.push(`${last.name}-one`);
    } else if (next === "" || kept.length > 1) {
      kept.pop();
      cut.push(last.name);
    } else break;
  }
  const text = joined();
  if (bytes(text) <= budget) return { text, cut };
  return { text: limitBytes(text, budget), cut: [...cut, `${kept[0].name}-shortened`] };
}
