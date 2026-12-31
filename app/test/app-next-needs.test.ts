/** The one list of what waits on him: each answer reaches the desk that owns the thing; Undo and Not now really hold. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.AHI_GATEWAY_STATE_DIR = mkdtempSync(join(tmpdir(), "needs-"));
const { Needs } = await import("../src/app-next/needs.js");

const user = { userId: "omer", name: "Omer", admin: true, agents: ["michael"] } as any;
const other = { userId: "dina", name: "Dina", admin: false, agents: ["michael"] } as any;
let now = 1_000_000_000_000;
const items: any[] = [
  { id: "a", owner: "omer", lane: "YELLOW", desk: "Harbor", title: "Send the sheet", brief: "**Send** it", cost_risk: "One email", created: "2026-12-01T00:00:00Z", created_by: "zali", status: "waiting", track: null },
  { id: "b", owner: "omer", lane: "RED", desk: "Money", title: "Pay it", brief: "Pay", cost_risk: "", created: "2026-12-02T00:00:00Z", created_by: "michael", status: "waiting", track: null },
];
const did: string[] = [];
const review = {
  cfg: { place: undefined },
  itemsFor: (o: string) => items.filter((i) => i.owner === o), store: { get: (id: string) => items.find((i) => i.id === id) },
  buildsView: () => ({ sections: { ready: [{ id: "trk-1", close_note: "Works", checks: { passed: 3, total: 3 }, ship: null }, { id: "trk-2", close_note: "Ready", checks: null, ship: { pending: true, active: false, summary: "A faster page", costs: "One restart", ready_by: "michael", manifest: { head: "abcdef123" } } }] } }),
  decide: async (_o: string, id: string, d: string, proof: unknown) => {
    const i = items.find((x) => x.id === id);
    if (i.lane === "RED" && d === "approve" && proof !== "finger") return { ok: false, status: 403, reason: "RED approval requires your fingerprint" };
    i.status = d === "approve" ? "approved" : d === "deny" ? "denied" : "held";
    did.push(`${d} ${id}`);
    return { ok: true, item: i };
  },
  unhold: (_o: string, id: string) => void (items.find((i) => i.id === id).status = "waiting"),
  buildShip: async (_o: string, id: string, restart: string) => (did.push(`ship ${id} ${restart}`), { ok: true }),
  buildClose: () => ({ ok: true }), approveChallenge: async () => ({ ok: true, options: { challenge: "x" } }), shipChallenge: async () => ({ ok: true, options: null }),
  passkeys: { count: () => 0 },
} as any;
const feed = {
  view: () => ({ rows: [
    { id: "trk-3", kind: "needs_you", status: "question", what: "The logo", where: "Blue or gold?", from: "avi", at: "2026-12-03T00:00:00Z", card: "trk-3", action: { kind: "answer", build: "b3", question_build: "b3", question_record: "r9" } },
    { id: "trk-1", kind: "parked", status: "built", what: "Old thing", where: "", from: "zali", at: "2026-12-04T00:00:00Z", card: "trk-1", action: { kind: "close" } },
    { id: "trk-2", kind: "parked", status: "built", what: "Fast page", where: "", from: "zali", at: "2026-12-05T00:00:00Z", card: "trk-2", action: { kind: "close" } },
  ] }),
  close: (_o: string, id: string, k: string) => (did.push(`${k} ${id}`), { ok: true }),
} as any;
const gate = { openFor: () => [], jobsFor: () => [], needsFinger: () => false } as any;
const make = (undoMs = 20) => new Needs({ gate, review, feed, may: (u: any) => u.admin, changed: () => {}, now: () => now, undoMs });
const needs = make();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("one list, oldest first; what is only waiting to be closed does not count as needing him", () => {
  const v = needs.view(user);
  assert.deepEqual(v.open.map((n) => n.id), ["item:a", "item:b", "build:trk-3", "close:trk-1", "ship:trk-2"]);
  assert.equal(needs.openCount(user), 4);
  assert.deepEqual(v.open[2].question, { build: "b3", record: "r9" });
  assert.deepEqual(needs.view(other).open, [], "nobody else sees any of it");
  assert.equal(v.open[0].body, "Send it");
});
test("a plain yes can be taken back for a few seconds, and then really goes", async () => {
  await needs.answer(user, "item:a", "yes");
  assert.equal(items[0].status, "waiting");
  assert.ok(needs.view(user).done[0].canUndo);
  needs.undo(user, "item:a");
  await sleep(50);
  assert.deepEqual(did, []);
  await needs.answer(user, "item:a", "yes");
  await sleep(50);
  assert.deepEqual(did, ["approve a"]);
  const d = needs.view(user).done[0];
  assert.equal(d.result, "Approved");
  assert.ok(!d.canUndo);
  assert.throws(() => needs.undo(user, "item:a"), /already gone through/);
});
test("Undo and the answer going out cannot both win; a changed answer is the only one that goes", async () => {
  const slow: any = { ...items[0], id: "s", status: "waiting" }, was = review.decide;
  items.push(slow);
  did.length = 0;
  let free = () => {};
  review.decide = async (...a: any[]) => (await new Promise<void>((r) => (free = r)), was(...(a as [string, string, string, unknown])));
  await needs.answer(user, "item:s", "yes");
  await sleep(40);
  assert.throws(() => needs.undo(user, "item:s"), /already gone through/, "it is on its way");
  assert.equal(needs.view(user).done.find((x) => x.id === "item:s")!.canUndo, false);
  await assert.rejects(needs.answer(user, "item:s", "no"), /already gone through/);
  free();
  await sleep(10);
  assert.deepEqual(did, ["approve s"]);
  review.decide = was;
  Object.assign(slow, { status: "waiting" });
  did.length = 0;
  const two = make(60);
  await two.answer(user, "item:s", "yes");
  await sleep(40);
  await two.answer(user, "item:s", "no");
  await sleep(35);
  assert.deepEqual(did, [], "the first tap's time is not the second's");
  await sleep(50);
  assert.deepEqual(did, ["deny s"]);
  Object.assign(slow, { status: "waiting" });
  did.length = 0;
  await two.answer(user, "item:s", "yes");
  await two.later(user, "item:s", new Date(now + 3_600_000).toISOString());
  await sleep(90);
  assert.deepEqual(did, [], "put off after all");
  items.pop();
});
test("what takes a fingerprint never goes on a tap", async () => {
  await assert.rejects(needs.answer(user, "item:b", "yes"), /fingerprint/);
  await assert.rejects(needs.answer(user, "item:b", "yes", "wrong"), /fingerprint/);
  await needs.answer(user, "item:b", "yes", "finger");
  assert.equal(items[1].status, "approved");
});
test("not now comes back at its time; held until I say is the desk's own hold, and can be taken back", async () => {
  await needs.later(user, "build:trk-3", new Date(now + 3_600_000).toISOString());
  assert.ok(!needs.view(user).open.some((n) => n.id === "build:trk-3"));
  now += 3_700_000;
  assert.ok(needs.view(user).open.some((n) => n.id === "build:trk-3"));
  items[0].status = "waiting";
  await needs.later(user, "item:a", null);
  assert.equal(items[0].status, "held");
  assert.equal(needs.view(user).later[0].id, "item:a");
  needs.undo(user, "item:a");
  assert.equal(items[0].status, "waiting");
});
test("ship, close and no reach the right desk", async () => {
  did.length = 0;
  await needs.answer(user, "ship:trk-2", "yes");
  await needs.answer(user, "close:trk-1", "yes");
  await needs.answer(user, "item:a", "no");
  await assert.rejects(needs.answer(user, "build:trk-3", "yes"), /words/);
  await sleep(60);
  assert.deepEqual(did.sort(), ["closed trk-1", "deny a", "ship trk-2 wait"].sort());
});
test("an answer whose Undo ran out while the gateway was down is handed over at the start", async () => {
  items[0].status = "waiting";
  did.length = 0;
  await make(60_000).answer(user, "item:a", "yes");
  now += 120_000;
  make().resume(() => user);
  await sleep(30);
  assert.deepEqual(did, ["approve a"]);
});
