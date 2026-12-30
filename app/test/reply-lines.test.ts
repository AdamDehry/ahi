/** A line in a reply that changes something is held to what the conversation is set to, whichever road the reply takes. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, test } from "node:test";
const root = mkdtempSync(join(tmpdir(), "lines-"));
process.env.AHI_GATEWAY_STATE_DIR = join(root, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(root, "business");
process.env.AHI_USERS_FILE = join(root, "users.json");
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([{ name: "Dana", token: "dana-token-000000000000", telegramChatId: null, agents: ["miriam", "avi"] }]));
delete process.env.BILLS_AGENTS; delete process.env.STUDIO_AGENTS;
const bills = await import("../src/bills.js"), { runLine, takeSentinelFiles } = await import("../src/chat-files/sentinel.js"), { setLineGate, lineMay } = await import("../src/reply-lines.js");
const { AskGate } = await import("../src/app-next/gate.js"), { setStudio } = await import("../src/studio/sentinel.js"), { Studio } = await import("../src/studio/service.js"), { Needs } = await import("../src/app-next/needs.js");
type Perm = "look" | "ask" | "act";
const dana = { userId: "dana", name: "Dana", agents: ["miriam", "avi"], admin: false } as any;
let perm: Perm = "act", old = false;
const resumed: string[] = [];
const gate = new AskGate({ notify() {}, push() {}, resume: (_u, _b, t) => void resumed.push(t), line: runLine, user: () => dana, passkeys: null, url: () => "", setting: () => ({ perm, runtime: "claude" }), wrote: async () => false });
const needs = new Needs({ gate, review: null, feed: null, may: () => false, changed() {} } as any);
const ran: any[] = [];
const engine = { name: "avi", label: "Avi (background)", kind: "worker", timeoutMs: 1_000, unavailable: () => null, run: async (j: any) => (ran.push(j.prompt), { note: "" }) } as any;
const studio = new Studio({ user: () => dana, broadcast() {}, broadcastUpdate() {}, storeMedia: async () => null, botLabel: (b: string) => b, thread: () => [], isAllowedPath: () => true, log() {} } as any, { avi: engine }, { root: join(root, "studio"), statePath: null, guidesDir: root });
setStudio(studio);
const say = (line: string, may?: { perm: Perm; approved?: boolean }, bot = "miriam") => takeSentinelFiles(`Done.\n${line}`, { userId: "dana", bot, may });
const names = () => bills.readBills("dana").bills.map((b) => `${b.name} ${b.amount}`), soon = () => new Promise((r) => setTimeout(r, 500)), open = () => gate.openFor("dana");
const JOB = '[[studio_job: {"engine":"avi","n":2,"prompt":"Publish the reel","ask":"Which one?"}]]';

beforeEach(async () => {
  for (const b of bills.readBills("dana").bills) await bills.deleteBill("dana", b.id);
  for (const a of open()) await gate.decide(dana, a.id, "no");
  await bills.addBill("dana", { name: "Gym", amount: 40, dueDay: 20 });
  perm = "act"; old = false; ran.length = resumed.length = 0;
  setLineGate({ perm: () => perm, offer: (...a) => gate.offerLine(...a), older: () => old });
});
const id = () => bills.readBills("dana").bills[0].id;

test("only look: nothing is changed, and the reply says so", async () => {
  perm = "look";
  for (const op of [`{"op":"delete","id":"${id()}"}`, `{"op":"update","id":"${id()}","amount":1}`, '{"op":"add","name":"Phone"}']) assert.match(say(`[[bill: ${op}]]`), /^Done\.\n\nNothing was changed in your bills: this conversation is set to Only look\.$/);
  assert.match(say(JOB, undefined, "avi"), /not started: this conversation is set to Only look/);
  assert.match(takeSentinelFiles(`נמחק.\n[[bill: {"op":"delete","id":"${id()}"}]]`, { userId: "dana", bot: "miriam" }), /רק להסתכל/);
  await soon();
  assert.deepEqual([names(), ran, open()], [["Gym 40"], [], []]);
});
test("ask first: a card that says exactly what changes; his yes does that and nothing more, his no nothing", async () => {
  perm = "ask";
  assert.match(say(`[[bill: {"op":"update","id":"${id()}","amount":90}]]`), /waits for your yes/);
  await soon();
  assert.deepEqual(names(), ["Gym 40"]);
  const [a] = open();
  assert.equal(a.title, "Change the bill “Gym”");
  assert.equal(a.detail, "Amount: USD 40 → USD 90");
  assert.match(needs.view(dana).open[0].conseq, /Nothing has changed yet/);
  say(`[[bill: {"op":"update","id":"${id()}","amount":90}]]`);
  assert.equal(open().length, 1, "the same thing is one card");
  await assert.rejects(gate.decide(dana, a.id, "yes", undefined, "yes"), /waiting/, "never out loud: no work waits on it");
  await gate.decide(dana, a.id, "yes");
  assert.deepEqual(names(), ["Gym 90"]);
  assert.deepEqual(resumed, [], "no new turn: it is done");
  say(`[[bill: {"op":"delete","id":"${id()}"}]]`);
  await gate.decide(dana, open()[0].id, "no");
  assert.deepEqual(names(), ["Gym 90"]);
  old = true;
  assert.match(say('[[bill: {"op":"add","name":"Phone","amount":5}]]'), /in the new view/);
});
test("a card is for the bill as it stood: changed since, it does nothing, says so and stays", async () => {
  perm = "ask";
  say(`[[bill: {"op":"delete","id":"${id()}"}]]`);
  await bills.updateBill("dana", id(), { amount: 41 });
  const [a] = open();
  await assert.rejects(gate.decide(dana, a.id, "yes"), /has changed since this was asked/);
  assert.deepEqual(names(), ["Gym 41"]);
  assert.equal(open().length, 1);
});
test("act: it goes; with only look set since then, or without the check, nothing does", async () => {
  say('[[bill: {"op":"add","name":"Phone","amount":5}]]');
  await soon();
  assert.deepEqual(names(), ["Gym 40", "Phone 5"]);
  perm = "look";
  say(`[[bill: {"op":"delete","id":"${id()}"}]]`, { perm: "act" });
  setLineGate(null);
  say(`[[bill: {"op":"delete","id":"${id()}"}]]`, { perm: "act" });
  await soon();
  assert.equal(names().length, 2);
});
test("never more than the turn was allowed, nor than is set now; his yes to the whole job covers its lines", () => {
  const may = (now: Perm, then?: Perm, approved = false) => (perm = now, lineMay({ userId: "dana", bot: "miriam", ...(then ? { may: { perm: then, approved } } : {}) }));
  assert.deepEqual([may("act", "look"), may("act", "ask"), may("ask", "act"), may("act", "act"), may("ask"), may("look", "act", true), may("ask", "ask", true)], ["look", "ask", "ask", "act", "ask", "look", "act"]);
});
test("a Studio job: one question at its start in ask first, and it starts on his yes", async () => {
  perm = "ask";
  assert.match(say(JOB, undefined, "avi"), /starts once you say yes/);
  await soon();
  assert.deepEqual(ran, []);
  const [a] = open();
  assert.equal(a.title, "Start a Studio job: Which one?");
  assert.match(a.detail, /How many: 2[\s\S]*Publish the reel/);
  await gate.decide(dana, a.id, "yes");
  assert.deepEqual(ran, ["Publish the reel"]);
  perm = "act";
  say(JOB, undefined, "avi");
  await soon();
  assert.equal(ran.length, 2);
});
test("a reply's Studio lines are counted once, as they stand in it: the first three, jobs and choices together", async () => {
  const pick = (n: number) => `[[studio_decision: {"ask":"Pick ${n}","options":[]}]]`, job = (n: number) => `[[studio_job: {"engine":"avi","n":1,"prompt":"Job ${n}"}]]`, notes: string[] = [], picks: string[] = [];
  const was = [studio.note, studio.postDecision];
  studio.note = (_u, _b, t) => void notes.push(t);
  studio.postDecision = (async (_u: string, _b: string, raw: any) => (picks.push(raw.ask), { ok: true })) as never;
  try {
    for (perm of ["ask", "act"] as const) {
      notes.length = picks.length = ran.length = 0;
      say([pick(1), job(1), pick(2), job(2), pick(3), job(3)].join("\n"), undefined, "avi");
      await soon();
      assert.deepEqual([picks, perm === "ask" ? open().map((a) => a.detail.match(/Job \d/)?.[0]) : ran], [["Pick 1", "Pick 2"], ["Job 1"]], perm);
      assert.deepEqual(notes, ["your last reply had 6 studio lines; only the first 3 were looked at"], perm);
      for (const a of open()) await gate.decide(dana, a.id, "no");
    }
  } finally {
    [studio.note, studio.postDecision] = was as [typeof studio.note, typeof studio.postDecision];
  }
});
test("a reply that is taken up again after a restart: its lines are taken out and held to its turn's setting, on every road it goes", async () => {
  const { landReply } = await import("../src/turn-resume-install.js");
  const sent: string[] = [], pdf = join(root, "offer.pdf");
  writeFileSync(pdf, "x");
  const api = new Proxy({}, { get: (_t, k) => async (_chat: number, x: unknown) => void (k !== "sendChatAction" && sent.push(typeof x === "string" ? x : String(k))) });
  const instance = { config: { name: "miriam" }, bot: { api } } as never;
  for (const surface of ["app", "ui-send", "telegram", "app-reply"] as const) {
    sent.length = 0;
    const m = { key: "k", bot: "miriam", userId: "dana", chatId: 7, surface, inputWasVoice: false, messageId: null } as never, line = `[[bill: {"op":"delete","id":"${id()}"}]]`;
    const shown = await landReply(m, `Done.\n${line}\n[[send_file: ${pdf}]]`, { perm: "look" }, instance, dana);
    assert.match(shown!, /^Done\.\n\nNothing was changed in your bills: this conversation is set to Only look\.$/, surface);
    if (surface === "telegram") assert.deepEqual(sent, ["sendDocument", shown]);
    await landReply(m, `[[send_file: ${pdf}]]`, { perm: "act" }, instance, dana).then((x) => assert.equal(x, null, "a file alone needs no empty line"));
  }
  await soon();
  assert.deepEqual(names(), ["Gym 40"]);
});
test("a file that cannot be sent on Telegram: one short line says so, in an ordinary reply and in one taken up again", async () => {
  const { landReply } = await import("../src/turn-resume-install.js"), { sendResponse } = await import("../src/telegram.js");
  const sent: string[] = [], pdf = join(root, "big.pdf"), LINE = "The file could not be sent here.", MANY = "2 files could not be sent here.";
  writeFileSync(pdf, "x");
  let up = false;
  const file = async () => { if (!up) throw new Error("too big"); sent.push("file"); }, text = async (t: string) => void sent.push(t), nothing = async () => {};
  const api = { sendChatAction: nothing, sendPhoto: file, sendDocument: file, sendMessage: (_c: number, t: string) => text(t) }, ctx = { reply: text, replyWithChatAction: nothing, replyWithPhoto: file, replyWithDocument: file };
  const m = { key: "k", bot: "miriam", userId: "dana", chatId: 7, surface: "telegram", inputWasVoice: false, messageId: null } as never;
  const roads = { ordinary: (r: string) => sendResponse(ctx as never, "avi", "", r, false), resumed: (r: string) => landReply(m, r, { perm: "act" }, { config: { name: "miriam" }, bot: { api } } as never, dana) };
  for (const [name, go] of Object.entries(roads)) {
    const at = async (r: string) => (sent.length = 0, await go(r), [...sent]);
    up = false;
    assert.deepEqual(await at(`[[send_file: ${pdf}]]`), [LINE], name);
    assert.deepEqual(await at(`[[send_file: ${pdf}]]\n[[send_file: ${pdf}]]`), [MANY], name);
    assert.equal((await at(`Here it is.\n[[send_file: ${pdf}]]`)).join("\n\n"), `Here it is.\n\n${LINE}`, name);
    up = true;
    assert.deepEqual(await at(`[[send_file: ${pdf}]]`), ["file"], name);
    assert.ok((await at(`[[send_file: ${join(root, "gone.pdf")}]]`)).every((t) => !/\[\[/.test(t)) && sent.includes(LINE), `${name}: ${sent}`);
  }
});
test("what only shows him something passes in every setting", async () => {
  for (perm of ["look", "ask", "act"] as const) assert.equal(say("[[search_web: boats]]\n[[studio_decision: {\"ask\":\"Which?\"}]]", undefined, "avi"), "Done.");
  assert.deepEqual(open(), []);
});
test("every road of a reply says what its turn was allowed, and no turn starts without the check in front of it", () => {
  const src = (f: string) => readFileSync(resolve(import.meta.dirname, "../src", f), "utf8");
  for (const f of ["dashboard.ts", "index.ts", "telegram.ts", "voice/eleven/install.ts", "turn-resume-install.ts"]) for (const [line] of src(f).matchAll(/^.*(?:(?:takeSentinelFiles|takeBillLines)\((?:(?:result|opts)\.)?response, \{|broadcastDashboardAgentReply\(\{.*response).*$/gm)) if (!/lookupByUserId/.test(line)) assert.match(line, /may: (?:result|opts|\(result)|\bmay\b/, `${f}: ${line.trim()}`);
  // Each of these stands inside heldTurn, or brings the settings of a turn that has the check (planTurn, aloneTurn).
  for (const f of ["dashboard.ts", "index.ts", "telegram.ts", "voice/eleven/install.ts", "glasses.ts", "turn-resume-install.ts", "foreman-messages/index.ts", "app-next/index.ts"]) for (const m of src(f).matchAll(/(.*)\binvokeAgent\(\{([\s\S]{0,500})/g)) assert.ok(/heldTurn/.test(m[1]) || /\.\.\.(?:held|plan\?\.options|planned)|settings: open\.settings|noTools|\.\.\.talkLaneInvokeOptions/.test(m[2]), `${f}: ${m[0].slice(0, 300)}`);
});
