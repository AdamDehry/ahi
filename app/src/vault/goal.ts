/**
 * The goal at the top of Money, and the short list under it. Both are worked out from the ledger on every read:
 * what is left is always the accounts as they stand, never a figure kept beside them.
 */
import type { Bill } from "../bills.js";
import { nextDue } from "../bills.js";
import { counting } from "./picture.js";
import type { Account, Goal, Ledger, Owner } from "./types.js";

/** The pool a goal is about. Other people's money never counts toward it. */
export const MINE: Owner = "owner";
const DAY = 86_400_000;
const round = (n: number) => Math.round(n * 100) / 100;

export interface GoalView extends Goal {
  /** What the accounts add up to now, and how far that is from the target. */
  now: number;
  left: number;
  /** 0 to 100. */
  pct: number;
  /** Moved toward the goal this month; null until there is a figure from before the month to compare with. */
  month: number | null;
  since_start: number;
  /** What each month has to bring from here to make the date. */
  need: number | null;
  state: "done" | "pace" | "behind" | "early" | "open" | "past";
  /** Accounts that belong to it and have no known balance. */
  unknown: number;
}

export const counted = (l: Ledger, g: Goal): Account[] =>
  [...counting(l)].filter((a) => a.owner === MINE && !g.skip.includes(a.id) && (g.counts === "debts" ? a.kind === "liability" : a.kind === "asset" && a.subtype === "cash"));

/** What an account stood at at a moment: the last figure kept before it, or the first one ever kept. */
function stoodAt(l: Ledger, a: Account, at: string): number | null {
  const seen = l.snapshots.filter((s) => s.account_id === a.id && s.amount !== null).sort((x, y) => x.at.localeCompare(y.at));
  return (seen.filter((s) => s.at <= at).at(-1) ?? seen[0])?.amount ?? a.figure.amount;
}

export function goalView(l: Ledger, now: Date): GoalView | null {
  const g = l.goal;
  if (!g) return null;
  const list = counted(l, g), sum = (f: (a: Account) => number | null) => round(list.reduce((n, a) => n + (f(a) ?? 0), 0));
  const have = sum((a) => a.figure.amount), toward = (from: number, to: number) => round(g.counts === "debts" ? from - to : to - from);
  const left = Math.max(0, toward(have, g.target)), whole = Math.max(0, toward(g.start, g.target)), gone = toward(g.start, have);
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const known = l.snapshots.some((s) => s.at < now.toISOString() && list.some((a) => a.id === s.account_id));
  const month = known ? toward(sum((a) => stoodAt(l, a, first)), have) : null;
  const ahead = g.by ? (Date.parse(`${g.by}T23:59:59Z`) - now.getTime()) / (30.44 * DAY) : null, days = (now.getTime() - Date.parse(g.since)) / DAY;
  const need = ahead !== null && ahead > 0 ? round(left / Math.max(1, ahead)) : null;
  const state = left === 0 ? "done" : ahead === null ? "open" : ahead <= 0 ? "past" : days < 28 ? "early" : gone / (days / 30.44) >= need! ? "pace" : "behind";
  return {
    ...g, now: have, left, pct: whole ? Math.min(100, Math.max(0, Math.round((gone / whole) * 100))) : left === 0 ? 100 : 0,
    month, since_start: gone, need, state, unknown: list.filter((a) => a.figure.amount === null).length,
  };
}

export interface Suggestion {
  id: string;
  text: string;
  why: string;
  /** bank: a bill's own page. signin: a bank that dropped the connection. accounts: figures to bring up to date. ask: talk it over. */
  act: "bank" | "signin" | "accounts" | "ask";
  /** The bill or the connection it is about. */
  to: string | null;
  from: "michael" | "numbers";
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const monthOf = (now: Date) => now.toISOString().slice(0, 7);
const named = (a: Pick<Account, "institution" | "last4">) => (a.last4 ? `${a.institution} ending ${a.last4}` : a.institution);

/** At most four, the most pressing first. One he put away stays away until the month turns. */
export function suggestions(l: Ledger, bills: Bill[], now: Date, today: string, currency = "USD"): Suggestion[] {
  const out: Suggestion[] = [], add = (id: string, text: string, why: string, act: Suggestion["act"], to: string | null = null, from: Suggestion["from"] = "numbers") => void out.push({ id, text, why, act, to, from });
  for (const c of l.connections) if (c.status === "needs_relink") add(`signin-${c.id}`, `${c.institution} asks you to sign in again.`, "Its balances stay as they were until you do.", "signin", c.id);
  for (const b of bills) {
    const due = b.active && !b.autopay ? nextDue(b, today) : null, days = due ? Math.round((Date.parse(due) - Date.parse(today)) / DAY) : 99;
    if (days > 7 || b.paidFor === due) continue;
    add(`bill-${b.id}-${due}`, `${b.name}${b.amount === null ? "" : `, ${currency === "USD" ? usd(b.amount) : `${Math.round(b.amount).toLocaleString("en-US")} ${currency}`},`} is due ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}.`, b.link ? "It is not on autopay. Your bank opens on its own page." : "It is not on autopay, and it has no page to pay it from yet.", "bank", b.id);
  }
  for (const a of (l.advice ?? []).filter((x) => now.getTime() - Date.parse(x.at) < 10 * DAY)) add(a.id, a.text, a.why, "ask", null, "michael");
  const own = [...counting(l)].filter((a) => a.owner === MINE), owed = own.filter((a) => a.kind === "liability" && (a.figure.amount ?? 0) > 0);
  const worst = owed.filter((a) => a.apr_pct).sort((x, y) => y.apr_pct! - x.apr_pct! || y.figure.amount! - x.figure.amount!)[0];
  if (worst && worst.apr_pct! >= 8) add(`rate-${worst.id}`, `${named(worst)} costs about ${usd((worst.figure.amount! * worst.apr_pct!) / 1200)} a month in interest.`, `It charges ${worst.apr_pct}%, the most of anything you owe, so extra money goes furthest there.`, "ask", worst.id);
  const cash = own.filter((a) => a.kind === "asset" && a.subtype === "cash" && a.figure.amount !== null), have = cash.reduce((n, a) => n + a.figure.amount!, 0), mins = owed.reduce((n, a) => n + (a.min_payment ?? 0), 0);
  if (cash.length && mins > have) add("short", `This month's minimum payments come to ${usd(mins - have)} more than the cash in your accounts.`, `${usd(mins)} due, ${usd(have)} on hand.`, "ask");
  const old = own.filter((a) => a.figure.source !== "feed" && a.figure.as_of && now.getTime() - Date.parse(a.figure.as_of) > 45 * DAY).length;
  if (old) add("old", `${old === 1 ? "One balance is" : `${old} balances are`} more than 45 days old.`, "The goal is only as right as the balances under it.", "accounts");
  return out.filter((s) => l.quiet?.[s.id] !== monthOf(now)).slice(0, 4);
}
export const quietUntilNextMonth = (l: Ledger, id: string, now: Date): void => {
  // Only this month's are kept: last month's have run out.
  l.quiet = Object.fromEntries([...Object.entries(l.quiet ?? {}).filter(([, m]) => m === monthOf(now)), [id, monthOf(now)]]);
};
