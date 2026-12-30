/**
 * The picture: what the Vault tab shows and what Michael reads. Derived from
 * the ledger on every call, never stored. Everything in it is already masked
 * (the ledger holds last4 at most). Owners stay apart, but for one figure: `stand`, his own and his businesses
 * together, for the Overview and nowhere else.
 */
import { over } from "./link.js";
import { lookThrough, netPerOwner, round2, type LookThrough, type NettableLine, type Netted } from "./owners.js";
import { OWNERS, OWNER_LABELS, type Account, type Flag, type Item, type Ledger, type Owner, type SourceKind } from "./types.js";

export interface PictureAccount {
  id: string;
  owner: Owner;
  shared_with: Owner[];
  kind: Account["kind"];
  subtype: string;
  institution: string;
  last4: string | null;
  amount: number | null;
  as_of: string | null;
  source: SourceKind;
  confidence: Account["figure"]["confidence"];
  entered_by: string;
  apr_pct: number | null;
  apr_text: string | null;
  min_payment: number | null;
  secured_by: string | null;
  note: string | null;
  active: boolean;
  connected: boolean;
  /** Its bank was disconnected: the last figure is kept, and counts in no total. */
  disconnected: boolean;
  /** The same, but its bank is connected: the bank itself stopped giving this one. */
  left: boolean;
  /** Its bank left it out of the last answer; it still counts, at its last figure. */
  omitted: boolean;
  has_secret_number: boolean;
  /** Days since as_of, or null. */
  age_days: number | null;
  stale: boolean;
  /** Its own currency when that is not dollars; then it is in no total. */
  currency: string | null;
  /** The one here that it looks the same as, while he has not said if it is. */
  like: { id: string; name: string; last4: string | null; owner: Owner } | null;
  /** For that reason it is in no total: the other one is. */
  waits: boolean;
}

export interface PictureItem {
  id: string;
  owner: Owner;
  shared_with: Owner[];
  split: Item["split"];
  kind: Item["kind"];
  side: Item["side"];
  name: string;
  amount: number | null;
  as_of: string | null;
  source: SourceKind;
  confidence: Item["figure"]["confidence"];
  entered_by: string;
  entered_at: string;
  note: string | null;
  age_days: number | null;
}

export interface OwnerGroup {
  owner: Owner;
  label: string;
  accounts: PictureAccount[];
  items: PictureItem[];
  totals: Netted;
}

export interface ExpensiveDebt {
  id: string;
  owner: Owner;
  institution: string;
  last4: string | null;
  amount: number | null;
  apr_pct: number;
  /** amount × apr, when both known. */
  interest_per_year: number | null;
}

export interface CashFlow {
  /** Sum of known minimum payments across liabilities (the next 30 days: every monthly minimum is due once). */
  minimums_30d: number;
  minimums_counted: number;
  minimums_unknown: number;
  /** Cash across every cash account, all owners, listed per owner — never summed across owners. */
  cash_by_owner: Partial<Record<Owner, number>>;
  /** Per owner: minimums due minus that owner's cash. Positive = pressure. */
  pressure_by_owner: Partial<Record<Owner, { minimums: number; cash: number; shortfall: number }>>;
}

/** One line of where he stands: cash, debts and what is between them. `pct`: the part of it that is his. */
interface StandLine { owner: Owner; label: string; pct: number; have: number; owe: number; net: number; /** Accounts without a figure. */ unknown: number }
export interface Stand {
  have: number;
  owe: number;
  net: number;
  lines: StandLine[];
  /** Everyone else's money, and accounts nobody has placed yet: shown, never added. */
  apart: StandLine[];
  /** Houses, cars, investments: his too, and not cash. */
  other: number;
  /** A card or a loan that a bank reports. "none": no debt is in at all. */
  debts: "bank" | "typed" | "none";
}

export interface Picture {
  now: string;
  owners: OwnerGroup[];
  /** the owner's own pool only. */
  owner: Netted;
  /** The one labelled exception: the owner + his documented share of entities. */
  owner_look_through: LookThrough;
  expensive_debts: ExpensiveDebt[];
  cash_flow: CashFlow;
  stand: Stand;
  flags: Flag[];
  connections: Array<{ id: string; provider: string; institution: string; owner: Owner; status: string; last_refresh_at: string | null; last_refresh_ok: boolean | null; accounts: number }>;
  staleness: { oldest_as_of: string | null; newest_as_of: string | null; stale_count: number; total_known: number };
  seed: Ledger["seed"];
  locked: false;
}

const DAY = 86_400_000;

export function ageDays(asOf: string | null, now: Date): number | null {
  if (!asOf) return null;
  const t = Date.parse(`${asOf}T12:00:00Z`);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY));
}

export function isStale(source: SourceKind, age: number | null, staleDays: Ledger["settings"]["stale_days"]): boolean {
  if (age === null) return true;
  const limit = staleDays[source] || 0;
  return limit > 0 ? age > limit : age > 45;
}

function toLine(a: { owner: Owner; split: Account["split"] }, side: NettableLine["side"], amount: number | null): NettableLine {
  return { owner: a.owner, side, amount, split: a.split };
}

/** Which accounts a dollar total may take, for every total there is: one that is here, in dollars, and not the same as another that counts, as far as he has said. */
export function counting(ledger: Ledger): Set<Account> {
  const live = new Set(ledger.connections.filter((c) => c.status !== "disconnected").map((c) => c.id));
  const here = new Map(ledger.accounts.filter((a) => a.active && !a.left_at && !a.currency && (!a.connection_id || live.has(a.connection_id))).map((a) => [a.id, a] as const));
  // Two that point at each other: the older one counts.
  const waits = (a: Account) => {
    const b = here.get(a.like ?? "");
    return !!b && (b.like !== a.id || a.created_at >= b.created_at);
  };
  return new Set([...here.values()].filter((a) => !waits(a)));
}

export function derivePicture(ledger: Ledger, now: Date): Picture {
  const staleDays = ledger.settings.stale_days;
  // "Connected" means a live connection still feeds it; after Disconnect the figure is a saved snapshot.
  const liveConnections = new Set(ledger.connections.filter((c) => c.status !== "disconnected").map((c) => c.id));
  const fed = (a: Account) => !!a.connection_id && liveConnections.has(a.connection_id), off = (a: Account) => !!a.left_at || (!!a.connection_id && !fed(a)), inTotals = counting(ledger), counted = [...inTotals];
  const accounts: PictureAccount[] = ledger.accounts.map((a) => {
    const age = ageDays(a.figure.as_of, now);
    return {
      id: a.id,
      owner: a.owner,
      shared_with: a.shared_with,
      kind: a.kind,
      subtype: a.subtype,
      institution: a.institution,
      last4: a.last4,
      amount: a.figure.amount,
      as_of: a.figure.as_of,
      source: a.figure.source,
      confidence: a.figure.confidence,
      entered_by: a.figure.entered_by,
      apr_pct: a.apr_pct,
      apr_text: a.apr_text,
      min_payment: a.min_payment,
      secured_by: a.secured_by,
      note: a.note,
      active: a.active,
      connected: fed(a) && !a.left_at,
      left: fed(a) && !!a.left_at,
      omitted: fed(a) && !!a.omitted_at,
      disconnected: off(a),
      has_secret_number: a.has_secret_number,
      age_days: age,
      stale: isStale(a.figure.source, age, staleDays),
      currency: a.currency ?? null,
      like: likeOf(ledger, a),
      waits: !!a.like && a.active && !off(a) && !a.currency && !inTotals.has(a),
    };
  });
  const items: PictureItem[] = ledger.items.map((i) => ({
    id: i.id,
    owner: i.owner,
    shared_with: i.shared_with,
    split: i.split,
    kind: i.kind,
    side: i.side,
    name: i.name,
    amount: i.figure.amount,
    as_of: i.figure.as_of,
    source: i.figure.source,
    confidence: i.figure.confidence,
    entered_by: i.figure.entered_by,
    entered_at: i.figure.entered_at,
    note: i.note,
    age_days: ageDays(i.figure.as_of, now),
  }));

  const lines: NettableLine[] = [
    ...counted.map((a) => toLine(a, a.kind === "asset" ? "asset" : a.kind === "liability" ? "liability" : "contingent", a.figure.amount)),
    ...ledger.items.map((i) => toLine(i, i.side, i.figure.amount)),
  ];
  const per = netPerOwner(lines);

  const owners: OwnerGroup[] = OWNERS.map((o) => ({
    owner: o,
    label: OWNER_LABELS[o],
    accounts: accounts.filter((a) => a.owner === o).sort(sortAccounts),
    items: items.filter((i) => i.owner === o),
    totals: per[o],
  })).filter((g) => g.accounts.length || g.items.length);

  const expensive_debts: ExpensiveDebt[] = counted
    .filter((a) => a.kind === "liability" && a.apr_pct !== null && a.active && (a.figure.amount ?? 0) > 0)
    .map((a) => ({
      id: a.id,
      owner: a.owner,
      institution: a.institution,
      last4: a.last4,
      amount: a.figure.amount,
      apr_pct: a.apr_pct!,
      interest_per_year: a.figure.amount === null ? null : round2((a.figure.amount * a.apr_pct!) / 100),
    }))
    .sort((x, y) => y.apr_pct - x.apr_pct || (y.amount ?? 0) - (x.amount ?? 0))
    .slice(0, 5);

  const cash_by_owner: CashFlow["cash_by_owner"] = {};
  for (const a of counted) {
    if (a.kind !== "asset" || a.subtype !== "cash" || a.figure.amount === null) continue;
    cash_by_owner[a.owner] = round2((cash_by_owner[a.owner] ?? 0) + a.figure.amount);
  }
  let minimums_30d = 0;
  let minimums_counted = 0;
  let minimums_unknown = 0;
  const minsByOwner: Partial<Record<Owner, number>> = {};
  for (const a of counted) {
    if (a.kind !== "liability" || !a.active) continue;
    if (a.min_payment === null) {
      if ((a.figure.amount ?? 0) > 0) minimums_unknown++;
      continue;
    }
    minimums_30d += a.min_payment;
    minimums_counted++;
    minsByOwner[a.owner] = round2((minsByOwner[a.owner] ?? 0) + a.min_payment);
  }
  const pressure_by_owner: CashFlow["pressure_by_owner"] = {};
  for (const o of OWNERS) {
    const m = minsByOwner[o] ?? 0;
    const c = cash_by_owner[o] ?? 0;
    if (m === 0 && !(o in cash_by_owner)) continue;
    pressure_by_owner[o] = { minimums: round2(m), cash: round2(c), shortfall: round2(m - c) };
  }

  const known = [...counted.map((a) => a.figure), ...ledger.items.map((i) => i.figure)].filter((f) => f.amount !== null && f.as_of);
  const asOfs = known.map((f) => f.as_of!).sort();
  const stale_count = accounts.filter((a) => a.amount !== null && a.stale && !a.disconnected).length;

  return {
    now: now.toISOString(),
    owners,
    owner: per.owner,
    owner_look_through: lookThrough(lines, "owner"),
    expensive_debts,
    cash_flow: { minimums_30d: round2(minimums_30d), minimums_counted, minimums_unknown, cash_by_owner, pressure_by_owner },
    stand: standOf(ledger, counted, liveConnections),
    flags: ledger.flags.filter((f) => !f.acked_at && !over(ledger, f.key)),
    connections: ledger.connections
      .filter((c) => c.status !== "disconnected" && c.status !== "linking")
      .map((c) => ({
        id: c.id,
        provider: c.provider,
        institution: c.institution,
        owner: c.owner,
        status: c.status,
        last_refresh_at: c.last_refresh_at,
        last_refresh_ok: c.last_refresh_ok,
        accounts: ledger.accounts.filter((a) => a.connection_id === c.id && !a.left_at).length,
      })),
    staleness: { oldest_as_of: asOfs[0] ?? null, newest_as_of: asOfs[asOfs.length - 1] ?? null, stale_count, total_known: known.length },
    seed: ledger.seed,
    locked: false,
  };
}

/** The one it looks the same as, by name, for him to say. */
export const likeOf = (l: Ledger, a: Account): PictureAccount["like"] => {
  const b = a.like && l.accounts.find((x) => x.id === a.like);
  return b ? { id: b.id, name: b.institution, last4: b.last4, owner: b.owner } : null;
};

/** Whose money is in the owner's total, and how much of it is theirs. */
const IN_TOTAL: Array<[Owner, number]> = [["owner", 100], ["business", 100]];
/** Cash against debts, his own and his businesses' together. */
function standOf(ledger: Ledger, counted: Account[], live: Set<string>): Stand {
  const cash = (a: Account) => a.kind === "asset" && a.subtype === "cash";
  const line = (owner: Owner, share: number): StandLine | null => {
    const rows = [...counted.filter((a) => a.owner === owner && (cash(a) || a.kind === "liability")).map((a) => ({ owes: a.kind === "liability", amount: a.figure.amount, split: a.split })), ...ledger.items.filter((i) => i.owner === owner && i.side === "liability").map((i) => ({ owes: true, amount: i.figure.amount, split: i.split }))];
    if (!rows.length) return null;
    const sum = (owes: boolean) => round2(rows.filter((r) => r.owes === owes).reduce((n, r) => n + ((r.amount ?? 0) * (share === 100 ? 100 : (r.split?.owner ?? share))) / 100, 0)), have = sum(false), owe = sum(true);
    return { owner, label: OWNER_LABELS[owner], pct: share, have, owe, net: round2(have - owe), unknown: rows.filter((r) => r.amount === null).length };
  };
  const lines = IN_TOTAL.flatMap(([o, share]) => line(o, share) ?? []), total = (k: "have" | "owe" | "net") => round2(lines.reduce((n, x) => n + x[k], 0));
  const part = (o: Owner) => IN_TOTAL.find(([x]) => x === o)?.[1] ?? 0, debts = counted.filter((a) => a.kind === "liability" && part(a.owner));
  const others = [...counted.filter((a) => a.kind === "asset" && !cash(a)), ...ledger.items.filter((i) => i.side === "asset")];
  return {
    have: total("have"), owe: total("owe"), net: total("net"), lines,
    apart: OWNERS.filter((o) => !part(o)).flatMap((o) => line(o, 100) ?? []),
    other: round2(others.reduce((n, x) => n + ((x.figure.amount ?? 0) * (part(x.owner) === 100 ? 100 : part(x.owner) && (x.split?.owner ?? part(x.owner)))) / 100, 0)),
    debts: debts.some((a) => a.connection_id && live.has(a.connection_id)) ? "bank" : debts.length || ledger.items.some((i) => i.side === "liability" && part(i.owner)) ? "typed" : "none",
  };
}

function sortAccounts(a: PictureAccount, b: PictureAccount): number {
  if (a.kind !== b.kind) return a.kind === "asset" ? -1 : a.kind === "liability" ? (b.kind === "asset" ? 1 : -1) : 1;
  return (b.amount ?? -1) - (a.amount ?? -1);
}

/**
 * What the payoff plan needs, in one call: every liability with balance,
 * rate, minimum and owner — nothing more, nothing netted.
 */
export interface PlanInput {
  now: string;
  liabilities: Array<{
    id: string;
    owner: Owner;
    shared_with: Owner[];
    institution: string;
    last4: string | null;
    subtype: string;
    balance: number | null;
    as_of: string | null;
    apr_pct: number | null;
    min_payment: number | null;
    secured_by: string | null;
    source: SourceKind;
    confidence: Account["figure"]["confidence"];
    active: boolean;
  }>;
  /** Debts that are in no total, and why. */
  left_out: Array<{ institution: string; last4: string | null; why: string }>;
  cash_by_owner: CashFlow["cash_by_owner"];
}
const whyOut = (a: PictureAccount) => (a.currency ? `it is in ${a.currency}` : a.waits ? `it looks the same as ${a.like!.name}, and they have not said if it is` : null);

export function derivePlanInput(ledger: Ledger, now: Date): PlanInput {
  const pic = derivePicture(ledger, now), all = pic.owners.flatMap((o) => o.accounts), out = all.filter((a) => a.active && !a.disconnected && whyOut(a)), off = new Set([...all.filter((a) => a.disconnected), ...out].map((a) => a.id));
  return {
    now: pic.now,
    liabilities: ledger.accounts
      .filter((a) => a.kind === "liability" && !off.has(a.id))
      .map((a) => ({
        id: a.id,
        owner: a.owner,
        shared_with: a.shared_with,
        institution: a.institution,
        last4: a.last4,
        subtype: a.subtype,
        balance: a.figure.amount,
        as_of: a.figure.as_of,
        apr_pct: a.apr_pct,
        min_payment: a.min_payment,
        secured_by: a.secured_by,
        source: a.figure.source,
        confidence: a.figure.confidence,
        active: a.active,
      }))
      .sort((x, y) => (y.apr_pct ?? -1) - (x.apr_pct ?? -1)),
    left_out: out.filter((a) => a.kind === "liability").map((a) => ({ institution: a.institution, last4: a.last4, why: whyOut(a)! })),
    cash_by_owner: pic.cash_flow.cash_by_owner,
  };
}

/** Plain lines for Michael's chat (no markup, no number shapes beyond money). */
export function pictureSummaryLines(p: Picture): string[] {
  const money = (n: number | null) => (n === null ? "unknown" : `$${Math.round(n).toLocaleString("en-US")}`);
  const out: string[] = [], s = p.stand, exact = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (s.lines.length) {
    out.push(`Where they stand, their own and their business together: has ${exact(s.have)} cash, owes ${exact(s.owe)}, net ${exact(s.net)}${s.debts === "bank" ? "" : s.debts === "none" ? " (no debts are connected yet, so the net looks better than it is)" : " (no card or loan comes from a bank yet; these debts were typed in)"}`);
    for (const x of s.lines) out.push(`  ${x.label}${x.pct === 100 ? "" : `, their ${x.pct}%`}: has ${exact(x.have)}, owes ${exact(x.owe)}, net ${exact(x.net)}`);
  }
  for (const a of p.owners.flatMap((o) => o.accounts)) if (a.active && !a.disconnected && whyOut(a)) out.push(`Not in any total: ${a.institution}${a.last4 ? ` (${a.last4})` : ""}, ${a.amount === null ? "balance unknown" : `${a.amount.toLocaleString("en-US")} ${a.currency ?? "USD"}`}, because ${whyOut(a)}.`);
  out.push("Each owner alone:");
  for (const g of p.owners) {
    const t = g.totals;
    out.push(`${g.label}: assets ${money(t.assets)}, liabilities ${money(t.liabilities)}, net ${money(t.net)}${t.unknown_figures ? ` (${t.unknown_figures} figure${t.unknown_figures > 1 ? "s" : ""} unknown)` : ""}`);
  }
  const lt = p.owner_look_through;
  if (lt.shares.length) out.push(`the owner look-through (his documented share of entities added, labelled as such): net ${money(lt.net)}`);
  if (p.expensive_debts.length) {
    out.push("Most expensive debts by rate:");
    for (const d of p.expensive_debts) out.push(`  ${d.institution}${d.last4 ? ` (${d.last4})` : ""} — ${d.apr_pct}% on ${money(d.amount)} [${d.owner}]`);
  }
  out.push(`Minimum payments due in the next 30 days (known): ${money(p.cash_flow.minimums_30d)} across ${p.cash_flow.minimums_counted} accounts; ${p.cash_flow.minimums_unknown} liabilities have no known minimum.`);
  for (const [o, pr] of Object.entries(p.cash_flow.pressure_by_owner)) out.push(`  ${o}: minimums ${money(pr!.minimums)} vs cash ${money(pr!.cash)} → ${pr!.shortfall > 0 ? `short ${money(pr!.shortfall)}` : "covered"}`);
  out.push(`Staleness: ${p.staleness.stale_count} of ${p.staleness.total_known} known figures are past their freshness window; oldest as-of ${p.staleness.oldest_as_of ?? "none"}, newest ${p.staleness.newest_as_of ?? "none"}.`);
  if (p.flags.length) out.push(`${p.flags.length} open flag${p.flags.length > 1 ? "s" : ""} need the owner.`);
  return out;
}
