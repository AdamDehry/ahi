/* ============================================================================
   voice-reference.ts — what a call leaves on screen, not spoken (FINAL 05 §6,
   prototype voiceCopyBlock).

   The agent's work lines ("» " lines, or technical sentences the voice path
   kept off the air) arrive as plain text. This sorts them into the blocks the
   call screen and the saved transcript draw:

     copy   — a value worth copying (a command, path, link, id, number, or a
              fenced code block), drawn as a copy block with a Copy button;
     table  — a markdown table;
     chart  — a two-column table whose values are all numbers, drawn as bars;
     notes  — everything else, as tidy rows.

   Pure: the same lines always give the same blocks, so a reply that grows
   while it streams simply re-sorts.
   ========================================================================== */

export type ReferenceBlock =
  | { kind: "copy"; title: string; text: string }
  | { kind: "notes"; rows: string[] }
  | { kind: "table"; head: string[]; rows: string[][] }
  | { kind: "chart"; head: string[]; rows: { label: string; text: string; value: number }[] };

/** How the call record marks a line that was shown, not said (gateway + buildTranscript). */
export const ON_SCREEN = "(on screen) ";

/** A saved agent turn: the spoken text, and the lines that were only on screen. */
export function splitRecordText(text: string): { spoken: string; work: string[] } {
  const spoken: string[] = [];
  const work: string[] = [];
  for (const line of text.split("\n")) {
    const at = line.indexOf(ON_SCREEN);
    if (at >= 0 && !line.slice(0, at).trim()) work.push(line.slice(at + ON_SCREEN.length));
    else spoken.push(line);
  }
  return { spoken: spoken.join("\n").trim(), work };
}

const COMMAND =
  /^(?:npm|npx|pnpm|yarn|node|tsx|git|gh|cd|ls|cat|less|grep|rg|curl|wget|ssh|scp|rsync|python3?|pip3?|bash|sh|zsh|systemctl|journalctl|docker|kubectl|make|psql|sudo|tail|head|sed|awk|find|chmod|chown|mkdir|rm|mv|cp|ln|export|vercel|supabase|codex|claude|ffmpeg|tar|unzip|kill|ps|df|du|crontab)\s+\S/;
const URL = /^https?:\/\/\S+$/;
const PATH = /^(?:~|\.{1,2})?\/\S*$|^[\w.@-]+(?:\/[\w.@-]+)*\/[\w@-]+\.[A-Za-z0-9]{1,6}$/;
const HEX = /^[0-9a-f]{7,40}$/;
const NUMBER = /^[-+]?[$€£₪]?\s?\d[\d,]*(?:\.\d+)?\s?(?:%|[kKMB]|ms|s|GB|MB|KB|TB|mi|miles|mo|\/mo|\/month)?$/;
const PHONE = /^\+?[\d\s().-]{7,20}$/;
/** One token with the marks of an identifier: digits with letters, or ids' punctuation. */
const ID = /^(?=\S*(?:\d\S*[A-Za-z]|[A-Za-z]\S*\d|[-_/.:#@]\S))[\w./:#@+-]{4,}$/;
const KEY_VALUE = /^([A-Za-z][\w .'()/&-]{0,40}?):\s+(\S.*)$/;
const TABLE_ROW = /^\|.*\|$/;
const TABLE_RULE = /^\|(?:\s*:?-{2,}:?\s*\|)+$/;
const FENCE = /^```\s*([\w+-]*)\s*$/;
const CLOSE_FENCE = /^```\s*$/;
const PLURAL: Record<string, string> = { Command: "Commands", Path: "Paths", Link: "Links" };

const unbullet = (s: string): string => s.replace(/^(?:[-*•·]|\d+[.)])\s+/, "");
const unquote = (s: string): string => s.match(/^`([^`]+)`$/)?.[1] ?? s;

/** What a lone value is, if it is worth a Copy button. */
function valueKind(raw: string): string | null {
  const v = unquote(raw.trim());
  const quoted = v !== raw.trim(); // a backticked value is meant to be copied
  if (/^\$\s+\S/.test(v)) return "Command";
  if (COMMAND.test(v) && !/[.!?]$/.test(v) && !/:\s/.test(v)) return "Command";
  if (/\s/.test(v)) {
    if (PHONE.test(v) && (v.match(/\d/g)?.length ?? 0) >= 7) return "Number";
  } else {
    if (URL.test(v)) return "Link";
    if (PATH.test(v)) return "Path";
    if (NUMBER.test(v)) return "Number";
    if (HEX.test(v) || ID.test(v)) return "ID";
  }
  return quoted ? "Code" : null;
}

type Copyable = { title: string; text: string; line: string };

/** A line that is a copyable value, alone or after a label ("Commit: a9dfa44"). */
function copyable(line: string): Copyable | null {
  const bare = (v: string) => unquote(v.trim()).replace(/^\$\s+/, ""); // a shell prompt is not part of the command
  const kind = valueKind(line);
  if (kind) return { title: kind, text: bare(line), line };
  const kv = line.match(KEY_VALUE);
  if (kv && valueKind(kv[2])) return { title: kv[1].trim(), text: bare(kv[2]), line };
  return null;
}

/** A row's cells. A backslash escapes the next pipe or backslash: "\|" is part of a cell, "\\|" is "\" then a border. */
function cells(row: string): string[] {
  const out = [""];
  for (let i = 1; i < row.length - 1; i++) {
    const c = row[i];
    if (c === "\\" && (row[i + 1] === "|" || row[i + 1] === "\\") && i + 1 < row.length - 1) out[out.length - 1] += row[++i];
    else if (c === "|") out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((c) => c.trim());
}
const numeric = (s: string): number | null => {
  const n = Number(s.replace(/[$€£₪,%\s]/g, ""));
  return /\d/.test(s) && Number.isFinite(n) ? n : null;
};

function tableBlock(rows: string[]): ReferenceBlock {
  const parsed = rows.filter((r) => !TABLE_RULE.test(r)).map(cells);
  // As wide as its widest row: a ragged row pads, it never loses a cell.
  const width = Math.max(...parsed.map((r) => r.length));
  const [head, ...fitted] = parsed.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
  const values = fitted.map((r) => numeric(r[1]));
  if (width === 2 && fitted.length >= 2 && values.every((v) => v !== null && v >= 0)) {
    return { kind: "chart", head, rows: fitted.map((r, i) => ({ label: r[0], text: r[1], value: values[i]! })) };
  }
  return { kind: "table", head, rows: fitted };
}

function copyBlock(run: Copyable[]): ReferenceBlock {
  if (run.length === 1) return { kind: "copy", title: run[0].title, text: run[0].text };
  const kind = run.every((c) => c.title === run[0].title) ? run[0].title : "";
  return {
    kind: "copy",
    title: PLURAL[kind] ?? "For reference",
    // Values of one kind copy bare; a mixed run keeps each line's label.
    text: run.map((c) => (kind && !KEY_VALUE.test(c.line) ? c.text : c.line)).join("\n"),
  };
}

/** Sort a turn's on-screen lines into the blocks the screen draws. */
export function referenceBlocks(lines: string[]): ReferenceBlock[] {
  const out: ReferenceBlock[] = [];
  // A finished work line ends in a newline; that newline is not a blank line.
  const raw = lines.flatMap((l) => l.replace(/\n$/, "").split("\n"));
  const all = raw.map((l) => l.trim());
  let notes: string[] = [];
  let copies: Copyable[] = [];
  let table: string[] = [];
  const flush = () => {
    if (notes.length) out.push({ kind: "notes", rows: notes });
    if (copies.length) out.push(copyBlock(copies));
    if (table.length) out.push(tableBlock(table));
    notes = [];
    copies = [];
    table = [];
  };

  for (let i = 0; i < all.length; i++) {
    const line = all[i];
    const fence = line.match(FENCE);
    if (fence) {
      flush();
      const end = all.findIndex((l, j) => j > i && CLOSE_FENCE.test(l));
      // Code keeps its whitespace exactly.
      const body = raw.slice(i + 1, end < 0 ? all.length : end);
      if (body.length) out.push({ kind: "copy", title: fence[1] || "Code", text: body.join("\n") });
      i = end < 0 ? all.length : end;
      continue;
    }
    if (!line) {
      if (table.length) flush(); // a blank line ends a table
      continue;
    }
    if (TABLE_ROW.test(line) && line.split("|").length > 2) {
      // A rule needs a header row above it: drop an orphan or repeated rule.
      if (TABLE_RULE.test(line) && (!table.length || TABLE_RULE.test(table[table.length - 1]))) continue;
      // A rule under a row past the first data row: that row heads a new table.
      if (TABLE_RULE.test(line) && table.length > 2) {
        const head = table.pop()!;
        flush();
        table.push(head);
      }
      if (!table.length) flush();
      table.push(line);
      continue;
    }
    const item = unbullet(line);
    const copy = copyable(item);
    if (copy) {
      if (!copies.length) flush();
      copies.push(copy);
    } else {
      if (!notes.length) flush();
      notes.push(item);
    }
  }
  flush();
  return out;
}

/** A table as tab-separated text, for its Copy button. */
export const tableText = (head: string[], rows: string[][]): string =>
  [head, ...rows].map((r) => r.join("\t")).join("\n");
