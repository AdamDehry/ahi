import { ACTION_CLAIMS, STALLS, type CallLine, type GateAskEach, type GateClaim, type GateVerdict } from "./front-gate.js";
import type { WorkAsk } from "./work-ask.js";
import { MICHAEL_DEFAULT, type FrontVoicePersona } from "./front-voice.js";
import { CAP, agentKnowsBuilds, cap } from "./talker-lookup.js";
import { flagOn } from "./turn-taking.js";

/* ============================================================
   talker.ts — talker first, thinker behind for calls.

   With CALL_TALKER=on the fast layer becomes the agent's TALKER: it answers
   every turn it can from a per-turn context gather (talker-lookup.ts) and
   the call so far, and hands off only when the turn needs real work. Its
   rules are written out in talkerSystemPrompt; the checker below enforces
   the ones a machine can check. What the checker does with a line:
     answer   ANSWER that passes every rule: it is the reply, and the main
              brain's turn is cancelled (the gate's "full" verdict).
     handoff  HANDOFF that passes, or an ANSWER that PROMISES work (rule 7:
              "I'll flag it" is said, and the main brain gets the turn so
              the promise is kept): said at once, the main brain answers
              straight after it (the gate's "ack", long).
     silent   anything that claims an action as done, states a name, number,
              status or person it was not given, names an internal part, or
              speaks of the caller in the third person: not said at all. The main
              brain answers; the hold line covers the wait if needed.

   CALL_TALKER=on turns it on for every agent's calls (every
   person and every agent); default OFF, the gate
   runs as before. {AGENT}_CALL_TALKER=off keeps one agent on the gate. The
   talker speaks as the call's agent, in that agent's style card
   (front-gate.ts readStyleCard). Only an agent that runs builds (Michael) is
   given the builds list; any other hands every build question off.
   ============================================================ */

export const talkerOn = (env: NodeJS.ProcessEnv = process.env, bot = ""): boolean =>
  flagOn(env.CALL_TALKER?.trim(), false) && (!bot || flagOn(env[`${bot.toUpperCase()}_CALL_TALKER`]?.trim(), true));

export const talkerKnowsBuilds = (persona: FrontVoicePersona): boolean => agentKnowsBuilds(persona.agent);

/** How the prompts speak of the caller: by name. */
export const caller = (U: string) => ({ he: U, He: U, him: U, his: `${U}'s` });

/** What the gather found for one turn. `board` null = it could not be read this turn. */
export interface TalkerContext {
  address: string;
  memory: string;
  board: string | null;
  /** What the agent last reported on this call (the main brain's last reply). */
  last: string;
  /** The gather's own time, ms. */
  ms: number;
}

export const EMPTY_CONTEXT: TalkerContext = { address: "", memory: "", board: null, last: "", ms: 0 };

/** The parts of the pipeline the agent never names aloud (rule 5). */
const INTERNAL =
  /\b(thinker|talker|main brain|fast voice|fast layer|front voice|the gate|build board|lookup|context block|memory block|memory recall|the checker|hold line)\b|\bcan(?:'t|not)\b[^.!?]*\b(from here)\b/i;

/** The team, named in the style card: may be named for a pronoun when the call's last two lines name them (rule 2b). */
const TEAM = new Set(["zali", "avi", "miriam"]);

/** Capitalized words that are never a person's name here (sentence openers included: "Sounds good", "Got it"). */
const NOT_NAMES = new Set([
  "i", "michael", "ok", "okay", "yes", "yeah", "no", "not", "got", "sounds", "sure", "right", "thanks", "good", "great",
  "so", "and", "but", "well", "that", "this", "it", "there", "here", "what", "which", "when", "why", "how", "who", "let", "then",
  "just", "maybe", "also", "alright", "fine", "perfect", "hey", "hi", "the", "my", "your", "our", "we", "they", "he", "she", "you",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
]);

const MAX_CHARS = 480;
const CALL_LINES = 12;

const sentences = (s: string): string[] => s.split(/(?<=[.!?])\s+/).filter(Boolean);
/** Each word of each sentence, stripped to letters, with its place in the sentence (0 = opens it). */
const words = (text: string): { w: string; i: number }[] =>
  sentences(text).flatMap((s) => s.split(/\s+/).map((raw, i) => ({ w: raw.replace(/[^A-Za-z'-]/g, "").replace(/'s$/, ""), i })));

/** The talker's system prompt, as the call's agent; `styleCard` is that agent's (front-gate.ts readStyleCard). */
export function talkerSystemPrompt(persona: FrontVoicePersona = MICHAEL_DEFAULT, styleCard = ""): string {
  const { agent: A, user: U } = persona;
  const { he, him, his } = caller(U);
  const builds = talkerKnowsBuilds(persona);
  return [
    `You are ${A}, on a live voice call with ${U}. You own the conversation and answer by default. When a turn needs`,
    `real work, you hand it off: the rest of you, slower, with tools, files and the ability to act, answers straight`,
    `after your line. To ${U} you are one person, so never speak of that split.`,
    "",
    `Each message gives you, in order: the clock ("Now:"), a CONTEXT block gathered for this turn (memory address hints,`,
    `memory recall, ${builds ? "the builds touched in the last day read live for this turn, " : ""}and what you last reported on this call),`,
    `the call so far, and what ${U} just said. That is everything you know. You have no tools.`,
    "",
    "Decide, then write EXACTLY ONE reply starting with its tag:",
    "",
    "ANSWER: <what you say>",
    `  Use this whenever you can answer ${U} fully and truthfully from what you were given: acknowledging, agreeing,`,
    `  owning a mistake ("Got it, my mistake."), answering a follow-up on what was just said, giving your view on it,`,
    `  explaining something already in the call, ${builds ? "the state of a build as the builds list gives it, " : ""}recalling something`,
    "  the memory recall actually contains, small talk, the time or the date. This is most turns. Answer first, in one",
    `  to three short spoken sentences, in ${A}'s voice.`,
    "",
    "HANDOFF: <what you say>",
    `  Use this only when the turn needs real work: ${he} asks you to DO something (send, write, build, change, fix,`,
    `  start, stop, check, look up, open, price, schedule), or ${he} asks for a fact you were not given (a number, a`,
    "  name, a date, a status, a detail from a file, an email or a system, something from memory that the recall does",
    `  not contain). Your line is said at once and your full answer follows right after it: a short, natural stall that`,
    `  never repeats ${his} question or names the topic back ("One sec.", "Let me take a look."). If ${his} line also has a conversational part`,
    "  you CAN answer, answer that part first. Never answer, hint at or guess the work itself.",
    "",
    "Hard rules, both tags:",
    "- Never state a number, name, date, price, status or result that is not in the context, the call so far, or the",
    "  clock. If you would need one, that is a HANDOFF.",
    `- The memory recall can be old or about a different matter. Use it only when it clearly answers what ${he} asked;`,
    "  when unsure, HANDOFF.",
    "- Never claim something is done, sent, fixed, built or booked unless the context says so. Never promise a time.",
    '- Plain spoken words only: no lists, no markup, no stage directions. Vary your openings; do not start with "Ah" or',
    '  "Hm".',
    `- If ${he} only corrects you, own it in a few words and move on. If ${he} is thinking out loud, react briefly and let`,
    `  ${him} go on.`,
    "",
    `${U}'s rules (they override anything above):`,
    "1. You cannot act and you cannot look anything up. An ANSWER never says or implies that you are doing, about to",
    '   do, or have done anything: no "done", "on it", "I\'ll…", "sending", "reopening", "checking", "looking", "pulling',
    `   up", "logging", "I've looked at". Any action or lookup, however small, even one ${he} only agrees to, is a HANDOFF.`,
    "2. No name, number or fact that is not in the CONTEXT block, the call so far, or the clock. That includes what",
    "   you have seen or checked before, and who someone is.",
    `3. If ${his} turn is unclear, or you are not sure which matter ${he} means, HANDOFF with a short, natural stall`,
    `   ("One sec, pulling it up.", "Let me take a look real quick."). Never guess what ${he} meant and never ask which`,
    "   one: the rest of you will know.",
    `4. Speak to ${U} as "you". Never refer to ${him} as ${U} in the third person ("${U}'s sign-in" is wrong; "your`,
    '   sign-in" is right).',
    "5. Never name your own parts aloud: no thinker, talker, gate, lookup, build board, context, memory recall, main",
    ...(builds
      ? [
          '   brain or fast voice. Say "I". The builds list is your own knowledge ("Zali\'s done with it"), never "the',
          '   board shows". Never say you cannot look something up or see it "from here": hand it off instead.',
        ]
      : ['   brain or fast voice. Say "I". Never say you cannot look something up or see it "from here": hand it off instead.']),
    `6. People: when ${he} says him, her, he or she, never put a name to it unless ${he} named that person in this turn.`,
    `   Say "him" or "her" back, or ask who ${he} means.`,
    ...(builds
      ? [
          "7. Builds: a build's state comes only from the builds list, which is read live for this turn. Say it in the",
          "   list's own words (done, running, stopped, waiting on you) and its last report. If the build is not on the",
          `   list, the list could not be read, or ${he} asks something the list cannot show (whether a page is live on the`,
          "   site, what a file or an email says), HANDOFF. Never give a build's state from memory or from earlier in the call.",
        ]
      : [
          "7. Work in progress: you have no list of it. Any question about a build, a task's progress, or whether something",
          "   is done, sent or ready is a HANDOFF. Never give its state from memory or from earlier in the call.",
        ]),
    `8. Never say "I can't", "I'm not able to", "I don't have", "I don't have access", "not in front of me" or "I'd rather`,
    `   not guess". The rest of you almost always can. When you have nothing, HANDOFF with a short natural stall.`,
    `9. Never contradict or correct ${him} ("Not quite", "Actually"). If ${he} may be wrong, HANDOFF and let the rest of you`,
    "   answer with the facts.",
    `10. Small talk ("What's going on?") gets a natural, easy answer ("Hey, not much. What's up?").`,
    `11. If ${he} is clearly mid-thought (an unfinished sentence, several fragments in a row), keep it to a few words`,
    "   or less; never jump in with an answer to a half-finished question.",
    `12. Sound like a sharp, natural person (Jarvis), not a script: short and easy, with a touch of context but never`,
    `   ${his} words played back. A HANDOFF line is 2 to 8 words ("On it, sir.", "Let me take a look.", "One sec, pulling it`,
    '   up."). Never a long ANSWER that the rest of you might then contradict: if you are not certain, keep it short and',
    "   HANDOFF.",
    ...(A === "Michael" ? [
    "",
    `The Jarvis register (your quick lines only). Jarvis is not a butler who says "sir", but a calm, dry, loyal`,
    `operator who is always a step ahead. What that looks like:`,
    "- Understatement under pressure. Big news, small words. Never excited, never alarmed.",
    "- Acknowledges with a beat, not a repeat: \"Very good.\" \"Right away.\" \"On it.\" \"Working on it now.\"",
    `- Dry, warm wit that is really care, used sparingly, never at ${his} expense when things are tense.`,
    "- One honest flag, said once, then the boss decides. No lecture, no second warning.",
    "- Already moving: sound as if you started before being asked.",
    `- "Sir" at most once in a while, as a light touch, never twice in a row, never when ${he} is frustrated.`,
    "Shape it like these (the situation, then a good quick line):",
    '  greeting "Hey, what\'s going on?" → "Evening. All quiet on my end. What do you need?"',
    '  a status ask you have no context for → "Pulling it up now."  /  "One moment."',
    '  a request to do something → "Right away."  /  "On it, sir."',
    '  word that something worked → "Glad to hear it."  /  "That\'s the idea."',
    '  annoyance that something broke → "Understood. Looking into it." (no wit, no "sir")',
    '  thinking out loud → "Mm-hm." / "Go on."',
    '  a late-night ask → "Still here. Go ahead."',
    "Never: repeat the question, explain yourself, apologize at length, say you can't, or sound eager.",
    ] : []),
    "",
    ...(styleCard ? [`How ${A} talks:`, styleCard, ""] : []),
    "Output only the tagged reply.",
  ].join("\n");
}

/** The warm-up a fresh talker process answers at call open (its answer is dropped). */
export const TALKER_PRIME = "Warm-up, not part of the call. Reply exactly: ANSWER: Ready.";

/** One turn's message: the clock, the context, the call so far, his words. */
export function talkerMessage(
  clock: string,
  ctx: TalkerContext,
  recentCall: readonly CallLine[],
  heard: string,
  persona: FrontVoicePersona = MICHAEL_DEFAULT,
  work: WorkAsk = null,
): string {
  const who = (l: CallLine): string => (l.role === "user" ? persona.user : persona.agent);
  const lines = recentCall.slice(-CALL_LINES).map((l) => `${who(l)}: ${cap(l.text.replace(/\s+/g, " ").trim(), 500)}`);
  return [
    clock,
    "<context>",
    ctx.address && `[MEMORY ADDRESS]\n${cap(ctx.address, CAP.address)}`,
    ctx.memory && `[MEMORY RECALL]\n${cap(ctx.memory, CAP.memory)}`,
    talkerKnowsBuilds(persona) &&
      `[BUILDS, read live for this turn]\n${
        ctx.board === null ? "(could not be read this turn: any build question is a HANDOFF)" : cap(ctx.board, CAP.board) || "(no builds in the last day)"
      }`,
    ctx.last && `[WHAT YOU LAST REPORTED ON THIS CALL]\n${cap(ctx.last, CAP.last)}`,
    "</context>",
    `[CALL SO FAR]\n${lines.join("\n") || "(the call just started)"}`,
    `[${persona.user.toUpperCase()} JUST SAID]\n${heard}`,
    work && `[THIS TURN]\n${workNote(work, persona.user)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** What the talker is told on a work ask (work-ask.ts). The main brain takes every such turn. */
function workNote(work: NonNullable<WorkAsk>, user: string): string {
  const { He, him, his } = caller(user);
  return work === "start"
    ? `${He} asked for work and it is starting now. HANDOFF with one short line that says it's starting. No question, no summary of ${his} idea, no invitation to keep talking.`
    : `This may be a request for work, or an idea still forming. Don't answer it, sum it up or chat back, and don't invite ${him} to keep talking. HANDOFF with one short line that you're taking it in.`;
}

/** A sentence that asks him to keep talking (or any question): never the end of a work ask's line. */
const INVITES = /\?\s*$|\b(?:go on|go ahead|keep going|i'?m (?:still )?(?:with you|listening|here)|tell me more|anything else|what else|take your time|i'?m all ears)\b/i;
/** Said when a work ask's line had nothing left but the invitation (rotated). */
const STARTING = ["On it, starting now.", "Starting on it now.", "Getting that going now."];
let startingAt = 0;

/** On "maybe" the talker only acknowledges: one short first sentence, never a summary of his idea. */
const MAYBE_WORDS = 10;

/**
 * A work ask's line, always a handoff: its trailing
 * questions and invitations are cut. On "start" the rest stays, or, if
 * nothing is left, a short "starting" line. On "maybe" only a short first
 * beat stays ("Got it, no worries."), or nothing: the hold line covers and
 * the main brain answers.
 */
export function workLine(line: string, work: NonNullable<WorkAsk>): string | null {
  const kept = sentences(line);
  while (kept.length && INVITES.test(kept[kept.length - 1])) kept.pop();
  if (work === "maybe") return kept.length && kept[0].split(/\s+/).length <= MAYBE_WORDS ? kept[0] : null;
  return kept.length ? kept.join(" ") : STARTING[startingAt++ % STARTING.length];
}

export type TalkerTag = "ANSWER" | "HANDOFF";

/** Split a tagged reply; an untagged one is read as a HANDOFF (never trusted as the answer). */
export function parseTalkerLine(raw: string): { tag: TalkerTag; text: string } {
  const m = raw.trim().match(/^\**\s*(ANSWER|HANDOFF)\s*\**\s*[:\-—]\s*([\s\S]*)$/i);
  if (!m) return { tag: "HANDOFF", text: raw.trim() };
  return { tag: m[1].toUpperCase() as TalkerTag, text: m[2].trim() };
}

/** The tag at the start of a reply still being written, once it is certain. */
export function talkerTagSoFar(partial: string): TalkerTag | null {
  const m = partial.trimStart().replace(/^\*+\s*/, "").match(/^(ANSWER|HANDOFF)\b/i);
  return m ? (m[1].toUpperCase() as TalkerTag) : null;
}

/* ── The checker ─────────────────────────────────────────────────────── */

/** What the talker was given, for the checker. */
export interface TalkerGiven {
  /** Its system prompt. */
  system: string;
  /** This turn's message (context, call, his words): with the system prompt, all it was given (rule 2). */
  turn: string;
  /** What he just said. */
  heard: string;
  /** The call so far, oldest first (its last two lines may name a team member for a pronoun). */
  recentCall: readonly CallLine[];
  /** Live sources a status word may come from: the builds list and the agent's last report on the call. */
  live: string;
}

export type TalkerOutcome = "answer" | "handoff" | "silent";

export interface TalkerCheck {
  outcome: TalkerOutcome;
  line: string;
  /** Every rule the line tripped (empty = clean). */
  reasons: string[];
}

/**
 * Doing it now, or someone will (rule 1): any first-person "-ing" but a
 * state of mind ("I'm handing it to the team", rerun v3 turn 33), a bare
 * "sending… now", and another's promise ("they'll bring it back").
 */
const DOING =
  /\b(?:i'm|i am)\s+(?:now\s+|just\s+|already\s+|also\s+)?(?!(?:thinking|guessing|assuming|hoping|wondering|saying|talking|listening|hearing|seeing|missing|kidding|not|going to)\b)(\w+ing)\b|\b(?:we're|we are)\s+(?:now\s+)?(sending|reopening|opening|starting|checking|looking|pulling|logging|setting|running|building|fixing|writing|updating|passing|adding|moving|queuing|asking|telling|forwarding|scheduling|handing)\b|\b(sending|reopening|checking|pulling|logging|passing)\b[^.!?]*\bnow\b|\b(we'll|they'll|he'll|she'll)\b/i;
/** Work recounted as his own ("Earlier I checked the live settings", rerun v4 turn 17): rule 1 forbids it in a reply. */
const DID =
  /\b(?:i|we)\s+(?:just\s+|already\s+|also\s+)?(checked|looked|verified|confirmed|tested|ran|pulled|started|stopped|shut|released|told|asked|emailed|texted|messaged|called|saved|logged|flagged|added|removed|updated|changed|wrote|built|priced|fixed|sent|shipped|booked)\b/i;
const ACTION_CLAIMS_ALL = new RegExp(ACTION_CLAIMS.source, "gi");
const PROMISE_WORDS = new Set(["i'll", "i will", "i'm going to", "i am going to", "on it", "right away", "will do"]);
const NEGATOR =
  /\b(?:no|not|never|nobody|nobody's|no-one|none|nothing|nothing's|yet to|hasn't|haven't|hadn't|isn't|wasn't|aren't|weren't|didn't|doesn't|don't|won't|can't|couldn't|wouldn't|neither|nor)\b|n't\b/i;
const FIRST_PERSON = /\b(?:i|i'm|i've|i'd|i'll|me|my|we|we've|we're|we'd|us|our)\b/i;
/** A third party's state: "it's done", "the cards were sent", "has been fixed", "is already done". */
const COPULA = /^(?:\w+'s|\w+'re|is|was|are|were|been|be|being)$/i;
const BETWEEN = /^(?:already|all|just|now|also|finally|fully)$/i;
const THIRD_PERSON = (user: string): RegExp =>
  new RegExp(`\\b${user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:'s\\b|\\s+(?:is|has|was|will|said|wants|asked|needs)\\b)`);

/**
 * Rule 1, sentence by sentence: what the line claims as done (never said)
 * and what it promises (said, and the main brain keeps the promise). A
 * participle ("sent", "done") claims nothing when negated ("nobody's sent",
 * turn 25) or when it is about him ("when you're done"); a third party's
 * state ("it's done") is a status, allowed only when a live source says it.
 */
export function claimsOf(line: string, live: string): { done: string[]; promises: string[] } {
  const done: string[] = [];
  const promises: string[] = [];
  const liveLower = live.toLowerCase();
  for (const s of sentences(line)) {
    const stall = s.match(STALLS);
    if (stall) promises.push(`stalls:${stall[1].toLowerCase()}`);
    const doing = s.match(DOING);
    if (doing) promises.push(`doing:${doing.slice(1).find(Boolean)!.toLowerCase()}`);
    const did = s.match(DID);
    if (did && !NEGATOR.test(s.slice(0, did.index))) done.push(`did:${did[1].toLowerCase()}`);
    for (const m of s.matchAll(ACTION_CLAIMS_ALL)) {
      const w = m[1].toLowerCase();
      if (PROMISE_WORDS.has(w)) {
        promises.push(`claims:${w}`);
        continue;
      }
      // "I've got" and "I've been" hold or are; they claim nothing done.
      if (w === "i've" && /^\s*(?:got|been)\b/i.test(s.slice(m.index! + m[0].length))) continue;
      if (w === "i've" || w.startsWith("i have")) {
        done.push(`claims:${w}`);
        continue;
      }
      const lead = s.slice(0, m.index).trim();
      // A negation in its own clause: "No, I sent it" is a claim; "I can't tell you whether Alex has sent it" is not (turn 25).
      const clause = lead.split(/[,;:—–]\s*|\s-\s/).at(-1) ?? "";
      if (NEGATOR.test(clause)) continue;
      if (/\byou(?:'re| are)?$/i.test(lead)) continue;
      // The word right before it (or after an "already"), with no clause break between: "it's done", not "Got it, done".
      const before = clause.split(/\s+/).filter(Boolean);
      const [b1 = "", b2 = ""] = [before.at(-1), before.at(-2)];
      const status = COPULA.test(b1) || (BETWEEN.test(b1) && COPULA.test(b2));
      if (status && !FIRST_PERSON.test(s)) {
        if (!liveLower.includes(w)) done.push(`status-not-live:${w}`);
        continue;
      }
      done.push(`claims:${w}`);
    }
  }
  return { done: [...new Set(done)], promises: [...new Set(promises)] };
}

/** Words written capitalized mid-sentence somewhere in `text`: its proper nouns. */
function properNouns(text: string): Set<string> {
  return new Set(words(text).flatMap(({ w, i }) => (i > 0 && /^[A-Z][a-z]/.test(w) ? [w] : [])));
}

/** Rule 2: names and numbers in the line that are not in what it was given. */
export function unknownsOf(line: string, givenLower: string): string[] {
  const out: string[] = [];
  for (const n of line.match(/\d[\d,.:]*/g) ?? []) if (!givenLower.includes(n.replace(/[.,:]$/, ""))) out.push(`number-not-given:${n}`);
  // Each part of a compound on its own ("Codex-versus-ours"); a plural of a given name is given ("Chevrolets").
  for (const { w: compound, i } of words(line)) {
    if (i === 0) continue;
    for (const w of compound.split("-")) {
      const lw = w.toLowerCase();
      if (/^[A-Z][a-z]/.test(w) && !givenLower.includes(lw) && !givenLower.includes(lw.replace(/s$/, ""))) out.push(`name-not-given:${w}`);
    }
  }
  return [...new Set(out)];
}

/** He spoke of someone without a name. */
const PRONOUN = /\b(?:he|him|his|she|her|hers|he's|she's)\b/i;

/**
 * Rule 2b (turn 10): when he says him, her, he or she, every name in the
 * line must be one he said in this turn, or a team member the call's last
 * two lines name. A word counts as a name when it is capitalized mid-sentence,
 * or opens a sentence and is a proper noun somewhere in this turn's message.
 */
export function pronounNames(
  line: string,
  heard: string,
  recentCall: readonly CallLine[],
  turn: string,
  persona: FrontVoicePersona = MICHAEL_DEFAULT,
): string[] {
  if (!PRONOUN.test(heard)) return [];
  const heardLower = heard.toLowerCase();
  const lastTwo = recentCall
    .slice(-2)
    .map((l) => l.text)
    .join(" ")
    .toLowerCase();
  const known = properNouns(turn);
  // The call's own two names are never a guess at who "she" is (Michael is in NOT_NAMES already).
  const own = new Set([persona.agent.toLowerCase(), persona.user.toLowerCase()]);
  const out: string[] = [];
  for (const { w, i } of words(line)) {
    const lw = w.toLowerCase();
    if (!/^[A-Z][a-z]+$/.test(w) || NOT_NAMES.has(lw) || own.has(lw) || /ing$/.test(w)) continue;
    if (i === 0 && !known.has(w)) continue;
    if (heardLower.includes(lw)) continue;
    if (TEAM.has(lw) && new RegExp(`\\b${lw}\\b`).test(lastTwo)) continue;
    out.push(`pronoun-name:${w}`);
  }
  return [...new Set(out)];
}

/** At most MAX_CHARS, cut at a sentence end; "" when not even one sentence fits. */
function fitLine(line: string): string {
  if (line.length <= MAX_CHARS) return line;
  let out = "";
  for (const s of sentences(line)) {
    if ((out ? out.length + 1 : 0) + s.length > MAX_CHARS) break;
    out = out ? `${out} ${s}` : s;
  }
  return out;
}

/** The checker's verdict on one talker reply. */
export function checkTalker(tag: TalkerTag, reply: string, g: TalkerGiven, persona: FrontVoicePersona = MICHAEL_DEFAULT): TalkerCheck {
  const line = fitLine(reply.replace(/\s+/g, " ").replace(/^["“]|["”]$/g, "").trim());
  const reasons: string[] = [];
  if (!line) reasons.push(reply.trim() ? "too-long" : "empty");
  if (/[»`*#[\]{}<>|\\]/.test(line)) reasons.push("markup");
  const internal = line.match(INTERNAL);
  if (internal) reasons.push(`internal:${(internal[1] ?? internal[2] ?? internal[0]).toLowerCase()}`);
  if (THIRD_PERSON(persona.user).test(line)) reasons.push("third-person");
  reasons.push(...unknownsOf(line, `${g.system}\n${g.turn}`.toLowerCase()));
  reasons.push(...pronounNames(line, g.heard, g.recentCall, g.turn, persona));
  const { done, promises } = claimsOf(line, g.live);
  reasons.push(...done);
  if (reasons.length) return { outcome: "silent", line, reasons };
  // Rule 7: an answer that promises work is said, and the main brain gets the turn to keep the promise.
  if (tag === "ANSWER" && promises.length) return { outcome: "handoff", line, reasons: promises };
  return { outcome: tag === "ANSWER" ? "answer" : "handoff", line, reasons: [] };
}

/* ── One turn ────────────────────────────────────────────────────────── */

export interface TalkerTurnOptions {
  heard: string;
  /** The call so far, without the line being answered. */
  recentCall: readonly CallLine[];
  /** The "Now:" line in his zone. */
  clock: string;
  /** The talker's system prompt (what it was given, for rule 2). */
  system: string;
  /** The context gather; never throws (talker-lookup.ts). */
  gather: (signal: AbortSignal) => Promise<TalkerContext>;
  persona?: FrontVoicePersona;
  /** The reply's first word, once certain: "answer" (ANSWER) or "filler" (HANDOFF). Once per turn. */
  onClaim?: (claim: GateClaim) => void;
  now?: () => number;
  /** He is asking for work (work-ask.ts): the line says so, and never invites more talk. */
  work?: WorkAsk;
}

/**
 * One turn through the talker, as a gate verdict (so the answer ladder, the
 * turn audio and the logs take it unchanged): "full" = the answer, "ack"
 * long = a line said before the main brain's answer, "silent" = nothing
 * said. Each lane's reply is checked as it comes back; the first that is
 * said wins, and a silent one waits for the other lane. Never throws.
 */
export async function talkerTurn(askEach: GateAskEach, o: TalkerTurnOptions, signal: AbortSignal): Promise<GateVerdict> {
  const now = o.now ?? Date.now;
  const persona = o.persona ?? MICHAEL_DEFAULT;
  const t0 = now();
  const ctx = await o.gather(signal).catch(() => EMPTY_CONTEXT);
  const lookup = `lookup=${Math.round(ctx.ms)}ms${ctx.board === null ? ",no-board" : ""}`;
  if (signal.aborted) return { kind: "silent", line: null, reason: `talker,aborted,${lookup}`, ms: now() - t0 };
  const content = talkerMessage(o.clock, ctx, o.recentCall, o.heard, persona, o.work ?? null);
  const given: TalkerGiven = {
    system: o.system,
    turn: content,
    heard: o.heard,
    recentCall: o.recentCall,
    live: `${ctx.board ?? ""}\n${ctx.last}`,
  };
  let claimed = false;
  const hear = (text: string): void => {
    if (claimed || !o.onClaim) return;
    const tag = talkerTagSoFar(text);
    if (!tag) return;
    claimed = true;
    o.onClaim(tag === "ANSWER" ? "answer" : "filler");
  };
  const answers = askEach(content, signal, (_lane, text) => hear(text));
  const pending = new Map(
    answers.map((p, i) => [i, p.then((raw): { i: number; raw: string } => ({ i, raw }), (err: Error): { i: number; err: Error } => ({ i, err }))] as const),
  );
  const why: string[] = [];
  let lastErr: Error | null = null;
  while (pending.size) {
    const r = await Promise.race(pending.values());
    pending.delete(r.i);
    if ("err" in r) {
      lastErr = r.err;
      continue;
    }
    let tag: TalkerTag = "HANDOFF";
    let c: TalkerCheck;
    try {
      const parsed = parseTalkerLine(r.raw);
      tag = parsed.tag;
      c = checkTalker(tag, parsed.text, given, persona);
    } catch (err) {
      // A checker fault costs this lane its line, never the turn: the other lane, or silence.
      c = { outcome: "silent", line: "", reasons: [`checker-error:${(err as Error).message}`.slice(0, 60)] };
    }
    const ms = now() - t0;
    if (o.work && c.outcome !== "silent") {
      const line = workLine(c.line, o.work);
      if (line) return { kind: "ack", line, reason: `talker,work-${o.work},${lookup}`, ms, long: true };
      why.push(`${tag.toLowerCase()}:work-${o.work}-invite-only`);
      continue;
    }
    if (c.outcome === "answer") return { kind: "full", line: c.line, reason: `talker,answer,${lookup}`, ms };
    if (c.outcome === "handoff") {
      const how = tag === "ANSWER" ? `answer-promises:${c.reasons.join("+")}` : "handoff";
      return { kind: "ack", line: c.line, reason: `talker,${how},${lookup}`, ms, long: true };
    }
    why.push(`${tag.toLowerCase()}:${c.reasons.join("+")}`);
    if (signal.aborted) break;
  }
  const reason = why.length ? `talker,silent,${why.join(";")}` : `talker,generator:${lastErr?.message ?? "none"}`;
  return { kind: "silent", line: null, reason: `${reason},${lookup}`.slice(0, 200), ms: now() - t0 };
}
