/**
 * The go-ahead for a whole job: he told an agent to take it all the way, so publishing for it does not ask again.
 *
 * It takes two things, and an agent can make neither:
 *   his words   what he wrote or said to that same agent, found here in the gateway's own record. A quote that is
 *               not there is refused, so a file, a page, a builder or another agent cannot stand in for him.
 *   his hand    one yes on one card, with his fingerprint. Words name a job ("finish the new version"), never the
 *               repository or the site it goes to; that part comes from the agent, so he has to see it and agree.
 *
 * It covers publishing to exactly the places on that card, by that agent, until its end. Never money, never a
 * message, never a turn nobody sits with. New places are a new card. Every use is kept with it (gate.ts), he can
 * take it back at any time, and an agent can only end it.
 */
import type { AskRecord } from "./gate.js";
import { AppError } from "./kit.js";
import type { GoAhead } from "./shapes.js";

export interface Job {
  name: string;
  /** As scripts/ask-lines.mjs names them: `github:owner/repository`. */
  to: string[];
  /** What a place is called, where its name is not what tells it apart (Vercel). Only for reading. */
  names?: Record<string, string>;
  /** The whole of what he wrote or said, from the record. */
  said: HisWords;
  days: number;
  /** Set by his yes. */
  until?: string;
  ended?: { at: string; by: "him" | "agent" };
  /** Written down before it runs: that it was allowed, not how it went. `cut`: this is only the beginning of it. */
  uses: Array<{ at: string; title: string; detail: string; cut?: boolean }>;
}
export interface HisWords { text: string; at: string; how: "wrote" | "said" }
type JobRecord = AskRecord & { job: Job };

const DAY = 24 * 3_600_000;
const DAYS = 3, MOST_DAYS = 7, MOST_PLACES = 5;
/** Past this it is no longer one job: it asks again. */
const MOST_USES = 100;
/** How far back his words may be. */
export const WORDS_MS = 14 * DAY;
/** How long a job that is over is still shown, with what ran under it. */
const SHOWN_MS = 7 * DAY;
const PLACES: Array<[RegExp, (id: string, name?: string) => string]> = [
  [/^github:([\w.-]+\/[\w.-]+)$/, (n) => `The GitHub repository ${n}`],
  [/^vercel:(\w+\/prj_\w+)$/, (n, name) => (name ? `The website project ${name} on Vercel (${n})` : `The website project ${n} on Vercel`)],
  [/^supabase:([a-z0-9]+)$/, (n) => `The functions of the Supabase project ${n}`],
];
export function placeName(id: string, names?: Job["names"]): string | null {
  for (const [is, say] of PLACES) {
    const m = is.exec(id);
    if (m) return say(m[1], names?.[id]);
  }
  return null;
}

const flat = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The newest thing of his that holds this quote, word for word. */
export function findWords(said: HisWords[], quote: string, now: number): HisWords | null {
  const want = flat(quote);
  if (want.split(" ").length < 3) throw new AppError(400, "Quote at least three words of theirs, one after the other, exactly as they were written or said.");
  return said.filter((w) => now - Date.parse(w.at) < WORDS_MS && ` ${flat(w.text)} `.includes(` ${want} `)).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

/** What an agent asks for, checked. */
export function askedJob(b: Record<string, unknown>, said: () => HisWords[], now: number): Job {
  const name = typeof b.job === "string" ? b.job.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 80) throw new AppError(400, "Name the job in a few words.");
  const to = Array.isArray(b.to) ? [...new Set(b.to.map((x) => String(x).trim()).map((x) => (x.startsWith("vercel:") ? x : x.toLowerCase())))] : [];
  if (!to.length || to.length > MOST_PLACES || !to.every((t) => placeName(t))) throw new AppError(400, `Name one to ${MOST_PLACES} exact places it goes to: github:owner/repository, vercel:/the/project/folder or supabase:reference.`);
  const days = b.days === undefined ? DAYS : Number(b.days);
  if (!Number.isInteger(days) || days < 1 || days > MOST_DAYS) throw new AppError(400, `It can last one to ${MOST_DAYS} days.`);
  const words = findWords(said(), typeof b.words === "string" ? b.words : "", now);
  if (!words) throw new AppError(403, "Those words are not in the record of what they wrote or said to you in the last two weeks, so nothing was asked. Quote them exactly, or ask them in the conversation.");
  const given = (b.names ?? {}) as Record<string, unknown>, names = Object.fromEntries(to.flatMap((t) => (typeof given[t] === "string" && /^[\w.-]{1,100}$/.test(given[t]) ? [[t, given[t]]] : [])));
  return { name, to, ...(Object.keys(names).length ? { names } : {}), said: words, days, uses: [] };
}

export const isJob = (a: AskRecord): a is JobRecord => !!a.job;
const spent = (j: Job) => j.uses.length >= MOST_USES;
/** He gave it, nothing has ended it, and it is not used up. */
export const running = (a: AskRecord, now: number): a is JobRecord => isJob(a) && a.state === "yes" && !a.job.ended && !spent(a.job) && now < Date.parse(a.job.until ?? "");
/** It runs, or was over less than a week ago: it is shown, and kept. */
export const recent = (a: AskRecord, now: number): a is JobRecord => isJob(a) && a.state === "yes" && now - Date.parse(a.job.ended?.at ?? (spent(a.job) ? a.job.uses.at(-1)?.at : a.job.until) ?? "") < SHOWN_MS;
/** The cards that let this be published: one, or several of one and the same job that name all of it between them. None: it asks. */
export function covering(asks: AskRecord[], turn: { userId: string; bot: string }, where: string[], now: number): JobRecord[] {
  const its = asks.filter((a): a is JobRecord => running(a, now) && a.userId === turn.userId && a.bot === turn.bot);
  for (const key of new Set(where.length ? its.map((a) => a.key) : [])) {
    const job = its.filter((a) => a.key === key), whole = job.find((a) => where.every((w) => a.job.to.includes(w)));
    const first = whole ? [whole] : where.map((w) => job.find((a) => a.job.to.includes(w)));
    if (!first.every((a) => a !== undefined)) continue;
    let cards = [...new Set(first)];
    // One whose places the others have between them is not needed, and loses no use.
    for (const c of first) {
      const rest = cards.filter((a) => a !== c);
      if (where.every((w) => rest.some((a) => a.job.to.includes(w)))) cards = rest;
    }
    return cards;
  }
  return [];
}

/** What his card says, none of it the agent's to word but the job's name and what a Vercel project is called. The page draws the same from `job` in his own language (needs.tsx). */
export const jobCard = (j: Job): string => `It may put this live only in:\n${j.to.map((t) => `- ${placeName(t, j.names)}`).join("\n")}\n\nYou ${j.said.how}: “${j.said.text}”`;
export const jobGood = (j: Job): string => `Good for ${j.days === 1 ? "one day" : `${j.days} days`}, and you can take it back in Review. Money and messages to someone new still ask.`;

export const shown = (a: JobRecord, now: number): GoAhead => ({
  id: a.id, bot: a.bot, job: a.job.name, places: a.job.to.map((t) => placeName(t, a.job.names) ?? t), words: a.job.said.text, saidAt: a.job.said.at, until: a.job.until ?? a.at,
  live: running(a, now), ...(spent(a.job) ? { spent: true } : {}), ...(a.job.ended ? { ended: a.job.ended } : {}), uses: a.job.uses.slice().reverse(),
});
