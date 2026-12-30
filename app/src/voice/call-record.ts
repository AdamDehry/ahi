/**
 * The whole call, kept: "In short" on top, then every turn with its time, nothing cut silently.
 *
 * The chat card carries a copy small enough to ride in the thread, which is rewritten and re-sent as a
 * whole. This is the record itself: one file per call in its owner's folder (0600), read by the app through
 * /app/calls/:id. Where a bound exists at all it is there against a broken or hostile client, and a line it
 * drops is counted in `cut` so the screen can say so.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { atomicWriteFile, multiUserPaths } from "../multi-user-paths.js";
import type { CallRecordLine } from "./call-checkpoint.js";

/** Far past any real call: about three days of talking. */
export const RECORD_MAX_LINES = 20_000;
const RECORD_MAX_LINE_CHARS = 200_000;
const RECORD_MAX_CHARS = 4_000_000;
/** What rides on the chat card: the end of the call, which is what the next turn picks up from. */
const CARD_LINES = 200;
const CARD_LINE_CHARS = 4_000;

export interface StoredCall {
  v: 1;
  id: string;
  bot: string;
  userId: string;
  startedAt: number;
  durationSec: number;
  turns: number;
  transcript: CallRecordLine[];
  /** Lines a bound dropped. 0 on every real call. */
  cut: number;
  /** An older card, saved when cards stopped at 200 lines: the end may be missing and nobody can say. */
  maybeCut?: true;
  channel?: "phone" | "echo";
  direction?: "inbound" | "outbound";
  ending?: string;
  summary: { text: string; at: string } | null;
  /** Still going on (a talk with the Echo): "In short" waits for its end. */
  live?: true;
  /** Only the server's side of an app call: the app's own copy never came. When it does, the two are made one. */
  half?: true;
}

export type NewCall = Omit<StoredCall, "v" | "id" | "cut" | "summary">;

const SAFE_ID = /^call-[a-z0-9]{6,12}-[a-f0-9]{12}$/;

/** Lines a client sent, checked: roles, text, a time inside the call. What does not fit is counted. */
export function cleanLines(raw: unknown, startedAt: number, now: number): { lines: CallRecordLine[]; cut: number } {
  if (!Array.isArray(raw)) return { lines: [], cut: 0 };
  const lines: CallRecordLine[] = [];
  let chars = 0;
  let cut = 0;
  for (const r of raw as Array<Record<string, unknown> | null>) {
    if (!r || (r.role !== "user" && r.role !== "agent") || typeof r.text !== "string" || !r.text.trim()) continue;
    if (lines.length >= RECORD_MAX_LINES || r.text.length > RECORD_MAX_LINE_CHARS || chars + r.text.length > RECORD_MAX_CHARS) {
      cut++;
      continue;
    }
    chars += r.text.length;
    const at = Number(r.at);
    lines.push({
      role: r.role,
      text: r.text,
      ...(r.role === "agent" && r.quick === true ? { quick: true as const } : {}),
      ...(r.at !== undefined && Number.isFinite(at) && at >= startedAt - 60_000 && at <= now + 60_000 ? { at } : {}),
    });
  }
  return { lines, cut };
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

const spokenByHim = (l: CallRecordLine) => l.role === "user" && !l.text.startsWith("(dropped in)");

/** What was said of a line, without what was only shown beside it. */
const aloud = (t: string) => t.split("\n").filter((l) => !l.trimStart().startsWith("(on screen)")).join("\n").trim() || t;

/** At most this many pairs are laid side by side at once (two thousand turns each way). */
const MERGE_MAX = 4_000_000;

/**
 * The app's copy and the server's, made one. The app knows what he heard before he cut in, so its words win and
 * take their times from the server. What only one of them has stays: an app that reloaded or lost its connection
 * holds only a part, and the server may have missed what the app showed.
 */
export function mergeCopies(app: CallRecordLine[], server: CallRecordLine[]): CallRecordLine[] {
  const ours = server.filter((l) => l.text.trim()), out: CallRecordLine[] = [];
  let i = 0, j = 0;
  if (app.length * ours.length > MERGE_MAX) {
    // Cut into parts at lines that are in both, the same and only once; each part starts with such a pair.
    const cuts = anchors(app, ours);
    cuts.forEach(([x, y], k) => {
      const [nx, ny] = cuts[k + 1] ?? [app.length, ours.length];
      if ((nx - i) * (ny - j) <= MERGE_MAX) return;
      out.push(...part(app.slice(i, x), ours.slice(j, y), app[x]));
      [i, j] = [x, y];
    });
  }
  return out.concat(part(app.slice(i), ours.slice(j), null));
}

/** Lines of his that are word for word in both and once in each, in an order both agree on. */
function anchors(app: CallRecordLine[], ours: CallRecordLine[]): Array<[number, number]> {
  const once = (list: CallRecordLine[]) => {
    const at = new Map<string, number>();
    list.forEach((l, i) => { const k = words(aloud(l.text)).join(" "); if (l.role === "user") at.set(k, at.has(k) ? -1 : i); });
    return at;
  };
  const theirs = once(ours), pairs = [...once(app)].flatMap(([k, i]): Array<[number, number]> => { const j = theirs.get(k) ?? -1; return i >= 0 && j >= 0 ? [[i, j]] : []; }).sort((a, b) => a[0] - b[0]);
  // The longest run that also goes up on our side.
  const tops: number[] = [], back: number[] = [];
  pairs.forEach(([, j], k) => {
    let lo = 0, hi = tops.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[tops[mid]][1] < j) lo = mid + 1; else hi = mid; }
    back[k] = lo ? tops[lo - 1] : -1;
    tops[lo] = k;
  });
  const run: Array<[number, number]> = [];
  for (let k = tops.at(-1) ?? -1; k >= 0; k = back[k]) run.unshift(pairs[k]);
  return run;
}

/** One stretch of the two copies. `next`: the line both have right after it. */
function part(app: CallRecordLine[], ours: CallRecordLine[], next: CallRecordLine | null): CallRecordLine[] {
  const n = app.length, m = ours.length, w = m + 1;
  // Nothing to hold on to in a stretch this long: both are kept whole, by the clock. Twice is better than lost.
  if (n * m > MERGE_MAX) return [...app, ...ours].map((l, k) => ({ l: { ...l }, k })).sort((a, b) => (a.l.at && b.l.at ? a.l.at - b.l.at : 0) || a.k - b.k).map((x) => x.l);
  // The same line, 10: the same words. 9: a reply of which one copy has only the beginning, because he cut in.
  const said = (l: CallRecordLine) => words(aloud(l.text)).map((x) => `${x} `).join(""), a = app.map(said), b = ours.map(said);
  const alike = (i: number, j: number) => (app[i].role !== ours[j].role || !a[i] || !b[j] ? 0 : a[i] === b[j] ? 10 : app[i].role === "agent" && (a[i].startsWith(b[j]) || b[j].startsWith(a[i])) ? 9 : 0);
  // The best way to lay the two side by side in order, counted from the end.
  const best = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    const like = alike(i, j);
    best[i * w + j] = Math.max(best[(i + 1) * w + j], best[i * w + j + 1], like && like + best[(i + 1) * w + j + 1]);
  }
  const out: CallRecordLine[] = [], text = (s: string) => ` ${words(s).join(" ")} `;
  let mine: CallRecordLine[] = [], theirs: CallRecordLine[] = [], before: CallRecordLine | null = null;
  /**
   * Between two lines both have: what only one of them has, by the clock. What he hears once can stand in the two
   * copies cut up differently. It is taken for the same only when no line of his lies in between, in either copy:
   * the same words after a question of his may be the answer to that one. Twice is fine, lost is not.
   */
  const has = (list: CallRecordLine[]) => list.some((l) => l.role === "user"), his = () => has(mine) || has(theirs);
  const between = (after: CallRecordLine | null) => {
    const heard = his() ? [] : [before, ...mine, after].flatMap((l) => (l?.role === "agent" ? [text(l.text)] : []));
    theirs = theirs.filter((l) => l.role !== "agent" || !heard.some((s) => s.includes(text(l.text))));
    // Without times the server's come first, unless his question is only in the app's.
    const late = !has(mine) || has(theirs), first = (x: CallRecordLine, y: CallRecordLine) => (x.at && y.at ? x.at <= y.at : late);
    while (mine.length || theirs.length) out.push(!mine.length || (theirs.length && first(theirs[0], mine[0])) ? { ...theirs.shift()! } : mine.shift()!);
  };
  for (let i = 0, j = 0; i < n || j < m; ) {
    const like = i < n && j < m ? alike(i, j) : 0;
    if (like && best[i * w + j] === like + best[(i + 1) * w + j + 1]) {
      if (app[i].role === "agent" && his()) {
        mine.push(app[i++]), theirs.push(ours[j++]);
        continue;
      }
      const line = ours[j].at ? { ...app[i], at: ours[j].at } : app[i];
      between(line);
      out.push((before = line));
      i++, j++;
    } else if (j < m && (i === n || best[i * w + j] === best[i * w + j + 1])) theirs.push(ours[j++]);
    else mine.push(app[i++]);
  }
  between(next);
  return out;
}

/** The copy that rides on the chat card. `lines` says how many there are when it holds fewer. */
export function cardCopy(lines: CallRecordLine[]): { transcript: CallRecordLine[]; lines?: number } {
  const whole = lines.length <= CARD_LINES && lines.every((l) => l.text.length <= CARD_LINE_CHARS);
  if (whole) return { transcript: lines };
  return { transcript: lines.slice(-CARD_LINES).map((l) => ({ ...l, text: l.text.slice(0, CARD_LINE_CHARS) })), lines: lines.length };
}

const callsDir = (userId: string) => join(multiUserPaths(userId).sessionsDir, "calls");

function write(call: StoredCall): void {
  const dir = callsDir(call.userId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWriteFile(join(dir, `${call.id}.json`), JSON.stringify(call), 0o600);
}

export const callId = (startedAt: number): string => `call-${Math.max(0, Math.round(startedAt)).toString(36)}-${randomUUID().replace(/-/g, "").slice(0, 12)}`;

/** One line on what a talk was about, for its card: the start of "In short", or his first words until that is written. */
export function shortLine(c: Pick<StoredCall, "summary" | "transcript">): string | undefined {
  const cap = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, "")}…` : t);
  if (c.summary) return cap(/^.+?[.!?](?=\s|$)/.exec(c.summary.text)?.[0] ?? c.summary.text, 110);
  const his = c.transcript.find(spokenByHim)?.text.replace(/\s+/g, " ").trim();
  return his && `“${cap(his, 70)}”`;
}

/** `id`: a talk that is written again as it goes on keeps its own. */
export function saveCall(call: NewCall & { cut?: number; id?: string }): StoredCall {
  const id = call.id ?? callId(call.startedAt);
  const stored: StoredCall = { ...call, v: 1, id, cut: call.cut ?? 0, summary: null };
  write(stored);
  return stored;
}

/** One of this user's calls. Another user's id finds nothing: the folder is the owner's. */
export function readCall(userId: string, id: string): StoredCall | null {
  if (!SAFE_ID.test(id)) return null;
  try {
    const c = JSON.parse(readFileSync(join(callsDir(userId), `${id}.json`), "utf8")) as StoredCall;
    return c.v === 1 && c.id === id && c.userId === userId && Array.isArray(c.transcript) ? c : null;
  } catch {
    return null;
  }
}

export function setSummary(userId: string, id: string, text: string): StoredCall | null {
  const c = readCall(userId, id);
  if (!c) return null;
  const next: StoredCall = { ...c, summary: { text, at: new Date().toISOString() } };
  write(next);
  return next;
}
