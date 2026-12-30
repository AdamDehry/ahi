/** Paid is said for the due date that stood on the page he paid from, and only for that one. */
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.AHI_GATEWAY_BUSINESS_DIR = mkdtempSync(join(tmpdir(), "bills-paid-"));
process.env.AHI_GATEWAY_STATE_DIR = mkdtempSync(join(tmpdir(), "bills-paid-state-"));
const { addBill, billsPath, billsToChange, paidNow, saveBillSettings, shownDue } = await import("../src/bills.js");
const { moneyRoutes, remindBills } = await import("../src/app-next/money.js");

const user = { userId: "omer", name: "Omer", timezone: "UTC" } as never, day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
let keys = 1;
const routes = new Map<string, (a: { user: never; body: Record<string, unknown> }) => unknown>();
moneyRoutes(((_m: string, path: string, _l: string, fn: never) => void routes.set(path, fn)) as never, { count: () => keys } as never);
const paid = async (body: Record<string, unknown>) => (await routes.get("/app/bills/paid")!({ user, body })) as { paidFor: string | null };
const bill = async (b: Record<string, unknown>) => { const r = await addBill("omer", { name: "Electric", ...b }); assert.ok(r.ok); return r.bill!.id; };
const of = (id: string) => billsToChange("omer").bills.find((b) => b.id === id)!;

test("he paid the one that was due yesterday, and says so today: the next one is not paid by it", async () => {
  const id = await bill({ recurring: "weekly", dueDate: day(-1) });
  assert.equal(shownDue(of(id), day(0)), day(6), "today the page shows the next one");
  await paid({ id, due: day(-1) });
  assert.equal(of(id).paidFor, day(-1)); assert.notEqual(of(id).paidFor, shownDue(of(id), day(0)));
  await paid({ id, due: day(6) }); assert.equal(of(id).paidFor, day(6));
  assert.equal((await paid({ id, due: day(-1) })).paidFor, day(6), "a page left open does not take back a later one");
  await paid({ id, due: day(-1), undo: true }); assert.equal(of(id).paidFor, day(6), "nor does its undo");
  await paid({ id, due: day(6), undo: true }); assert.equal(of(id).paidFor, null);
});

test("only a day this bill really falls on, and not one still further off", async () => {
  const id = await bill({ recurring: "weekly", dueDate: day(-1) });
  for (const due of [day(0), day(13), "soon", "2026-13-45"]) await assert.rejects(paid({ id, due }), /has changed since/, due);
  assert.equal(of(id).paidFor ?? null, null);
  assert.equal((await paid({ id })).paidFor, day(6), "the app of before names no day: the next one, as it was");
});

test("a bill that comes once stays on its own day after that day, so once paid it is paid", async () => {
  const id = await bill({ recurring: "once", dueDate: day(-3) });
  assert.equal(shownDue(of(id), day(0)), day(-3));
  await paid({ id, due: day(-3) }); assert.equal(of(id).paidFor, shownDue(of(id), day(400)));
});

test("how he confirms is asked of the server: a passkey counts also for one who has no vault", async () => {
  const how = () => routes.get("/app/bills/confirm")!({ user, body: {} });
  assert.deepEqual(how(), { finger: true }); keys = 0; assert.deepEqual(how(), { finger: false });
});

test("a bill with no due date is paid once he says so: for good when it comes once, else for its own week, month or year", async () => {
  const at = "2031-05-10", b = (recurring: string, paidFor: string | null) => paidNow({ recurring: recurring as never, dueDate: null, dueDay: null, paidFor }, at);
  assert.deepEqual([b("once", null), b("once", "2030-01-01"), b("monthly", "2031-05-01"), b("monthly", "2031-04-30"), b("weekly", "2031-05-05"), b("weekly", "2031-05-03"), b("yearly", "2031-01-01"), b("yearly", "2030-12-31")], [false, true, true, false, true, false, true, false]);
  const id = await bill({ recurring: "once" });
  await paid({ id }); assert.equal(paidNow(of(id), day(0)), true);
  await paid({ id, undo: true }); assert.equal(paidNow(of(id), day(0)), false);
  assert.equal(paidNow({ recurring: "weekly", dueDate: day(-1), dueDay: null, paidFor: day(-1) }, day(0)), false, "with a date, the date is what counts");
});

test("what he is handed to pay says which money it is", async () => {
  await saveBillSettings("omer", { currency: "EUR" });
  const id = await bill({ amount: 500, link: "https://bank.example/pay" });
  assert.deepEqual(await routes.get("/app/bills/pay")!({ user, body: { id, sure: true } }), { url: "https://bank.example/pay", amount: 500, currency: "EUR" });
  await saveBillSettings("omer", { currency: "USD" });
});

test("a bills file that cannot be read stops the reminders of its own person only", async () => {
  const at = new Date("2031-05-13T15:00:00Z"), two = ["noa", "dan"].map((userId) => ({ userId, name: userId, timezone: "UTC" })) as never[];
  for (const u of ["noa", "dan"]) { await addBill(u, { name: "Water", recurring: "once", dueDate: "2031-05-14" }); await saveBillSettings(u, { remindDaysBefore: 1 }); }
  const p = billsPath("noa"), was = readFileSync(p, "utf8"), sent: string[] = [], send = async (id: string) => (sent.push(id), "sent");
  writeFileSync(p, was.slice(0, -9));
  assert.equal(await remindBills(two, send, at), 1);
  assert.deepEqual(sent, ["dan"]);
  writeFileSync(p, was);
  assert.equal(await remindBills(two, send, at), 1, "and theirs comes once it can be read");
  assert.deepEqual(sent, ["dan", "noa"]);
});

test("a bill put in as already paid is paid", async () => {
  const id = await bill({ recurring: "monthly", dueDate: day(3), paidFor: day(3) });
  assert.equal(of(id).paidFor, day(3)); assert.equal(paidNow(of(id), day(0)), true);
  assert.equal("paidFor" in of(await bill({})), false);
});
