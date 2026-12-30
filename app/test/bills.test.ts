/* ============================================================
   bills.test.ts — every user's OWN private bills.

   Dana sees none of Omer's money; her bills tab starts empty, she fills it
   by hand or by asking Miriam, and nothing crosses between users.
   ============================================================ */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "ahi-bills-test-"));
process.env.AHI_GATEWAY_STATE_DIR = join(SANDBOX, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(SANDBOX, "business");
delete process.env.BILLS_AGENTS;

const bills = await import("../src/bills.ts");
const { takeSentinelFiles } = await import("../src/chat-files/sentinel.ts");
// How each setting holds these lines: reply-lines.test.ts. Here the conversation is free to act.
(await import("../src/reply-lines.ts")).setLineGate({ perm: () => "act", offer() {}, older: () => false });

describe("storage is per user, and only ever the caller's", () => {
  it("each user's bills live in their own data root; a new user starts empty", async () => {
    assert.deepEqual(bills.readBills("dana").bills, []);
    const a = await bills.addBill("omer", { name: "Omer's Insurance", amount: 400, dueDay: 1 });
    assert.ok(a.ok);
    const l = await bills.addBill("dana", { name: "Phone", amount: "85", dueDay: 5, autopay: true });
    assert.ok(l.ok);
    assert.equal(bills.billsPath("dana"), join(SANDBOX, "business", "dana", "bills.json"));
    assert.equal(bills.billsPath("omer"), join(SANDBOX, "business", "omer", "bills.json"));
    assert.deepEqual(bills.readBills("dana").bills.map((b) => b.name), ["Phone"], "none of Omer's");
    assert.deepEqual(bills.readBills("omer").bills.map((b) => b.name), ["Omer's Insurance"], "none of hers");
    assert.ok(!readFileSync(bills.billsPath("dana"), "utf8").includes("Insurance"));
  });

  it("an id from another user's list cannot be edited or deleted through yours", async () => {
    const omerBill = bills.readBills("omer").bills[0];
    const u = await bills.updateBill("dana", omerBill.id, { amount: 1 });
    assert.equal(u.ok, false);
    const d = await bills.deleteBill("dana", omerBill.id);
    assert.equal(d.ok, false);
    assert.equal(bills.readBills("omer").bills[0].amount, 400);
  });

  it("validates input: name required, sane amounts, due day 1-31, https links", async () => {
    assert.equal((await bills.addBill("dana", { amount: 5 })).ok, false);
    assert.equal((await bills.addBill("dana", { name: "X", amount: "abc" })).ok, false);
    assert.equal((await bills.addBill("dana", { name: "X", dueDay: 40 })).ok, false);
    assert.equal((await bills.addBill("dana", { name: "X", link: "javascript:alert(1)" })).ok, false);
    assert.equal((await bills.addBill("dana", { name: "X", recurring: "hourly" })).ok, false);
    const s = await bills.saveBillSettings("dana", { remindDaysBefore: 3, currency: "usd" });
    assert.ok(s.ok);
    assert.deepEqual(bills.readBills("dana").settings, { currency: "USD", remindDaysBefore: 3 });
  });

  it("every change tells the gateway whose bills changed (the tab's live update is scoped by that)", async () => {
    const seen: string[] = [];
    bills.setBillsChangeListener((userId) => seen.push(userId));
    await bills.addBill("dana", { name: "Water", amount: 30, dueDay: 12 });
    bills.setBillsChangeListener(null);
    assert.deepEqual(seen, ["dana"]);
  });
});

describe("Miriam keeps her bills from chat", () => {
  const wait = () => new Promise((r) => setTimeout(r, 80));

  it("an add line in Miriam's reply lands in the turn's user's bills, and the line is hidden", async () => {
    const reply = 'Added your gym, $40 on the 20th.\n[[bill: {"op":"add","name":"Gym","amount":40,"dueDay":20,"recurring":"monthly"}]]';
    const shown = takeSentinelFiles(reply, { userId: "dana", bot: "miriam" });
    assert.equal(shown, "Added your gym, $40 on the 20th.");
    await wait();
    const gym = bills.readBills("dana").bills.find((b) => b.name === "Gym");
    assert.ok(gym);
    assert.equal(gym.updatedBy, "agent:miriam");
    assert.ok(!bills.readBills("omer").bills.some((b) => b.name === "Gym"));
  });

  it("update and delete by id", async () => {
    const gym = bills.readBills("dana").bills.find((b) => b.name === "Gym")!;
    const r = await bills.applyBillSentinels(
      `[[bill: {"op":"update","id":"${gym.id}","amount":45,"autopay":true}]]\nDone.`,
      { userId: "dana", bot: "miriam" },
    );
    assert.equal(r.applied, 1);
    assert.equal(r.cleaned, "Done.");
    assert.equal(bills.readBills("dana").bills.find((b) => b.id === gym.id)!.amount, 45);
    await bills.applyBillSentinels(`[[bill: {"op":"delete","id":"${gym.id}"}]]`, { userId: "dana", bot: "miriam" });
    assert.ok(!bills.readBills("dana").bills.some((b) => b.id === gym.id));
  });

  it("another agent, an unknown sender, or no user: stripped and ignored", async () => {
    const line = '[[bill: {"op":"add","name":"Sneaky","amount":1}]]';
    for (const opts of [
      { userId: "dana", bot: "michael" },
      { userId: "unknown", bot: "miriam" },
      { userId: null, bot: "miriam" },
    ]) {
      const r = await bills.applyBillSentinels(`ok\n${line}`, opts);
      assert.equal(r.cleaned, "ok");
      assert.equal(r.applied, 0);
    }
    assert.ok(!bills.readBills("dana").bills.some((b) => b.name === "Sneaky"));
  });

  it("Miriam is told how, and sees only that user's list", () => {
    const h = bills.billsAgentHint("miriam", "dana", "Dana");
    assert.match(h, /Dana's own private bills/);
    assert.match(h, /Phone/);
    assert.doesNotMatch(h, /Insurance/, "Omer's bills never reach her Miriam");
    assert.equal(bills.billsAgentHint("michael", "omer", "Omer"), "");
    assert.equal(bills.billsAgentHint("miriam", "unknown", "?"), "");
  });

  it("a list that cannot be read does not stop the conversation, and is not told as an empty one", () => {
    const at = bills.billsPath("dana"), was = readFileSync(at, "utf8");
    try {
      writeFileSync(at, was.slice(0, -20));
      const h = bills.billsAgentHint("miriam", "dana", "Dana");
      assert.match(h, /cannot be read right now/);
      assert.doesNotMatch(h, /"op":"add"/);
    } finally {
      writeFileSync(at, was);
    }
  });

  it("no bills file is created for a user who never had one", () => {
    assert.equal(existsSync(bills.billsPath("ruth")), false);
    bills.readBills("ruth");
    assert.equal(existsSync(bills.billsPath("ruth")), false);
  });
});
