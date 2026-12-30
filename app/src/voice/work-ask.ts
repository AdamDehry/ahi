/* ============================================================
   work-ask.ts — is he asking for work on this turn? (from live
   call: the talker carried the Puzzle Desk exchange alone, chatting back
   "Got it. So the goal is…" while he was describing a build, and nothing
   ran until he said "I want you to actually work on this right now".)

   The main brain always gets the turn and makes the real call (explicit
   and complete → start now; big or still forming → name what is missing
   and ask if there is more). This cheap check only decides two things the
   gateway must know before the main brain answers:
     "start"  explicit and complete — an approval ("yeah, go ahead"), a clear
              task, or any ask with "now": the main brain starts at once,
              without waiting for the talker, and the talker says it's starting;
     "maybe"  it looks like work but may still be forming (a build or idea
              described, an ask he negated or left mid-thought, a long
              pour-out): the talker must not chat back or invite more;
     null     conversation.
   ============================================================ */

export type WorkAsk = "start" | "maybe" | null;

const VERB =
  "(?:do|write|build|start|send|check|put|line|make|create|fix|update|run|draft|schedule|add|remove|pull|print|go through|compare|" +
  "look into|find|file|submit|book|set up|price|publish|ship|deploy|work on|handle|prepare|email|text|move|clean|delete|rename|" +
  "install|turn on|turn off|give (?:him|her|them|zali|avi)|have him|have her|tell (?:him|her|zali|avi)|get (?:it|that|this) done|write up|sort out)";
/** "yeah, go ahead" — an approval, alone or leading the turn. */
const APPROVAL =
  /^(?:(?:yes|yeah|yep|yup|ok(?:ay)?|sure|alright|all right|perfect|great|good|cool)\b[\s,.!]*)*(?:please |just )?(?:go ahead|do it|do that|do this|go for it|let'?s do it|let'?s go|ship it|send it|run it|start it|get it done|make it happen)\b/i;
/** An ask: "I want you to …", "can you …", "go ahead and …", or a sentence that opens with the verb. */
const ASK = new RegExp(
  `(?:\\b(?:i (?:want|need) you to|i'?d like you to|can you|could you|would you|please|go ahead and|let'?s)\\s+(?:(?:actually|just|also|really|now)\\s+)*${VERB}\\b|` +
    `(?:^|[.!?]\\s+)(?:(?:okay|ok|so|and|now|then|also|yeah|just|by the way|i mean)[,\\s]+)*${VERB}\\b)`,
  "i",
);
const NOW = /\b(?:right now|now|immediately|right away|asap|ready to start)\b/i;
/** He said not to, or not yet. */
const NEGATED = /\b(?:don'?t (?:want|start|do|build|send|write|work)|do not|not (?:yet|now)|just yet|hold off|never ?mind|no need)\b/i;
/** A build or idea being described, not yet asked for. */
const FORMING = /\b(?:we (?:could |should |can |will |would )?(?:create|build|make|set up)|we'?ll (?:create|build|schedule)|build(?:ing)? something|the (?:real )?idea is|i want to build|i have an idea)\b/i;
/** Left mid-thought: ends on a joining word, or with no end at all. */
const UNFINISHED = /(?:\b(?:and|but|so|or|because|like|then|also|plus|if|when|that|which|the|a|to|of|for|with|in|on|about|into)|,)\s*$/i;
/** A long pour-out is still forming unless it says "now". */
const LONG_WORDS = 120;

export function workAsk(heard: string): WorkAsk {
  const text = heard.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const asks = ASK.test(text);
  const forming = FORMING.test(text);
  if (NEGATED.test(text)) return asks || forming ? "maybe" : null;
  if (APPROVAL.test(text)) return "start";
  if (asks && NOW.test(text)) return "start";
  if (asks) return forming || UNFINISHED.test(text) || text.split(" ").length > LONG_WORDS ? "maybe" : "start";
  return forming ? "maybe" : null;
}
