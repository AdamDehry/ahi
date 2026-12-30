/* ============================================================
   restate.ts — does a sentence of the full reply say again what the
   talker already said? (the full reply that
   followed a near-full quick answer said most of it again.)

   The full reply should read as the next line of someone who already said
   the quick part. Asking the main brain not to repeat it is not enough, so
   each of its sentences is checked against every quick line he has heard
   since the last full reply, before it goes to the voice. Cheap and
   lexical (microseconds): content words, crudely stemmed.
     - share: how much of the sentence's content is already in a quick line
       (≥ 60% → the same claim);
     - order: the longest run of its content words that a quick line says in
       the same order (≥ 4 words and ≥ 30% of it → near-same wording, a
       paraphrase of the same sentence).
   A sentence with fewer than 3 content words is not a restatement ("It's on
   your screen now." is news). A question is never one, unless the quick line
   asked exactly it (the same words, however punctuated). Never a
   restatement either, however much it shares: a sentence that says the
   opposite (a "not" one has and the other lacks), a figure other than the
   one the quick line gave (a changed fact; a figure where the quick line
   gave none, like "the 2026 Wrangler", is only detail), or one that is
   mostly the quick line's words but swaps one where it had another
   ("running in staging" after "running in production": the same frame, a
   different fact). The main brain's "Nothing new." is dropped too. Pure;
   index.ts logs every drop with both texts so the thresholds can be tuned.
   ============================================================ */

const STOP = new Set(
  (
    "a an the and or but so if then than that this these those there here it its it's is are was were be been being am " +
    "i i'm i've i'll i'd me my mine we we're we've we'll us our you you're you've you'll your yours he she they them their " +
    "to of in on at by for from with about as into onto over up down out off just also only still even yet now already " +
    "do does did done doing have has had having will would can could should may might must shall " +
    "got get gets getting okay ok yeah yes no not right well sure oh what which who whom whose when where why how " +
    "all any some each every more most much many very really one ones thing things way like let let's go going said say"
  ).split(" "),
);

/** Lowercase content words, crudely stemmed ("replies" → "reply", "staying" → "stay"). */
export function contentWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().replace(/[’']s\b/g, "").replace(/[$,](?=\d)/g, "").split(/[^\p{L}\p{N}']+/u)) {
    const w = raw.replace(/^'+|'+$/g, "");
    if (!w || STOP.has(w)) continue;
    out.push(stem(w));
  }
  return out;
}

function stem(w: string): string {
  if (/^\d/.test(w) || w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3);
  if (w.endsWith("ed") && w.length > 4) return w.slice(0, -2);
  if (w.endsWith("es") && /(?:sh|ch|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/**
 * `s` and `q` lined up on their longest run of words in the same order (not
 * necessarily adjacent): the index pairs of the words they share. Its length
 * is the "order" test's run.
 */
function samePairs(s: readonly string[], q: readonly string[]): Array<[number, number]> {
  const n = s.length;
  const m = q.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = s[i] === q[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (s[i] === q[j]) pairs.push([i++, j++]);
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/**
 * Does `s` swap a word where `q` has another? Lined up on `pairs`
 * (samePairs), a gap after a shared word holds one or two words of `s`
 * and something else in `q` (one or two words between shared ones, anything
 * at the end), and at most one other word of `s` is new. An opening counts
 * the same way, one or two words against one or two; a longer one is a
 * paraphrase starting its own way.
 */
function swapsWord(s: readonly string[], q: readonly string[], pairs: ReadonlyArray<readonly [number, number]>): boolean {
  const n = s.length;
  const m = q.length;
  if (!pairs.length) return false;
  // Its new words past the opening: a swap is nearly all of them (a paraphrase that shares a
  // run of words is new almost throughout, and its last words differing from the quick line's is no swap).
  const [si, qj] = pairs[0];
  const fresh = n - pairs.length - si;
  // The opening swapped ("the staging server…" after "the production server…"): one or two
  // words before the first shared one, against one or two in the quick line, the rest shared both ways
  // (a quick line saying more between the shared words opened its own way: "our cost stays…").
  const qInside = pairs[pairs.length - 1][1] - qj + 1 - pairs.length;
  if (si >= 1 && si <= 2 && qj >= 1 && qj <= 2 && fresh <= 1 && qInside <= 1) return true;
  for (let k = 0; k < pairs.length; k++) {
    const [i, j] = pairs[k];
    const [ni, nj] = k + 1 < pairs.length ? pairs[k + 1] : [n, m];
    const sGap = ni - i - 1;
    const qGap = nj - j - 1;
    const last = k + 1 === pairs.length;
    if (sGap >= 1 && sGap <= 2 && qGap >= 1 && (last || qGap <= 2) && fresh - sGap <= 1) return true;
  }
  return false;
}

export interface Restatement {
  drop: boolean;
  /** Share of the sentence's content words already in the quick line that matched best. */
  share: number;
  /** Its longest same-order run against that line. */
  order: number;
  /** The quick line it restates (or came closest to). */
  against: string;
}

/** A negation, so "is running" and "is not running" are different claims. */
const NEGATION = /\b(?:not|no|never|none|nothing|nobody|nowhere|neither|nor|cannot|without)\b|n[’']t\b/i;
const negated = (text: string): boolean => NEGATION.test(text);

const MIN_WORDS = 3;
const SHARE = 0.6;
const ORDER_WORDS = 4;
const ORDER_SHARE = 0.3;

/**
 * The talker lines he has heard on a call since the main brain's last full
 * reply: what the repeat check and the main brain's note go by. Each line by
 * its call-record slot, so a barge-in trims it here as it trims the record
 * (the unheard rest stayed, and the next reply was told he had heard
 * it and had its own words of it dropped as already said).
 */
export class QuickHistory {
  private readonly lines = new Map<number, string>();
  /** A turn's line, as said or sent again (exact, or cut by the answer). */
  said(slot: number, text: string): void {
    if (text.trim()) this.lines.set(slot, text);
    else this.lines.delete(slot);
  }
  /** He cut into it: only the words he heard stay; none, and it is gone. */
  cut(slot: number, heard: string): void {
    if (!this.lines.has(slot)) return;
    if (heard.trim()) this.lines.set(slot, heard.trim());
    else this.lines.delete(slot);
  }
  list(): string[] {
    return [...this.lines.values()];
  }
}

/** What the main brain is told to write when the talker already said it all (index.ts talkerNote). */
export const NOTHING_NEW = "Nothing new.";
export const isNothingNew = (sentence: string): boolean => /^[\s*_(]*nothing (?:new|further|more)(?: to add)?[\s.!*_)]*$/i.test(sentence);

/** Lowercase letters and digits, one space between words: an exact duplicate, however punctuated. */
const normalized = (text: string): string => text.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Is `sentence` a restatement of any of `said` (the quick lines he heard)? */
export function restates(sentence: string, said: readonly string[]): Restatement {
  let best: Restatement = { drop: false, share: 0, order: 0, against: "" };
  // A question is never dropped unless the quick line asked exactly it (Michael: "Why?" after "Which branch?").
  if (/\?\s*$/.test(sentence)) {
    const key = normalized(sentence);
    const asked = said.find((l) => l.split(/(?<=[.!?])\s+/).some((q) => normalized(q) === key));
    return asked ? { drop: true, share: 0, order: 0, against: asked } : best;
  }
  const s = contentWords(sentence);
  if (s.length < MIN_WORDS) return best;
  const neg = negated(sentence);
  const numbers = s.filter((w) => /^\d/.test(w));
  for (const line of said) {
    const q = contentWords(line);
    if (!q.length) continue;
    const have = new Set(q);
    // The opposite claim, or a changed figure: new, whatever the overlap.
    if (negated(line) !== neg || (q.some((w) => /^\d/.test(w)) && numbers.some((n) => !have.has(n)))) continue;
    const share = s.filter((w) => have.has(w)).length / s.length;
    const pairs = samePairs(s, q);
    const order = pairs.length;
    // Mostly the quick line's own words, or its wording in order, but one swapped in its frame:
    // a different fact, kept, by either test.
    const drop = (share >= SHARE || (order >= ORDER_WORDS && order / s.length >= ORDER_SHARE)) && !swapsWord(s, q, pairs);
    if (drop || share > best.share) best = { drop, share: Math.round(share * 100) / 100, order, against: line };
    if (drop) break;
  }
  return best;
}

/** How much longer than its usual wait the reply may hold for the talker's line to be decided (on air or not). */
export const TALKER_DECIDE_EXTRA_MS = 3_000;

/**
 * When the held reply may go (index.ts holdUntil), and whether the talker's
 * line played. Released when the line's audio is all out or `waitMs` has
 * passed — but never before the line is decided (on air, or never will be:
 * a failed render, held back by the ladder), bounded by `waitMs` +
 * TALKER_DECIDE_EXTRA_MS. Still undecided at that cap, the line is abandoned
 * (`abandon`: it can never play late) and counts as unplayed. So at release
 * `played()` is known, and a line he never heard can be said by the reply
 * (a late render failure left the caller
 * with nothing).
 */
export function talkerHold(
  result: Promise<{ played: string | null; audioDone?: Promise<unknown> }>,
  waitMs: number,
  abandon: () => void = () => {},
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms).unref()),
): { ready: Promise<void>; played: () => boolean | null } {
  let played: boolean | null = null;
  const timeout = sleep(waitMs);
  // Boxed: a promise returned from then() would be awaited, and "decided" would wait for all of its audio.
  const decided = result.then(
    (r) => ((played = !!r.played), { audioDone: r.audioDone }),
    () => ((played = false), { audioDone: undefined }),
  );
  const cap = sleep(waitMs + TALKER_DECIDE_EXTRA_MS).then(() => {
    if (played === null) {
      played = false;
      abandon();
    }
    return { audioDone: undefined };
  });
  const ready = Promise.race([decided, cap]).then(({ audioDone }) => Promise.race([audioDone ?? Promise.resolve(), timeout]).then(() => undefined));
  return { ready, played: () => played };
}
