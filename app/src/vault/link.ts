/**
 * What a bank sent, put in the ledger. One rule holds everywhere it comes in (connecting, signing in again, the
 * daily check): the same account is one record, whichever link carries it and whoever it belongs to, and the owner
 * he gave it stays.
 */
import { cleanLast4, redact } from "./mask.js";
import type { ProviderAccount } from "./providers/types.js";
import type { Account, Connection, Ledger, Owner } from "./types.js";

/**
 * Plaid's own name for one account, the same in every link (only for what holds money, at a few banks; never a card). In
 * letters, so that no digits of it look like a number we hide. It looks like hex, but Plaid does not promise that: a
 * letter that a digit would become gets a mark, so two names never become one.
 */
const persistent = (id: string | null | undefined) => (id && id.length <= 200 ? id.replace(/[~g-p]/g, "~$&").replace(/\d/g, (d) => "ghijklmnop"[Number(d)]) : null);
/** At least a day lies between the two. */
export const aDay = (from: string, to: string) => Date.parse(to) - Date.parse(from) >= 24 * 3_600_000;
/** A good answer of this link, wherever it was read: what it gives now, and what it had left out is back, its remembered matches too. */
export function gave(l: Ledger, conn: Connection, list: ProviderAccount[]): void {
  conn.gave = list.map((p) => persistent(p.persistent_id));
  for (const p of list) delete conn.known?.[p.provider_account_id]?.gone;
  for (const a of l.accounts) if (a.omitted_at && a.connection_id === conn.id && list.some((p) => p.provider_account_id === a.provider_account_id || (!!a.persistent_id && persistent(p.persistent_id) === a.persistent_id))) delete a.omitted_at;
}
const labelOf = (bank: string, name: string) => redact(`${bank} — ${name}`).slice(0, 120);
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]{4,}/g)?.filter((w) => !/^(bank|card|credit|debit|account|checking|savings|loan|national|first|united|america|american|financial|union|federal)$/.test(w)) ?? []);
/** "First Freedom card" and First. A bank whose name is only common words ("Bank of America") goes by the whole of it. */
export const sameBank = (feed: string, typed: string) => {
  const a = words(feed), whole = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  return a.size ? [...words(typed)].some((w) => a.has(w)) : whole(typed).includes(whole(feed));
};
const GONE = /(?: · )?Disconnected \d{4}-\d{2}-\d{2}; last fed figure kept/g;
const goneNote = (note: string | null, at: string) => [note, `Disconnected ${at.slice(0, 10)}; last fed figure kept`].filter(Boolean).join(" · ");

/** The owner's own login may carry their own accounts and their business's; what is shared may sit on somebody else's. */
const HIS: Owner[] = ["owner", "business"];
/** May two accounts that only look alike be one, going by whose they are? A new link's accounts have no owner until he says. */
const sameHands = (link: Owner, had: Owner) => link === had || [link, had].every((o) => o === "unknown" || HIS.includes(o));
const otherId = (a: Account, id: string | null) => !!a.persistent_id && !!id && a.persistent_id !== id;

const lookOf = (a: Account) => `${a.institution}|${a.kind}|${a.last4}`;
/** A credit report brought it. One that an earlier version put in carries its mark only on the flag it was announced with. */
const reported = (l: Ledger, a: Account) => !!a.lines?.length || l.flags.some((f) => f.account_id === a.id && f.key.startsWith("new_tradeline:"));
/**
 * One a report brought or he typed in, of which no last four are known: the same bank by name, or the same kind of debt
 * with the same sum. That proves nothing, so he is asked; until then one of the two is in no total.
 */
const mayBe = (l: Ledger, bank: string, pa: { kind: Account["kind"]; subtype: string; balance: number | null }, x: Account): boolean => {
  if (x.connection_id || !x.active || x.left_at || x.last4 !== null || x.kind !== pa.kind) return false;
  // Of a line of a report whose kind is not said, or is one we do not know, the bank's name is all there is to go by.
  const same = x.subtype === pa.subtype || (reported(l, x) && !/^(?:credit_card|loan|mortgage|vehicle_lease|collection)$/.test(x.subtype) && sameBank(bank, x.institution)), sum = Math.abs((x.figure.amount ?? Infinity) - (pa.balance ?? -Infinity)) <= Math.max(1, Math.abs(pa.balance ?? 0) / 100);
  return sameBank(bank, x.institution) ? same || (pa.kind === "liability" && (x.subtype === "credit_card") === (pa.subtype === "credit_card")) : pa.kind === "liability" && same && sum;
};
/** Of those that look the same, the one to ask him about: one that a link still feeds, else the newest. */
const nearest = (l: Ledger, list: Account[]): Account => {
  const live = (a: Account) => l.connections.some((k) => k.id === a.connection_id && k.status !== "disconnected");
  return [...list].sort((x, y) => Number(live(y)) - Number(live(x)) || y.updated_at.localeCompare(x.updated_at))[0];
};

/** `from`: the link that carried it until now. `like`: one that looks the same and was left alone, because nothing proves it is. */
export interface Came { account: Account; isNew: boolean; from: string | null; like: Account | null }

/**
 * `stays(a)`: the link that has it works and still carries it, so it is left there. From one that is disconnected,
 * wants him to sign in, or no longer gives this account, it comes over. `owner`: whose a new account is; "unknown" until he says.
 * `hands`: whose link it is, where that is known better, so that a look-alike of somebody else's is left alone.
 */
export function takeIn(l: Ledger, conn: Connection, incoming: ProviderAccount[], o: { at: string; owner: Owner; hands?: Owner; newId: (p: string) => string; stays: (a: Account) => boolean }): { came: Came[]; elsewhere: Account[] } {
  gave(l, conn, incoming);
  const hands = o.hands ?? o.owner, of = new Map<ProviderAccount, Account>(), free = new Set(l.accounts), alike = new Map<ProviderAccount, Account>();
  const pass = (pick: (pa: ProviderAccount) => Account | undefined) => {
    for (const pa of incoming) {
      if (of.has(pa)) continue;
      const hit = pick(pa);
      if (hit) (of.set(pa, hit), free.delete(hit));
    }
  };
  // The surest first, each for every account before the next begins: a guess never takes a record that a sure match needs.
  pass((pa) => [...free].find((x) => x.connection_id === conn.id && x.provider_account_id === pa.provider_account_id));
  pass((pa) => [...free].find((x) => x.connection_id && x.provider_account_id === pa.provider_account_id));
  pass((pa) => { const id = persistent(pa.persistent_id); return id ? [...free].find((x) => x.connection_id && x.persistent_id === id) : undefined; });
  // What this link's account was found to be before. A card has no lasting name, and a look can stop to fit.
  pass((pa) => { const id = conn.known?.[pa.provider_account_id]?.account; return id ? [...free].find((x) => x.id === id && !otherId(x, persistent(pa.persistent_id))) : undefined; });
  // Then bank, name, kind and last four, on this same sign-in: the bank gave it a new number. On another sign-in that
  // proves nothing: two people, or a man and his business, can have the same card with the same digits. So it is a
  // record of its own there, and he is asked.
  const key = (pa: ProviderAccount) => `${labelOf(conn.institution, pa.name)}|${pa.kind}|${cleanLast4(pa.last4)}`;
  pass((pa) => {
    const fits = [...free].filter((x) => x.connection_id && lookOf(x) === key(pa) && !otherId(x, persistent(pa.persistent_id))), here = fits.filter((x) => x.connection_id === conn.id);
    if (here.length === 1 && cleanLast4(pa.last4) !== null && incoming.filter((q) => key(q) === key(pa)).length === 1) return here[0];
    if (fits.length) alike.set(pa, nearest(l, fits));
    return undefined;
  });
  // One he typed in or that came off a statement: the same last four, kind and bank, and only one like it.
  pass((pa) => {
    const last4 = cleanLast4(pa.last4), like = last4 === null || alike.has(pa) ? [] : [...free].filter((x) => !x.connection_id && x.kind === pa.kind && x.last4 === last4 && sameBank(conn.institution, x.institution));
    return like.length === 1 && sameHands(hands, like[0].owner) && incoming.filter((q) => q.kind === pa.kind && cleanLast4(q.last4) === last4).length === 1 ? like[0] : undefined;
  });

  // One of those without last four: never taken for this one, only asked about. The nearest sum first.
  for (const pa of incoming) {
    if (of.has(pa) || alike.has(pa)) continue;
    const far = (x: Account) => Math.abs((x.figure.amount ?? Infinity) - (pa.balance ?? 0)), fits = [...free].filter((x) => mayBe(l, conn.institution, pa, x)).sort((x, y) => far(x) - far(y));
    if (fits.length) alike.set(pa, fits[0]);
  }

  const came: Came[] = [], elsewhere: Account[] = [];
  // One answer without an account is no farewell: it is forgotten with the second, a day later.
  const known: NonNullable<Connection["known"]> = {};
  for (const [id, k] of Object.entries(conn.known ?? {})) if (!incoming.some((p) => p.provider_account_id === id) && !(k.gone && aDay(k.gone, o.at))) known[id] = { ...k, gone: k.gone ?? o.at };
  conn.known = known;
  for (const pa of incoming) {
    let a = of.get(pa);
    if (a) known[pa.provider_account_id] = { account: a.id };
    if (a?.connection_id && a.connection_id !== conn.id && o.stays(a)) {
      elsewhere.push(a);
      continue;
    }
    const isNew = !a, from = a?.connection_id ?? null;
    if (!a) {
      a = {
        id: o.newId("acc"), owner: o.owner, owner_label: o.owner === "unknown" ? "not said yet" : `${o.owner} (chosen at connection)`, shared_with: [], split: null,
        kind: pa.kind, subtype: pa.subtype, institution: labelOf(conn.institution, pa.name), last4: cleanLast4(pa.last4),
        figure: { amount: null, as_of: null, source: "feed", confidence: "high", entered_by: "", entered_at: o.at }, apr_pct: null, apr_text: null, min_payment: null, secured_by: null, source_path: null,
        note: pa.next_due ? `Next payment due ${pa.next_due}` : null, connection_id: conn.id, provider_account_id: null, active: true, created_at: o.at, updated_at: o.at, has_secret_number: false,
      };
      const like = alike.get(pa);
      if (like) a.like = like.id;
      l.accounts.push(a);
      known[pa.provider_account_id] = { account: a.id };
    } else if (a.connection_id !== conn.id) a.note = a.note?.replace(GONE, "") || null;
    a.figure = { amount: pa.balance, as_of: pa.as_of, source: "feed", confidence: "high", entered_by: `feed:${conn.provider}`, entered_at: o.at };
    a.apr_pct = pa.apr_pct ?? a.apr_pct;
    a.min_payment = pa.min_payment ?? a.min_payment;
    if (pa.currency !== "USD") a.currency = pa.currency;
    else delete a.currency;
    a.connection_id = conn.id;
    a.provider_account_id = pa.provider_account_id;
    if (pa.persistent_id) a.persistent_id = persistent(pa.persistent_id);
    a.active = true;
    delete a.left_at;
    delete a.omitted_at;
    a.updated_at = o.at;
    came.push({ account: a, isNew, from, like: (isNew && alike.get(pa)) || null });
  }
  return { came, elsewhere };
}

/**
 * He says that `id` is the account it looks the same as: one record from now on, the one that was here, with its owner
 * and its history. It is fed by the link that works; the figure is that link's.
 */
export function sameAs(l: Ledger, id: string, target: string, at: string): Account | null {
  const a = l.accounts.find((x) => x.id === id), b = l.accounts.find((x) => x.id === target);
  if (!a || !b || a === b) return null;
  const linkOf = (x: Account) => l.connections.find((k) => k.id === x.connection_id), from = linkOf(a), had = linkOf(b), works = had?.status === "active" && !b.left_at && !b.omitted_at;
  for (const [x, k] of [[a, from], [b, had]] as const) if (k && x.provider_account_id) (k.known ??= {})[x.provider_account_id] = { account: b.id };
  const newer = !b.figure.as_of || (a.figure.as_of !== null && a.figure.as_of >= b.figure.as_of);
  if (from && !works) {
    b.note = b.note?.replace(GONE, "") || null;
    Object.assign(b, { figure: a.figure, connection_id: from.id, provider_account_id: a.provider_account_id, active: true, apr_pct: a.apr_pct ?? b.apr_pct, min_payment: a.min_payment ?? b.min_payment });
    if (a.persistent_id) b.persistent_id = a.persistent_id;
    if (a.currency) b.currency = a.currency;
    else delete b.currency;
    delete b.left_at;
    delete b.omitted_at;
  } else if (!works && newer && a.figure.amount !== null) {
    b.figure = a.figure;
    b.min_payment = a.min_payment ?? b.min_payment;
  }
  if (!from && a.note && !b.note?.includes(a.note)) b.note = [b.note, a.note].filter(Boolean).join(" · ");
  if (a.lines || b.lines) b.lines = [...new Set([...(b.lines ?? []), ...(a.lines ?? [])])];
  if (b.owner === "unknown" && a.owner !== "unknown") Object.assign(b, { owner: a.owner, owner_label: a.owner_label });
  b.last4 ??= a.last4;
  b.updated_at = at;
  l.accounts = l.accounts.filter((x) => x !== a);
  for (const x of l.accounts) if (x.like === a.id) x.like = b.id;
  if (a.original !== undefined) b.original ??= a.original;
  // Settled between these two. Each may still be a third one's, and that is asked before it counts.
  if (b.like === a.id || b.like === b.id) (delete b.like, askNext(l, b));
  // One bank's sign-in gave both: they are two.
  for (const x of l.accounts) if (x.like === b.id && x.connection_id && x.connection_id === b.connection_id) notSame(l, x);
  for (const s of l.snapshots) if (s.account_id === a.id) s.account_id = b.id;
  for (const f of l.flags) if (f.account_id === a.id) f.account_id = b.id;
  if (l.goal?.skip.includes(a.id)) l.goal.skip = l.goal.skip.filter((x) => x !== a.id);
  return b;
}
/** He says it is another account. The next one that looks the same is asked about, if there is one. */
export function notSame(l: Ledger, a: Account): void {
  a.unlike = [...(a.unlike ?? []), ...(a.like ? [a.like] : [])];
  delete a.like;
  askNext(l, a);
}
function askNext(l: Ledger, a: Account): void {
  const no = (x: Account) => x === a || !!x.unlike?.includes(a.id) || !!a.unlike?.includes(x.id);
  const next = l.accounts.filter((x) => !no(x) && x.connection_id && x.connection_id !== a.connection_id && lookOf(x) === lookOf(a) && !otherId(x, a.persistent_id ?? null));
  const bank = l.connections.find((k) => k.id === a.connection_id)?.institution, far = (x: Account) => Math.abs((x.figure.amount ?? Infinity) - (a.figure.amount ?? 0));
  // Two lines of a report are two debts already.
  const typed = bank ? l.accounts.filter((x) => !no(x) && !(reported(l, a) && reported(l, x)) && mayBe(l, bank, { kind: a.kind, subtype: a.subtype, balance: a.figure.amount }, x)).sort((x, y) => far(x) - far(y))[0] : undefined;
  if (a.connection_id && next.length) a.like = nearest(l, next).id;
  else if (typed) a.like = typed.id;
}

/**
 * Every account this link last gave, and every one that still counts under it, is proven by the bank's own lasting name
 * to be on another link, whose answer of this same check (`answer`) has it under that name. Looking alike proves nothing here, and neither does having
 * nothing to its name: ending a link takes accounts out of his totals and destroys its key.
 */
export function covered(l: Ledger, conn: Connection, answer: (link: string) => ProviderAccount[] | null): boolean {
  const proven = (id: string | null | undefined) => !!id && l.accounts.some((b) => !!b.connection_id && b.connection_id !== conn.id && !!answer(b.connection_id)?.some((p) => p.provider_account_id === b.provider_account_id && persistent(p.persistent_id) === id));
  return !!conn.gave?.length && conn.gave.every(proven) && l.accounts.every((a) => a.connection_id !== conn.id || !!a.left_at || proven(a.persistent_id));
}

/** The link ends here; what it carried stays as a last known figure, out of every total. */
export function end(l: Ledger, conn: Connection, at: string, error: string | null = null): void {
  conn.status = "disconnected";
  conn.last_error = error;
  for (const a of l.accounts) if (a.connection_id === conn.id) {
    if (!a.note?.includes("last fed figure kept")) a.note = goneNote(a.note, at);
    a.active = false;
    delete a.omitted_at;
  }
}

/** A note that a bank wants him, or left an account out, once that is over. */
export const over = (l: Ledger, key: string): boolean => {
  const out = /^(stopped|left):(.+)$/.exec(key), of = out && l.accounts.find((a) => a.id === out[2]);
  if (of) return out[1] === "left" ? !of.left_at : !of.omitted_at;
  const m = /^(relink|refresh-failed):(.+)$/.exec(key), conn = m && l.connections.find((c) => c.id === m[2]);
  return !!m && (!conn || conn.status === "disconnected" || (conn.status === "active" && conn.last_refresh_ok !== false) || (m[1] === "refresh-failed" && conn.status === "needs_relink"));
};
/** Puts those away, and says which ones, so what was posted about them can go too. */
export function settle(l: Ledger, at: string): string[] {
  const done = l.flags.filter((f) => !f.acked_at && over(l, f.key));
  for (const f of done) f.acked_at = at;
  return done.map((f) => f.id);
}
