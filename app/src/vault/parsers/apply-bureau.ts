/**
 * A parsed credit report meets the ledger. A line of a report becomes an account once, under the owner personally (a
 * consumer report is personal), with a "new_tradeline" flag so the owner can say whose it is. From then on that
 * account carries the line's mark, and only by that mark does a later report touch it: never by the creditor's name,
 * for one bank can hold a personal card, a business card and one closed years ago.
 *
 * A new line that looks like a debt that is here already is kept beside it and asked about (`like`); it is in no total
 * until the owner says. An older report changes nothing, a bank's own figure stays the bank's, and a balance the report
 * does not give stays what it was.
 */
import { raiseFlag } from "../drift.js";
import { sameBank } from "../link.js";
import { redact, safeDigest } from "../mask.js";
import type { Account, Ledger } from "../types.js";
import type { CreditReport, Tradeline } from "./credit-report.js";

export function subtypeFor(t: Tradeline): string {
  const a = (t.account_type ?? "").toLowerCase();
  if (a.includes("collection")) return "collection";
  if (a.includes("revolving")) return "credit_card";
  if (a.includes("lease")) return "vehicle_lease";
  if (a.includes("mortgage")) return "mortgage";
  if (a.includes("installment")) return "loan";
  return a.replace(/\s+/g, "_") || "unknown";
}

/** What a line is known by from one report to the next: all of it, and without the limit, which moves. */
const marksOf = (t: Tradeline): string[] => [t.fingerprint, ...(t.date_opened ? [`o-${safeDigest(`${t.creditor.replace(/[^A-Z0-9]/g, "").slice(0, 6)}|${t.date_opened}`).slice(0, 16)}`] : [])];
/** Is there anything on this line that tells it from another one of the same bank? Its name alone, or a limit many cards have, is no evidence. */
const provable = (t: Tradeline): boolean => !!t.date_opened || t.original_balance !== null;
/** A debt that may be this very one: the same bank by name, or the same kind with the same sum. */
function looksLike(ledger: Ledger, t: Tradeline, but: Set<string>): Account | null {
  const kind = subtypeFor(t), near = (a: Account) => Math.abs((a.figure.amount ?? Infinity) - t.balance!);
  return ledger.accounts
    .filter((a) => a.kind === "liability" && a.active && !a.left_at && !but.has(a.id) && (sameBank(t.creditor, a.institution) || (a.subtype === kind && near(a) <= Math.max(1, t.balance! / 100))))
    .sort((x, y) => near(x) - near(y))[0] ?? null;
}

export interface ApplyResult {
  updated: string[];
  created: string[];
  closed: string[];
  ignored: string[];
  /** Open lines the report gives no balance for. Nothing was put in for them. */
  unknown: string[];
}

let seq = 0;
function newId(now: Date): string {
  seq = (seq + 1) % 100000;
  return `acc-${now.getTime().toString(36)}b${seq.toString(36)}`;
}

function statusNote(t: Tradeline, bureau: string): string {
  const bits = [`${bureau} ${t.balance_updated ?? ""}`.trim()];
  if (t.status) bits.push(t.status);
  if (t.credit_limit) bits.push(`limit $${t.credit_limit.toLocaleString("en-US")}`);
  if (t.terms) bits.push(t.terms);
  if (t.date_opened) bits.push(`opened ${t.date_opened}`);
  if (t.past_due) bits.push(`past due $${t.past_due.toLocaleString("en-US")}`);
  if (t.late.worst) bits.push(`worst late mark ${t.late.worst}${t.late.last_late ? ` in ${t.late.last_late}` : ""}`);
  return redact(bits.join("; "));
}

export function applyBureau(ledger: Ledger, report: CreditReport, now: Date, enteredBy = `bureau:${report.bureau.toLowerCase()}`): ApplyResult {
  const res: ApplyResult = { updated: [], created: [], closed: [], ignored: [], unknown: [] };
  const at = now.toISOString();
  const asOf = (t: Tradeline) => t.balance_updated ?? report.generated_on ?? at.slice(0, 10);
  const figure = (t: Tradeline): Account["figure"] => ({ amount: t.balance, as_of: asOf(t), source: "bureau", confidence: "high", entered_by: enteredBy, entered_at: at });
  // A mark that two lines of this report share tells neither of them apart.
  const seen = new Map<string, number>();
  for (const m of report.tradelines.flatMap(marksOf)) seen.set(m, (seen.get(m) ?? 0) + 1);
  const mine = new Set<string>();
  // An account made by an earlier version carries its mark only on the flag it was announced with.
  const bears = (a: Account, m: string) => !!a.lines?.includes(m) || ledger.flags.some((f) => f.account_id === a.id && f.key === `new_tradeline:${m}`);

  for (const t of report.tradelines) {
    // The day alone does not make two loans of one bank one: where what they began with is known of both, that has to agree.
    const carries = (a: Account, m: string) => bears(a, m) && (m === t.fingerprint || a.original === undefined || t.original_balance === null || a.original === t.original_balance);
    const marks = marksOf(t), sure = marks.filter((m) => seen.get(m) === 1), holders = (m: string) => ledger.accounts.filter((a) => !mine.has(a.id) && carries(a, m));
    const known = provable(t) ? marks.map((m) => holders(m)[0]).find((a) => !!a) : undefined;
    if (!provable(t)) {
      // Nothing says which one it is. The same sum under the same name is taken as here already; it changes, closes and zeroes nothing.
      const here = ledger.accounts.find((a) => !mine.has(a.id) && a.active && carries(a, t.fingerprint) && (t.balance === null || Math.abs((a.figure.amount ?? Infinity) - t.balance) <= 1));
      if (here) {
        mine.add(here.id);
        res.ignored.push(t.creditor);
        continue;
      }
    }
    if (known) {
      mine.add(known.id);
      // Known only by a mark that one line of this report and one account here have.
      if (!sure.some((m) => { const h = ledger.accounts.filter((a) => carries(a, m)); return h.length === 1 && h[0] === known; })) {
        res.ignored.push(t.creditor);
        continue;
      }
      known.lines = [...new Set([...(known.lines ?? []), ...sure])];
      if (t.original_balance !== null) known.original ??= t.original_balance;
      const note = statusNote(t, report.bureau), newer = !known.figure.as_of || asOf(t) >= known.figure.as_of;
      if (!known.note?.includes(note)) known.note = [known.note, note].filter(Boolean).join(" · ");
      if (!newer || known.connection_id || t.balance === null) {
        res.ignored.push(t.creditor);
        continue;
      }
      known.figure = figure(t);
      if (t.monthly_payment !== null) known.min_payment = t.monthly_payment;
      // Closed with nothing owed: over. Closed and owed (a charge-off): the debt is real.
      known.active = t.open_closed !== "closed" || t.balance > 0;
      known.updated_at = at;
      (known.active ? res.updated : res.closed).push(known.id);
      continue;
    }
    if (t.balance === null && t.open_closed === "open") res.unknown.push(t.creditor);
    if ((t.balance ?? 0) <= 0) {
      res.ignored.push(t.creditor);
      continue;
    }
    const like = looksLike(ledger, t, mine);
    const acc: Account = {
      id: newId(now),
      owner: "owner",
      owner_label: "the owner (personal) — from a consumer credit report",
      shared_with: [],
      split: null,
      kind: "liability",
      subtype: subtypeFor(t),
      institution: redact(t.original_creditor ? `${t.creditor} (for ${t.original_creditor})` : t.creditor),
      last4: null,
      figure: figure(t),
      ...(like ? { like: like.id } : {}),
      lines: marks,
      ...(t.original_balance !== null ? { original: t.original_balance } : {}),
      apr_pct: null,
      apr_text: null,
      min_payment: t.monthly_payment,
      secured_by: null,
      source_path: null,
      note: statusNote(t, report.bureau),
      connection_id: null,
      provider_account_id: null,
      active: true,
      created_at: at,
      updated_at: at,
      has_secret_number: false,
    };
    ledger.accounts.push(acc);
    mine.add(acc.id);
    res.created.push(acc.id);
    raiseFlag(ledger, now, {
      kind: "new_tradeline",
      account_id: acc.id,
      owner: "owner",
      key: `new_tradeline:${t.fingerprint}`,
      title: `${t.creditor} is on your ${report.bureau} report`,
      detail: `Balance $${Math.round(t.balance ?? 0).toLocaleString("en-US")} as of ${asOf(t)}. ${like ? `It looks the same as ${like.institution}, so it is in no total until you say if it is.` : "It was not here, so it was added as yours. Open it to say whose it is."}`,
    });
  }
  return res;
}
