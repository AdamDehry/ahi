/** Routines: nothing runs on Shabbat whoever asks, a job due just before it waits for the end, and a restart does not skip a question. */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { Hono } from "hono";

Object.assign(process.env, { AHI_JEWISH_CALENDAR: "true", AHI_HOME_LAT: "26.01", AHI_HOME_LON: "-80.15", AHI_HOME_TZ: "America/New_York" });
process.env.AHI_GATEWAY_STATE_DIR = mkdtempSync(join(tmpdir(), "routines-"));
process.env.AHI_USERS_FILE = join(process.env.AHI_GATEWAY_STATE_DIR, "users.json");
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([{ token: "omer-token-000000000000", name: "Omer", telegramChatId: null, agents: ["michael"], admin: true, operator: true }]));
const { Routines } = await import("../src/app-next/routines.js");
const { StateFile, router } = await import("../src/app-next/kit.js");
const omer = { userId: "omer", name: "Omer", admin: true, operator: true, timezone: "America/New_York", agents: ["michael"] } as any;
const file = new StateFile<{ list: any[] }>("routines.json", () => ({ list: [] }));
// Friday January 1 2027: candle-lighting about 5:20 PM there, nightfall on Saturday about 6:50 PM.
const DUE = Date.parse("2027-01-01T22:00:00Z"), NIGHT = Date.parse("2027-01-01T23:30:00Z"), WEEK = Date.parse("2026-12-30T15:00:00Z");
const rest = () => new Promise((r) => setTimeout(r, 15));
let ran: string[] = [], now = NIGHT, answer: string | null = null, said: (s: string) => void = () => {};
const make = () => {
  const r = new Routines({ user: () => omer, agent: () => "michael", run: async (_u, _b, id) => (ran.push(id), "QUIET: done"), tell: async () => {}, onlyFailures: () => false, changed: () => {}, now: () => now,
    ask: () => new Promise<string>((ok) => (answer === null ? (said = ok) : ok(answer))) });
  const app = new Hono();
  r.routes(router(app, () => omer));
  return { r, post: async (p: string, b: object = {}, method = "POST") => { const x = await app.request(`/app/routines/${p}`, { method, headers: { "x-ahi-review": "1" }, body: JSON.stringify(b) }); return { status: x.status, body: (await x.json()) as any }; } };
};
const routine = (more: object = {}) => ({ id: "rt-1", userId: "omer", bot: "michael", what: "Read the board", why: "", days: [5], time: "17:00", on: true, at: "2026-12-01T00:00:00Z", next: new Date(DUE).toISOString(), runs: [], answers: [], ...more });
beforeEach(() => { ran = []; now = NIGHT; answer = null; file.change((s) => void (s.list = [routine()])); });

test("due just before Shabbat while the server was off: it waits for nightfall, runs once then, and is not lost", async () => {
  const { r } = make();
  r.tick();
  await rest();
  assert.deepEqual(ran, []);
  const next = Date.parse(file.read().list[0].next);
  assert.ok(next > Date.parse("2027-01-02T23:00:00Z") && next < Date.parse("2027-01-03T01:00:00Z"), new Date(next).toISOString());
  now = next - 60_000;
  r.tick();
  await rest();
  assert.deepEqual(ran, []);
  now = next + 1_000;
  r.tick();
  r.tick();
  await rest();
  assert.deepEqual(ran, ["rt-1"]);
  assert.ok(Date.parse(file.read().list[0].next) > now + 86_400_000, "then its own next time");
});
test("Run now: refused on Shabbat, and no other way in runs it either", async () => {
  const { r, post } = make();
  assert.equal((await post("rt-1/run")).status, 409);
  await r.runOne("rt-1");
  assert.deepEqual(ran, []);
  now = WEEK;
  assert.equal((await post("rt-1/run")).status, 200);
  await rest();
  assert.deepEqual(ran, ["rt-1"]);
});
test("a restart while a new routine is being read: it is read again, and does not run before that is done", async () => {
  now = WEEK;
  file.change((s) => void (s.list = [routine({ checking: true, next: new Date(WEEK - 60_000).toISOString() })]));
  const { r, post } = make();
  r.start();
  r.tick();
  await rest();
  assert.deepEqual(ran, []);
  assert.equal(r.list("omer")[0].checking, true);
  said("Which board do you mean?");
  await rest();
  assert.equal(r.list("omer")[0].question, "Which board do you mean?");
  now += 3 * 86_400_000;
  r.tick();
  await rest();
  assert.deepEqual(ran, [], "and not before he answers");
  answer = "CLEAR";
  assert.equal((await post("rt-1/answer", { answer: "The Harbor one", question: file.read().list[0].question })).status, 200);
  await rest();
  assert.equal(r.list("omer")[0].question, null);
  assert.ok(r.list("omer")[0].next);
  r.stop();
});
test("the reading fails: it does not run and is not taken as clear; it is read again by itself, and he is told why it waits", async () => {
  now = WEEK;
  let how: () => Promise<string> = async () => { throw new Error("no answer"); }, asked = 0;
  const app = new Hono(), r = new Routines({ user: () => omer, agent: () => "michael", run: async (_u, _b, id) => (ran.push(id), "QUIET: done"), tell: async () => {}, onlyFailures: () => false, changed: () => {}, now: () => now,
    ask: () => (asked++, how()), outside: { list: () => [], run: () => {}, set: async () => {} } as any });
  r.routes(router(app, () => omer));
  const post = async (p: string, b: object = {}) => (await app.request(`/app/routines/${p}`, { method: "POST", headers: { "x-ahi-review": "1" }, body: JSON.stringify(b) })).status;
  file.change((s) => void (s.list = [routine({ checking: true, next: new Date(WEEK - 60_000).toISOString() })]));
  r.tick(); await rest();
  for (const bad of ["", "I am not sure about this one."]) {
    how = async () => bad;
    now += 3_600_001;
    r.tick(); await rest();
    const seen = r.list("omer")[0];
    assert.deepEqual([seen.checking, seen.question, /could not be read/.test(seen.note ?? "")], [false, null, true], bad);
  }
  assert.equal(asked, 3);
  r.tick(); await rest();
  assert.equal(asked, 3, "not again at once");
  assert.equal(await post("rt-1/run"), 409);
  await r.runOne("rt-1");
  assert.deepEqual(ran, []);
  how = async () => "CLEAR";
  now += 3_600_001;
  r.tick(); await rest();
  assert.deepEqual([r.list("omer")[0].note, asked], [null, 4]);
  assert.equal(await post("rt-1/run"), 200);
  await rest();
  assert.deepEqual(ran, ["rt-1"]);
});
test("one with an open question, or still being read, is not run by any way in", async () => {
  now = WEEK;
  for (const more of [{ question: "Which board?" }, { checking: true }]) {
    file.change((s) => void (s.list = [routine(more)]));
    const { r, post } = make();
    assert.equal((await post("rt-1/run")).status, 409);
    await r.runOne("rt-1");
    assert.deepEqual(ran, []);
  }
});
test("an answer about the old words does not settle the new ones", async () => {
  now = WEEK;
  file.change((s) => void (s.list = [routine({ question: "Which board?" })]));
  const { r, post } = make();
  assert.equal((await post("rt-1/answer", { answer: "The Harbor one", question: file.read().list[0].question })).status, 200);
  const old = said;
  assert.equal((await post("rt-1", { rev: r.list("omer")[0].rev, what: "Read the other board", why: "", days: [5], time: "17:00" }, "PUT")).status, 200);
  const fresh = said;
  assert.notEqual(old, fresh, "read again with the new words");
  old("CLEAR");
  await rest();
  assert.equal(r.list("omer")[0].checking, true);
  fresh("Which other board?");
  await rest();
  assert.equal(r.list("omer")[0].question, "Which other board?");
});

test("two tabs: a change made from an older state is refused, and an answer goes only to the question it was written for", async () => {
  now = WEEK;
  const { r, post } = make(), opened = r.list("omer")[0].rev, form = { what: "Read the board", why: "", days: [5], time: "09:00" };
  assert.equal((await post("rt-1", { ...form, rev: opened, what: "Read the board and say what is new", time: "17:00" }, "PUT")).status, 200);
  assert.equal((await post("rt-1", { ...form, rev: opened }, "PUT")).status, 409);
  assert.equal((await post("rt-1", form, "PUT")).status, 409, "nor without saying from which");
  assert.deepEqual([file.read().list[0].what, file.read().list[0].time], ["Read the board and say what is new", "17:00"]);
  file.change((s) => Object.assign(s.list[0], { question: "Which board?", checking: undefined }));
  assert.equal((await post("rt-1/answer", { answer: "Harbor", question: "What time?" })).status, 409);
  assert.equal((await post("rt-1/answer", { answer: "Harbor" })).status, 409);
  assert.deepEqual(file.read().list[0].answers, []);
  assert.equal((await post("rt-1/answer", { answer: "Harbor", question: "Which board?" })).status, 200);
});
test("a full disk when it starts: he is told, nothing runs, and it runs once there is room, without a restart", async () => {
  now = WEEK;
  const { r, post } = make(), change = StateFile.prototype.change;
  file.change((s) => void s.list.push(routine({ id: "rt-2", next: new Date(WEEK - 60_000).toISOString() })));
  StateFile.prototype.change = () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); };
  try {
    const said = await post("rt-1/run");
    assert.equal(said.status, 503);
    assert.match(said.body.error, /could not start/);
    r.tick();
    await rest();
  } finally {
    StateFile.prototype.change = change;
  }
  assert.deepEqual(ran, []);
  assert.deepEqual(r.list("omer").map((x) => [x.running, /could not start/.test(x.note ?? "")]), [[false, true], [false, true]]);
  r.tick();
  assert.equal((await post("rt-1/run")).status, 200);
  await rest();
  assert.deepEqual(ran.sort(), ["rt-1", "rt-2"]);
  assert.deepEqual(r.list("omer").map((x) => [x.running, x.note]), [[false, null], [false, null]]);
});
test("one deleted a month ago leaves the disk by itself", () => {
  const { r } = make();
  file.change((s) => void s.list.push(routine({ id: "rt-2", gone: new Date(NIGHT - 29 * 86_400_000).toISOString() }), routine({ id: "rt-3", gone: new Date(NIGHT - 31 * 86_400_000).toISOString() })));
  r.sweep();
  assert.deepEqual(file.read().list.map((x) => x.id), ["rt-1", "rt-2"]);
});
