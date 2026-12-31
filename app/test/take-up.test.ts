/** A yes he gives after the turn that asked had let go: his live call with that agent carries it on, or the chat does, never both (src/app-next/take-up.ts). */
import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.AHI_GATEWAY_STATE_DIR = mkdtempSync(join(tmpdir(), "take-up-"));
const { AskGate } = await import("../src/app-next/gate.js");
const { TakeUp, approvedNote } = await import("../src/app-next/take-up.js");
const { Needs } = await import("../src/app-next/needs.js");
const { TurnJournal } = await import("../src/turn-journal.js");
const { TurnResumer } = await import("../src/turn-resume.js");

const omer = { userId: "omer", name: "Omer" } as any;
const CMD = "vercel deploy --prod --yes";
let clock = Date.now();
/** His live app call, or one a restart cut that may come back. */
let live: { id: string; bot: string } | "held" | null = null;
let toCall: string[] = [], toChat: string[] = [], told: string[] = [], broke: string[] = [];
/** What the chat does with it: started and on disk, started only, nobody there (null), or it throws. */
let chat: "kept" | "started" | null | "throws" = "kept";
let say: "ok" | "throws" = "ok";
/** How often it asked to be tried again in a while, and what those timers do when they go off. */
let later = 0, timers: Array<() => void> = [];
const pass = () => timers.splice(0).forEach((go) => go());
/** What the chat has a turn for on disk, or its real journal. Null: that cannot be read now. */
let journal: string[] | InstanceType<typeof TurnJournal> | null = [];
/** The chat's turns end. */
let over: Array<(ran: boolean) => void> = [];
const FILE = join(process.env.AHI_GATEWAY_STATE_DIR!, "app/asks.json");

/** One gateway process: what it keeps in memory is new, what is on disk stays. `clocked`: with its own timers. */
function boot(started = true, clocked = false) {
  const gate: InstanceType<typeof AskGate> = new AskGate({
    notify() {}, push() {}, user: () => omer, url: () => "", wrote: async () => false, passkeys: null, now: () => clock,
    setting: () => ({ perm: "act", runtime: "claude" }),
    resume: () => takeUp.place(),
  });
  const takeUp = new TakeUp({
    gate,
    call: (_u, bot) => (live === "held" ? "held" : live?.bot === bot ? { id: live.id } : null),
    say: (call, a) => {
      if (say === "throws") throw new Error("no line");
      toCall.push(`${call} ${a.title}`);
    },
    ...(clocked ? {} : { later: (go: () => void) => (later++, void timers.push(go)) }),
    journaled: (id) => {
      if (!journal) throw new Error("EIO");
      return journal instanceof TurnJournal ? journal.carries(id) : journal.includes(id);
    },
    chat: (a, done) => {
      if (chat === "throws") throw new Error("no thread");
      if (chat) toChat.push(a.title), over.push(done);
      return chat;
    },
    failed: (call, a) => void broke.push(`${call} ${a.title}`),
    tell: (_a, text) => void told.push(text),
  });
  if (started) takeUp.start();
  return { gate, takeUp };
}
/** Asked, let go of, and on his list. */
async function asked(gate: InstanceType<typeof AskGate>, command = CMD, bot = "michael") {
  const turn = { userId: "omer", bot, perm: "act" as const, ended: new Set<() => void>() };
  const answer = gate.ask(turn, { tool: "Bash", input: { command, description: "Put the site live" }, kind: "publish", to: [] });
  for (const end of turn.ended) end();
  assert.equal((await answer).allow, false);
  return gate.openFor("omer").at(-1)!.id;
}
/** What the hook asks when the command is really run in the turn that carries `yes`: true when that covers it. */
async function runs(gate: InstanceType<typeof AskGate>, command = CMD, ...yes: string[]) {
  const turn = { userId: "omer", bot: "michael", perm: "act" as const, from: { how: "aside" as const, call: null, yes }, ended: new Set<() => void>() };
  const answer = gate.ask(turn, { tool: "Bash", input: { command }, kind: "publish", to: [] });
  for (const end of turn.ended) end();
  return (await answer).allow;
}
const state = (gate: InstanceType<typeof AskGate>, id: string) => gate.mine("omer", id).state;

beforeEach(() => {
  rmSync(join(process.env.AHI_GATEWAY_STATE_DIR!, "app"), { recursive: true, force: true });
  live = null, toCall = [], toChat = [], told = [], broke = [], over = [], journal = [], chat = "kept", say = "ok", later = 0, timers = [], clock = Date.now();
});

test("a tap during a call goes to the call and to nothing else; the card says yes, and the yes runs that one thing once", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  takeUp.place();
  assert.deepEqual([toCall, toChat], [["c1 Put the site live"], []]);
  assert.equal(state(gate, id), "yes");
  const [a] = takeUp.begin("c1", id);
  assert.equal(a.detail, CMD);
  assert.equal(await runs(gate, `${CMD} --force`, id), false, "anything else is asked anew");
  assert.equal(await runs(gate, CMD, id), true);
  takeUp.end("c1", [a], "done", "It is live.");
  live = null;
  takeUp.place();
  assert.deepEqual([toCall.length, toChat, told], [1, [], []]);
  assert.equal(await runs(gate, CMD, id), false, "a second run is asked anew");
});

test("no call, a call with another agent, or a call that is over: the chat, as before", async () => {
  const { gate } = boot();
  await gate.decide(omer, await asked(gate), "yes");
  live = { id: "c1", bot: "zali" };
  await gate.decide(omer, await asked(gate, "vercel deploy --prod"), "yes");
  assert.deepEqual([toCall, toChat.length], [[], 2]);
});

test("a call that ends before it was taken up: the chat, once, and the turn that stood in line does not run", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  live = null;
  assert.deepEqual(takeUp.begin("c1", id), [], "it comes to its place in line just as the call has ended");
  takeUp.place(), takeUp.place();
  assert.deepEqual(toChat, ["Put the site live"]);
  assert.deepEqual(takeUp.begin("c1", id), []);
});

test("a call that ends while its turn works: that turn keeps it, and what it said is put in the chat", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  const mine = takeUp.begin("c1", id);
  live = null;
  takeUp.place();
  assert.deepEqual(toChat, []);
  assert.equal(await runs(gate, CMD, id), true);
  takeUp.end("c1", mine, "done", "It is live.");
  assert.deepEqual([toChat, told], [[], ["It is live."]]);
});

test("two taps: one yes, one turn", async () => {
  const { gate } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  const taps = await Promise.allSettled([gate.decide(omer, id, "yes"), gate.decide(omer, id, "yes")]);
  assert.deepEqual(taps.map((t) => t.status).sort(), ["fulfilled", "rejected"]);
  assert.deepEqual([toCall.length, toChat.length], [1, 0]);
});

test("a restart between the tap and the turn: held for a call that may come back, given to it when it does, to the chat when it does not", async () => {
  for (const back of [true, false]) {
    toCall = [], toChat = [];
    const first = boot(), id = await asked(first.gate, back ? CMD : "vercel deploy --prod");
    live = { id: "c1", bot: "michael" };
    await first.gate.decide(omer, id, "yes");
    const next = boot(false);
    next.takeUp.place();
    assert.deepEqual([toCall.length, toChat.length], [1, 0], "nothing is placed before it is known which calls are left");
    live = "held";
    next.takeUp.start();
    assert.deepEqual([toCall.length, toChat.length], [1, 0]);
    live = back ? { id: "c1", bot: "michael" } : null;
    next.takeUp.place();
    assert.deepEqual([toCall.length, toChat.length], back ? [2, 0] : [1, 1]);
    if (back) next.takeUp.end("c1", next.takeUp.begin("c1", id), "done");
    const last = boot();
    assert.deepEqual([toCall.length, toChat.length], back ? [2, 0] : [1, 1], "what was taken up is not placed again");
    void last;
  }
});

test("he cuts in before it ran: his next words carry it, and it is not started over behind his back", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  assert.deepEqual(takeUp.begin("c1"), [], "it is no other turn's before it was cut");
  takeUp.end("c1", takeUp.begin("c1", id), "cut");
  takeUp.place();
  assert.equal(toCall.length, 1);
  const next = takeUp.begin("c1");
  assert.deepEqual(next.map((a) => a.id), [id]);
  takeUp.end("c1", next, "done", "Left it alone.");
  live = null;
  takeUp.place();
  assert.deepEqual([takeUp.begin("c1"), toChat], [[], []]);
});

test("cut after it ran: nothing is left to carry", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  const mine = takeUp.begin("c1", id);
  assert.equal(await runs(gate, CMD, id), true);
  takeUp.end("c1", mine, "cut");
  assert.deepEqual(takeUp.begin("c1"), []);
  live = null;
  takeUp.place();
  assert.deepEqual(toChat, []);
});

test("“stop”, and nothing starts it again: not his next words, not the chat after the call", async () => {
  for (const cut of [true, false]) {
    const { gate, takeUp } = boot(), id = await asked(gate, cut ? CMD : "vercel deploy --prod");
    live = { id: "c1", bot: "michael" };
    await gate.decide(omer, id, "yes");
    const mine = takeUp.begin("c1", id);
    if (cut) takeUp.end("c1", mine, "cut");
    takeUp.stop("c1");
    if (!cut) takeUp.end("c1", mine, "cut");
    assert.deepEqual(takeUp.begin("c1"), []);
    live = null;
    takeUp.place();
    assert.equal(state(gate, id), "yes", "the card still says what he answered");
    assert.equal(await runs(gate, cut ? CMD : "vercel deploy --prod", id), false, "he called it off, so it is asked anew");
  }
  assert.deepEqual(toChat, []);
});

test("“stop” leaves alone what only stands in line, and a cut-in ends no yes", async () => {
  const { gate, takeUp } = boot(), one = await asked(gate), two = await asked(gate, "vercel deploy --prod");
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, one, "yes");
  await gate.decide(omer, two, "yes");
  takeUp.end("c1", takeUp.begin("c1", one), "cut");
  assert.equal(await runs(gate, CMD, one), true);
  takeUp.stop("c1");
  assert.deepEqual(takeUp.begin("c1", two).map((a) => a.id), [two]);
  assert.equal(await runs(gate, "vercel deploy --prod", two), true);
});

test("the call's turn broke before it ran: said on the call, no turn anywhere, and the yes went with its turn; the call is gone: the chat", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  takeUp.end("c1", takeUp.begin("c1", id), "failed");
  assert.deepEqual([broke, toCall.length, toChat], [["c1 Put the site live"], 1, []]);
  live = null;
  takeUp.place();
  assert.deepEqual(toChat, [], "nor later, by itself");
  assert.equal(await runs(gate, CMD, id), false, "asked once more");

  const other = await asked(gate, "vercel deploy --prod");
  live = { id: "c2", bot: "michael" };
  await gate.decide(omer, other, "yes");
  const mine = takeUp.begin("c2", other);
  live = null;
  takeUp.end("c2", mine, "failed");
  assert.deepEqual([broke.length, toChat.length], [1, 1]);
});

test("the call's turn broke after it ran: nothing to say about the yes", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  const mine = takeUp.begin("c1", id);
  assert.equal(await runs(gate, CMD, id), true);
  takeUp.end("c1", mine, "failed");
  assert.deepEqual([broke, toChat], [[], []]);
});

test("the chat could not take it: it stays owed, and goes there once it can", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  chat = "throws";
  await gate.decide(omer, id, "yes");
  assert.deepEqual([toChat, gate.owed().map((a) => a.id)], [[], [id]]);
  chat = "kept";
  takeUp.place(), takeUp.place();
  assert.deepEqual([toChat.length, gate.owed()], [1, []]);
});

/** Back on his list, with what became of his yes, and nothing may use that yes any more. */
async function askedAgain(gate: InstanceType<typeof AskGate>, id: string, why: RegExp) {
  const a = gate.openFor("omer").find((x) => x.id === id);
  assert.ok(a, "it is an open question");
  assert.match(a.why!, why);
  assert.deepEqual([a.owed, a.grant, a.given], [undefined, undefined, undefined]);
}

test("nobody to give it to, or a day has gone by: its card says that it did not run, and another yes has it tried again", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  const needs = new Needs({ gate, review: null, feed: null, may: () => false, changed() {}, undoMs: 0 }), him = { ...omer, agents: ["michael"] };
  chat = null;
  await needs.answer(him, `ask:${id}`, "yes");
  for (let i = 0; i < 100 && (i < 2 || needs.view(him).done[0]?.canUndo); i++) await new Promise((r) => setTimeout(r, 5));
  await askedAgain(gate, id, /nobody to give it to, so it did not run/);
  chat = "kept";
  takeUp.place();
  assert.deepEqual(toChat, [], "not by itself");
  const list = needs.view(him);
  assert.deepEqual([list.done, list.open.map((n) => /it did not run/.test(n.body))], [[], [true]], "one card, and it is not shown as approved as well");

  live = "held";
  await gate.decide(omer, id, "yes");
  clock += 25 * 3_600_000;
  takeUp.tidy();
  await askedAgain(gate, id, /within a day, so it did not run/);
  live = null;
  await gate.decide(omer, id, "yes");
  assert.equal(toChat.length, 1);
});

test("that a turn is given it cannot be written: it is not given, and is tried again in a while", async () => {
  for (const where of ["chat", "call"] as const) {
    toChat = [], toCall = [], later = 0, timers = [], live = "held";
    const command = `vercel deploy --prod --${where}`, { gate, takeUp } = boot(), id = await asked(gate, command);
    await gate.decide(omer, id, "yes");
    live = where === "call" ? { id: "c1", bot: "michael" } : null;
    if (live) takeUp.place();
    await whileBad(gate, "unwritable", () => (live ? assert.deepEqual(takeUp.begin("c1", id), []) : takeUp.place()));
    assert.deepEqual([toChat, later], [[], 1], where);
    takeUp.place();
    assert.deepEqual(live ? takeUp.begin("c1", id).map((a) => a.id) : toChat, live ? [id] : ["Put the site live"]);
  }
});

test("“stop” on a full disk, and then a restart: it is not run, it is asked again; without a restart it is written after a while", async () => {
  for (const restart of [true, false]) {
    toChat = [], later = 0, timers = [];
    const { gate, takeUp } = boot(), id = await asked(gate, `${CMD} ${restart}`);
    live = { id: "c1", bot: "michael" };
    await gate.decide(omer, id, "yes");
    takeUp.begin("c1", id);
    await whileBad(gate, "unwritable", () => takeUp.stop("c1"));
    assert.equal(later, 1, "it is tried again by itself");
    live = null;
    if (restart) {
      const next = boot();
      next.takeUp.place();
      await askedAgain(next.gate, id, /It may have run/);
    } else {
      takeUp.place();
      boot();
      assert.equal(state(gate, id), "yes");
    }
    assert.deepEqual(toChat, [], `restart: ${restart}`);
  }
});

test("a restart right after the chat wrote its turn down: that turn alone carries it, with the yes; before it had: asked again", async () => {
  for (const written of [true, false]) {
    toChat = [];
    const command = `${CMD} ${written}`, first = boot(), id = await asked(first.gate, command);
    first.gate.taken = () => { throw new Error("the process ended here"); };
    const quiet = console.error;
    console.error = () => {};
    await first.gate.decide(omer, id, "yes");
    console.error = quiet;
    assert.equal(toChat.length, 1);
    if (written) journal = [id];
    const next = boot();
    next.takeUp.place();
    assert.equal(toChat.length, 1, "one yes, one turn");
    if (!written) await askedAgain(next.gate, id, /It may have run/);
    else assert.deepEqual([next.gate.owed(), state(next.gate, id), await runs(next.gate, command, id)], [[], "yes", true]);
  }
});

test("a call's turn that ends without a word and left the yes unused: said on the call, as one that broke", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate), used = await asked(gate, "vercel deploy --prod");
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  takeUp.end("c1", takeUp.begin("c1", id), "done", " ");
  assert.deepEqual([broke, gate.owed()], [["c1 Put the site live"], []]);
  await gate.decide(omer, used, "yes");
  const mine = takeUp.begin("c1", used);
  assert.equal(await runs(gate, "vercel deploy --prod", used), true);
  takeUp.end("c1", mine, "done", "");
  assert.equal(broke.length, 1, "it ran");
});

test("a chat turn that is not on disk: owed until it is over; a restart in between may have cut it anywhere, so it is asked again", async () => {
  const first = boot(), id = await asked(first.gate);
  chat = "started";
  await first.gate.decide(omer, id, "yes");
  first.takeUp.place();
  assert.deepEqual([toChat.length, first.gate.owed().length], [1, 1]);
  const next = boot();
  assert.equal(toChat.length, 1);
  await askedAgain(next.gate, id, /It may have run/);
  await next.gate.decide(omer, id, "yes");
  over.at(-1)!(true);
  assert.deepEqual([toChat.length, next.gate.owed()], [2, []]);
  boot();
  assert.equal(toChat.length, 2);
});

test("an asks file that cannot be read: nothing throws, nothing is started, and what is owed is there when it can be read again", async () => {
  const quiet = console.error, said: string[] = [];
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  try {
    const { gate, takeUp } = boot(), id = await asked(gate), wait = await asked(gate, "vercel deploy --prod");
    live = { id: "c1", bot: "michael" };
    await gate.decide(omer, id, "yes");
    await gate.decide(omer, wait, "yes");
    const mine = takeUp.begin("c1", id), good = readFileSync(FILE, "utf-8");
    for (const bad of ["{ not json", "{}", "null"]) {
      writeFileSync(FILE, bad);
      const n = said.length;
      assert.doesNotThrow(() => boot());
      takeUp.place();
      assert.deepEqual([takeUp.begin("c1"), takeUp.begin("c1", wait)], [[], []]);
      assert.ok(said.length > n, "it is in the log");
      assert.equal(readFileSync(FILE, "utf-8"), bad, "and it is not written over");
    }
    assert.doesNotThrow(() => (takeUp.end("c1", mine, "done", "Done."), takeUp.stop("c1")));
    writeFileSync(FILE, good);
    assert.deepEqual([toCall.length, toChat, gate.owed().length], [2, [], 2]);
    live = null;
    takeUp.place();
    assert.deepEqual(toChat.length, 1, "the one that stood in line; the other had its turn");
  } finally {
    console.error = quiet;
  }
});

/** While `fn` runs the asks file is as given (or as it was, but not to be written), then good again; what went wrong meanwhile is only logged. */
async function whileBad<T>(gate: InstanceType<typeof AskGate>, how: "unreadable" | "unwritable", fn: () => T | Promise<T>): Promise<T> {
  const quiet = console.error, good = readFileSync(FILE, "utf-8"), file = (gate as any).file, change = file.change;
  console.error = () => {};
  if (how === "unreadable") writeFileSync(FILE, "{ not json");
  else file.change = () => { throw new Error("ENOSPC"); };
  try {
    return await fn();
  } finally {
    console.error = quiet;
    file.change = change;
    if (how === "unreadable") writeFileSync(FILE, good);
  }
}

test("“stop” while the asks file is bad stays a stop: once it is good again nothing carries it on, and the yes is gone", async () => {
  for (const how of ["unreadable", "unwritable"] as const)
    for (const next of ["his words", "the call ends", "its turn ends"]) {
      toChat = [], toCall = [];
      const command = `vercel deploy --prod --${how} --${next.replaceAll(" ", "-")}`, { gate, takeUp } = boot(), id = await asked(gate, command);
      live = { id: "c1", bot: "michael" };
      await gate.decide(omer, id, "yes");
      const mine = takeUp.begin("c1", id);
      await whileBad(gate, how, () => {
        takeUp.stop("c1");
        assert.deepEqual(takeUp.begin("c1"), [], "nor while it is bad");
        if (next === "his words") takeUp.end("c1", mine, "cut");
      });
      if (next === "its turn ends") takeUp.end("c1", mine, "failed");
      if (next === "the call ends") live = null, takeUp.place();
      assert.deepEqual(takeUp.begin("c1"), [], `${how}, ${next}`);
      live = null;
      takeUp.place();
      assert.deepEqual([toCall.length, toChat, broke, gate.owed()], [1, [], [], []], `${how}, ${next}`);
      assert.equal(await runs(gate, command, id), false, "he called it off, so it is asked anew");
    }
});

test("a turn had it but that could not be written: written at the next chance, and no second turn, not after a restart either", async () => {
  for (const [where, how] of [["chat", "unwritable"], ["call", "unwritable"], ["call", "unreadable"]] as const) {
    toChat = [], toCall = [];
    const { gate, takeUp } = boot(), id = await asked(gate, `vercel deploy --prod --${where}-${how}`);
    if (where === "call") {
      live = { id: "c1", bot: "michael" };
      await gate.decide(omer, id, "yes");
      const mine = takeUp.begin("c1", id);
      await whileBad(gate, how, () => takeUp.end("c1", mine, "done", "Left it."));
    } else {
      chat = "throws"; // the disk goes bad between the turn and the word that it has it
      await gate.decide(omer, id, "yes");
      chat = "kept";
      await whileBad(gate, how, () => (takeUp.place(), takeUp.place()));
    }
    const turns = where === "call" ? [1, 0] : [0, 1];
    assert.deepEqual(gate.owed().map((a) => a.id), [id], "it is still on the disk");
    takeUp.place();
    assert.deepEqual([gate.owed(), toCall.length, toChat.length], [[], ...turns], `${where}, ${how}`);
    live = null;
    boot();
    assert.deepEqual([toCall.length, toChat.length], turns, `${where}, ${how}: after a restart`);
    assert.equal(await runs(gate, `vercel deploy --prod --${where}-${how}`, id), where === "chat", "the yes is there for a chat turn that still runs, and gone with a call's turn that is over");
  }
});

test("its turn is cut or breaks while the asks file cannot be read: his next words carry it, or the next call that begins or ends gives it out", async () => {
  const { gate, takeUp } = boot(), cut = await asked(gate), broken = await asked(gate, "vercel deploy --prod");
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, cut, "yes");
  await gate.decide(omer, broken, "yes");
  const mine = takeUp.begin("c1", cut), other = takeUp.begin("c1", broken);
  await whileBad(gate, "unreadable", () => (takeUp.end("c1", mine, "cut"), takeUp.end("c1", other, "failed")));
  assert.deepEqual(takeUp.begin("c1").map((a) => a.id), [cut]);
  assert.deepEqual([toCall.length, broke], [2, []]);
  live = null;
  takeUp.place(), takeUp.place();
  assert.deepEqual(toChat.length, 1, "the one that broke");
});

test("its place on the call came while the asks file could not be read, or it could not be put in line: it is put in line again, by itself once", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  await whileBad(gate, "unreadable", () => assert.deepEqual(takeUp.begin("c1", id), []));
  assert.equal(later, 1, "it asks to be tried again in a while");
  pass(), takeUp.place();
  assert.deepEqual([toCall.length, toChat], [2, []]);
  await whileBad(gate, "unreadable", () => assert.deepEqual(takeUp.begin("c1", id), []));
  assert.equal(later, 1, "once, not over and over");
  takeUp.place();
  assert.deepEqual(takeUp.begin("c1", id).map((a) => a.id), [id], "a call that begins or ends gives it out as before");

  const other = await asked(gate, "vercel deploy --prod");
  say = "throws";
  const quiet = console.error;
  console.error = () => {};
  await gate.decide(omer, other, "yes");
  console.error = quiet;
  assert.equal(later, 2);
  say = "ok";
  takeUp.place(), takeUp.place();
  assert.deepEqual([takeUp.begin("c1", other).map((a) => a.id), toChat], [[other], []]);
});

test("one that cannot be placed does not hold up the others", async () => {
  const { gate, takeUp } = boot(), a = await asked(gate), b = await asked(gate, "vercel deploy --prod");
  chat = "throws";
  await gate.decide(omer, a, "yes");
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, b, "yes");
  assert.equal(toCall.length, 2, "both, once there is a call");
  assert.equal(takeUp.begin("c1", b).length, 1);
});

test("the turn that asked ran it itself in the meantime, or its day is over: nothing more is started", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate);
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  assert.equal(await runs(gate, CMD, id), true);
  assert.deepEqual(takeUp.begin("c1", id), []);
  const late = await asked(gate, "vercel deploy --prod");
  await gate.decide(omer, late, "yes");
  clock += 25 * 3_600_000;
  assert.deepEqual(takeUp.begin("c1", late), []);
  assert.equal(gate.owed().length, 0);
  live = null;
  takeUp.place();
  assert.deepEqual(toChat, []);
});

test("a yes is for the turn that carries it: no other turn may use it, a cut-in hands it on, and it is gone when that turn ends", async () => {
  const { gate, takeUp } = boot(), id = await asked(gate), sh = { tool: "Bash", input: { command: CMD }, kind: "publish" as const, to: [] };
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  /** One real turn, from the key it is given to its end. */
  const turn = async (yes: string[], uses = true) => {
    const open = gate.open("omer", "michael", "act", "act", { how: "aside", call: "c1", ...(yes.length ? { yes } : {}) }), t = gate.turnFor(`Bearer ${open.childEnv.AHI_GATE_TOKEN}`)!;
    const answer = uses ? gate.ask(t, sh) : null;
    for (const end of t.ended) end();
    open.close();
    return (await answer)?.allow;
  };
  const first = takeUp.begin("c1", id);
  assert.equal(await turn([]), false, "another turn at the same time has nothing of it");
  await turn([id], false);
  takeUp.end("c1", first, "cut");
  const next = takeUp.begin("c1");
  assert.equal(await turn(next.map((a) => a.id)), true, "his next words had it with them");
  takeUp.end("c1", next, "done");

  const other = await asked(gate);
  await gate.decide(omer, other, "yes");
  const mine = takeUp.begin("c1", other);
  await turn([other], false);
  takeUp.end("c1", mine, "done", "Left it.");
  assert.equal(await turn([other]), false, "not used in its turn, so it is asked anew");
});

test("what could not all be read beforehand is carried on too, and asks once more when it runs", async () => {
  const { gate, takeUp } = boot(), turn = { userId: "omer", bot: "michael", perm: "act" as const, ended: new Set<() => void>() }, it = { tool: "Bash", input: { command: "gh release create v1 $(ls)" }, kind: "publish" as const, to: [], loose: true };
  const answer = gate.ask(turn, it);
  for (const end of turn.ended) end();
  await answer;
  const id = gate.openFor("omer").at(-1)!.id;
  live = { id: "c1", bot: "michael" };
  await gate.decide(omer, id, "yes");
  const [a] = takeUp.begin("c1", id);
  assert.match(approvedNote(a), /asked once more/);
  const again = { ...turn, from: { how: "aside" as const, call: "c1", yes: [id] }, ended: new Set<() => void>() }, second = gate.ask(again, it);
  for (const end of again.ended) end();
  assert.equal((await second).allow, false);
});

test("what the turn is handed: the title and the whole command, or that it is not the whole", () => {
  const a = { tool: "Bash", title: "Put the site live", detail: CMD } as any;
  assert.ok(approvedNote(a).includes(CMD) && approvedNote(a).includes("Put the site live"));
  assert.doesNotMatch(approvedNote(a), /cut short/);
  assert.match(approvedNote({ ...a, cut: true }), /cut short/);
  assert.match(approvedNote(a, true), /cut in/);
});

// ── a yes that is still on its way when AHI is started again ──

const him = { ...omer, agents: ["michael"] };
const NEEDS = join(process.env.AHI_GATEWAY_STATE_DIR!, "app/needs.json");
const listOf = (gate: InstanceType<typeof AskGate>) => new Needs({ gate, review: null, feed: null, may: () => false, changed() {}, undoMs: 0 });
const quietly = async <T>(fn: () => T | Promise<T>): Promise<T> => {
  const said = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = said;
  }
};
const soon = () => new Promise((r) => setTimeout(r, 30));
const pending = () => Object.keys(JSON.parse(readFileSync(NEEDS, "utf-8")).omer.pending);
/** He said yes, it was on its way (`going`), and the process ended before the list knew what became of it. */
async function onItsWay(command: string, taken: boolean) {
  const { gate } = boot(), id = await asked(gate, command);
  if (taken) {
    await (gate as any).file.change((s: any) => Object.assign(s.asks.find((x: any) => x.id === id), { state: "yes", decidedAt: new Date(clock).toISOString(), how: "tap", owed: true, grant: true, given: true }));
  }
  const need = { ...listOf(gate).find(him, `ask:${taken ? await asked(gate, `${command} --other`) : id}`), id: `ask:${id}` };
  writeFileSync(NEEDS, JSON.stringify({ omer: { later: {}, done: [], pending: { [`ask:${id}`]: { answer: "yes", due: clock - 1000, mark: "m", need, going: true } } } }));
  return id;
}

test("an answer from before a restart, to a question that was asked again since: it runs nothing, and the question shows with its reason, whichever comes first", async () => {
  for (const order of ["the list", "the yes", "both at once"] as const) {
    toChat = [];
    const id = await onItsWay(`${CMD} --${order.replaceAll(" ", "-")}`, true), next = boot(false), needs = listOf(next.gate);
    await quietly(async () => {
      if (order === "the yes") next.takeUp.start();
      needs.resume(() => him);
      if (order === "the list") await soon();
      if (order !== "the yes") next.takeUp.start();
      await soon();
    });
    assert.deepEqual([toChat, state(next.gate, id)], [[], "open"], `${order} first: no second run without a new yes`);
    const list = needs.view(him);
    assert.match(list.open.find((n) => n.id === `ask:${id}`)?.body ?? "", /It may have run/, order);
    assert.deepEqual(list.done.filter((n) => n.id === `ask:${id}`), [], order);
    assert.deepEqual(pending(), [], order);
    // What he says now is an answer to what is asked now.
    await needs.answer(him, `ask:${id}`, "yes");
    await soon();
    assert.deepEqual([toChat.length, state(next.gate, id)], [1, "yes"], order);
  }
});

test("what became of his answer could not be written, and it was asked again: it shows at once, and after a restart the old answer is refused as well", async () => {
  const { gate } = boot(), id = await asked(gate), needs = listOf(gate), file = (needs as any).file, change = file.change;
  chat = null;
  // Its first two writes go through: the answer, and that it is on its way. Then the disk is full.
  let writes = 0;
  file.change = function (fn: unknown) {
    if (++writes > 2) throw new Error("ENOSPC");
    return change.call(this, fn);
  };
  const lost: unknown[] = [], heard = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (e) => lost.push(e)); // as the gateway does: logged, and it goes on
  await quietly(async () => (await needs.answer(him, `ask:${id}`, "yes"), await soon()));
  process.removeAllListeners("unhandledRejection");
  heard.forEach((h) => process.on("unhandledRejection", h));
  file.change = change;
  assert.deepEqual([lost.length, pending()], [1, [`ask:${id}`]], "the old answer is still on the disk");
  assert.match(needs.view(him).open[0]?.body ?? "", /nobody to give it to/);
  chat = "kept";
  const next = boot(), again = listOf(next.gate);
  again.resume(() => him);
  await soon();
  assert.deepEqual([toChat, state(next.gate, id), pending()], [[], "open", []]);
  assert.equal(again.view(him).open.length, 1);
});

test("an answer whose Undo ran out while AHI was down, to a question that was not asked again, goes through", async () => {
  const id = await onItsWay(CMD, false), next = boot(false), needs = listOf(next.gate);
  needs.resume(() => him);
  next.takeUp.start();
  await soon();
  assert.deepEqual([toChat, state(next.gate, id), pending(), needs.view(him).done[0]?.result], [["Put the site live"], "yes", [], "Approved"]);
});

test("a call's turn ends without a word while the asks file cannot be read: nothing is settled until it can be, then as always", async () => {
  for (const [what, ran, here] of [["not run, still there", false, true], ["not run, the call is over", false, false], ["it had run", true, true]] as const) {
    toChat = [], broke = [], timers = [];
    const command = `${CMD} --${what.replaceAll(/\W+/g, "-")}`, { gate, takeUp } = boot(), id = await asked(gate, command);
    live = { id: "c1", bot: "michael" };
    await gate.decide(omer, id, "yes");
    const mine = takeUp.begin("c1", id);
    if (ran) assert.equal(await runs(gate, command, id), true);
    if (!here) live = null;
    await whileBad(gate, "unreadable", () => (takeUp.end("c1", mine, "done", " "), takeUp.place(), pass()));
    assert.deepEqual([broke, toChat], [[], []], what);
    assert.equal(gate.owed().length, ran ? 0 : 1, what);
    pass();
    assert.deepEqual([broke.length, toChat.length, gate.owed().length], [!ran && here ? 1 : 0, !ran && !here ? 1 : 0, 0], what);
  }
});

test("a yes a turn was given, that ran past its day over a restart: the chat's journal is asked first", async () => {
  for (const has of [true, false]) {
    const first = boot(), id = await asked(first.gate, `${CMD} --${has}`);
    chat = "started";
    await first.gate.decide(omer, id, "yes");
    toChat = [], clock += 25 * 3_600_000, journal = has ? [id] : [];
    const next = boot();
    assert.deepEqual([toChat, next.gate.ranOut()], [[], []]);
    if (has) assert.deepEqual([state(next.gate, id), next.gate.openFor("omer").length], ["yes", 0], "its turn is carried on there");
    else await askedAgain(next.gate, id, /It may have run/);
  }
});

test("the chat's journal cannot be read: neither asked nor started, and tried again until it can be", async () => {
  for (const [late, has] of [[false, true], [false, false], [true, true], [true, false]]) {
    const first = boot(), id = await asked(first.gate, `${CMD} --${late}-${has}`);
    chat = "started";
    await first.gate.decide(omer, id, "yes");
    if (late) clock += 25 * 3_600_000;
    toChat = [], timers = [], journal = null;
    const next = await quietly(() => boot());
    await quietly(() => (next.takeUp.place(), pass()));
    assert.deepEqual([toChat, state(next.gate, id), timers.length], [[], "yes", 1]);
    journal = has ? [id] : [];
    pass();
    assert.deepEqual([toChat, state(next.gate, id), timers.length], [[], has ? "yes" : "open", 0]);
  }
});

test("the journal says no only when it could look: a turn or its folder that cannot be read now is no answer", () => {
  const root = mkdtempSync(join(tmpdir(), "journal-")), j = new TurnJournal(join(root, "turns"));
  assert.equal(j.carries("a"), false, "no folder yet: no turns");
  j.begin({ bot: "michael", userId: "omer", messageId: "m1", startedAt: "2026-12-30T10:00:00.000Z", yes: "a" } as any);
  mkdirSync(join(root, "turns/closed.json")); // reading it fails, as reading a file that is locked does
  assert.equal(j.carries("a"), true);
  assert.throws(() => j.carries("b"), /EISDIR/);
  rmSync(join(root, "turns/closed.json"), { recursive: true });
  writeFileSync(join(root, "turns/other.json"), "{ not a turn");
  assert.equal(j.carries("b"), false, "one that is no turn is never carried on");
  writeFileSync(join(root, "file"), "");
  assert.throws(() => new TurnJournal(join(root, "file")).carries("a"), /ENOTDIR/);
});

test("however often it is placed meanwhile, one timer waits for the disk and one for a place in line", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { gate, takeUp } = boot(true, true), id = await asked(gate);
    live = "held";
    await gate.decide(omer, id, "yes");
    live = null;
    let tries = 0;
    const give = gate.give;
    gate.give = () => { tries++; throw new Error("ENOSPC"); };
    await quietly(() => {
      for (let i = 0; i < 4; i++) takeUp.place(), mock.timers.tick(7_000); // 0, 7, 14 and 21 seconds: calls that begin and end
      assert.equal(tries, 4);
      for (let i = 0; i < 5; i++) {
        tries = 0;
        mock.timers.tick(30_000);
        assert.equal(tries, 1, `the ${i + 1}. half minute: once`);
      }
    });
    gate.give = give;
    mock.timers.tick(30_000);
    assert.deepEqual([toChat.length, gate.owed()], [1, []]);

    const other = await asked(gate, "vercel deploy --prod");
    live = { id: "c1", bot: "michael" };
    say = "throws";
    await quietly(() => gate.decide(omer, other, "yes"));
    say = "ok";
    mock.timers.tick(1_400);
    assert.equal(toCall.length, 0);
    mock.timers.tick(200);
    assert.equal(toCall.length, 1, "a place in line is tried again soon");
  } finally {
    mock.timers.reset();
  }
});

test("the journal cannot be read, then the list cannot, then both can: it is tried again until then, with nobody placing anything", async () => {
  const first = boot(), id = await asked(first.gate);
  chat = "started";
  await first.gate.decide(omer, id, "yes");
  toChat = [], journal = null;
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const next = await quietly(() => boot(true, true));
    journal = [];
    await whileBad(next.gate, "unreadable", () => mock.timers.tick(30_000));
    assert.equal(state(next.gate, id), "yes", "not settled yet");
    mock.timers.tick(30_000);
    await askedAgain(next.gate, id, /It may have run/);
  } finally {
    mock.timers.reset();
  }
});

// ── the chat's interrupted turns, with their real files ──

const at = (ms: number) => new Date(ms).toISOString();
/** Something else has it for the moment: reading it fails, and it is there again after `free`. */
function lock(path: string, folder = false) {
  renameSync(path, `${path}.aside`);
  if (folder) writeFileSync(path, "");
  else mkdirSync(path);
  return function free() {
    rmSync(path, { recursive: true });
    renameSync(`${path}.aside`, path);
  };
}
/** The chat's journal with these turns in it, the process that takes them up again, and what that ran. */
function chatJournal(started: number[], yes?: string) {
  const root = join(mkdtempSync(join(tmpdir(), "resume-")), "turns"), last = new TurnJournal(root), turns = new TurnJournal(root), files: string[] = [], ran: string[] = [];
  const add = (startedAt: number, of?: string, by = turns) => {
    const before = readFiles();
    by.begin({ bot: "michael", userId: "omer", messageId: `m${startedAt}`, startedAt: at(startedAt), prompt: "", yes: of } as any);
    files.push(join(root, readFiles().find((f) => !before.includes(f))!));
  };
  const readFiles = () => { try { return readdirSync(root); } catch { return []; } };
  for (const s of started) add(s, yes, last); // by the process before this one
  const deps = { journal: turns, clock: () => new Date(clock), restriction: () => ({ restricted: false, reason: null, until: null }), timeZone: () => "UTC", userName: () => "Omer", log() {}, error() {}, notice: async () => {} };
  const resumer = (over = {}) => new TurnResumer({ ...deps, run: async (m) => (ran.push(m.messageId!), "delivered" as const), ...over });
  return { root, turns, files, ran, add, resumer };
}
const settled = () => new Promise((r) => setImmediate(r));
/** The clock and its timers go on together. */
const later30 = async () => {
  clock += 30_000;
  mock.timers.tick(30_000);
  await settled();
};

test("a turn in the chat's journal that was locked as AHI started: once it can be read it is carried on, once, and no turn of this process with it", async () => {
  for (const folder of [false, true]) {
    clock = Date.now();
    const first = boot(), id = await asked(first.gate, `${CMD} --${folder}`);
    chat = "started";
    await first.gate.decide(omer, id, "yes");
    toChat = [];
    const it = chatJournal([clock - 60_000], id), free = lock(folder ? it.root : it.files[0], folder);
    journal = it.turns;
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const resumer = it.resumer(), next = await quietly(() => boot(true, true));
      await resumer.boot();
      assert.deepEqual([it.ran, state(next.gate, id), next.gate.owed().length], [[], "yes", 1], "it waits");
      free();
      clock += 10_000;
      it.add(clock); // a turn that runs now
      for (let i = 0; i < 3; i++) await later30();
      assert.deepEqual([it.ran.length, toChat, state(next.gate, id), next.gate.owed()], [1, [], "yes", []], `the folder: ${folder}`);
      assert.deepEqual(it.turns.list().map((t) => [t.messageId, t.resume.orphanedAt]), [[`m${clock - 90_000}`, null]], "the one that runs now is left alone");
    } finally {
      mock.timers.reset();
    }
  }
});

test("a damaged file in the chat's journal is not waited for", async () => {
  const it = chatJournal([clock - 60_000]);
  writeFileSync(join(it.root, "broken.json"), "{ not a turn");
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let looks = 0;
    const list = it.turns.list.bind(it.turns);
    it.turns.list = (bad) => (looks++, list(bad));
    await it.resumer().boot();
    const n = looks;
    for (let i = 0; i < 3; i++) await later30();
    assert.deepEqual([it.ran.length, looks], [1, n]);
  } finally {
    mock.timers.reset();
  }
});

test("the journal's folder cannot be read just as the next try is planned: a turn that waits is still taken up, with one timer", async () => {
  const it = chatJournal([clock - 60_000]);
  let tries = 0, free = () => {};
  const resumer = it.resumer({
    run: async () => {
      if (++tries > 1) return "delivered";
      throw new Error("the brain did not answer");
    },
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    // The folder goes as soon as that is written down, before the next try is planned.
    const update = it.turns.update.bind(it.turns);
    it.turns.update = (key, patch) => {
      const m = update(key, patch);
      if (patch.waiting?.startsWith("retry")) free = lock(it.root, true);
      return m;
    };
    let drains = 0;
    const drain = resumer.drain.bind(resumer);
    resumer.drain = () => (drains++, drain());
    await resumer.boot().catch(() => {});
    await settled();
    drains = 0;
    await later30(); // still not to be read
    await later30();
    assert.equal(drains, 2, "one try each half minute");
    free();
    for (let i = 0; i < 4; i++) await later30();
    assert.deepEqual([tries, it.turns.list()], [2, []]);
    const n = drains;
    for (let i = 0; i < 3; i++) await later30();
    assert.equal(drains, n, "and nothing waits any more");
  } finally {
    mock.timers.reset();
  }
});
