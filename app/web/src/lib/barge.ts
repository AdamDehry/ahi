/* ============================================================
   barge.ts — barge-in only on real speech.

   Until now a reply was cut the moment the mic heard ~200 ms of energy above
   0.02 RMS, and again whenever ANY utterance committed — a cough, a TV, a
   one-word "awesome" — and the reply in the speaker was gone,
   though nobody had interrupted it.

   Now:
     - mic ENERGY only ducks the reply (lowers it) for a moment: instant
       feedback, nothing lost. If nothing confirms speech, it comes back up;
     - a CUT needs the recognizer to confirm words while Michael is audible:
       two or more words, or one stop word ("wait", "stop"), that are neither
       a backchannel ("okay", "awesome", "mm hmm") nor Michael's own words
       coming back through the mic (echo);
     - a committed utterance no longer cuts anything by itself; the gateway's
       "voice-thinking" (a real turn is starting) does. A silent
       acknowledgement leaves the reply playing.
   ============================================================ */

/** Duck level while unconfirmed energy is on the mic. */
export const DUCK_GAIN = 0.3;
/** How long energy alone may hold the duck before the reply comes back up. */
export const DUCK_HOLD_MS = 1500;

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

export function wordsOf(text: string): string[] {
  return text.split(/\s+/).flatMap(spoken).map(norm).filter(Boolean);
}

/** Backchannel words: alone or together, they acknowledge — they never take the floor. */
const BACKCHANNEL = new Set([
  "ok", "okay", "kay", "k", "alright", "right", "yeah", "yep", "yup", "yes", "sure", "mhm", "mm", "mmm", "hmm",
  "hm", "uh", "huh", "um", "ah", "oh", "wow", "cool", "nice", "great", "awesome", "amazing", "perfect", "sweet",
  "good", "got", "it", "gotcha", "true", "exactly", "totally", "interesting", "love", "thanks", "thank", "you",
  "makes", "sense", "i", "see", "fair", "enough", "nice", "word", "bet", "copy", "that", "indeed", "definitely",
]);

/** One of these alone is enough to take the floor. */
const STOP_WORDS = new Set(["stop", "wait", "hold", "hang", "pause", "no", "nope", "sorry", "actually", "michael", "miriam", "hey", "listen", "excuse"]);

/** Every word is a backchannel ("okay cool", "mm hmm", "got it, thanks"). */
export function isBackchannel(text: string): boolean {
  const w = wordsOf(text);
  return w.length > 0 && w.every((x) => BACKCHANNEL.has(x));
}

/**
 * Michael's own words coming back through the mic: most of what was heard
 * appears in what he is saying. THE echo rule for every door since voice
 * step 3 — the gateway's copy is src/voice/echo-rule.ts (same words, same
 * 0.6), held equal by test/voice-echo-rule.test.ts. Change both or neither.
 */
export function isEchoOf(heard: string, agentText: string): boolean {
  const h = wordsOf(heard);
  if (!h.length) return false;
  const said = new Set(wordsOf(agentText));
  if (!said.size) return false;
  const inSaid = h.filter((w) => said.has(w)).length;
  return inSaid / h.length >= 0.6;
}

/** Does this recognizer text confirm that the owner is really talking over the reply? */
export function confirmsBargeIn(heard: string, agentText: string): boolean {
  const w = wordsOf(heard);
  if (!w.length) return false; // noise: energy without words
  if (isEchoOf(heard, agentText)) return false;
  if (w.some((x) => STOP_WORDS.has(x)) && !isEchoOf(heard, agentText)) return true;
  if (isBackchannel(heard)) return false;
  return w.length >= 2;
}
