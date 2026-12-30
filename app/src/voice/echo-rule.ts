/* ============================================================
   echo-rule.ts — one echo rule for every door (voice step 3, plan item 5).

   Until now three rules decided "is that Michael's own voice coming back
   through the mic?", each its own way:
     app     (web/src/lib/barge.ts) the words playing AROUND the playback
             position, ≥60% of what was heard among them → not a barge-in;
     server  (ack-gate.ts looksLikeEcho) speech began while audio played, ≥3
             words, ≥80% in order against the WHOLE last reply, never a
             question or a directive → the utterance is dropped;
     phone   (phone/stream.ts) every word heard somewhere in the last 600
             characters said → not a barge-in.
   The same sentence could be echo on one door and the owner on another.

   Now one rule, the app's — the narrowest, because it compares only what was
   audible when he spoke (the playback-position window):

     his speech, from when it began to when it ended, against the words
     PLAYED from ECHO_BACK_S before it to ECHO_AHEAD_S after it; echo when
     at least ECHO_SHARE of his words are among them.

   No window, no echo: a sentence that repeats Michael's words a minute later
   is the owner. The app keeps its copy of the same function (it is a separate
   bundle); test/voice-echo-rule.test.ts runs both over one table.

   CALL_ECHO_RULE=old puts the server and the phone back on their old rules
   (the lever until step 4); every verdict where the two rules disagree is
   logged as numbers (`[echo] … rule=one … old=…`), which is the evidence for
   deleting the old ones.
   ============================================================ */

/** Played audio considered before his speech began (s). Same as the app. */
export const ECHO_BACK_S = 2.5;
/** …and after it ended (the wire and the speaker's buffer). Same as the app. */
export const ECHO_AHEAD_S = 0.5;
/** His speech longer than this counts as this long (the app's bound). */
export const ECHO_MAX_UTTERANCE_S = 8;
/** Share of his words found among the played ones that makes it echo. Same as the app's 0.6. */
export const ECHO_SHARE = 0.6;

/** Letters of any script (Hebrew too), vowel points and accents dropped: "שָׁלוֹם" is "שלום". */
const norm = (w: string): string =>
  w
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}']/gu, "");

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const say = (n: number): string[] =>
  n < 20 ? [ONES[n]] : n < 100 ? [TENS[Math.floor(n / 10)], ...(n % 10 ? [ONES[n % 10]] : [])] : [ONES[Math.floor(n / 100)], "hundred", ...(n % 100 ? say(n % 100) : [])];
/** A number or a clock time as it is said ("5:17" → five seventeen, "5:05" → five oh five), so a voice saying it matches the digits. */
const spoken = (raw: string): string[] => {
  const m = raw.match(/^\W*(\d{1,3})(?::(\d{2}))?\W*$/);
  if (!m) return [raw];
  const mins = m[2] === undefined || m[2] === "00" ? [] : m[2][0] === "0" ? ["oh", ...say(Number(m[2]))] : say(Number(m[2]));
  return [...say(Number(m[1])), ...mins];
};

/** Words as the rule compares them (the app's `wordsOf`). */
export function echoWords(text: string): string[] {
  return text.split(/\s+/).flatMap(spoken).map(norm).filter(Boolean);
}

/** The share of `heard`'s words that are among `played`'s (0 when either is empty). */
export function echoShare(heard: string, played: string): number {
  const h = echoWords(heard);
  if (!h.length) return 0;
  const said = new Set(echoWords(played));
  if (!said.size) return 0;
  return h.filter((w) => said.has(w)).length / h.length;
}

/** THE rule: most of what he said is what was playing (the app's `isEchoOf`). */
export function isEchoOf(heard: string, played: string): boolean {
  return echoShare(heard, played) >= ECHO_SHARE;
}

/**
 * A long stretch of the agent's own words, in her order: echo even when it
 * holds a directive or a question (the intake's protection is for a line of
 * his that reuses her words; her own 27-word answer replayed through the
 * speaker, "Start with the cleaning…", became a turn in a test). Her
 * order, not her vocabulary: runs of ECHO_VERBATIM_RUN or more
 * words, each found consecutively in what played and each after the last
 * (her phrases reordered into a question are his), must cover
 * ECHO_VERBATIM_COVER of what was heard.
 */
export const ECHO_VERBATIM_WORDS = 8;
export const ECHO_VERBATIM_RUN = 4;
export const ECHO_VERBATIM_COVER = 0.8;
export function isVerbatimEcho(heard: string, played: string): boolean {
  const h = echoWords(heard);
  if (h.length < ECHO_VERBATIM_WORDS) return false;
  const p = echoWords(played);
  /** The longest run of h from `i` found consecutively in p at or after `from`: its length and where it ends in p. */
  const runAt = (i: number, from: number): { k: number; end: number } => {
    let best = { k: 0, end: from };
    for (let j = from; j < p.length; j++) {
      let k = 0;
      while (i + k < h.length && j + k < p.length && h[i + k] === p[j + k]) k++;
      if (k > best.k) best = { k, end: j + k };
    }
    return best;
  };
  let covered = 0;
  let from = 0;
  for (let i = 0; i < h.length; ) {
    const r = runAt(i, from);
    if (r.k >= ECHO_VERBATIM_RUN) {
      covered += r.k;
      i += r.k;
      from = r.end;
    } else i++;
  }
  return covered / h.length >= ECHO_VERBATIM_COVER;
}

/** CALL_ECHO_RULE=old: the server and the phone back on their own rules. */
export function oldEchoRules(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.CALL_ECHO_RULE ?? "").trim().toLowerCase() === "old";
}

/** The window for speech from `startMs` lasting `utteranceSec`: [start - back, start + ahead]. */
export function echoWindow(utteranceSec: number): { backSec: number; aheadSec: number } {
  return { backSec: ECHO_BACK_S, aheadSec: Math.min(Math.max(0, utteranceSec), ECHO_MAX_UTTERANCE_S) + ECHO_AHEAD_S };
}

/** The line written when the rules disagree or the one rule says echo: numbers and tokens only, never the words. */
export function formatEchoVerdict(callId: string, where: string, one: boolean, old: boolean | null, share: number, words: number): string {
  return `[echo] ${callId} ${where} rule=one ${one ? "echo" : "not"}${old === null ? "" : ` old=${old ? "echo" : "not"}`} share=${share.toFixed(2)} words=${words}`;
}
