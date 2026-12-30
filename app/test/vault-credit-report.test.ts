/**
 * A credit report never changes, closes or zeroes an account because of a creditor's name, an unknown balance stays
 * unknown, and the same line never comes in twice. Every name and figure here is invented.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { derivePicture } from "../src/vault/picture.js";
import type { Account, Ledger } from "../src/vault/types.js";
import { mockAccount } from "../src/vault/providers/mock.js";
import { makeVault, type Fixture } from "./helpers/vault.js";

const made: Fixture[] = [];
after(() => made.forEach((f) => f.cleanup()));

type Line = { name: string; balance?: string; opened?: string; limit?: string; original?: string; type?: string; state?: "Open" | "Closed"; updated?: string };
/** A report the way it comes out of its PDF. */
const report = (on: string, ...lines: Line[]) => {
  const pair = (a: string, b: string, c: string, d: string) => `  ${a.padEnd(18)}${b.padEnd(28)}${c.padEnd(20)}${d}`;
  const block = (x: Line) => [`${x.name}${x.balance ? `          ${x.balance}` : ""}`, "  Never late", "  Account info",
    pair("Account name", x.name, "Balance", x.balance ?? "-"), pair("Account type", x.type ?? "Revolving", "Balance updated", x.updated ?? on), pair("Date opened", x.opened ?? "Mar 3, 2019", "Credit limit", x.limit ?? "$9,000"),
    pair("Open/closed", x.state ?? "Open", "Monthly payment", "$35"), ...(x.original ? [pair("Status", "Current", "Original balance", x.original)] : []), "  Contact info", ""].join("\n");
  const part = (state: string, title: string) => [title, "", ...lines.filter((x) => (x.state ?? "Open") === state).map(block)].join("\n");
  return ["At a glance", `Date generated: ${on}`, "", part("Open", "Open accounts"), part("Closed", "Closed accounts"), "Public records", "No public records"].join("\n");
};
type Up = { already?: boolean; document: { parsed: { summary: string } | null }; parse_error: string | null };
async function upload(f: Fixture, text: string, name = "harbor-experian.txt"): Promise<Up> {
  const fd = new FormData();
  fd.append("file", new File([text], name, { type: "text/plain" }));
  fd.append("kind", "credit-report");
  const r = await f.app.request("/app/vault/docs", { method: "POST", headers: { "x-ahi-token": "tok-owner-00000000000", "x-ahi-vault": "1" }, body: fd }), t = await r.text();
  assert.ok(r.status < 300, t);
  return JSON.parse(t) as Up;
}
const vault = async (name: string) => { const f = await makeVault(`report-${name}`); made.push(f); return f; };
const add = async (f: Fixture, body: Record<string, unknown>) => ((await (await f.write("/app/vault/accounts", { owner: "owner", kind: "liability", subtype: "credit_card", as_of: "2026-10-01", ...body })).json()) as { account: Account }).account.id;
const book = (f: Fixture): Ledger => f.store.read();
const row = (f: Fixture, id: string) => book(f).accounts.find((a) => a.id === id)!;
const owe = (f: Fixture) => derivePicture(book(f), f.now).stand.owe;

test("a line with the same creditor as an account of his leaves that account alone, and asks", async () => {
  const f = await vault("name"), work = await add(f, { owner: "business", institution: "Harbor Bank card", amount: 4000 }), before = JSON.stringify(row(f, work));
  const r = await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$650" }));
  assert.match(r.document.parsed!.summary, /0 updated, 1 new, 0 closed/);
  assert.equal(JSON.stringify(row(f, work)), before, "not its balance, not its owner, not a word of it");
  const came = book(f).accounts.find((a) => a.id !== work)!; assert.deepEqual([came.figure.amount, came.like], [650, work]);
  assert.equal(owe(f), 4000, "and it is not counted until he says"); assert.match(book(f).flags[0].detail, /in no total until you say/);
});

test("a card closed years ago does not close or zero the one he has at that bank", async () => {
  const f = await vault("closed"), mine = await add(f, { institution: "Harbor Bank card", amount: 4000 });
  await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$0", opened: "Jan 5, 2009", state: "Closed" }));
  assert.deepEqual([row(f, mine).figure.amount, row(f, mine).active, book(f).accounts.length], [4000, true, 1]);
});

test("no balance on the report: the last one stays, and a new line without one is not put in as nothing owed", async () => {
  const f = await vault("unknown"); await upload(f, report("Sep 10, 2026", { name: "HARBOR BANK", balance: "$650" }));
  const id = book(f).accounts[0].id; f.setNow(new Date("2026-10-20T14:00:00Z"));
  const r = await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK" }, { name: "LAKE CREDIT", opened: "Apr 4, 2020" }));
  assert.deepEqual([row(f, id).figure.amount, row(f, id).figure.as_of, row(f, id).active, book(f).accounts.length], [650, "2026-09-10", true, 1]);
  assert.match(r.document.parsed!.summary, /1 without a balance on the report, not added/);
});

test("the next report changes its own line, also when the limit moved; an older one changes nothing; paid and closed is over", async () => {
  const f = await vault("next"); await upload(f, report("Sep 10, 2026", { name: "HARBOR BANK", balance: "$650" }, { name: "HARBOR BANK", balance: "$90", opened: "May 5, 2021" }));
  assert.equal(book(f).accounts.length, 2, "two of one bank are two"); const first = () => book(f).accounts.find((a) => a.lines && a.note?.includes("2019-03-03"))!;
  await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$700", limit: "$12,000" }, { name: "HARBOR BANK", balance: "$90", opened: "May 5, 2021" }));
  assert.deepEqual([first().figure.amount, book(f).accounts.length], [700, 2]);
  await upload(f, report("Aug 10, 2026", { name: "HARBOR BANK", balance: "$10" })); assert.equal(first().figure.amount, 700);
  await upload(f, report("Oct 14, 2026", { name: "HARBOR BANK", balance: "$0", state: "Closed" })); assert.deepEqual([first().figure.amount, first().active, owe(f)], [0, false, 90]);
});

test("the same report twice, or the same line from another bureau, comes in once", async () => {
  const f = await vault("twice"), text = report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$650" });
  await upload(f, text); const r = await upload(f, text); assert.equal(r.already, true);
  assert.deepEqual([book(f).accounts.length, book(f).documents.length, book(f).snapshots.length, owe(f)], [1, 1, 1, 650]);
  await upload(f, report("Oct 12, 2026", { name: "HARBOR BANK", balance: "$660" }), "x-equifax.txt"); assert.deepEqual([book(f).accounts.length, owe(f)], [1, 660]);
});

test("the report first and the bank after it: the same debt is counted once, asked about, and one record when he says so", async () => {
  const f = await vault("before"); await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$650" }));
  const line = book(f).accounts[0].id;
  f.provider.script("t", { name: "Harbor", accounts: [mockAccount({ provider_account_id: "c1", name: "Gold Card", kind: "liability", subtype: "credit_card", last4: "4411", balance: 655 }), mockAccount({ provider_account_id: "c2", name: "Blue Card", kind: "liability", subtype: "credit_card", last4: "4422", balance: 90 }), mockAccount({ provider_account_id: "m", name: "Home loan", kind: "liability", subtype: "mortgage", last4: "7733", balance: 1000 })] });
  const s = (await (await f.write("/app/vault/connect/start", { webauthn: await f.assertion("connect") })).json()) as { session: string };
  const came = ((await (await f.write("/app/vault/connect/complete", { session: s.session, payload: "t" })).json()) as { came: Array<{ id: string; last4: string; like: { id: string } | null }> }).came, by = (n: string) => came.find((a) => a.last4 === n)!;
  assert.deepEqual(["4411", "4422", "7733"].map((n) => by(n).like?.id ?? null), [line, line, null], "each card may be it, a home loan is no card");
  await f.write("/app/vault/accounts/place", { owners: Object.fromEntries(came.map((a) => [a.id, "owner"])) });
  assert.equal(owe(f), 1650, "the one debt once, also when he has said whose they are");
  assert.equal((await f.write(`/app/vault/accounts/${by("4411").id}/same`, { as: line, same: true })).status, 200);
  assert.deepEqual([row(f, line).figure.amount, row(f, line).last4 === null || row(f, line).last4 === "4411", row(f, by("4422").id).like ?? null, owe(f)], [655, true, null, 1745], "the other card is another one: the bank gave both");
});

test("a card he typed in without its last four, and then his bank: asked about too, and another one is another one", async () => {
  const f = await vault("typed"), mine = await add(f, { institution: "Harbor Bank card", amount: 4000 });
  f.provider.script("t", { name: "Harbor", accounts: [mockAccount({ provider_account_id: "c1", name: "Gold Card", kind: "liability", subtype: "credit_card", last4: "4411", balance: 700 })] });
  const s = (await (await f.write("/app/vault/connect/start", { webauthn: await f.assertion("connect") })).json()) as { session: string };
  const [a] = ((await (await f.write("/app/vault/connect/complete", { session: s.session, payload: "t" })).json()) as { came: Array<{ id: string }> }).came;
  await f.write("/app/vault/accounts/place", { owners: { [a.id]: "owner" } });
  assert.equal(owe(f), 4000);
  await f.write(`/app/vault/accounts/${a.id}/same`, { as: mine, same: false });
  assert.deepEqual([owe(f), row(f, a.id).like ?? null], [4700, null]);
});

test("a line with nothing on it but the bank's name closes, zeroes and changes no account", async () => {
  const f = await vault("nameonly"), bare = { name: "HARBOR BANK", opened: "-" };
  await upload(f, report("Sep 10, 2026", { ...bare, balance: "$650" }));
  const id = book(f).accounts[0].id;
  await upload(f, report("Oct 10, 2026", { ...bare, balance: "$0", state: "Closed" }));
  assert.deepEqual([row(f, id).active, row(f, id).figure.amount, owe(f)], [true, 650, 650]);
  await upload(f, report("Oct 11, 2026", { ...bare, balance: "$650" }));
  assert.equal(book(f).accounts.length, 1, "the same line again is not a second debt");
  await upload(f, report("Oct 12, 2026", { ...bare, balance: "$900" }));
  assert.deepEqual([row(f, id).figure.amount, book(f).accounts.length, book(f).accounts[1].like, owe(f)], [650, 2, id, 650], "another sum is asked about");
});

test("he says the line is the card his bank feeds: one record, the bank's figure stays, and later reports leave it", async () => {
  const f = await vault("fed"); f.provider.script("a", { name: "Harbor Bank", accounts: [mockAccount({ provider_account_id: "k", name: "Freedom", last4: "3333", kind: "liability", subtype: "credit_card", balance: 700 })] });
  const s = (await (await f.write("/app/vault/connect/start", { owner: "business", webauthn: await f.assertion("connect") })).json()) as { session: string }; await f.write("/app/vault/connect/complete", { session: s.session, payload: "a" });
  const card = book(f).accounts[0].id; await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$650" }));
  const line = book(f).accounts.find((a) => a.id !== card)!; assert.equal(line.like, card);
  assert.equal((await f.write(`/app/vault/accounts/${line.id}/same`, { as: card, same: true })).status, 200);
  assert.deepEqual(book(f).accounts.map((a) => [a.id, a.owner, a.figure.amount]), [[card, "business", 700]]);
  f.setNow(new Date("2026-11-20T14:00:00Z")); await upload(f, report("Nov 10, 2026", { name: "HARBOR BANK", balance: "$20" }));
  assert.deepEqual(book(f).accounts.map((a) => a.figure.amount), [700]);
});

test("one put in by the version before, which kept no mark on it, is still known", async () => {
  const f = await vault("old"), one = { name: "HARBOR BANK", balance: "$650" }; await upload(f, report("Sep 10, 2026", one));
  await f.store.mutate((l) => { delete l.accounts[0].lines; }); await upload(f, report("Oct 10, 2026", { ...one, balance: "$600" }));
  assert.deepEqual(book(f).accounts.map((a) => a.figure.amount), [600]);
});

/** His bank by a link, with these cards. */
async function bank(f: Awaited<ReturnType<typeof vault>>, cards: Array<[last4: string, balance: number]>) {
  f.provider.script("t", { name: "Harbor", accounts: cards.map(([last4, balance]) => mockAccount({ provider_account_id: `c${last4}`, name: `Card ${last4}`, kind: "liability", subtype: "credit_card", last4, balance })) });
  const s = (await (await f.write("/app/vault/connect/start", { webauthn: await f.assertion("connect") })).json()) as { session: string };
  const { came } = (await (await f.write("/app/vault/connect/complete", { session: s.session, payload: "t" })).json()) as { came: Array<{ id: string; last4: string }> };
  await f.write("/app/vault/accounts/place", { owners: Object.fromEntries(came.map((a) => [a.id, "owner"])) });
  return (last4: string) => row(f, came.find((a) => a.last4 === last4)!.id);
}

test("two loans of one bank from one day: a report with only the other one closes and changes nothing of the first", async () => {
  const f = await vault("loans"), loan = { name: "HARBOR BANK", type: "Installment", limit: "-" };
  await upload(f, report("Sep 10, 2026", { ...loan, balance: "$9,000", original: "$20,000" }));
  const id = book(f).accounts[0].id;
  await upload(f, report("Oct 10, 2026", { ...loan, balance: "$0", original: "$5,000", state: "Closed" }));
  assert.deepEqual([row(f, id).active, row(f, id).figure.amount, owe(f)], [true, 9000, 9000]);
  await upload(f, report("Oct 11, 2026", { ...loan, balance: "$8,500", original: "$20,000" }));
  assert.deepEqual([row(f, id).figure.amount, book(f).accounts.length], [8500, 1], "its own line still changes it");
  await upload(f, report("Oct 12, 2026", { ...loan, balance: "$8,000" }));
  assert.equal(row(f, id).figure.amount, 8000, "a report that does not say what it began with is no contradiction");
});

test("the report does not say what kind it is: the bank's card after it is asked about all the same", async () => {
  const f = await vault("kind");
  await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$650", type: "-" }));
  const line = book(f).accounts[0].id, card = await bank(f, [["4411", 655]]);
  assert.deepEqual([row(f, line).subtype, card("4411").like, owe(f)], ["unknown", line, 650]);
});

test("the same of a line the version before put in, which has its mark only on the note it came with: one debt is not two", async () => {
  const f = await vault("oldkind");
  await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$650", type: "-" }, { name: "HARBOR BANK", balance: "$900", opened: "May 5, 2021", type: "-" }));
  await f.store.mutate((l) => { for (const a of l.accounts) delete a.lines; });
  const [first, second] = [650, 900].map((n) => book(f).accounts.find((a) => a.figure.amount === n)!.id), card = await bank(f, [["4411", 655]]);
  assert.deepEqual([row(f, first).lines, card("4411").like, owe(f)], [undefined, first, 1550]);
  // Settled as one with the first: two lines of a report are two debts already, so the second is not asked about beside it.
  await f.write(`/app/vault/accounts/${card("4411").id}/same`, { as: first, same: true });
  assert.deepEqual([row(f, second).like ?? null, book(f).accounts.length, owe(f)], [null, 2, 1555]);
});

test("one of two settled: the other card is asked about the other line before it counts", async () => {
  const f = await vault("both");
  await upload(f, report("Oct 10, 2026", { name: "HARBOR BANK", balance: "$650" }, { name: "HARBOR BANK", balance: "$900", opened: "May 5, 2021" }));
  const line = (n: number) => book(f).accounts.find((a) => a.lines && a.figure.amount === n)!.id, first = line(650), second = line(900), card = await bank(f, [["4411", 655], ["4422", 700]]);
  assert.deepEqual([card("4411").like, card("4422").like, owe(f)], [first, first, 1550]);
  await f.write(`/app/vault/accounts/${card("4411").id}/same`, { as: first, same: true });
  assert.deepEqual([row(f, first).like ?? null, card("4422").like, owe(f)], [null, second, 1555], "not two more debts");
  await f.write(`/app/vault/accounts/${card("4422").id}/same`, { as: second, same: true });
  assert.deepEqual([book(f).accounts.length, owe(f)], [2, 1355]);
});
