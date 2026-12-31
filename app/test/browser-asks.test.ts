/** What becomes of a question about a real page: a yes is for the step that waits for it, and for nothing that comes later. No engine needed. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, afterEach, beforeEach, describe, test, type TestContext } from "node:test";
import type { AskRecord, GateAsk, TurnFrom } from "../src/app-next/gate.js";
import type { View, Wanted } from "../src/browser/host.js";
import type { Live } from "../src/browser/live.js";
import type { UserConfig } from "../src/users.js";

const dir = mkdtempSync(join(tmpdir(), "asks-"));
process.env.AHI_GATEWAY_STATE_DIR = dir;
process.env.AHI_USERS_FILE = join(dir, "users.json");
process.env.APP_ROUTINE_CHECK = process.env.APP_MAIL_NOTES = process.env.APP_MAIL_WRITE = "off";
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([{ token: "omer-token-000000000000", name: "Omer", telegramChatId: null, agents: ["michael"], admin: true, operator: true }]));
after(() => rmSync(dir, { recursive: true, force: true }));
const { AskGate } = await import("../src/app-next/gate.js");
const { Needs } = await import("../src/app-next/needs.js");
const { SpokenAsks } = await import("../src/voice/spoken-ask.js");
const { PanelLive } = await import("../src/app-next/panel-live.js");
const { installAppNext } = await import("../src/app-next/index.js");
const { planTurn } = await import("../src/app-next/turn.js");
const { Hono } = await import("hono");

const omer = { userId: "omer", agents: ["michael"] } as unknown as UserConfig, asksFile = join(dir, "app", "asks.json");
const page: GateAsk = { tool: "Page: shop.example", title: "On shop.example: let the page send something to shop.example", input: { why: "It orders.", page: "https://shop.example/cart", to: ["https://shop.example/order (It orders.)"] }, kind: "money", to: [] };
const other: GateAsk = { tool: "Bash", input: { command: "curl https://api.vercel.com/v13/deployments -d x" }, kind: "publish", to: [] };
const soon = () => new Promise<void>((ok) => setImmediate(ok)), GONE = (e: { status?: number; message: string }) => e.status === 404 && e.message === "That is already settled.";
const turns: Array<() => void> = [];
let resumed: string[] = [], finger: ((ok: boolean) => void) | null = null, slow = false;
function gateNow() {
  const gate = new AskGate({
    notify() {}, push() {}, user: () => omer, url: () => "", wrote: async () => false, setting: () => ({ perm: "act", runtime: "claude" }), resume: (_u, _b, text) => void resumed.push(text),
    passkeys: { count: () => 1, authOptions: async () => ({}), verifyAssertion: () => (slow ? new Promise((ok) => (finger = (yes) => ok({ ok: yes }))) : Promise.resolve({ ok: true })) },
  });
  const needs = new Needs({ gate, may: () => false, changed() {} } as never);
  /** A turn of his, and a question in it. */
  const turn = (from?: TurnFrom) => { const open = gate.open("omer", "michael", "act", undefined, from); turns.push(open.close); const t = gate.turnFor(`Bearer ${open.childEnv.AHI_GATE_TOKEN}`)!; return { close: open.close, ask: (a: GateAsk) => { const r = { got: null as { allow: boolean; message?: string } | null }; void gate.askFor(t, a).then((x) => (r.got = x)); return r; }, t }; };
  return { gate, needs, turn, tap: (id: string, answer: "yes" | "no" = "yes") => needs.answer(omer, `ask:${id}`, answer, {}), open: () => gate.openFor("omer") };
}
const wait8 = (t: TestContext) => t.mock.timers.enable({ apis: ["setTimeout"] });

describe("a question about a real page", () => {
  beforeEach(() => { rmSync(asksFile, { force: true }); (resumed = []), (finger = null), (slow = false); });
  afterEach(async () => { for (const end of turns.splice(0)) end(); await soon(); });

  test("late: once its step has stopped waiting it is gone, a tap does nothing, and the same thing is asked anew", async (t) => {
    wait8(t);
    for (const [how, end] of [["time ran out", () => t.mock.timers.tick(8 * 60_000)], ["the turn ended", (o: { close(): void }) => o.close()], ["let go of", (_o: unknown, g: ReturnType<typeof gateNow>, id: string) => void g.gate.release("omer", id, "The question stays on their list.")]] as const) {
      const g = gateNow(), one = g.turn(), first = one.ask(page), id = g.open()[0].id;
      end(one, g, id);
      await soon();
      assert.equal(first.got?.allow, false, how);
      assert.match(first.got!.message!, /did not happen/, how);
      assert.match(first.got!.message!, /[Nn]othing is waiting on their list/, how);
      assert.match(first.got!.message!, /Look again/, how);
      assert.doesNotMatch(first.got!.message!, /stays on their list|if they say yes/, how);
      assert.deepEqual(g.open(), [], how);
      await assert.rejects(g.tap(id), GONE, how);
      await assert.rejects(g.gate.decide(omer, id, "yes"), GONE, how);
      assert.deepEqual(resumed, [], how);
      const two = g.turn(), again = two.ask(page);
      await soon();
      assert.equal(again.got, null, `${how}: it waits for him`);
      assert.equal(g.open().length, 1, how);
      await g.tap(g.open()[0].id);
      await soon();
      assert.equal(again.got!.allow, true, `${how}: his yes to this one counts`);
      two.ask(page);
      await soon();
      assert.equal(g.open().length, 1, `${how}: and only once`);
      two.close();
      await soon();
    }
  });

  test("late: a yes from before that still stands in the file answers nothing", async () => {
    const g = gateNow(), one = g.turn();
    one.ask(page);
    await g.tap(g.open()[0].id);
    const was = JSON.parse(readFileSync(asksFile, "utf8")) as { asks: AskRecord[] };
    was.asks[0].grant = true;
    writeFileSync(asksFile, JSON.stringify(was));
    const again = one.ask(page);
    await soon();
    assert.equal(again.got, null);
    assert.equal(g.open().length, 1);
    one.close();
  });

  test("late: a tap whose fingerprint is still being read when the wait ends does nothing either", async (t) => {
    wait8(t);
    slow = true;
    const g = gateNow(), one = g.turn(), first = one.ask(page), id = g.open()[0].id;
    // The very moment: its step has just let go, and the card has not been taken off yet.
    const tap = g.tap(id).then(() => "it counted", (e: Error) => e);
    await soon();
    const crossed = new Promise<unknown>((ok) => queueMicrotask(() => ok(tap)));
    finger!(true);
    one.close();
    const got = (await crossed) as { status: number; message: string };
    assert.ok(GONE(got), String((got as { message?: string }).message ?? got));
    await soon();
    assert.equal(first.got?.allow, false);
    assert.deepEqual(resumed, []);
    assert.equal((JSON.parse(readFileSync(asksFile, "utf8")) as { asks: AskRecord[] }).asks.some((a) => a.grant), false);
    // And one that comes back long after.
    const two = g.turn();
    two.ask(page);
    const late = g.tap(g.open()[0].id).then(() => "it counted", (e: Error) => e);
    await soon();
    t.mock.timers.tick(8 * 60_000);
    await soon();
    finger!(true);
    assert.ok(GONE((await late) as never));
    assert.deepEqual(resumed, []);
  });

  test("after a restart: what waited is gone with its step; any other question stays", async () => {
    const g = gateNow();
    g.turn().ask(page), g.turn().ask(other);
    assert.equal(g.open().length, 2);
    assert.deepEqual(gateNow().open().map((a) => a.tool), ["Bash"]);
  });

  test("put off: it cannot wait, so it is not done and he is told so", async () => {
    const g = gateNow(), one = g.turn(), first = one.ask(page), id = `ask:${g.open()[0].id}`;
    await assert.rejects(g.needs.later(omer, id, null), (e: { status?: number; message: string }) => e.status === 409 && /not done/.test(e.message));
    await soon();
    assert.equal(first.got?.allow, false);
    assert.deepEqual([g.needs.view(omer).open, g.needs.view(omer).later], [[], []]);
    const two = g.turn();
    two.ask(other);
    await g.needs.later(omer, `ask:${g.open()[0].id}`, null);
    assert.equal(g.needs.view(omer).later.length, 1, "any other question is put off as before");
  });

  test("on a call: he talks about something else, and it stays while its step waits, only no voice asks it any more; any other question is let go of", async (t) => {
    wait8(t);
    const g = gateNow(), one = g.turn(), first = one.ask(page), { id, tool, title, detail } = g.open()[0], said: string[] = [], now = Date.now() + 10_000;
    const voice = new SpokenAsks({ now: () => now, say: (line) => void said.push(line), playedUntil: () => null, heard: () => null, answer: async () => {}, release: (x) => g.gate.aside("omer", x, "He went on.") });
    voice.add({ id, kind: "money", tool, title, detail, finger: false, hand: true });
    assert.match(said[0], /needs a tap from you/);
    assert.equal(voice.hear("Tell me what that page is about first", now), "pass");
    await soon();
    assert.equal(first.got, null, "the step still waits");
    assert.equal(voice.waiting, true, "so talking over the voice does not end the work");
    t.mock.timers.tick(120_000);
    for (const his of ["What about tomorrow?", "And call my brother after that please"]) assert.equal(voice.hear(his, now), "pass", his);
    assert.equal(said.length, 1, "nothing asks it again");
    assert.equal(voice.hear("Yes.", now), "taken");
    assert.match(said[1], /waiting on your screen/);
    assert.equal(first.got, null);
    await g.tap(id);
    await soon();
    assert.equal(first.got!.allow, true);
    const second = one.ask(other);
    assert.equal(g.gate.aside("omer", g.open()[0].id, "He went on."), true);
    await soon();
    assert.deepEqual(second.got, { allow: false, message: "He went on." });
    assert.equal(g.open().length, 1, "it is on his list");
  });

  test("on a call: the app itself is wired to that, whatever the voice lets go of it for", async (t) => {
    wait8(t);
    const app = new Hono(), aloud: Array<{ id: string; tool: string; hand: boolean }> = [];
    const answers = installAppNext(app, { instances: [], config: { port: 1 }, resolveUser: () => null, review: null, feed: null, schedule: null, can: {}, live: null, mail: null, gmail: null, whatsapp: null, ownWhatsapp: null, echo: () => null, aloud: { ask: (_u: string, _b: string, a: never) => void aloud.push(a), over() {} } } as never);
    const plan = planTurn({ userId: "omer", name: "Omer", agents: ["michael"] } as never, "michael", { aside: { call: "call-1" } }), turn = { childEnv: plan.options.childEnv!, close: () => plan.close() }, over: string[] = [];
    turns.push(turn.close);
    const ask = (a: GateAsk) => void Promise.resolve(app.request("/api/app/gate", { method: "POST", headers: { authorization: `Bearer ${turn.childEnv.AHI_GATE_TOKEN}` }, body: JSON.stringify(a) })).then(() => over.push(a.tool));
    const some = async () => { for (let i = 0; i < 20; i++) await soon(); };
    ask({ ...page, kind: "change" });
    ask(other);
    await some();
    assert.deepEqual(aloud.map((a) => [a.tool, a.hand]), [[page.tool, true], ["Bash", true]]);
    for (const why of ["else", "screen"]) assert.equal((answers.release as (...a: string[]) => boolean)("omer", aloud[0].id, why), false, why);
    await assert.rejects(answers.answer("omer", aloud[0].id, "yes", "Yes."), (e: { status?: number }) => e.status === 403);
    await some();
    assert.deepEqual(over, [], "its step still waits");
    assert.equal((answers.release as (...a: string[]) => boolean)("omer", aloud[1].id, "else"), true);
    await some();
    assert.deepEqual(over, ["Bash"]);
  });
  test("a message on a page asks even when it is to somebody he knows; the same message anywhere else does not", async (t) => {
    wait8(t);
    const g = gateNow(), one = g.turn(), to = ["ann@example.com"];
    (g.gate as unknown as { deps: { wrote: () => Promise<boolean> } }).deps.wrote = async () => true;
    const plain = one.ask({ tool: "mcp__mail__send", input: { to: to[0] }, kind: "message", to });
    await soon();
    assert.deepEqual(plain.got, { allow: true });
    const held = one.ask({ ...page, kind: "message", to });
    await soon();
    assert.equal(held.got, null, "it waits for his tap");
    assert.equal(g.open().length, 1);
  });
  test("any other question is as it was: a late yes starts a turn and lets that one thing through, once", async (t) => {
    wait8(t);
    const g = gateNow(), one = g.turn(), first = one.ask(other), id = g.open()[0].id;
    t.mock.timers.tick(8 * 60_000);
    await soon();
    assert.match(first.got!.message!, /the question stays on their list/);
    await g.tap(id);
    t.mock.timers.tick(6_000); // his Undo
    await soon();
    assert.deepEqual(resumed, ["Yes, go ahead: wants to publish"]);
    // Not for a turn that was there anyway: for the one it starts.
    const beside = one.ask(other);
    await soon();
    assert.equal(beside.got, null);
    await g.tap(g.open()[0].id, "no");
    t.mock.timers.tick(6_000);
    await soon();
    const its = g.turn({ how: "typed", yes: id }), again = its.ask(other);
    await soon();
    assert.deepEqual(again.got, { allow: true });
    its.ask(other);
    await soon();
    assert.equal(g.open().length, 1, "the second time it asks");
  });

  test("what leaves a page: how many there are and what each does, and all of them take what the gravest takes", async () => {
    let got: { kind: string; what: string; input: Record<string, unknown> } | null = null;
    const live = new PanelLive({ on: () => ({ url: "https://shop.example/", view: null, state: null, bot: "michael", drive: 1 }), doing() {} } as unknown as Live, { askFor: async (_t: unknown, a: never) => ((got = a), { allow: true }) } as never);
    assert.equal(await live.leaves({ userId: "omer", bot: "michael", perm: "act" }, "t1", [{ kind: "change", why: "It could change something.", url: "https://shop.example/a?x=1", does: "/a, /b", times: 2 }, { kind: "money", why: "It orders.", url: "https://pay.example/order", does: "total: 500" }], new AbortController().signal), true);
    const said = JSON.stringify(got);
    assert.match(said, /3 things to shop\.example, pay\.example/);
    assert.match(said, /2 times: It could change something\. https:\/\/shop\.example\/a \(\/a, \/b\)/);
    assert.match(said, /It orders\. https:\/\/pay\.example\/order \(total: 500\)/);
    assert.match(said, /"money"/);
    assert.doesNotMatch(said, /"kind":"change"/);
  });

  test("told: what was about to leave the page and got no answer did not happen, and that is what the agent hears", async () => {
    const view: View = { title: "Shop", url: "https://shop.example/", lang: "en", look: 1, text: "Cart", at: 0, high: 700, all: 700, notes: [], controls: [{ n: 1, what: "button", label: "Continue", near: "" }] } as never;
    const wanted: Wanted[] = [{ kind: "money", why: "It orders.", url: "https://shop.example/order?id=1" }], NO = "No answer came. It did not happen.";
    let answer = false, over = new AbortController();
    const live: PanelLive = new PanelLive({ on: () => ({ url: view.url, view, state: null, bot: "michael", drive: 1 }), look: async () => view, act: async () => void (await live.leaves({ userId: "omer", bot: "michael", perm: "act" }, "t1", wanted, over.signal)), doing() {} } as unknown as Live, { askFor: async () => (answer ? { allow: true } : { allow: false, message: NO }) } as never);
    const press = () => live.use({ userId: "omer", bot: "michael", perm: "act" }, "t1", "click", { n: 1 });
    assert.ok((await press()).startsWith(NO));
    answer = true;
    assert.ok(!(await press()).includes(NO), "only for the step it was about");
    // The page moved on, or he took it back: the browser says that itself.
    (answer = false), over.abort();
    assert.ok(!(await press()).includes(NO));
  });
});
