/** Alerts held through quiet time: none is lost by two at once, by a push that fails, or by a long list. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import webpush from "web-push";

process.env.AHI_GATEWAY_STATE_DIR = mkdtempSync(join(tmpdir(), "push-held-"));
process.env.APP_SHABBAT = "off";
const keys = webpush.generateVAPIDKeys();
Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "https://ahi.example" });
const got: any[] = [];
let how: () => Promise<unknown> = async () => {};
(webpush as any).sendNotification = async (_s: unknown, p: string) => { await how(); got.push(JSON.parse(p)); };
const { addSubscription, deliverHeld, getPushSettings, savePushSettings, sendPushToUser, setCalling } = await import("../src/push.js");
const quiet = (on: boolean, id: string) => savePushSettings(id, { quietHours: on ? { enabled: true, start: "00:00", end: "23:59", tz: "UTC" } : { enabled: false } });
const start = async (id: string) => { got.length = 0; how = async () => {}; await addSubscription(id, { endpoint: `https://push.example/${id}`, keys: { p256dh: "a", auth: "b" } }); await quiet(true, id); };
const put = (id: string, n: number, more = {}) => Promise.all(Array.from({ length: n }, (_, i) => sendPushToUser(id, { title: `Thing ${i}`, body: "x", ...more })));

test("many at the same moment, with a settings change in between: every one is held and told", async () => {
  await start("a");
  const [said] = await Promise.all([put("a", 12), savePushSettings("a", { tone: "Bell" }), addSubscription("a", { endpoint: "https://push.example/a2", keys: { p256dh: "a", auth: "b" } })]);
  assert.ok(said.every((x) => x === "quiet-hours"));
  assert.equal(await deliverHeld("a"), 0, "not while it is quiet");
  await quiet(false, "a");
  assert.deepEqual([getPushSettings("a").tone, getPushSettings("a").deviceCount], ["Bell", 2]);
  assert.equal(await deliverHeld("a"), 2);
  assert.equal(got[0].title, "12 things while it was quiet");
  assert.equal(await deliverHeld("a"), 0, "once");
});
test("the push fails, or the gateway stops in the middle: it is still held and goes later", async () => {
  await start("b");
  await put("b", 3);
  await quiet(false, "b");
  how = async () => { throw Object.assign(new Error("down"), { statusCode: 500 }); };
  const t = Date.now();
  assert.equal(await deliverHeld("b", t), 0);
  how = async () => {};
  assert.equal(await deliverHeld("b", t + 1_000), 0, "not again at once");
  // While it is on its way, a second look does not send it twice, and something new waits its own turn.
  let go!: () => void;
  how = () => new Promise<void>((r) => (go = r));
  const first = deliverHeld("b", t + 120_000);
  assert.equal(await deliverHeld("b", t + 120_000), 0);
  await quiet(true, "b");
  await sendPushToUser("b", { title: "Later", body: "came meanwhile" });
  await quiet(false, "b");
  go();
  assert.equal(await first, 1);
  how = async () => {};
  assert.equal(await deliverHeld("b", t + 121_000), 1);
  assert.deepEqual(got.map((g) => g.title), ["3 things while it was quiet", "Later"]);
});
test("new ones while forty are on their way: the number told is right, whether the push arrives or not", async () => {
  for (const [id, down] of [["e", false], ["f", true]] as const) {
    await start(id);
    await put(id, 40);
    await quiet(false, id);
    let go!: () => void;
    how = () => new Promise<void>((ok, no) => (go = () => (down ? no(Object.assign(new Error("down"), { statusCode: 500 })) : ok())));
    const t = Date.now(), first = deliverHeld(id, t);
    await new Promise((r) => setTimeout(r, 20));
    await quiet(true, id);
    await put(id, 5);
    await quiet(false, id);
    go();
    await first;
    how = async () => {};
    await deliverHeld(id, t + 3_700_000);
    assert.deepEqual(got.map((g) => g.title), down ? ["45 things while it was quiet"] : ["40 things while it was quiet", "5 things while it was quiet"], id);
    assert.equal(await deliverHeld(id, t + 7_400_000), 0);
  }
});
test("more than forty: all are counted; one that asks again by itself is not held", async () => {
  await start("c");
  await put("c", 47);
  assert.equal(await sendPushToUser("c", { title: "Desk", body: "x", again: true }), "quiet-hours");
  await quiet(false, "c");
  await deliverHeld("c");
  assert.equal(got[0].title, "47 things while it was quiet");
  await start("d");
  await put("d", 1);
  await quiet(false, "d");
  await deliverHeld("d");
  assert.equal(got[0].title, "Thing 0");
});
test("ones the version before kept, without a number of their own: a push that fails does not lose count of them", async () => {
  await start("g");
  await put("g", 45);
  const dir = process.env.AHI_GATEWAY_STATE_DIR!, f = (readdirSync(dir, { recursive: true }) as string[]).map((x) => join(dir, x)).find((x) => /\bg\.json$/.test(x))!, s = JSON.parse(readFileSync(f, "utf8"));
  for (const h of s.held) delete h.id;
  writeFileSync(f, JSON.stringify(s));
  await quiet(false, "g");
  how = async () => { throw Object.assign(new Error("down"), { statusCode: 500 }); };
  const t = Date.now();
  assert.equal(await deliverHeld("g", t), 0);
  how = async () => {};
  assert.equal(await deliverHeld("g", t + 3_700_000), 1);
  assert.deepEqual(got.map((x) => x.title), ["45 things while it was quiet"]);
  assert.equal(await deliverHeld("g", t + 7_400_000), 0, "once");
});
test("while he is on a call nothing sounds: it is held and told when he hangs up, without what he answered there", async () => {
  await start("call");
  await quiet(false, "call");
  let on = true;
  const settled = new Set<string>();
  setCalling({ on: (u) => on && u === "call", settled: (_u, need) => settled.has(need) });
  try {
    assert.equal(await sendPushToUser("call", { title: "A", body: "x", need: "ask:1" }), "on-call");
    assert.equal(await sendPushToUser("call", { title: "B", body: "x", need: "ask:2" }), "on-call");
    assert.equal(await sendPushToUser("other", { title: "C", body: "x" }), "no-devices", "only his own call counts");
    assert.equal(await deliverHeld("call"), 0, "not during the call");
    assert.equal(got.length, 0);
    // His calendar comes without a sound; what he asked for himself comes as it is.
    assert.equal(await sendPushToUser("call", { title: "Dentist at 3:30", body: "x", onCall: "still" }), "sent");
    assert.equal(await sendPushToUser("call", { title: "A sample", body: "x", onCall: "send" }), "sent");
    assert.deepEqual(got.map((g) => g.silent), [true, false]);
    settled.add("ask:1");
    on = false;
    got.length = 0;
    assert.equal(await deliverHeld("call"), 1);
    assert.equal(got[0].title, "B");
    // Two of them: one line that says where he was. All answered: nothing.
    on = true;
    for (const need of ["ask:3", "ask:4"]) await sendPushToUser("call", { title: "D", body: "x", need });
    on = false;
    got.length = 0;
    assert.equal(await deliverHeld("call", Date.now() + 200_000), 1);
    assert.equal(got[0].title, "2 things while you were on a call");
    on = true;
    await sendPushToUser("call", { title: "E", body: "x", need: "ask:5" });
    settled.add("ask:5");
    on = false;
    got.length = 0;
    assert.equal(await deliverHeld("call", Date.now() + 400_000), 0);
    assert.equal(got.length, 0);
  } finally {
    setCalling({ on: () => false, settled: () => false });
  }
});

test("more than fit during a call, and the ones that fit were answered on it: the rest are still told about", async () => {
  await start("over");
  await put("over", 5);
  await put("over", 40, { need: "ask:1" });
  await quiet(false, "over");
  setCalling({ on: () => false, settled: (_u, n) => n === "ask:1" });
  assert.equal(await deliverHeld("over"), 1);
  assert.match(got[0].title, /^5 things while/);
  assert.equal(await deliverHeld("over"), 0, "once");
  setCalling({ on: () => false, settled: () => false });
});
