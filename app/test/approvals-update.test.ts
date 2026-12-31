/** An update from 0.2.7 with questions still open and answers half given, on the real gate and the real list; and two people, whose words and yes stay apart. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "approvals-update-")), file = (name: string) => join(dir, "app", name);
after(() => rmSync(dir, { recursive: true, force: true }));
process.env.AHI_GATEWAY_STATE_DIR = dir;
process.env.AHI_USERS_FILE = join(dir, "users.json");
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([
  { token: "omer-token-000000000000", name: "Omer", telegramChatId: null, admin: true, operator: true, agents: ["michael"] },
  { token: "dina-token-000000000000", name: "Dina", telegramChatId: null, agents: ["michael"] },
]));
mkdirSync(join(dir, "app"), { recursive: true });

// As 0.2.7 left them: one whose turn was waiting, two answered yes with the Undo just over, one put off, one plain.
const now = Date.now(), at = (ms: number) => new Date(now - ms).toISOString(), HOUR = 3_600_000;
const question = (id: string, kind: string, more = {}) => ({ id, userId: "omer", bot: "michael", kind, tool: "Bash", title: id, detail: id, to: [], key: id, at: at(HOUR), state: "open", ...more });
const answered = (id: string, mark: string) => ({ answer: "yes", due: now - 5_000, mark, need: { id: `ask:${id}`, kind: "approve", from: "michael", at: at(HOUR), biz: "", title: id, body: "", conseq: "", action: "Yes", payload: [], bio: null, review: false, state: "open" } });
writeFileSync(file("asks.json"), JSON.stringify({ asks: [question("money-waiting", "money", { waiting: true }), question("money-tapped", "money"), question("money-later", "money"), question("change-tapped", "change"), question("message", "message")], known: { omer: ["a@example.com"] } }));
writeFileSync(file("needs.json"), JSON.stringify({ omer: { later: { "ask:money-later": { until: null, title: "money-later", from: "michael" } }, pending: { "ask:money-tapped": answered("money-tapped", "a"), "ask:change-tapped": answered("change-tapped", "b") }, done: [] } }));

const { loadUsers } = await import("../src/users.js");
const { AskGate } = await import("../src/app-next/gate.js");
const { Needs } = await import("../src/app-next/needs.js");
const [omer, dina] = loadUsers(), resumed: string[] = [];
let keys = 0;
const passkeys = { count: () => keys, authOptions: async () => ({}), verifyAssertion: async (_u: string, _p: string, proof: unknown) => ({ ok: proof === "finger" }) };
const gate = new AskGate({
  notify: () => {}, push: () => {}, resume: (_u: unknown, _b: unknown, text: string) => void resumed.push(text), user: () => null, passkeys, setting: () => ({ perm: "act", runtime: "claude" }), wrote: async () => false, url: () => "http://x",
  hisWords: (u: string) => (u === "omer" ? [{ text: "Take the new version all the way, publish included", at: at(1_000), how: "wrote" }] : []),
} as any);
const needs = new Needs({ gate, review: { passkeys, cfg: {}, itemsFor: () => [] } as any, feed: null, may: () => false, changed: () => {}, undoMs: 5 });
const until = async (fn: () => unknown) => { for (let i = 0; i < 400 && !fn(); i++) await new Promise((ok) => setTimeout(ok, 5)); assert.ok(fn()); };
const ids = () => needs.view(omer).open.map((n) => n.id).sort();

test("the first start on files of 0.2.7: a change he said yes to goes on; money he only tapped is open again and says why", async () => {
  needs.resume((id) => loadUsers().find((u) => u.userId === id) ?? null);
  await until(() => resumed.length && needs.view(omer).done.some((n) => n.id === "ask:money-tapped"));
  const v = needs.view(omer);
  assert.deepEqual(ids(), ["ask:message", "ask:money-tapped", "ask:money-waiting"]);
  assert.deepEqual(v.later.map((n) => n.id), ["ask:money-later"], "put off stays put off");
  assert.match(v.done.find((n) => n.id === "ask:money-tapped")!.result!, /Did not go through.*fingerprint/);
  assert.deepEqual(resumed, ["Yes, go ahead: change-tapped"]);
  assert.equal(gate.openFor("omer").some((a) => a.waiting), false, "no turn of before still waits");
  keys = 1;
  await needs.answer(omer, "ask:money-tapped", "yes", "finger");
  for (const id of ["ask:money-waiting", "ask:money-later"]) await needs.answer(omer, id, "no");
  await until(() => ids().length === 1);
  assert.deepEqual([ids(), needs.view(omer).later], [["ask:message"], []]);
});

type Turn = NonNullable<ReturnType<typeof gate.turnFor>>;
const turn = (user: string, how: "typed" | "alone" = "typed"): Turn => gate.turnFor(`Bearer ${gate.open(user, "michael", "act", "act", { how }).childEnv.AHI_GATE_TOKEN}`)!;
/** True: it went live without a question. A question is answered no. */
async function live(user: typeof omer, t = turn(user.userId), where = ["github:o/a"]): Promise<boolean> {
  const before = new Set(gate.openFor(user.userId).map((a) => a.id)), asked = () => gate.openFor(user.userId).find((a) => !before.has(a.id));
  let over = false;
  const r = gate.ask(t as any, { tool: "Bash", input: { command: "git push" }, kind: "publish", to: [], where }).then((x) => ((over = true), x));
  await until(() => over || asked());
  if (!over) await gate.decide(user, asked()!.id, "no");
  return (await r).allow;
}

test("one person's words and yes carry nobody else's job", async () => {
  const job = { job: "J", to: ["github:o/a"], words: "Take the new version all the way" };
  assert.throws(() => gate.askJob(turn("dina"), job), /not in the record/);
  assert.throws(() => gate.askJob(turn("omer", "alone"), job), /only for a conversation/);
  gate.askJob(turn("omer"), job);
  const id = gate.openFor("omer").find((a) => a.job)!.id;
  await assert.rejects(gate.decide(dina, id, "yes", "finger"), "not hers to answer");
  await assert.rejects(gate.decide(omer, id, "yes"), "not by a tap");
  await assert.rejects(gate.decide(omer, id, "yes", undefined, "yes do it"), "nor out loud");
  assert.equal(await live(omer), false, "an open card covers nothing");
  await gate.decide(omer, id, "yes", "finger");
  assert.equal(await live(omer), true);
  assert.equal(await live(dina), false, "another person");
  assert.equal(await live(omer, turn("omer", "alone")), false, "a turn nobody sits with");
  assert.equal(await live(omer, turn("omer"), ["github:o/a", "github:o/b"]), false, "one place more");
  assert.equal(await live(omer, turn("omer"), []), false, "a place that cannot be told");
  assert.throws(() => gate.endJob("dina", { id }));
  assert.equal(gate.jobsFor("dina").length, 0);
  gate.calledOff(id);
  assert.equal(await live(omer), false, "“stop” ends it");
  assert.equal(JSON.parse(readFileSync(file("asks.json"), "utf8")).asks.find((a: { id: string }) => a.id === id).job.uses.length, 1, "used once, and written down");
});
