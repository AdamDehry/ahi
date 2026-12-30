// Alerts nothing else sends: each goes once, what was already there is not news, and the switch decides.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "alerts-"));
process.env.AHI_GATEWAY_STATE_DIR = root;
process.env.APP_SHABBAT = "off";
const { gatewayStateRoot } = await import("../src/multi-user-paths.js");
const { Alerts, stepAlert } = await import("../src/app-next/alerts.js");
const { addSubscription, savePushSettings } = await import("../src/push.js");

const other = { userId: "dina", admin: true } as never, omer = { userId: "omer", admin: true } as never, NOW = Date.parse("2027-01-05T15:00:00Z");
const ev = (id: string, min: number, more = {}) => ({ id, title: `Event ${id}`, kind: "event", start: new Date(NOW + min * 60_000).toISOString(), ...more });
const rig = (o: { ahead?: unknown[]; moved?: unknown[]; waiting?: unknown[] }, who = omer) => {
  const sent: Array<{ title: string; body: string; source?: string; event?: string }> = [], asked: boolean[] = [];
  let now = NOW, bad = 0;
  const a = new Alerts({
    calendar: () => ({ ahead: (o.ahead ?? []) as never, moved: (o.moved ?? []) as never }), waiting: async (_u, mail) => (asked.push(mail), (o.waiting ?? []) as never), name: (b) => b[0].toUpperCase() + b.slice(1),
    send: (async (_id: string, p: never) => (sent.push(p), bad-- > 0 ? "failed" : "sent")) as never, users: () => [who], now: () => now,
  });
  return { a, sent, asked, fail: (n: number) => void (bad = n), pass: (ms: number) => void (now += ms) };
};

describe("alerts", () => {
  before(async () => {
    assert.ok(gatewayStateRoot().startsWith(root), `state must be the test's own: ${gatewayStateRoot()}`);
    for (const id of ["omer", "dina"]) await addSubscription(id, { endpoint: "https://push.example/1", keys: { p256dh: "a", auth: "b" } });
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it("ten minutes before: once, only what is near, never a block of the week", async () => {
    const r = rig({ ahead: [ev("soon", 9), ev("later", 40), ev("block", 5, { kind: "block" })] });
    await r.a.look();
    await r.a.look();
    assert.deepEqual(r.sent.map((s) => [s.title, s.body, s.source, s.event]), [["Event soon", "In 9 minutes", "calendar", "reminders"]]);
  });
  it("what waits at the first look is not news; what comes after is told once", async () => {
    const o = { waiting: [] as unknown[], moved: [ev("old", 60, { moved: { by: "michael" } })] as unknown[] }, r = rig(o, other);
    await r.a.look();
    assert.equal(r.sent.length, 0);
    o.moved.push(ev("new", 90, { moved: { by: "michael" } }), ev("mine", 90, { moved: { by: "dina" } }), ev("seen", 90, { moved: { by: "michael" }, seen: true }));
    await r.a.look();
    await r.a.look();
    assert.deepEqual(r.sent.map((s) => s.title), ["Michael moved something"]);
  });
  it("mail is asked for only when he turned it on, and at most every five minutes", async () => {
    const r = rig({ waiting: [{ id: "m1", src: "gmail", at: "1", title: "FPL", sub: "Your bill" }] });
    await r.a.look();
    await savePushSettings("omer", { sources: { gmail: { events: { new: true } } } });
    r.pass(6 * 60_000);
    await r.a.look();
    await r.a.look();
    assert.deepEqual(r.asked, [false, true, false]);
  });
  it("a conversation he was told about is news again when a new letter comes in it; one that was not delivered is tried again", async () => {
    const o = { waiting: [{ id: "mail-t1", src: "gmail", at: "2027-01-05T10:00:00Z", title: "Priya", sub: "Roof", to: { mail: "a:t1" } }] }, r = rig(o);
    await r.a.look();
    const next = async (at?: string) => { if (at) o.waiting[0].at = at; r.pass(6 * 60_000); await r.a.look(); return r.sent.splice(0).map((s) => s.title); };
    assert.deepEqual(await next(), []);
    assert.deepEqual(await next("2027-01-05T15:05:00Z"), ["Priya"]);
    assert.deepEqual(await next(), []);
    r.fail(1);
    assert.deepEqual(await next("2027-01-05T15:20:00Z"), ["Priya"]);
    assert.deepEqual(await next(), ["Priya"], "the first try did not arrive");
    assert.deepEqual(await next(), []);
  });
  it("every step of a build speaks only when he asked for it", async () => {
    const sent: unknown[] = [], tell = stepAlert(() => [{ kind: "progress", finished: "The inbox works" }], () => "new app", (async (_i: string, p: never) => (sent.push(p), "sent")) as never, () => [omer]);
    tell("b");
    assert.equal(sent.length, 0);
    await savePushSettings("omer", { sources: { builds: { events: { step: true } } } });
    tell("b");
    assert.equal(sent.length, 1);
  });
});
