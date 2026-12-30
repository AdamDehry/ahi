/**
 * A line in an agent's reply (`[[bill: …]]`) that does something here is held to the conversation's setting like any
 * step of its turn, on every road a reply takes: the app, a call, the glasses, an older page, Telegram, a routine.
 *
 *   changes something:  bill (add, change, remove) · studio_job (starts work, and may cost credits)
 *                       Only look: refused, and it says so. Ask first: a card, and it runs on his yes. Act: it goes.
 *   only shows him:     send_file · search_images, search_web · studio_decision — in every setting: a file, a card of
 *                       results or a choice lands in his own chat, and nothing of his is changed.
 *   asks him:           needs_yes — a brain that could only read offers the whole job; the card is the question.
 *
 * The vault has no such line: an agent reaches it with a command, which passes the check in front of every step.
 */
import type { Perm } from "./app-next/shapes.js";

export type LineKind = "bill" | "studio_job";
/** `was`: what it changes, as it stood when he was asked: another by now, and the yes was not for this. */
export interface HeldLine { kind: LineKind; raw: string; was?: string }
export interface LineOpts { userId: string; admin?: boolean; bot: string; /** What the turn that wrote the reply was allowed. Absent: what the conversation is set to. */ may?: { perm: Perm; /** On his yes to the whole job. */ approved?: boolean } }
export interface LineGate {
  perm(userId: string, bot: string): Perm;
  offer(userId: string, bot: string, title: string, detail: string, line: HeldLine): void;
  /** The screens he has open cannot show a card. */
  older(userId: string): boolean;
}
let gate: LineGate | null = null;
export const setLineGate = (g: LineGate | null): void => void (gate = g);

const FREE: Record<Perm, number> = { look: 0, ask: 1, act: 2 };
/** What such a line may do: never more than the turn was allowed, nor than the conversation is set to now. Without the check nothing changes. */
export function lineMay(o: LineOpts): Perm {
  if (!gate) return "look";
  const now = gate.perm(o.userId, o.bot), then = o.may?.perm ?? now;
  if (now === "look") return "look";
  if (o.may?.approved) return "act";
  return FREE[then] < FREE[now] ? then : now;
}
export const offerLine = (o: LineOpts, title: string, detail: string, line: HeldLine): void => gate?.offer(o.userId, o.bot, title, detail, line);

const HEBREW = /[\u0590-\u05ff]/;
const SAID: Record<LineKind, Record<"look" | "ask" | "bad", [string, string]>> = {
  bill: {
    look: ["Nothing was changed in your bills: this conversation is set to Only look.", "שום דבר לא השתנה ברשימת החשבונות: השיחה הזאת מוגדרת רק להסתכל."],
    ask: ["The change to your bills waits for your yes.", "השינוי ברשימת החשבונות מחכה לאישור שלכם."],
    bad: ["The change to your bills could not be read, so nothing was changed.", "לא היה אפשר לקרוא את השינוי בחשבונות, ולכן שום דבר לא השתנה."],
  },
  studio_job: {
    look: ["The Studio job was not started: this conversation is set to Only look.", "העבודה בסטודיו לא התחילה: השיחה הזאת מוגדרת רק להסתכל."],
    ask: ["The Studio job starts once you say yes.", "העבודה בסטודיו תתחיל אחרי האישור שלכם."],
    bad: ["The Studio job could not be read, so it was not started.", "לא היה אפשר לקרוא את העבודה לסטודיו, ולכן היא לא התחילה."],
  },
};
const IN_NEW: [string, string] = ["You can give it in the new view.", "אפשר לתת אותו בתצוגה החדשה."];
/** The reply with what became of its line, in the language it is written in. */
export function withWord(reply: string, kind: LineKind, what: "look" | "ask" | "bad", o: LineOpts): string {
  const he = HEBREW.test(reply) ? 1 : 0;
  return [reply.trim(), [SAID[kind][what][he], ...(what === "ask" && gate?.older(o.userId) ? [IN_NEW[he]] : [])].join(" ")].filter(Boolean).join("\n\n");
}
/** Told to the agent before it writes, so that it does not say it is done. */
export const lineHint = (perm: Perm): string => (perm === "act" ? "" : perm === "look"
  ? "This conversation is set to Only look: a line in your reply that changes something ([[bill: …]], [[studio_job: …]]) does nothing now. Write none, and say that it can be switched in the message box."
  : "This conversation is set to Ask first: a line in your reply that changes something ([[bill: …]], [[studio_job: …]]) becomes a card and happens only on their yes. Say what waits for their yes, never that it is done.");
