/**
 * One bank sign-in, an owner for each account: the same account is one record across links and
 * owners, a link that a newer one replaces ends quietly, and where he stands is one total.
 */
import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { PlaidProvider, toAccount } from "../src/vault/providers/plaid.js";
import { mockAccount } from "../src/vault/providers/mock.js";
import type { ProviderAccount } from "../src/vault/providers/types.js";
import type { Picture } from "../src/vault/picture.js";
import { seedPathFor } from "../src/vault/index.js";
import { makeVault, type Fixture } from "./helpers/vault.js";

const made: Fixture[] = [];
after(() => made.forEach((f) => f.cleanup()));
const vault = async (name: string) => { const f = await makeVault(`link-${name}`); made.push(f); return f; };
// As some banks do it: a lasting id for what holds money, none for a card.
const chk = { ...mockAccount({ provider_account_id: "c", name: "Total Checking", last4: "1111", balance: 2171.31 }), persistent_id: "c0c0" }, save = { ...mockAccount({ provider_account_id: "s", name: "College", last4: "2222", balance: 94.03 }), persistent_id: "5a5a" };
const bare = { ...chk, persistent_id: null };
const card = mockAccount({ provider_account_id: "k", name: "Freedom", last4: "3333", kind: "liability", subtype: "credit_card", balance: 5000.5, apr_pct: 20, min_payment: 100 });
/** The bank names each account anew in every link. */
const as = (link: string, ...list: ProviderAccount[]) => list.map((a) => ({ ...a, provider_account_id: `${a.provider_account_id}-${link}` }));
type Came = { connection_id: string; institution: string; accounts: number; cards: boolean; came: Array<{ id: string; name: string; last4: string; owner: string; is_new: boolean; like: { id: string; name: string; last4: string; owner: string } | null }> };
const json = async <T>(r: Response | Promise<Response>, status = 200) => { const x = await r, t = await x.text(); assert.equal(x.status, status, t); return JSON.parse(t) as T; };
async function connect(f: Fixture, link: string, list: ProviderAccount[], o: { bank?: string; owner?: string; connection?: string } = {}): Promise<Came> {
  f.provider.script(link, { name: o.bank ?? "Harbor", accounts: as(link, ...list) });
  const s = await json<{ session: string }>(f.write("/app/vault/connect/start", { ...(o.owner ? { owner: o.owner } : {}), ...(o.connection ? { connection: o.connection, add: true } : {}), webauthn: await f.assertion("connect") }));
  return json<Came>(f.write("/app/vault/connect/complete", { session: s.session, payload: link }));
}
const pic = (f: Fixture) => json<Picture>(f.get("/app/vault")), rows = async (f: Fixture) => (await pic(f)).owners.flatMap((o) => o.accounts);
const tokenOf = (f: Fixture, id: string) => f.store.getToken(id)!;
const place = (f: Fixture, owners: Record<string, string>, status = 200) => json<{ ok?: true }>(f.write("/app/vault/accounts/place", { owners }), status);
/** He says whether that one is the account it looks the same as. */
const say = (f: Fixture, id: string, as: string, same: boolean, status = 200) => json<{ account: { id: string }; like: { id: string } | null }>(f.write(`/app/vault/accounts/${id}/same`, { as, same }), status);
const itIs = async (f: Fixture, r: Came, last4: string) => { const x = r.came.find((y) => y.last4 === last4)!; await say(f, x.id, x.like!.id, true); };
const refresh = (f: Fixture) => json<{ refreshed: number; failed: number; needs_relink: string[]; flags: unknown[] }>(f.write("/app/vault/refresh", {}));

test("he signs in once; what came in is listed by name, each waiting for whose it is; placed all or none", async () => {
  const f = await vault("place"), r = await connect(f, "a", [chk, save]);
  assert.deepEqual(r.came.map((x) => [x.name, x.last4, x.owner, x.is_new]), [["Harbor — Total Checking", "1111", "unknown", true], ["Harbor — College", "2222", "unknown", true]]);
  assert.equal(r.cards, false, "and it says that no card came");
  const [a, b] = r.came;
  await place(f, { [a.id]: "business", nothere: "owner" }, 409);
  assert.ok((await rows(f)).every((x) => x.owner === "unknown"), "none of it was kept");
  await place(f, { [a.id]: "somebody" }, 400); await place(f, {}, 400);
  assert.equal((await f.write("/app/vault/accounts/place", { owners: { [a.id]: "owner" } }, "tok-dana-0000000000")).status, 404);
  assert.equal((await f.write("/app/vault/accounts/place", { owners: { [a.id]: "owner" } }, undefined, "POST", false)).status, 403);
  await place(f, { [a.id]: "business", [b.id]: "owner" });
  await refresh(f);
  assert.deepEqual((await rows(f)).map((x) => [x.last4, x.owner]).sort(), [["1111", "business"], ["2222", "owner"]], "kept on refresh");
});

test("the same login again, the old link dead: one link, no account twice, owners kept, the new card asked about", async () => {
  const f = await vault("again"), first = await connect(f, "a", [chk, save]);
  await place(f, { [first.came[0].id]: "business", [first.came[1].id]: "owner" });
  const old = tokenOf(f, first.connection_id);
  f.provider.breakToken(old); // the bank ends the older link the moment he signs in again
  const r = await connect(f, "b", [chk, save, card], { owner: "owner" });
  assert.deepEqual(r.came.map((x) => [x.last4, x.is_new]), [["1111", false], ["2222", false], ["3333", true]]);
  assert.equal(r.cards, true);
  const p = await pic(f);
  assert.deepEqual(p.connections.map((c) => [c.id, c.status, c.accounts]), [[r.connection_id, "active", 3]]);
  assert.deepEqual(p.owners.flatMap((o) => o.accounts).map((a) => [a.last4, a.owner, a.connected]).sort(), [["1111", "business", true], ["2222", "owner", true], ["3333", "owner", true]]);
  assert.ok(f.provider.revoked.has(old), "taken off at the provider"); assert.equal(f.store.getToken(first.connection_id), null, "its key is gone");
  assert.equal(p.flags.length, 0); assert.equal((await refresh(f)).failed, 0);
});

test("the older link dies only later: the newer one takes over its accounts, and he is never asked to sign in", async () => {
  const f = await vault("later"), first = await connect(f, "a", [chk, save], { owner: "owner" }), r = await connect(f, "b", [chk, save, card]);
  assert.deepEqual((await pic(f)).connections.map((c) => c.accounts).sort(), [1, 2], "both work: each account on one of them");
  assert.equal((await rows(f)).length, 3);
  await refresh(f); assert.equal((await rows(f)).length, 3);
  f.provider.breakToken(tokenOf(f, first.connection_id));
  const x = await refresh(f);
  assert.deepEqual([x.failed, x.needs_relink, x.flags.length], [0, [], 0]); assert.equal(f.posted.length, 0, "nothing on his list");
  const p = await pic(f); assert.deepEqual(p.connections.map((c) => [c.id, c.accounts]), [[r.connection_id, 3]]); assert.equal(p.suggestions?.some?.((s: { act: string }) => s.act === "signin") ?? false, false);
});

test("exactly the same accounts and both links work: the one he had stays, and the second is let go", async () => {
  const f = await vault("same"), first = await connect(f, "a", [chk, save], { owner: "owner" }), r = await connect(f, "b", [chk, save]);
  assert.equal(r.connection_id, first.connection_id); assert.ok(r.came.every((x) => !x.is_new && x.owner === "owner"));
  assert.deepEqual((await pic(f)).connections.map((c) => c.id), [first.connection_id]); assert.equal(f.provider.revoked.size, 1); assert.ok(!f.provider.revoked.has(tokenOf(f, first.connection_id)));
});

test("another login at the same bank is its own link, and its sign-in is still asked for when it is needed", async () => {
  const f = await vault("other"), first = await connect(f, "a", [chk], { owner: "owner" });
  f.provider.breakToken(tokenOf(f, first.connection_id));
  await connect(f, "b", [card], { owner: "owner" });
  const p = await pic(f); assert.deepEqual(p.connections.map((c) => c.status).sort(), ["active", "needs_relink"]); assert.equal((await rows(f)).length, 2);
  assert.deepEqual((await refresh(f)).needs_relink, [first.connection_id]);
});

test("more accounts at a bank he has: the same link, only the new one is asked about", async () => {
  const f = await vault("add"), first = await connect(f, "a", [chk], { owner: "owner" });
  f.provider.live.get(tokenOf(f, first.connection_id))!.accounts.push(...as("a", card));
  const r = await connect(f, "x", [], { connection: first.connection_id });
  assert.equal(r.connection_id, first.connection_id); assert.deepEqual(r.came.map((x) => [x.last4, x.is_new, x.owner]), [["1111", false, "owner"], ["3333", true, "unknown"]]); assert.equal(r.cards, true);
});

test("what tells accounts apart: the bank's lasting name first; two alike are never guessed; one he typed in becomes the bank's", async () => {
  const f = await vault("identity"), first = await connect(f, "a", [{ ...chk, persistent_id: "ab12", name: "Old name" }], { owner: "shared" });
  await f.write(`/app/vault/connections/${first.connection_id}/disconnect`, {});
  await f.write("/app/vault/accounts", { owner: "business", institution: "Harbor Freedom card", kind: "liability", subtype: "credit_card", last4: "3333", amount: 4000, as_of: "2026-10-15" });
  await f.write("/app/vault/accounts", { owner: "owner", institution: "Amex", kind: "liability", subtype: "credit_card", last4: "2222", amount: 1, as_of: "2026-10-15" });
  const twins = [{ ...save, persistent_id: null, provider_account_id: "t1" }, { ...save, persistent_id: null, provider_account_id: "t2" }];
  await connect(f, "b", [{ ...chk, persistent_id: "ab12", name: "New name" }, card, ...twins]);
  const all = await rows(f);
  assert.deepEqual(all.filter((a) => a.connected).map((a) => [a.last4, a.owner]).sort(), [["1111", "shared"], ["2222", "unknown"], ["2222", "unknown"], ["3333", "business"]]);
  assert.equal(all.filter((a) => !a.connected).length, 1, "the other bank's row was left alone"); assert.equal(all.length, 5);
  assert.ok(!JSON.stringify(all).includes("abhi") && !JSON.stringify(all).includes("persistent"), "that name never leaves");
});

test("a disconnected bank's rows say so and count nowhere; his notes about signing in end by themselves", async () => {
  const f = await vault("off"), r = await connect(f, "a", [chk, card], { owner: "owner" });
  f.provider.breakToken(tokenOf(f, r.connection_id));
  await refresh(f); assert.equal((await pic(f)).flags.filter((x) => x.kind === "needs_relink").length, 1);
  await f.write(`/app/vault/connections/${r.connection_id}/disconnect`, {});
  const p = await pic(f); assert.equal(p.flags.length, 0, "settled");
  assert.ok(p.owners.flatMap((o) => o.accounts).every((a) => a.disconnected && !a.connected)); assert.deepEqual([p.owner.assets, p.owner.liabilities, p.expensive_debts.length, p.cash_flow.minimums_30d, p.stand.lines.length], [0, 0, 0, 0, 0]);
  assert.equal((await json<{ liabilities: unknown[] }>(f.get("/app/vault/plan"))).liabilities.length, 0);
  assert.equal((await f.write(`/app/vault/accounts/${p.owners[0].accounts[0].id}`, {}, undefined, "DELETE")).status, 200);
  // One kept from before this rule: hidden and not counted although nobody put it away.
  await f.store.mutate((l) => void (l.flags[0].acked_at = null)); assert.equal((await pic(f)).flags.length, 0);
});

test("signed in again: the note that asked for it goes", async () => {
  const f = await vault("healthy"), r = await connect(f, "a", [chk], { owner: "owner" }), t = tokenOf(f, r.connection_id);
  f.provider.breakToken(t); await refresh(f); assert.equal((await pic(f)).flags.length, 1);
  (f.provider as unknown as { broken: Set<string> }).broken.delete(t); await refresh(f);
  assert.equal((await pic(f)).flags.length, 0); assert.ok(f.store.read().flags.every((x) => x.acked_at));
});

test("where the owner stands: their own and their business's in one total; what is shared apart; cash against debts", async () => {
  const f = await vault("stand"), r = await connect(f, "a", [chk, save, mockAccount({ provider_account_id: "d", name: "Household", last4: "5555", balance: 900 }), mockAccount({ provider_account_id: "i", name: "Brokerage", last4: "6666", balance: 1000, subtype: "brokerage" })]);
  await place(f, Object.fromEntries(r.came.map((x) => [x.id, { "1111": "business", "2222": "owner", "5555": "shared", "6666": "owner" }[x.last4]!])));
  const s = (await pic(f)).stand;
  assert.deepEqual([s.have, s.owe, s.net, s.debts, s.other], [2265.34, 0, 2265.34, "none", 1000]);
  assert.deepEqual(s.lines.map((x) => [x.owner, x.have, x.pct]), [["owner", 94.03, 100], ["business", 2171.31, 100]]); assert.deepEqual(s.apart.map((x) => [x.owner, x.have]), [["shared", 900]]);
  await f.write("/app/vault/accounts", { owner: "owner", institution: "Loan", kind: "liability", amount: 7000, as_of: "2026-10-15" });
  const t = (await pic(f)).stand; assert.deepEqual([t.owe, t.net, t.debts], [7000, -4734.66, "typed"]);
  const lines = (await json<{ lines: string[] }>(f.svc("/api/vault/summary"))).lines; assert.match(lines[0], /together: has \$2,265\.34 cash, owes \$7,000\.00, net -\$4,734\.66/);
});

test("what we ask Plaid: signing in again lets him tick more accounts; a new bank asks for nothing it lacks; a card comes through as a card", async () => {
  const sent: Array<Record<string, any>> = [], fake = (async (_u: string, o: { body: string }) => (sent.push(JSON.parse(o.body)), new Response(JSON.stringify({ link_token: "link-x" })))) as unknown as typeof fetch;
  const p = new PlaidProvider({ PLAID_CLIENT_ID: "c", PLAID_SECRET: "s", PLAID_ENV: "fixture", PLAID_FIXTURE_URL: "http://127.0.0.1:1" + "8896" }, fake);
  await p.beginLink({ user_id: "u", owner: "owner", access_token: "t" }); await p.beginLink({ user_id: "u", owner: "unknown" });
  assert.deepEqual(sent[0].update, { account_selection_enabled: true }); assert.equal(sent[0].products, undefined);
  assert.deepEqual([sent[1].products, sent[1].optional_products, sent[1].update, sent[1].account_filters], [["transactions"], ["liabilities", "investments"], undefined, undefined], "nothing here leaves a card out");
  const a = toAccount({ account_id: "x", name: "CREDIT CARD", mask: "3333", persistent_account_id: "p1", type: "credit", subtype: "credit card", balances: { current: 5, available: 100 } }, {}, "Harbor");
  assert.deepEqual([a.kind, a.subtype, a.balance, a.persistent_id], ["liability", "credit_card", 5, "p1"]);
  const cash = (current: number, available: number | null) => toAccount({ account_id: "y", name: "CHECKING", type: "depository", subtype: "checking", balances: { current, available } }, {}, "Harbor").balance;
  assert.deepEqual([cash(100, 80.5), cash(100, null), cash(-20, -20), cash(0, 0)], [80.5, 100, -20, 0], "available, as the bank's own app; an overdrawn account is not money he has");
  const at = (t: string) => toAccount({ account_id: "z", name: "C", type: "depository", balances: { current: 1, last_updated_datetime: t } }, {}, "Harbor").as_of;
  assert.equal(at("2026-12-29T01:00:00Z"), "2026-12-28", "his day, not the server's");
});

/* in doubt nothing is joined, nothing is ended, and no key is lost. */
const live = (f: Fixture, id: string) => f.provider.live.get(tokenOf(f, id))!;

test("somebody else's account that looks the same is never his: both stay, and he is told", async () => {
  const f = await vault("hers"), hers = await connect(f, "a", [bare], { owner: "shared" });
  f.provider.breakToken(tokenOf(f, hers.connection_id));
  const r = await connect(f, "b", [{ ...bare, balance: 7 }]) ;
  assert.deepEqual(r.came.map((x) => [x.is_new, x.owner, x.like?.owner, x.like?.name]), [[true, "unknown", "shared", "Harbor — Total Checking"]]);
  assert.deepEqual((await rows(f)).map((a) => [a.owner, a.amount]).sort(), [["shared", 2171.31], ["unknown", 7]], "her balance is hers");
  assert.deepEqual((await pic(f)).connections.map((c) => c.status).sort(), ["active", "needs_relink"]); assert.ok(tokenOf(f, hers.connection_id));
  // Asked for as hers, one of his is left alone just the same.
  const g = await vault("his"); await connect(g, "a", [bare], { owner: "owner" }); await connect(g, "b", [{ ...bare, balance: 7 }], { owner: "shared" });
  assert.deepEqual((await rows(g)).map((a) => [a.owner, a.amount]).sort(), [["owner", 2171.31], ["shared", 7]]);
  await refresh(g); assert.equal((await rows(g)).length, 2, "nor later, by itself"); assert.equal((await pic(g)).connections.length, 2);
});

test("the bank's lasting names differ: two accounts, whatever else is alike, and the dead link stays and asks", async () => {
  const f = await vault("differ"), first = await connect(f, "a", [{ ...chk, persistent_id: "one" }], { owner: "owner" }), old = tokenOf(f, first.connection_id);
  const r = await connect(f, "b", [{ ...chk, persistent_id: "two", balance: 7 }], { owner: "owner" });
  assert.equal(r.came[0].is_new, true);
  f.provider.breakToken(old);
  assert.deepEqual((await refresh(f)).needs_relink, [first.connection_id]);
  assert.deepEqual((await rows(f)).map((a) => [a.amount, a.connected]).sort(), [[2171.31, true], [7, true]]); assert.equal(tokenOf(f, first.connection_id), old); assert.ok(!f.provider.revoked.has(old));
});

test("only one of two accounts comes back: the old link keeps the card, its debt still counts, and he is asked to sign in", async () => {
  const f = await vault("part"), first = await connect(f, "a", [chk, card], { owner: "owner" }), old = tokenOf(f, first.connection_id);
  f.provider.breakToken(old);
  await connect(f, "b", [chk]);
  const p = await pic(f);
  assert.deepEqual(p.connections.map((c) => [c.status, c.accounts]).sort(), [["active", 1], ["needs_relink", 1]]); assert.equal(p.stand.owe, 5000.5);
  assert.equal(tokenOf(f, first.connection_id), old); assert.ok(!f.provider.revoked.has(old)); assert.equal(p.owners.flatMap((o) => o.accounts).length, 2);
});

test("as many accounts, but not the same ones: the link that gives an account now has it, and none is let go", async () => {
  const f = await vault("many"), first = await connect(f, "a", [chk, save], { owner: "owner" });
  live(f, first.connection_id).accounts = as("a", save); // he unticked checking there
  const r = await connect(f, "b", [chk]);
  assert.notEqual(r.connection_id, first.connection_id); assert.equal(f.provider.revoked.size, 0);
  assert.deepEqual((await rows(f)).map((a) => [a.last4, a.connected]).sort(), [["1111", true], ["2222", true]]);
  await refresh(f); assert.equal((await pic(f)).connections.length, 2); assert.equal((await rows(f)).length, 2);
  // One that does not answer this minute keeps what it had, and nothing is ended on its account.
  const g = await vault("silent"), one = await connect(g, "a", [chk], { owner: "owner" }), real = g.provider.refresh.bind(g.provider), t = tokenOf(g, one.connection_id);
  g.provider.refresh = async (x) => { if (x === t) throw new Error("timeout"); return real(x); };
  await connect(g, "b", [chk]); await refresh(g);
  assert.equal(g.provider.revoked.size, 0); assert.equal((await pic(g)).connections.length, 2); assert.equal((await rows(g)).length, 1);
});

test("Bank of America: the account he typed in is the bank's one, not a second balance", async () => {
  const f = await vault("boa");
  await f.write("/app/vault/accounts", { owner: "owner", institution: "Bank of America checking", kind: "asset", subtype: "cash", last4: "1111", amount: 2000, as_of: "2026-10-15" });
  await f.write("/app/vault/accounts", { owner: "owner", institution: "Bank of the Ozarks", kind: "asset", subtype: "cash", last4: "2222", amount: 5, as_of: "2026-10-15" });
  await connect(f, "a", [chk, save], { bank: "Bank of America", owner: "owner" });
  assert.deepEqual((await rows(f)).map((a) => [a.last4, a.connected]).sort(), [["1111", true], ["2222", false], ["2222", true]]);
});

const HOUR = 3_600_000, later = (f: Fixture, h: number) => f.setNow(new Date(f.now.getTime() + h * HOUR));
test("the bank leaves the card out once: its debt still counts and it says so; a day later again: out of every total; back when it is back", async () => {
  const f = await vault("untick"), r = await connect(f, "a", [chk, card], { owner: "owner" }), l = live(f, r.connection_id), all = l.accounts;
  const look = async () => { const p = await pic(f), row = p.owners.flatMap((o) => o.accounts).find((a) => a.last4 === "3333")!; return { p, row, open: p.flags.filter((x) => x.kind === "stopped_reporting").length }; };
  l.accounts = all.slice(0, 1); await refresh(f);
  let x = await look();
  assert.deepEqual([x.p.stand.owe, x.p.owner.liabilities, x.row.omitted, x.row.left, x.row.connected, x.open], [5000.5, 5000.5, true, false, true, 1]);
  later(f, 5); await refresh(f); x = await look();
  assert.deepEqual([x.p.stand.owe, x.row.omitted, x.open], [5000.5, true, 1], "twice in one day is still the same day");
  l.accounts = all; await refresh(f); x = await look();
  assert.deepEqual([x.p.stand.owe, x.row.omitted, x.open], [5000.5, false, 0], "back, and the note goes");
  l.accounts = all.slice(0, 1); later(f, 24); await refresh(f); assert.equal((await look()).p.stand.owe, 5000.5, "it counts from the new first time");
  later(f, 24); await refresh(f); x = await look();
  assert.deepEqual([x.p.stand.owe, x.p.owner.liabilities, x.p.expensive_debts.length, x.p.connections[0].accounts, x.row.left, x.row.connected, x.row.omitted, x.open], [0, 0, 0, 1, true, false, false, 1], "one note, not one a check");
  const note = x.p.flags.find((n) => n.kind === "stopped_reporting")!; assert.match(note.title, /out of your totals/); assert.match(note.detail, /no longer counts/); assert.doesNotMatch(note.detail, /counts on|still counts/);
  later(f, 24); await refresh(f); assert.equal((await look()).open, 1);
  l.accounts = all; await refresh(f); x = await look();
  assert.deepEqual([x.p.stand.owe, x.row.left, x.row.connected, x.row.owner], [5000.5, false, true, "owner"]);
  // He does not have to wait for the second check.
  l.accounts = all.slice(0, 1); await refresh(f);
  assert.equal((await f.write(`/app/vault/accounts/${x.row.id}`, {}, undefined, "DELETE")).status, 200); assert.equal((await pic(f)).stand.owe, 0);
});

test("a link with nothing to its name proves nothing: it is not ended for that, and its key stays", async () => {
  // B carries checking; A, which has it in the ledger, does not answer that day. Later B wants a sign-in, and A gives only savings.
  const f = await vault("empty"), a = await connect(f, "a", [chk, save], { owner: "owner" }), real = f.provider.refresh.bind(f.provider), ta = tokenOf(f, a.connection_id);
  let down = true; f.provider.refresh = async (t) => { if (down && t === ta) throw new Error("timeout"); return real(t); };
  const b = await connect(f, "b", [chk]), tb = tokenOf(f, b.connection_id); assert.notEqual(b.connection_id, a.connection_id);
  await refresh(f);
  down = false; f.provider.breakToken(tb); live(f, a.connection_id).accounts = as("a", save);
  const x = await refresh(f);
  assert.deepEqual(x.needs_relink, [b.connection_id]); assert.equal(f.provider.revoked.size, 0); assert.equal(tokenOf(f, b.connection_id), tb);
  assert.equal((await pic(f)).stand.have, 2265.34, "checking still counts");
});

test("an old link with a card on it: the bank has no lasting name for cards, so he is asked, and it counts once until he says", async () => {
  const f = await vault("cardlink"), a = await connect(f, "a", [chk, card], { owner: "owner" }), old = tokenOf(f, a.connection_id);
  f.provider.breakToken(old);
  const b = await connect(f, "b", [chk, card], { owner: "owner" });
  assert.equal(f.provider.revoked.size, 0); assert.deepEqual([(await rows(f)).length, (await pic(f)).stand.owe], [3, 5000.5]);
  assert.deepEqual((await rows(f)).filter((x) => x.last4 === "3333").map((x) => [x.waits, x.like?.owner ?? null]).sort(), [[false, null], [true, "owner"]]);
  await itIs(f, b, "3333");
  assert.deepEqual((await rows(f)).map((x) => [x.last4, x.connected]).sort(), [["1111", true], ["3333", true]]); assert.equal((await pic(f)).stand.owe, 5000.5);
  assert.ok(f.provider.revoked.has(old), "nothing is left on the old sign-in, so nobody asks him for it"); assert.equal((await pic(f)).connections.length, 1);
});

test("a later account on her link is not matched to his; whose link it is, is known from the link or from what is on it", async () => {
  for (const how of ["the link", "its accounts"]) {
    const f = await vault(`later-${how.length}`); await connect(f, "a", [bare], { owner: "owner" });
    const hers = await connect(f, "b", [save, card], how === "the link" ? { owner: "shared" } : {});
    if (how !== "the link") await place(f, { [hers.came[0].id]: "shared" });
    f.provider.breakToken(f.store.getToken(f.store.read().connections[0].id)!);
    live(f, hers.connection_id).accounts.push(...as("b", { ...bare, balance: 7 }));
    await refresh(f);
    assert.deepEqual((await rows(f)).map((x) => [x.owner, x.amount]).sort(), [["owner", 2171.31], [how === "the link" ? "shared" : "unknown", 5000.5], ["shared", 94.03], ["unknown", 7]].sort(), how);
  }
});

test("his card is on her link too: found once to be the record it is, it stays that one, whoever the link turns out to be of", async () => {
  const f = await vault("known"), a = await connect(f, "a", [card], { owner: "owner" }), b = await connect(f, "b", [card, save]);
  assert.equal(b.accounts, 2); await itIs(f, b, "3333"); assert.equal((await rows(f)).length, 2);
  await place(f, { [b.came.find((x) => x.last4 === "2222")!.id]: "shared" });
  for (let i = 0; i < 2; i++) { await refresh(f); assert.deepEqual((await rows(f)).map((x) => [x.last4, x.owner]).sort(), [["2222", "shared"], ["3333", "owner"]]); }
  assert.equal((await pic(f)).stand.owe, 5000.5);
  // Her bank leaves it out once: that is not forgotten.
  const slip = live(f, b.connection_id), whole = slip.accounts; slip.accounts = as("b", save); await refresh(f); slip.accounts = whole; await refresh(f);
  assert.equal((await rows(f)).length, 2);
  // The link that had it wants a sign-in: it comes over, still his.
  f.provider.breakToken(tokenOf(f, a.connection_id)); await refresh(f);
  assert.deepEqual((await rows(f)).map((x) => [x.last4, x.owner, x.connected]).sort(), [["2222", "shared", true], ["3333", "owner", true]]);
  // What the link stops giving is forgotten, and so is a record that was deleted.
  const l = live(f, b.connection_id), known = () => Object.keys(f.store.read().connections.find((x) => x.id === b.connection_id)!.known ?? {}).sort();
  assert.deepEqual(known(), ["k-b", "s-b"]); l.accounts = as("b", save); await refresh(f); later(f, 25); await refresh(f); assert.deepEqual(known(), ["s-b"]);
  const cardRow = (await rows(f)).find((x) => x.last4 === "3333")!; assert.equal((await f.write(`/app/vault/accounts/${cardRow.id}`, {}, undefined, "DELETE")).status, 200);
  l.accounts = as("b", save, card); await refresh(f);
  assert.deepEqual((await rows(f)).map((x) => [x.last4, x.owner]).sort(), [["2222", "shared"], ["3333", "unknown"]]);
});

test("a good answer read while another bank link is made starts the day again", async () => {
  const f = await vault("between"), a = await connect(f, "a", [chk, card], { owner: "owner" }), l = live(f, a.connection_id), all = l.accounts;
  l.accounts = all.slice(0, 1); await refresh(f); assert.equal((await pic(f)).flags.length, 1);
  l.accounts = all; later(f, 20); await connect(f, "b", [save], { owner: "owner" });
  assert.equal((await rows(f)).find((x) => x.last4 === "3333")!.omitted, false); assert.equal((await pic(f)).flags.length, 0);
  l.accounts = all.slice(0, 1); later(f, 6); await refresh(f);
  assert.equal((await pic(f)).stand.owe, 5000.5);
});

test("a good answer in between starts the day again for what a link's account was found to be, too", async () => {
  const f = await vault("between-known"); await connect(f, "a", [card], { owner: "owner" });
  const b = await connect(f, "b", [card, save]); await itIs(f, b, "3333");
  const l = live(f, b.connection_id), whole = l.accounts, cards = async () => (await rows(f)).filter((x) => x.last4 === "3333").map((x) => x.owner);
  await place(f, { [b.came.find((x) => x.last4 === "2222")!.id]: "shared" });
  l.accounts = as("b", save); await refresh(f);
  l.accounts = whole; later(f, 20); await connect(f, "c", [chk], { owner: "owner" });
  l.accounts = as("b", save); later(f, 6); await refresh(f);
  l.accounts = whole; await refresh(f);
  assert.deepEqual(await cards(), ["owner"], "no second one of it");
});

test("the bank leaves the card out of one link and gives it in the other, in one check: nothing is posted, for it counts", async () => {
  const f = await vault("samecheck"), a = await connect(f, "a", [chk, card], { owner: "owner" }), b = await connect(f, "b", [card, save], { owner: "owner" }), la = live(f, a.connection_id), lb = live(f, b.connection_id), whole = lb.accounts;
  await itIs(f, b, "3333");
  la.accounts = la.accounts.slice(0, 1); lb.accounts = as("b", save); await refresh(f);
  assert.deepEqual([f.posted.length, (await pic(f)).stand.owe], [1, 5000.5], "left out of both: it counts on, and he is told");
  lb.accounts = whole; later(f, 25); await refresh(f);
  assert.deepEqual([f.posted.length, (await pic(f)).stand.owe, (await pic(f)).flags.length], [1, 5000.5, 0], "it never left his totals");
  // The first time it is left out, just the same.
  const g = await vault("samecheck-first"), c = await connect(g, "a", [chk, card], { owner: "owner" }); await itIs(g, await connect(g, "b", [card, save], { owner: "owner" }), "3333");
  live(g, c.connection_id).accounts = as("a", chk); await refresh(g);
  assert.deepEqual([g.posted.length, (await pic(g)).stand.owe], [0, 5000.5]);
});

test("no lasting name in the answer of this check, no proof: the old link stays with its key", async () => {
  const f = await vault("noname"), a = await connect(f, "a", [chk], { owner: "owner" }), b = await connect(f, "b", [chk, save], { owner: "owner" });
  live(f, b.connection_id).accounts = as("b", { ...chk, persistent_id: null }, save);
  // B has the record, with the name from before; A wants a sign-in.
  await f.store.mutate((l) => { const x = l.accounts.find((y) => y.last4 === "1111")!; x.connection_id = b.connection_id; x.provider_account_id = "c-b"; });
  f.provider.breakToken(tokenOf(f, a.connection_id));
  assert.deepEqual((await refresh(f)).needs_relink, [a.connection_id]); assert.equal(f.provider.revoked.size, 0);
});

test("an account that left her link long ago does not say whose link it is", async () => {
  const f = await vault("history"); await connect(f, "a", [bare], { owner: "owner" });
  const hers = await connect(f, "b", [save, card]), of = (n: string) => hers.came.find((x) => x.last4 === n)!.id, l = live(f, hers.connection_id);
  await place(f, { [of("2222")]: "shared", [of("3333")]: "owner" });
  l.accounts = as("b", save); await refresh(f); later(f, 25); await refresh(f);
  f.provider.breakToken(f.store.getToken(f.store.read().connections[0].id)!);
  l.accounts = as("b", save, { ...bare, balance: 7 }); await refresh(f);
  assert.deepEqual((await rows(f)).filter((x) => x.last4 === "1111").map((x) => [x.owner, x.amount]).sort(), [["owner", 2171.31], ["unknown", 7]]);
});

test("two lasting names never become one, and a name of digits is kept without a digit", async () => {
  const f = await vault("names"); await connect(f, "a", [{ ...chk, persistent_id: "abc0" }], { owner: "owner" }); await connect(f, "b", [{ ...chk, persistent_id: "abcg", balance: 7 }], { owner: "owner" });
  assert.equal((await rows(f)).length, 2);
  assert.ok(f.store.read().accounts.every((a) => !/\d/.test(a.persistent_id!)));
});

/* Two sign-ins, one look: bank, name and last four prove nothing across them. */
test("two of his cards with the same name and last four, on two sign-ins, are two: he says so and both count", async () => {
  const f = await vault("two"), a = await connect(f, "a", [card], { owner: "owner" }), r = await connect(f, "b", [{ ...card, balance: 40 }], { owner: "business" }), mine = r.came[0];
  assert.deepEqual([mine.is_new, mine.like?.id, mine.like?.last4], [true, a.came[0].id, "3333"]);
  let p = await pic(f); assert.deepEqual([p.stand.owe, p.owner.liabilities, p.cash_flow.minimums_counted, p.expensive_debts.length], [5000.5, 5000.5, 1, 1], "counted once until he says");
  const lines = (await json<{ lines: string[] }>(f.svc("/api/vault/summary"))).lines.join("\n"); assert.match(lines, /Not in any total: Harbor — Freedom \(3333\), 40 USD, because it looks the same as Harbor — Freedom/);
  const plan = await json<{ liabilities: unknown[]; left_out: Array<{ why: string }> }>(f.get("/app/vault/plan")); assert.deepEqual([plan.liabilities.length, plan.left_out.length], [1, 1]);
  await refresh(f); assert.equal((await rows(f)).length, 2, "nor joined later by itself");
  await say(f, mine.id, "acc-other", true, 409); await say(f, "acc-none", a.came[0].id, true, 409);
  assert.equal((await f.write(`/app/vault/accounts/${mine.id}/same`, { as: a.came[0].id }, undefined)).status, 400);
  await say(f, mine.id, a.came[0].id, false);
  p = await pic(f); assert.deepEqual([p.stand.owe, p.cash_flow.minimums_counted], [5040.5, 2]);
  await refresh(f); p = await pic(f); assert.deepEqual([p.stand.owe, p.owners.flatMap((o) => o.accounts).some((x) => x.like)], [5040.5, false], "asked once");
  await say(f, mine.id, a.came[0].id, true, 409);
});

test("it is the same account: one record, his owner and history on it, fed by either sign-in, and his kept number comes along", async () => {
  const f = await vault("one"), a = await connect(f, "a", [card], { owner: "owner" }), r = await connect(f, "b", [{ ...card, balance: 40 }]), mine = r.came[0];
  await f.store.mutate((l) => void (l.accounts.find((x) => x.id === mine.id)!.has_secret_number = true)); f.store.putSecret(mine.id, "kept");
  assert.equal((await say(f, mine.id, a.came[0].id, true)).account.id, a.came[0].id);
  assert.deepEqual((await rows(f)).map((x) => [x.id, x.owner, x.amount, x.has_secret_number, x.like]), [[a.came[0].id, "owner", 5000.5, true, null]]);
  assert.deepEqual([f.store.getSecret(a.came[0].id), f.store.getSecret(mine.id)], ["kept", null]);
  await refresh(f); assert.equal((await rows(f)).length, 1, "the other sign-in gives it too, and it stays one");
  f.provider.breakToken(tokenOf(f, a.connection_id)); await refresh(f);
  assert.deepEqual((await rows(f)).map((x) => [x.id, x.owner, x.amount, x.connected]), [[a.came[0].id, "owner", 40, true]], "and when the first one stops, it comes over");
});

test("three that look alike: after each no, the next one is asked about, and never one he answered", async () => {
  const f = await vault("three"), a = await connect(f, "a", [card], { owner: "owner" }), b = await connect(f, "b", [{ ...card, balance: 40 }], { owner: "owner" });
  await say(f, b.came[0].id, a.came[0].id, false);
  const c = await connect(f, "c", [{ ...card, balance: 7 }], { owner: "owner" }), id = c.came[0].id, first = c.came[0].like!.id;
  const next = (await say(f, id, first, false)).like!.id; assert.notEqual(next, first);
  assert.equal((await pic(f)).stand.owe, 5040.5); assert.equal((await say(f, id, next, false)).like, null); assert.equal((await pic(f)).stand.owe, 5047.5);
});

test("the one it looks like is gone from his totals: it counts, and he is still asked", async () => {
  const f = await vault("ended"), a = await connect(f, "a", [card], { owner: "owner" }); await f.write(`/app/vault/connections/${a.connection_id}/disconnect`, {});
  const r = await connect(f, "b", [{ ...card, balance: 40 }], { owner: "owner" }); assert.equal(r.came[0].like?.id, a.came[0].id); assert.equal((await pic(f)).stand.owe, 40);
  await itIs(f, r, "3333"); assert.deepEqual((await rows(f)).map((x) => [x.id, x.amount, x.connected, x.note]), [[a.came[0].id, 40, true, null]]);
});

/* Connecting and ending: no key without a record, and nothing said that the bank did not confirm. */
test("the accounts do not come in on the first ask: the bank is connected, its key is kept, and the next check brings them", async () => {
  const f = await vault("firstask"), real = f.provider.refresh.bind(f.provider); f.provider.refresh = async () => { throw new Error("timeout"); };
  const r = await connect(f, "a", [chk, card]) as Came & { waiting?: boolean };
  assert.deepEqual([r.waiting, r.came.length, f.provider.revoked.size], [true, 0, 0]); assert.ok(tokenOf(f, r.connection_id));
  assert.deepEqual((await pic(f)).connections.map((c) => [c.status, c.last_refresh_ok, c.accounts]), [["active", false, 0]]);
  f.provider.refresh = real; await refresh(f);
  assert.deepEqual((await pic(f)).connections.map((c) => [c.institution, c.last_refresh_ok, c.accounts]), [["Harbor", true, 2]]); assert.deepEqual((await rows(f)).map((x) => [x.institution, x.owner]).sort(), [["Harbor — Freedom", "unknown"], ["Harbor — Total Checking", "unknown"]]);
});

test("the key cannot be written here: it is ended at the bank at once, and nothing is left behind", async () => {
  const f = await vault("nokey"); f.store.putToken = () => { throw new Error("disk full"); };
  f.provider.script("a", { name: "Harbor", accounts: as("a", chk) });
  const s = await json<{ session: string }>(f.write("/app/vault/connect/start", { webauthn: await f.assertion("connect") }));
  assert.equal((await f.write("/app/vault/connect/complete", { session: s.session, payload: "a" })).status, 500);
  assert.equal(f.provider.revoked.size, 1); assert.deepEqual([f.store.read().connections.length, (await rows(f)).length], [0, 0]);
});

test("the key cannot be written here and the bank does not end it either: it is not forgotten, shown as not ended, and ended once the bank answers", async () => {
  const f = await vault("nokey2"), put = f.store.putToken.bind(f.store), revoke = f.provider.revoke.bind(f.provider);
  f.store.putToken = () => { throw new Error("disk full"); };
  f.provider.revoke = async () => { throw new Error("down"); };
  f.provider.script("a", { name: "Harbor", accounts: as("a", chk) });
  const s = await json<{ session: string }>(f.write("/app/vault/connect/start", { webauthn: await f.assertion("connect") }));
  assert.equal((await f.write("/app/vault/connect/complete", { session: s.session, payload: "a" })).status, 502);
  const ending = async () => ((await pic(f)) as Picture & { ending: Array<{ id: string }> }).ending, [x] = await ending();
  assert.ok(x, "it is listed as not ended");
  assert.equal((await json<any>(f.write(`/app/vault/connections/${x.id}/disconnect`, {}))).provider_revoked, false, "and never called ended");
  f.store.putToken = put; f.provider.revoke = revoke;
  assert.equal((await json<any>(f.write(`/app/vault/connections/${x.id}/disconnect`, {}))).provider_revoked, true);
  assert.equal(f.provider.revoked.size, 1); assert.deepEqual(await ending(), []);
});

test("not ended, and its key was written down after all: once the bank confirms it is over, after a restart too", async () => {
  const f = await vault("nokey3"), put = f.store.putToken.bind(f.store), revoke = f.provider.revoke.bind(f.provider);
  f.store.putToken = () => { throw new Error("disk full"); };
  f.provider.revoke = async () => { throw new Error("down"); };
  f.provider.script("a", { name: "Harbor", accounts: as("a", chk) });
  const s = await json<{ session: string }>(f.write("/app/vault/connect/start", { webauthn: await f.assertion("connect") }));
  assert.equal((await f.write("/app/vault/connect/complete", { session: s.session, payload: "a" })).status, 502);
  type Ending = Picture & { ending: Array<{ id: string; lost?: boolean }> };
  const ending = async () => ((await pic(f)) as Ending).ending, [x] = await ending(), end = () => json<any>(f.write(`/app/vault/connections/${x.id}/disconnect`, {}));
  f.store.putToken = put;
  await end();
  assert.ok(f.store.hasToken(x.id));
  f.restart(); f.provider.revoke = revoke;
  assert.equal((await end()).provider_revoked, true);
  assert.deepEqual([await ending(), f.store.read().connections.some((c) => c.unended)], [[], false]);
});
test("not ended, and the key went with a restart: he is told that only the bank's own site can end it, and nothing says it is tried again", async () => {
  const f = await vault("nokey4");
  f.store.putToken = () => { throw new Error("disk full"); };
  f.provider.revoke = async () => { throw new Error("down"); };
  f.provider.script("a", { name: "Harbor", accounts: as("a", chk) });
  const s = await json<{ session: string }>(f.write("/app/vault/connect/start", { webauthn: await f.assertion("connect") }));
  assert.equal((await f.write("/app/vault/connect/complete", { session: s.session, payload: "a" })).status, 502);
  const ending = async () => ((await pic(f)) as Picture & { ending: Array<{ id: string; lost?: boolean }> }).ending;
  assert.equal((await ending())[0].lost, undefined, "the key is still in mind");
  f.restart();
  const [x] = await ending();
  assert.equal(x.lost, true);
  assert.deepEqual(await json(f.write(`/app/vault/connections/${x.id}/disconnect`, {})), { ok: true, token_deleted: false, provider_revoked: false, lost: true });
  assert.match(JSON.stringify(f.store.readAudit().filter((a) => a.ref === x.id)), /only the bank's own site/);
});

test("the folder of keys cannot be looked into: a bank that is disconnected is not called ended", async (t) => {
  if (process.getuid?.() === 0 || process.platform === "win32") return t.skip("needs a folder that refuses");
  const f = await vault("shut"), r = await connect(f, "a", [chk], { owner: "owner" }), dir = join(f.store.root, "tokens");
  chmodSync(dir, 0o000);
  t.after(() => chmodSync(dir, 0o700));
  assert.deepEqual(await json(f.write(`/app/vault/connections/${r.connection_id}/disconnect`, {})), { ok: true, token_deleted: false, provider_revoked: false });
  chmodSync(dir, 0o700);
  assert.equal((await json<any>(f.write(`/app/vault/connections/${r.connection_id}/disconnect`, {}))).provider_revoked, true);
  assert.equal(f.provider.revoked.size, 1);
});

test("the bank refuses to connect: no half connection stays; and one cut off half way is finished or forgotten by the check", async () => {
  const f = await vault("half"), complete = f.provider.completeLink.bind(f.provider); f.provider.completeLink = async () => { throw new Error("exchange"); };
  const s = await json<{ session: string }>(f.write("/app/vault/connect/start", { webauthn: await f.assertion("connect") }));
  await f.write("/app/vault/connect/complete", { session: s.session, payload: "a" }); assert.equal(f.store.read().connections.length, 0);
  f.provider.completeLink = complete; const r = await connect(f, "a", [chk], { owner: "owner" });
  await f.store.mutate((l) => { l.accounts = []; Object.assign(l.connections[0], { status: "linking", institution: "Your bank", known: {} }); l.connections.push({ ...l.connections[0], id: "con-nokey" }); });
  assert.equal((await pic(f)).connections.length, 0, "not shown while it is made"); await refresh(f); assert.equal(f.store.read().connections.length, 2, "one being made this minute is left alone");
  later(f, 1); await refresh(f);
  assert.deepEqual((await pic(f)).connections.map((c) => [c.id, c.status, c.institution, c.accounts]), [[r.connection_id, "active", "Harbor", 1]]);
});

test("he disconnects and the bank does not confirm: nothing is asked of it any more, the key waits for the retry, and he is told", async () => {
  type Ending = Picture & { ending: Array<{ id: string; institution: string }> };
  const f = await vault("ending"), r = await connect(f, "a", [chk], { owner: "owner" }), t = tokenOf(f, r.connection_id), revoke = f.provider.revoke.bind(f.provider); let asked = 0;
  f.provider.revoke = async () => { asked++; throw new Error("down"); };
  assert.deepEqual(await json(f.write(`/app/vault/connections/${r.connection_id}/disconnect`, {})), { ok: true, token_deleted: false, provider_revoked: false });
  const p = await pic(f) as Ending; assert.deepEqual([p.connections.length, p.ending, p.stand.have], [0, [{ id: r.connection_id, institution: "Harbor" }], 0]); assert.equal(tokenOf(f, r.connection_id), t); assert.equal(asked, 1, "looking at the page is not a new try each time");
  const seen: string[] = [], real = f.provider.refresh.bind(f.provider); f.provider.refresh = async (x) => (seen.push(x), real(x)); await refresh(f); assert.deepEqual(seen, []);
  f.provider.revoke = revoke;
  assert.deepEqual(await json(f.write(`/app/vault/connections/${r.connection_id}/disconnect`, {})), { ok: true, token_deleted: true, provider_revoked: true });
  assert.ok(f.provider.revoked.has(t)); assert.deepEqual((await pic(f) as Ending).ending, []);
  assert.equal((await f.write("/app/vault/connections/con-none/disconnect", {})).status, 404);
});

test("another currency is shown as it is and is in no total, which says so", async () => {
  const f = await vault("euro"), r = await connect(f, "a", [chk, { ...save, currency: "EUR", balance: 900 }, { ...card, currency: "EUR" }], { owner: "owner" });
  const p = await pic(f); assert.deepEqual([p.stand.have, p.stand.owe, p.owner.assets, p.cash_flow.minimums_counted, p.expensive_debts.length], [2171.31, 0, 2171.31, 0, 0]);
  assert.deepEqual((await rows(f)).map((x) => [x.last4, x.currency, x.amount, x.waits]).sort(), [["1111", null, 2171.31, false], ["2222", "EUR", 900, false], ["3333", "EUR", 5000.5, false]]);
  assert.match((await json<{ lines: string[] }>(f.svc("/api/vault/summary"))).lines.join("\n"), /Not in any total: Harbor — College \(2222\), 900 EUR, because it is in EUR/);
  live(f, r.connection_id).accounts = as("a", chk, save, card); await refresh(f); assert.equal((await pic(f)).stand.have, 2265.34, "back in dollars, it counts");
  const plaid = (b: Record<string, unknown>) => toAccount({ account_id: "z", name: "C", type: "depository", balances: { current: 1, ...b } } as never, {}, "Harbor").currency;
  assert.deepEqual([plaid({ iso_currency_code: "eur" }), plaid({ iso_currency_code: null, unofficial_currency_code: "BTC" }), plaid({})], ["EUR", "BTC", "USD"]);
});

test("an edit with one wrong field changes nothing of the account", async () => {
  const f = await vault("edit"), id = (await json<{ account: { id: string } }>(f.write("/app/vault/accounts", { owner: "owner", institution: "Loan", kind: "liability", amount: 7000, as_of: "2026-10-15" }), 201)).account.id;
  for (const bad of [{ apr_pct: 500 }, { min_payment: "much" }, { amount: "a lot" }, { as_of: "soon", amount: 1 }]) assert.equal((await f.write(`/app/vault/accounts/${id}`, { owner: "business", note: "moved", ...bad }, undefined, "PUT")).status, 400, JSON.stringify(bad));
  assert.deepEqual((await rows(f)).map((x) => [x.owner, x.note, x.amount]), [["owner", null, 7000]]);
  const r = await connect(f, "a", [chk], { owner: "owner" }); assert.equal((await f.write(`/app/vault/accounts/${r.came[0].id}`, { owner: "business", amount: 5 }, undefined, "PUT")).status, 400);
  assert.equal((await rows(f)).find((x) => x.last4 === "1111")!.owner, "owner");
});

test("a starting sheet is only for the one it is set up for, and nobody has one by default", () => {
  assert.equal(seedPathFor("omer", {}, ["omer"]), null); assert.equal(seedPathFor("omer", { VAULT_SEED_PATH: "/x/s.csv" }, ["omer"]), "/x/s.csv");
  assert.equal(seedPathFor("omer", { VAULT_SEED_PATH: "/x/s.csv" }, ["omer", "dana"]), null, "two people and no name on it");
  assert.deepEqual(["omer", "dana"].map((u) => seedPathFor(u, { VAULT_SEED_PATH: "/x/s.csv", VAULT_SEED_OWNER: "dana" }, ["omer", "dana"])), [null, "/x/s.csv"]);
});

test("the provider would not end the old link: its key is kept, and it is tried again with the next check", async () => {
  const f = await vault("retry"), first = await connect(f, "a", [chk], { owner: "owner" }), old = tokenOf(f, first.connection_id), revoke = f.provider.revoke.bind(f.provider);
  f.provider.breakToken(old);
  f.provider.revoke = async () => { throw new Error("down"); };
  await connect(f, "b", [chk]);
  assert.equal((await pic(f)).connections.length, 1); assert.equal(tokenOf(f, first.connection_id), old);
  await refresh(f); assert.equal(tokenOf(f, first.connection_id), old);
  f.provider.revoke = revoke; await refresh(f);
  assert.ok(f.provider.revoked.has(old)); assert.equal(f.store.getToken(first.connection_id), null);
  const gone = new PlaidProvider({ PLAID_CLIENT_ID: "x", PLAID_SECRET: "y" } as never, (async () => new Response(JSON.stringify({ error_code: "ITEM_NOT_FOUND" }), { status: 400 })) as never);
  await gone.revoke("t");
});
