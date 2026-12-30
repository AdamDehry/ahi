/** A question asked out loud on a call: which words are a yes to it, when they count, and what is said back. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { CallMouth } from "../src/voice/mouth.js";
import { quickTimings, TurnAudioSequencer } from "../src/voice/turn-audio.js";
import { nameOf, readAnswer, setAgentNames, SpokenAsks, type VoiceAsk } from "../src/voice/spoken-ask.js";

setAgentNames(["michael", "zali"]);
const change = (more: Partial<VoiceAsk> = {}): VoiceAsk => ({ id: "a1", kind: "change", tool: "Bash", title: "Check the four pages", detail: "curl -s $U | head", finger: false, ...more });
// Everything here runs on a clock of the test's own.
mock.timers.enable({ apis: ["setTimeout"] });
type Line = { from: number; to: number; cutAt: number };
function call(a: VoiceAsk | null = change()) {
  const s = { t: 1_000_000, until: null as number | null, said: [] as string[], after: false, answers: [] as string[], released: [] as string[], refuses: false, mute: false };
  const lines = new Map<number, Line>(), all: Line[] = [];
  const asks: SpokenAsks = new SpokenAsks({
    now: () => s.t,
    say: (line, id) => { const from = Math.max(s.t, s.until ?? 0), l = { from, to: from + (line.length / 15) * 1000, cutAt: Infinity }; s.said.push(line); if (s.mute) return; all.push(l); if (id) lines.set(id, l); s.until = l.to; },
    playedUntil: () => s.until,
    heard: (id, by, some) => {
      const l = lines.get(id);
      if (!l || l.cutAt <= l.from || (l.cutAt < l.to && !some)) return null;
      const to = Math.min(l.to, l.cutAt);
      return { from: l.from, to, after: s.after || all.some((x) => x !== l && x.from >= to && x.from < by), ...(to < l.to ? { part: true } : {}) };
    },
    answer: async (id, answer) => { if (s.refuses) throw new Error("Only look"); s.answers.push(`${id} ${answer}`); asks.settled(id); },
    release: (id) => { s.released.push(id); if (a?.hand) return false; // a page's: it goes with its step
      asks.settled(id); return true; },
  });
  if (a) asks.add(a);
  /** The clock goes on to `t`. */
  const on = (t: number) => { while (s.t < t) { const step = Math.min(250, t - s.t); s.t += step; mock.timers.tick(step); } };
  /** What is being said stops at `t`: he talks over it. */
  const cut = (t: number) => { on(t); const l = all.at(-1)!; l.cutAt = t; s.until = Math.min(s.until!, t); asks.cut(); };
  /** He says it, beginning so long after the voice went quiet. */
  const say = (text: string, after = 600) => { const began = s.until! + after; on(began + 800); return asks.hear(text, began); };
  /** The line that sends it to the screen was heard, and he had his moment. */
  const wait = (ms = 6_000) => on(Math.max(s.t, s.until!) + ms);
  return { s, asks, say, on, cut, wait, mute: () => void (s.mute = true) };
}

test("only a whole, clear yes is a yes", () => {
  for (const t of ["Yes.", "Yeah", "Yes, go ahead.", "Yep, do it", "Go ahead", "Yes please, Michael", "Michael, yes.", "Um, yes, go ahead with that", "Yes yes", "Absolutely, go for it.", "כן"]) assert.equal(readAnswer(t), "yes", t);
  for (const t of ["No.", "Nope", "No, don't do it.", "Not now", "No thank you", "Don't", "לא", "Hmm. No, don't.", "Wait, no.", "Actually, not now"]) assert.equal(readAnswer(t), "no", t);
  for (const t of ["Okay", "Mm-hm", "Sure?", "Maybe", "Yes but change the name first", "Yeah I was telling her about it", "Yes or no", "I said yes yesterday", "Did you say yes?", "He said go ahead and eat", "No yes", "Yes no", "Right", "", "Wait", "yesterday", "Hmm, yes", "Wait, yes"]) assert.equal(readAnswer(t), "unclear", t);
});

test("the question names the exact thing: what it is for, what it really starts, where it goes", () => {
  const { s } = call(change({ detail: "cd /x; for u in $(cat list); do curl -s -H \"Authorization: Bearer sk-secret\" https://api.example.com/v1/$u?key=abc; done | rsync -a . box:" }));
  assert.match(s.said[0], /^I want to run a command to check the four pages\. This uses curl, rsync, reaching api\.example\.com\. Should I\?$/);
  assert.doesNotMatch(s.said[0], /secret|key|abc|\/x/);
  assert.equal(nameOf({ tool: "Write", title: "Write notes.md", detail: "/a/notes.md\n\nhi" }), "write notes.md");
  assert.equal(nameOf({ tool: "mcp__drive__move_file", title: "wants to make a change", detail: "{}" }), "wants to make a change, with drive, move file");
});

test("a yes after the question is the approval, once, for that one", () => {
  const { s, asks, say } = call();
  asks.add(change({ id: "a2", title: "Write the note" }));
  assert.equal(s.said.length, 1, "one at a time");
  assert.equal(say("Yes, go ahead."), "taken");
  assert.deepEqual(s.answers, ["a1 yes"]);
  assert.equal(s.said.length, 2, "then the next one is asked");
  assert.match(s.said[1], /write the note/);
  // The same yes, heard late or twice, began before the second question.
  assert.equal(asks.hear("Yes.", s.until! - 9_000), "pass");
  assert.deepEqual(s.answers, ["a1 yes"]);
  assert.equal(say("Yes."), "taken");
  assert.equal(say("Yes."), "pass", "nothing waits: an ordinary turn");
  assert.deepEqual(s.answers, ["a1 yes", "a2 yes"]);
});

test("a yes said before he heard what it is about does not count, and it is asked again", () => {
  const { s, asks } = call();
  const began = s.t + 900;
  s.t = began + 200;
  asks.cut();
  assert.equal(asks.hear("Yes.", began), "taken");
  assert.deepEqual(s.answers, []);
  assert.match(s.said[1], /^Let me be sure\. I want to/);
});
test("over the last words of the question it does not count either: he had not heard it to its end", () => {
  const { s, asks, cut } = call();
  const began = s.until! - 1_200;
  cut(began + 300);
  assert.equal(asks.hear("Yes, do it.", began), "taken");
  assert.deepEqual(s.answers, []);
  assert.match(s.said[1], /^Let me be sure/);
});
test("a question is never a yes", () => {
  for (const t of ["Do it?", "Go ahead?", "Yes?", "Yes, go ahead?", "כן?"]) assert.equal(readAnswer(t), "unclear", t);
  const { s, say } = call();
  assert.equal(say("Do it?", 4_000), "taken");
  assert.deepEqual(s.answers, []);
  assert.equal(s.said.length, 2, "asked again");
});
test("a yes counts only when the app said it played the question to its last word; without that it is on the screen", () => {
  for (const [how, set, began, answered] of [
    ["it said so", {}, 7_000, true],
    ["an app that says nothing", { silent: true }, 7_000, false],
    ["it was still playing by its own word", { late: 3_000 }, 7_000, false],
    ["it was behind, and he waited", { late: 3_000 }, 9_500, true],
  ] as const) {
    const { m, c, to, line, app } = mouth(), answers: string[] = [], said: string[] = [];
    Object.assign(app, set);
    const asks: SpokenAsks = new SpokenAsks({ now: () => c.t, say: (t, id) => { said.push(t); line(t, 6, 6, `q${id}`, { ask: id }); }, playedUntil: () => null, heard: (id, by, some) => m.lineHeard(id, by, some), answer: async (_, a) => { answers.push(a); asks.settled("a1"); }, release: () => { asks.settled("a1"); return true; } });
    asks.add(change()); to(began + 700);
    assert.equal(asks.hear("Yes.", began), "taken", how);
    assert.deepEqual(answers, answered ? ["yes"] : [], how);
    if (app.silent) assert.match(said.at(-1)!, /waiting on your screen/, "it is not asked again");
    asks.close();
  }
});
test("a yes over the question, which the app could not have played out yet: it is asked again, not left to the screen", () => {
  const { m, c, to, line, app } = mouth(), answers: string[] = [], said: string[] = [];
  app.silent = true;
  const asks: SpokenAsks = new SpokenAsks({ now: () => c.t, say: (t, id) => { said.push(t); line(t, 6, 6, `q${id}`, { ask: id }); }, playedUntil: () => null, heard: (id, by, some) => m.lineHeard(id, by, some), answer: async (_, a) => void answers.push(a), release: () => true });
  asks.add(change()); to(2_500);
  assert.equal(asks.hear("Yes.", 2_000), "taken");
  assert.deepEqual(answers, []);
  assert.match(said.at(-1)!, /^Let me be sure\. /);
  asks.close();
});
test("a no needs no word from the app", () => {
  const { m, c, to, line, app } = mouth(), answers: string[] = [];
  app.silent = true;
  const asks: SpokenAsks = new SpokenAsks({ now: () => c.t, say: (t, id) => void line(t, 6, 6, `q${id}`, { ask: id }), playedUntil: () => null, heard: (id, by, some) => m.lineHeard(id, by, some), answer: async (_, a) => { answers.push(a); asks.settled("a1"); }, release: () => true });
  asks.add(change()); to(7_500); asks.hear("No.", 7_000);
  assert.deepEqual(answers, ["no"]);
  asks.close();
});
test("something left out in the middle of the question: it was not played", () => {
  const { m, to, line, app } = mouth();
  app.silent = true; line(Q, 6); to(7_000);
  m.ack(1, 6, 3);
  assert.equal(m.lineHeard(1, 7_000)?.untold, true);
  m.ack(1, 6, 0);
  assert.equal(m.lineHeard(1, 7_000)?.untold, undefined);
});
test("something else said after the question: a yes may be to that", () => {
  const { s, say } = call();
  s.after = true;
  say("Yes.");
  assert.deepEqual(s.answers, []);
});
test("a yes that may not be all he said is asked again, a no counts at once", () => {
  const { s, asks, on } = call();
  on(s.until! + 1_400);
  assert.equal(asks.hear("Yes.", s.t - 800, true), "taken");
  assert.deepEqual(s.answers, []);
  assert.match(s.said[1], /^Let me be sure\. /);
  on(s.until! + 1_400);
  assert.equal(asks.hear("No.", s.t - 800, true), "taken");
  assert.deepEqual(s.answers, ["a1 no"]);
});
test("a voice that cannot be placed in time: asked again twice, then it is left to the screen", () => {
  const { s, asks, on, wait } = call();
  for (let i = 0; i < 3; i++) { on(s.until! + 1_000); asks.hear("Yes.", null); }
  assert.deepEqual(s.answers, []);
  assert.equal(s.said.length, 4);
  assert.match(s.said[3], /waiting on your screen/);
  assert.deepEqual(s.released, [], "he has a moment for a no"); wait();
  assert.deepEqual(s.released, ["a1"], "and the work goes on");
});

test("left to the screen, the voice is over for it: no reminder, no later yes; and the next one is asked", () => {
  const { s, asks, say, on, wait } = call();
  for (let i = 0; i < 3; i++) { on(s.until! + 1_000); asks.hear("Yes.", null); }
  wait(3_600_000);
  assert.equal(s.said.length, 4, "no reminder");
  for (const t of ["Yes, go ahead.", "What?", "No."]) assert.equal(asks.hear(t, s.t - 500), "pass", "nothing waits: it is an ordinary turn");
  assert.deepEqual(s.answers, []);
  assert.equal(s.said.length, 4, "it is not asked again");
  asks.add(change({ id: "a2", title: "Write the note", detail: "tee note" })); say("Yes.");
  assert.deepEqual(s.answers, ["a2 yes"]);
});

/** The call's real mouth on a clock of the test's own: when was this very line heard? */
function mouth() {
  const c = { t: 0 }, tasks: Array<{ at: number; fn: () => void }> = [];
  /** The app at the other end: it plays what it gets, one after the other, and says how far it got. `silent`: it says nothing. */
  const app = { lane: 0, got: 0, end: 0, silent: false, late: 0 };
  const raw = {
    start(_: number, lane = 0) { Object.assign(app, { lane, got: 0, end: 0 }); }, words() {}, done() {},
    frame(pcm: Buffer) {
      const { lane } = app, sec = (app.got += pcm.length / 2_000);
      app.end = Math.max(app.end, c.t) + pcm.length / 2;
      tasks.push({ at: app.end + app.late, fn: () => void (app.silent || m.ack(lane, sec)) });
    },
  };
  const m = new CallMouth({ callId: "t", now: () => c.t, log: () => {}, schedule: (fn, ms) => { const k = { at: c.t + ms, fn }; tasks.push(k); return () => void tasks.splice(tasks.indexOf(k), 1); }, open: () => raw });
  const to = (t: number) => { for (;;) { const k = tasks.filter((x) => x.at <= t).sort((a, b) => a.at - b.at)[0]; if (!k) break; tasks.splice(tasks.indexOf(k), 1); tick(k.at); k.fn(); } tick(t); };
  const tick = (t: number) => { while (c.t < t) { const step = Math.min(250, t - c.t); c.t += step; mock.timers.tick(step); } };
  /** Says a line on a lane of its own; `sound` = how much of it really gets audio (seconds). */
  const line = (text: string, sec: number, sound = sec, turnId = `x${c.t}`, o: { priority?: "line"; ask?: number } = { ask: 1 }) => { const l = m.lane({ turnId, priority: o.priority }); if (o.ask) l.ask!(o.ask, text); l.start(1000); l.words(quickTimings(text, 0, sec)); if (sound) l.frame(Buffer.alloc(Math.round(sound * 1000) * 2)); l.done(); };
  return { m, c, to, line, app };
}
const Q = "I want to run a command. It uses rsync, reaching box.example. Do you want me to go ahead with that?";
test("the line itself is measured: other speech on the call neither stands in for it nor stretches its minute", () => {
  let { m, to, line } = mouth();
  // Its sound never came; something else played for a long while.
  line(Q, 6, 0); to(100); line("The board is up and everything on it was checked twice.", 12, 12, "b", {});
  assert.equal(m.lineHeard(1, 20_000), null);
  ({ m, to, line } = mouth());
  line(Q, 6); to(6_400);
  assert.deepEqual(m.lineHeard(1, 6_400), { from: 0, to: 6_000, after: false });
  to(7_000); line("Another thing: the photos are ready.", 50, 50, "b", {});
  assert.deepEqual(m.lineHeard(1, 60_000), { from: 0, to: 6_000, after: true }, "its end stays its own, and something came after it");
});
test("the same question twice in a row: only its own playing, begun after it was asked, can be answered", () => {
  const { m, c, to, line } = mouth(), answers: string[] = [];
  const asks: SpokenAsks = new SpokenAsks({ now: () => c.t, say: (t, id) => void (sound && line(t, 6, 6, `q${id}`, { ask: id })), playedUntil: () => null, heard: (id, by, some) => m.lineHeard(id, by, some), answer: async (id) => { answers.push(id); asks.settled(id); }, release: () => {} });
  let sound = true;
  asks.add(change()); asks.add(change({ id: "a2" }));
  sound = false; // the second one's voice fails
  to(7_000); asks.hear("Yes.", 6_800);
  to(8_000); asks.hear("Yes.", 7_900);
  assert.deepEqual(answers, ["a1"], "the first one's sound is no question for the second");
  sound = true; to(9_000); asks.hear("hmm", 8_900);
  to(16_000); asks.hear("Yes.", 15_800);
  assert.deepEqual(answers, ["a1", "a2"]);
  asks.close();
});
test("the first question still waits for the air when the second is asked in the same words: its playing is not the second's", () => {
  const { m, c, to, line } = mouth(), answers: string[] = [];
  let sound = true;
  const asks: SpokenAsks = new SpokenAsks({ now: () => c.t, say: (t, id) => void (sound && line(t, 6, 6, `q${id}`, { priority: "line", ask: id })), playedUntil: () => null, heard: (id, by, some) => m.lineHeard(id, by, some), answer: async (id) => { answers.push(id); asks.settled(id); }, release: () => {} });
  line("The board is up and everything on it was checked twice.", 10, 10, "talk", { priority: "line" });
  const move = { tool: "mcp__drive__move_file", title: "Move the file" }; asks.add(change({ ...move, detail: "1" })); asks.add(change({ ...move, id: "a2", detail: "2" }));
  to(1_000); sound = false; asks.settled("a1"); // on the screen; the second one's own voice fails
  to(17_500); asks.hear("Yes.", 17_300); // the first one's line has just played
  assert.deepEqual(answers, []);
  sound = true; to(20_000); asks.hear("hmm", 19_900); to(27_000); asks.hear("Yes.", 26_800);
  assert.deepEqual(answers, ["a2"]);
  asks.close();
});
test("both in one turn's voice: each playing belongs to the question it was said for, in order", () => {
  const { m, to } = mouth(), l = m.lane({ turnId: "t" }), said = (at: number) => { l.words(quickTimings(Q, at, 6)); l.frame(Buffer.alloc(6_000 * 2)); };
  l.start(1000); l.handed!(Q); said(0); // Michael's own words, before anything was asked
  l.ask!(1, Q); l.ask!(2, Q); said(6);
  to(13_000);
  assert.deepEqual(m.lineHeard(1, 13_000), { from: 6_000, to: 12_000, after: false }); assert.equal(m.lineHeard(2, 13_000), null, "only one of the two was said");
  said(12); to(19_000);
  assert.deepEqual(m.lineHeard(2, 19_000), { from: 13_000, to: 19_000, after: false });
  assert.equal(m.lineHeard(3, 19_000), null);
});
test("the same words of his own, on their way when it is asked, are never the question: waiting for the air, on air without timings, or not back from the voice yet", () => {
  const sound = (l: ReturnType<ReturnType<typeof mouth>["m"]["lane"]>, at: number) => { l.words(quickTimings(Q, at, 6)); l.frame(Buffer.alloc(6_000 * 2)); };
  for (const way of ["waits", "untimed", "away"]) for (const fails of [true, false]) {
    const { m, to, line } = mouth();
    if (way === "waits") line("The board is up.", 10, 10, "talk", { priority: "line" });
    const l = m.lane({ turnId: "t", priority: "line" }); l.start(1000);
    l.handed!(Q);
    if (way === "waits") sound(l, 0);
    if (way === "untimed") l.untimedText!(Q);
    l.ask!(1, Q);
    if (way !== "waits") sound(l, 0);
    if (!fails) sound(l, 6);
    l.done(); to(40_000);
    const heard = m.lineHeard(1, 40_000), first = way === "waits" ? 10_000 : 0;
    if (fails) assert.equal(heard, null, `${way}: its own sound never came`);
    else assert.ok(heard && heard.from >= first + 6_000 && heard.to - heard.from === 6_000, `${way}: its own playing, the second`);
  }
});
const PARTS = ["I want to archive the draft.", "It is already backed up.", "Do you want me to go ahead with that?"], ASKED = `${PARTS[0]} ${PARTS[2]}`;
/** A turn's lane: `hand` gives its voice a line; `sound` is that line coming back, two seconds of it, right behind the last. */
function turn() {
  const x = mouth(), l = x.m.lane({ turnId: "t" }); let at = 0; l.start(1000);
  return { ...x, l, hand: (t: string) => l.handed!(t), sound: (t: string) => { l.words(quickTimings(t, at, 2)); l.frame(Buffer.alloc(2_000 * 2)); at += 2; } };
}
test("a sentence between two others never came, nor did the question: the two that join up are not the question, whenever their timings arrive", () => {
  for (const when of ["before it is asked", "after", "one before, one after"]) {
    const { m, l, to, hand, sound } = turn(), early = when === "after" ? 0 : when === "before it is asked" ? 2 : 1, came = [PARTS[0], PARTS[2]];
    PARTS.forEach(hand);
    came.slice(0, early).forEach(sound);
    l.ask!(1, ASKED);
    came.slice(early).forEach(sound);
    l.done(); to(9_000);
    assert.equal(m.lineHeard(1, 9_000), null, when);
  }
});
test("something before the question never came: its place is not known, so even its own sound does not count", () => {
  const { m, l, to, hand, sound } = turn();
  PARTS.forEach(hand); sound(PARTS[0]); l.ask!(1, Q); sound(PARTS[2]); sound(Q); l.done(); to(9_000);
  assert.equal(m.lineHeard(1, 9_000), null);
});
test("words already said, or waiting for the air, are never the question, even if nobody told the lane it was handed them", () => {
  for (const waits of [false, true]) {
    const { m, l, to, sound, line } = waits ? (() => { const x = mouth(); x.line("The board is up.", 3, 3, "talk", { priority: "line" }); const l = x.m.lane({ turnId: "t", priority: "line" }); l.start(1000); return { ...x, l, sound: (t: string) => { l.words(quickTimings(t, 0, 2)); l.frame(Buffer.alloc(2_000 * 2)); } }; })() : turn();
    sound(Q); l.ask!(1, Q); l.done(); to(12_000); assert.ok(line);
    assert.equal(m.lineHeard(1, 12_000), null, waits ? "waiting" : "said");
  }
});
test("the ordinary case: he talks, a filler and a line of its own come between, then he asks: it is heard, and one yes is enough", () => {
  const { m, c, l, to, hand, sound, line } = turn(), answers: string[] = [], said: string[] = [];
  const asks: SpokenAsks = new SpokenAsks({ now: () => c.t, say: (t, id) => { said.push(t); l.ask!(id!, t); }, playedUntil: () => null, heard: (id, by, some) => m.lineHeard(id, by, some), answer: async (id) => { answers.push(id); asks.settled(id); }, release: () => {} });
  l.filler!("One sec."); l.frame(Buffer.alloc(1_000 * 2));
  for (const t of ["[laughs] It's Dr. Cohen's list: 3 of 12, about $1,250.50.", ...PARTS]) hand(t);
  sound("It's Dr. Cohen's list: 3 of 12, about $1,250.50."); sound(PARTS[0]);
  l.quick!({ text: "Still here.", words: quickTimings("Still here.", 4, 1) }); line("The photos are ready.", 2, 2, "own", { priority: "line" });
  asks.add(change()); // two of his sentences are not back from the voice yet
  sound(PARTS[1]); sound(PARTS[2]); sound(said[0]);
  to(11_500); asks.hear("Yes.", 11_400);
  assert.deepEqual([answers, said.length], [["a1"], 1]);
  asks.close();
});
test("the turn's voice tells its lane what it was handed, in order", () => {
  const { m, to } = mouth(), l = m.lane({ turnId: "t" }), seq = new TurnAudioSequencer(l, 1000, () => 0);
  seq.handed(Q); seq.ask(1, Q);
  seq.answerAudio(Buffer.alloc(6_000 * 2)); seq.answerWords(quickTimings(Q, 0, 6)); seq.answerDone(); to(7_000);
  assert.equal(m.lineHeard(1, 7_000), null);
});
test("half of it is not the question: cut by him, or stopped earlier in the app than our clock thinks", () => {
  let { m, to, line } = mouth();
  line(Q, 10); to(5_000); m.cancel("barge-in");
  assert.equal(m.lineHeard(1, 5_200), null);
  ({ m, to, line } = mouth());
  line(Q, 6); to(6_050); m.cutHeard(4.8);
  assert.equal(m.lineHeard(1, 6_050), null, "the app had played 4.8 s of it");
});

test("an old yes, a yes nobody can place in time, and a question that never sounded", () => {
  let c = call();
  assert.equal(c.asks.hear("Yes.", c.s.t - 5_000), "pass", "before there was a question");
  c = call();
  c.say("Yes.", 61_000);
  c = call();
  assert.equal(c.asks.hear("Yes.", null), "taken");
  assert.deepEqual(c.s.answers, []);
  const mute = { until: null as number | null, answers: 0 }, quiet = new SpokenAsks({ now: () => 5_000, say: () => {}, playedUntil: () => mute.until, heard: () => null, answer: async () => void mute.answers++, release: () => {} });
  quiet.add(change());
  quiet.hear("Yes.", 9_000);
  assert.equal(mute.answers, 0);
  quiet.close();
});
test("a yes more than a minute later is not an answer to it any more", () => {
  const { s, say } = call();
  say("Hmm."); say("What?"); // the last asking has no reminder
  say("Yes.", 61_000);
  assert.deepEqual(s.answers, []);
  assert.match(s.said[3], /waiting on your screen/);
});
test("the question's own words out of the loudspeaker are not his yes; the same words later are", () => {
  let c = call();
  for (const t of ["Should I?", "four pages. Should I", "This uses curl."]) { c = call(); assert.equal(c.say(t, 700), "taken"); assert.deepEqual(c.s.answers, [], t); }
  // Since no line holds a yes, one that comes right after it is his.
  c = call(); c.say("Go ahead.", 700);
  assert.deepEqual(c.s.answers, ["a1 yes"]);
  // Nothing the call says about a question holds a yes, so none can come back.
  c = call();
  c.say("hmm"); c.say("what"); c.say("Yes.", 90_000);
  for (const line of c.s.said) for (const part of line.split(/[.,:?]/)) assert.notEqual(readAnswer(part), "yes", line);
});
test("what takes a fingerprint, and money, a message, publishing or a stranger's page, is never approved by a voice", () => {
  for (const a of [change({ finger: true }), change({ hand: true, tool: "Page: shop.example", title: "On shop.example: press “Delete it”" }), change({ kind: "money" }), change({ kind: "message" }), change({ kind: "publish", finger: true })]) {
    const { s, say } = call(a);
    assert.match(s.said[0], a.finger ? /needs your fingerprint/ : /needs a tap from you/);
    assert.equal(say("Yes, go ahead."), "taken");
    assert.deepEqual(s.answers, []);
    assert.equal(say("No."), "taken");
    assert.deepEqual(s.answers, ["a1 no"], "a no only stops something");
  }
});
test("not clear: asked again, twice at most; something of his own: the work lets go and he is heard", () => {
  const { s, say, wait } = call();
  for (const t of ["Hmm.", "What?", "Huh"]) assert.equal(say(t), "taken");
  assert.equal(s.said.length, 4); assert.match(s.said[3], /on your screen/); wait(); assert.deepEqual(s.released, ["a1"]);
  const other = call();
  assert.equal(other.say("Tell me what that command does first"), "pass");
  assert.deepEqual([other.s.answers, other.s.released], [[], ["a1"]]);
  assert.equal(call().say("Stop."), "pass", "a stop ends the work, as always");
});
test("answered on the screen, or the turn is over: a voice answers nothing", () => {
  const { s, asks, say } = call();
  asks.settled("a1");
  assert.equal(asks.waiting, false);
  assert.equal(say("Yes."), "pass");
  assert.deepEqual(s.answers, []);
});

/* ── Five askings, and no yes that was taken ── */
const LIVE = change({ title: "Record the owner's conditional yes to publish", detail: `cd ~/ai && python3 - <<'EOF'
note = """
skill
no
bash
"""
EOF
git commit -m "the owner said:
yes
no, wait
bash" && echo "done; no more"` });
/** The same command under a name that can be said. */
const SAYABLE = { ...LIVE, title: "Record the owner's conditional approval to publish" };
/** Every run of words in a line that would itself be taken for an answer. */
const answersIn = (line: string) => { const w = line.split(/\s+/), out: string[] = []; for (let i = 0; i < w.length; i++) for (let n = 1; n <= 6 && i + n <= w.length; n++) { const run = w.slice(i, i + n).join(" ").replace(/[?]/g, ""); if (readAnswer(run) !== "unclear") out.push(run); } return out; };

test("his own lines on that call: yes, go ahead with it; yeah, to run the command", () => {
  for (const t of ["Yes, go ahead with it.", "Yeah, to run the command.", "Yes, run it.", "Yes, go ahead and run it.", "Yeah, run the command, please."]) for (const after of [300, 900, 3_000]) {
    const { s, say } = call(SAYABLE);
    assert.equal(say(t, after), "taken", t);
    assert.deepEqual(s.answers, ["a1 yes"], `${t} (${after} ms after the question)`);
  }
});
test("no line about a question holds a yes or a no, whatever its title, programs or addresses say", () => {
  for (const title of [LIVE.title, "Say yes, go ahead, do it", "Fix the page with no title", "Don't send it, skip it, leave it", "Mark the deal approved", "Of course, definitely", "Tell them I approve", "List what to do", "Ask with a please", "רשום את הכן של אדם, לא עכשיו", "Remove the no-op", "yes", "No", "Write the yes/no page"]) for (const more of [{}, { kind: "money" }, { finger: true }] as Array<Partial<VoiceAsk>>) {
    const { s, say } = call(change({ title, detail: "yes | no; curl https://no.example.com/yes https://yes.example.org", ...more }));
    say("Hmm."); say("What?"); say("Uh."); say("Huh?");
    assert.ok(s.said.length >= 1);
    for (const l of s.said) assert.deepEqual(answersIn(l), [], l);
  }
});
test("programs are named from the command itself: not from quoted text, a here-document or a comment, and not at all when it cannot be told", () => {
  const uses = (detail: string) => /(?:uses) ([^.]*?)(?:, reaching|$)/.exec(nameOf(change({ detail })))?.[1] ?? "";
  assert.equal(uses(LIVE.detail), "python3, git");
  assert.equal(uses("git commit -m 'one\nrsync all\nssh in' # then docker\nnpm test"), "git, npm");
  assert.equal(uses('git commit -m "$(cat <<\'EOF\'\nIt\'s done (docker\nssh box)\nEOF\n)" && npm run build'), "git, npm");
  assert.equal(uses("psql \"$DB\" -c 'select 1;\ndelete from x'"), "psql");
  assert.equal(uses("x=$(curl -s u) && (rsync a b)"), "curl, rsync");
  assert.equal(uses(`x ${"$(".repeat(5_000)}`), "", "a line made to break the reader");
  for (const unsure of ["echo 'never closed\nrsync a b", "python3 - <<'EOF'\nssh box", 'git commit -m "open\nssh box']) assert.equal(uses(unsure), "", unsure);
});
test("a yes with a condition, a different request or half of what was asked is still not a yes", () => {
  for (const t of ["Yes, but not the command", "Yes, if the tests pass", "Yes, run it after lunch", "Yes, run the other command", "Yes, run it twice", "Yeah, to publish", "Yes, publish", "Yes, run it?", "Yes, write the notes", "Yes, run a command to delete the drafts", "Yes, run it and send it", "Yes, only run it for Dana", "Yes, don't run it", "Run it", "To run the command", "She said yes, run it", "Yes, delete it"]) assert.notEqual(readAnswer(t), "yes", t);
  for (const t of ["No, don't run it", "Don't run the command", "Do not run it"]) assert.equal(readAnswer(t), "no", t);
});
test("only the question's last words, in their order, are its echo", () => {
  for (const t of ["Should I?", "want to record", "command to record"]) { const { s, say } = call(SAYABLE); say(t, 300); assert.deepEqual(s.answers, [], t); }
});
test("asked again in a later turn it does not start from zero: then one line sends it to the screen, and the work goes on", () => {
  const { s, asks, say, wait } = call(SAYABLE);
  assert.equal(say("Jest."), "taken"); assert.equal(say("Çü?"), "taken"); assert.equal(s.said.length, 3);
  assert.equal(say("Tell me about the weather in Miami today"), "pass"); assert.deepEqual(s.released, ["a1"]);
  asks.add({ ...SAYABLE, id: "a2" });
  assert.equal(s.said.length, 4); assert.match(s.said[3], /on your screen/); assert.doesNotMatch(s.said[3], /Should I/); wait(); assert.deepEqual(s.released, ["a1", "a2"], "nothing waits on it"); assert.equal(asks.waiting, false);
  assert.equal(say("Yes."), "pass", "and no voice approves it");
  asks.add({ ...SAYABLE, id: "a3", detail: `${LIVE.detail} # again` });
  assert.equal(s.said.length, 5, "another command left there is said too"); assert.match(s.said[4], /on your screen/); wait(); assert.deepEqual(s.released, ["a1", "a2", "a3"]);
  asks.add(change({ id: "a4" })); assert.equal(say("Yes."), "taken"); assert.deepEqual(s.answers, ["a4 yes"], "another question is its own");
});
test("a yes that was taken ends the count: the same thing much later is a new question", () => {
  const { s, asks, say } = call(SAYABLE);
  say("Jest."); say("Çü?"); say("Yes."); asks.add({ ...SAYABLE, id: "a2" }); say("Jest."); say("Yes.");
  assert.deepEqual(s.answers, ["a1 yes", "a2 yes"]);
});

/* ── What may count as a yes, and what may not ── */
test("a yes that repeats a condition is not a yes, even when the question held the same words; a plain yes still is", () => {
  const cond = (title: string) => call(change({ title, detail: "psql -f up.sql" }));
  for (const [title, said] of [["Update the database if the tests pass", "Yes, update the database if the tests pass"], ["Restart it once the backup is done", "Yes, restart it once the backup is done"], ["Clean up after the export", "Yeah, clean up after the export"],
    ["Delete the rows unless they are new", "Yes, delete the rows unless they are new"], ["Copy only the new files", "Yes, copy only the new files"], ["Keep it as long as it works", "Yes, keep it as long as it works"], ["Back up before the update", "Yes, back up before the update"], ["Wait until Sunday", "Yes, wait until Sunday"]]) {
    let c = cond(title); const got = c.say(said, 3_000); assert.deepEqual(c.s.answers, [], said);
    assert.ok(got === "pass" ? c.s.released.length === 1 : /clear answer/.test(c.s.said.at(-1)!), "his condition goes to Michael, or it is asked again");
    c = cond(title); c.say("Yes, go ahead.", 3_000); assert.deepEqual(c.s.answers, ["a1 yes"], title);
    c = cond(title); c.say("Yes, run it.", 3_000); assert.deepEqual(c.s.answers, ["a1 yes"], title);
  }
  assert.notEqual(readAnswer("כן, עדכן את הדף רק אם זה עובד"), "yes");
});
test("'yes, archive it' to a question with a second thing in it is not a yes; run it and do it mean the whole", () => {
  const two = change({ title: "Archive the folder and delete the original", detail: "tar czf a.tgz a && rm -r a" });
  for (const t of ["Yes, archive it.", "Yes, archive that", "Yeah, archive the folder"]) { const c = call(two); c.say(t); assert.deepEqual(c.s.answers, [], t); }
  for (const t of ["Yes, run it.", "Yes, do it."]) { const c = call(two); c.say(t); assert.deepEqual(c.s.answers, ["a1 yes"], t); }
});
test("a no right after 'it is waiting on your screen' is his no to it; never a yes, never after something else, never late", () => {
  const left = () => { const c = call(SAYABLE); for (const t of ["Jest.", "Çü?", "What?"]) c.say(t); assert.match(c.s.said[3], /waiting on your screen/); assert.deepEqual(c.s.released, [], "the work waits a moment longer"); return c; };
  let c = left(); assert.equal(c.say("No."), "taken"); assert.deepEqual(c.s.answers, ["a1 no"]); assert.match(c.s.said[4], /took it off your screen/);
  assert.equal(c.say("No."), "pass", "once");
  c = left(); assert.equal(c.say("No, don't run that. What is on my calendar?"), "pass", "and his own words go on"); assert.deepEqual(c.s.answers, ["a1 no"]);
  c = left(); for (const t of ["Yes.", "Yes, run it."]) assert.equal(c.say(t), "pass"); assert.deepEqual([c.s.answers, c.s.released], [[], ["a1"]]); assert.equal(c.say("No.", 2_400), "pass", "he said something in between"); assert.deepEqual(c.s.answers, []);
  c = left(); c.s.after = true; assert.equal(c.say("No."), "pass", "Michael said something in between"); assert.deepEqual(c.s.answers, []);
  c = left(); assert.equal(c.say("No.", 4_000), "pass", "his moment is over"); assert.deepEqual([c.s.answers, c.s.released], [[], ["a1"]]);
  // He says it over that very line.
  c = left(); c.cut(c.s.t + 900); assert.equal(c.asks.hear("No.", c.s.t), "taken"); assert.deepEqual(c.s.answers, ["a1 no"]);
});
test("on the call's own clock: the work waits behind that line; a no begun as a reaction to it counts, over it too, one after that moment does not", () => {
  for (const [began, taken] of [[2_700, true], [3_500, true], [5_400, true], [5_800, false], [14_000, false]] as const) {
    const { m, c, to, line } = mouth(), answers: string[] = [];
    const asks: SpokenAsks = new SpokenAsks({ now: () => c.t, say: (t, id) => void line(t, 3, 3, `q${id}`, { ask: id }), playedUntil: () => null, heard: (id, by, some) => m.lineHeard(id, by, some), answer: async (id, a) => void answers.push(`${id} ${a}`), release: (id) => { asks.settled(id); line("Now the calendar. There are three things on it.", 12, 12, "work", {}); } });
    asks.add(change({ title: "Set it to yes" })); // cannot be said: the line comes first, from 0 to 3 s
    to(began + 400); assert.equal(asks.hear("No.", began), taken ? "taken" : "pass", `${began}`);
    assert.deepEqual(answers, taken ? ["a1 no"] : []);
    asks.close();
  }
});
test("a no needs no repeating, in English and Hebrew; his own words after it go on; a yes mixed in is neither", () => {
  for (const a of [SAYABLE, change({ tool: "Write", title: "Write notes.md", detail: "/a/notes.md\n\nhi" })]) {
    for (const t of ["No, don't run that command.", "Don't do that one.", "No, don't run it", "No, not now, thanks", "Absolutely not.", "No way.", "Never mind.", "No need.", "Please don't.", "Please don't run it", "Cancel it", "Forget it.", "I don't want that", "לא, אל תעשה את זה", "לא תודה", "אל תעשה את זה.", "לא, לא עכשיו", "No, of course not."]) {
      const c = call(a), got = c.say(t); assert.deepEqual(c.s.answers, ["a1 no"], t);
      assert.equal(got, "taken", t);
    }
    for (const t of ["No, don't run that command. Check the weather first.", "No, tell me what it does", "No, I mean yes, go ahead and run it now please" /* not a whole yes from the list */, "No. It is not ready because Ruth still has to read it", "לא, תגיד לי מה השעה"]) { const c = call(a); assert.equal(c.say(t), "pass", t); assert.deepEqual(c.s.answers, ["a1 no"], t); }
    for (const t of ["No problem, go ahead.", "No, I mean yes.", "No worries, do it", "Don't worry, go ahead", "No, that's fine", "לא, כן", "אל תדאג, קדימה", "Don't stop."]) {
      const c = call(a); assert.equal(c.say(t), "taken", t); assert.deepEqual([c.s.answers, c.s.released], [[], []], t); assert.match(c.s.said[1], /clear answer/, t);
    }
    // More than a few words that are neither: they are his own, and Michael hears them.
    for (const t of ["I don't want it to wait, go ahead", "No, I didn't hear you"]) { const c = call(a); assert.equal(c.say(t), "pass", t); assert.deepEqual([c.s.answers, c.s.released], [[], ["a1"]], t); }
  }
});
test("what holds a yes or a no in its name is not asked out loud, and nothing is left out of it", () => {
  const spoken = (m: Partial<VoiceAsk>) => { const c = call(change(m)); return /Should I\?$/.test(c.s.said[0]) ? c.s.said[0] : null; };
  assert.match(spoken(SAYABLE)!, /^I want to run a command to record the owner's conditional approval to publish\. /);
  for (const name of ["definitely.md", "absolutely-final.csv", "yes.md", "no.md", "go-ahead.txt", "do it.md", "my_yes_list.csv", "לא.md"]) assert.equal(spoken({ tool: "Write", title: `Write ${name}`, detail: `/a/${name}\n\nx` }), null, name);
  for (const title of [LIVE.title, "Definitely fix the page", "Set the flag to yes", "Fix the page with no title", "Don't send the old one", "Mark the deal approved", 'Write "yes" in the column', "Update the yes column", "Click yes to confirm", "Tell them to go ahead", "Skip it for now", "Write לא on the sign"]) {
    const c = call(change({ title })); assert.match(c.s.said[0], /waiting on your screen/, title); c.wait(); assert.deepEqual(c.s.released, ["a1"], title); assert.equal(c.s.said.length, 1);
  }
  for (const title of [SAYABLE.title, "Write answer.md", "Fix the zero page"]) assert.ok(spoken({ title }), title);
});
test("a command with nothing to say about it goes to the screen; a program called by its full path is named by its last part", () => {
  for (const detail of ["cat x", "python3 - <<'EOF'\nnever closed", "$HOME/bin/x go", "echo hi > /etc/x"]) { const c = call(change({ title: "wants to make a change", detail })); c.wait(); assert.deepEqual(c.s.released, ["a1"], detail); assert.match(c.s.said[0], /waiting on your screen/); }
  assert.match(call(change({ tool: "NotebookEdit", title: "wants to make a change", detail: "{}" })).s.said[0], /waiting on your screen/);
  for (const [detail, name] of [["/usr/bin/python3 cleanup.py", "python3"], ["./deploy.sh now", "deploy.sh"], ["~/bin/fix-it --all", "fix-it"], ["cd /x && ../tools/Build.sh", "Build.sh"], ["rm -r x", "rm"]]) assert.equal(call(change({ title: "wants to make a change", detail })).s.said[0], `I want to run a command. This uses ${name}. Should I?`, detail);
  assert.match(call(change({ detail: "git a; npm b; node c; psql d; tar c | gzip e" })).s.said[0], /uses git, npm, node and 3 more\./);
});
test("a file is counted by the file; another command under the same title shares the count but is never left in silence", () => {
  const c = call(change({ tool: "Write", title: "Write notes.md", detail: "/a/notes.md\n\none" })); for (const t of ["Jest.", "Çü?", "What?"]) c.say(t); assert.equal(c.s.said.length, 4); c.wait();
  c.asks.add(change({ id: "a2", tool: "Write", title: "Write notes.md", detail: "/b/notes.md\n\ntwo" })); assert.match(c.s.said[4], /Should I\?/, "another file of that name is asked about");
  c.asks.settled("a2"); c.asks.add(change({ id: "a3", tool: "Edit", title: "Change notes.md", detail: "/a/notes.md\n\nFrom:\none" })); assert.match(c.s.said[5], /on your screen/, "the same file with other words in it is the same thing");
  const d = call(change({ title: "Update the configuration", detail: "tee a" })); for (const t of ["Jest.", "Çü?", "What?"]) d.say(t); d.wait();
  for (const [i, detail] of ["tee b", "tee a", "tee b"].entries()) { d.asks.add(change({ id: `b${i}`, title: "Update the configuration", detail })); assert.equal(d.s.said.length, 5 + i, detail); assert.match(d.s.said.at(-1)!, /on your screen/); assert.doesNotMatch(d.s.said.at(-1)!, /Should I/); d.wait(); }
});
test("silence: one reminder, then the line and the screen; never more than three askings, reminders included", () => {
  let c = call(); c.wait(720_000);
  assert.equal(c.s.said.filter((x) => /Should I\?/.test(x)).length, 2); assert.match(c.s.said.at(-1)!, /^I could not take that by voice/); assert.deepEqual(c.s.released, ["a1"]);
  c = call(); c.say("What?"); c.say("Hmm."); c.wait(720_000);
  assert.equal(c.s.said.filter((x) => /Should I\?/.test(x)).length, 3); assert.equal(c.s.said.length, 4); assert.deepEqual(c.s.released, ["a1"]);
  // What takes his hand is on his screen already: the work goes on holding for it.
  c = call(change({ kind: "money" })); c.wait(720_000); assert.equal(c.s.said.length, 2); assert.deepEqual(c.s.released, []);
});
test("here-documents: ends with a hyphen, a dot or quotes inside, tabs, and what runs inside an open one", () => {
  const uses = (detail: string) => /(?:uses) ([^.]*?)(?:, reaching|$)/.exec(nameOf(change({ detail })) ?? "")?.[1] ?? "";
  assert.equal(uses("tee x <<'END-NOTE'\nskill\nbash\nEND-NOTE\nnpm test"), "tee, npm");
  assert.equal(uses('tee x <<"END NOTE"\nskill\nEND NOTE\nnpm test'), "tee, npm");
  assert.equal(uses("tee x <<'EOF'\nskill\n  EOF\nbash\nEOF\nnpm test"), "tee, npm", "a line that only looks like the end");
  assert.equal(uses("tee x <<-EOF\n\tbash\n\tEOF\nnpm test"), "tee, npm");
  assert.equal(uses("tee x <<EOF\nplain $NAME\nEOF\nnpm test"), "tee, npm");
  assert.equal(uses("tee x <<'EOF'\n$(rsync a b)\nEOF"), "tee");
  assert.equal(uses("tee 'a <<X'\nrsync b\nX"), "tee, rsync, X", "quoted, it opens nothing and hides nothing");
  assert.equal(uses("tee <<<word\nrsync b"), "tee, rsync");
  assert.equal(uses("tee <<A <<'B-C'\nssh\nA\nbash\nB-C\nnpm t"), "tee, npm");
  assert.equal(uses("tee <<'EOF'\nskill"), "");
});
test("the question's own last words coming back are nobody's answer: not asked again, not counted; the same words later are his", () => {
  for (const t of ["Should I?", "curl. Should I?", "uses curl. Should I?", "Should I"]) for (const after of [-400, 300, 2_400]) { const c = call(); assert.equal(c.say(t, after), "taken"); assert.equal(c.s.said.length, 1, `${t} ${after}`); assert.equal(c.say("Yes.", 4_000), "taken"); assert.deepEqual(c.s.answers, ["a1 yes"]); }
  for (const [t, after] of [["Should I?", 4_000], ["I should", 300], ["uses should I", 300], ["Hmm.", 300]] as const) { const c = call(); c.say(t, after); assert.equal(c.s.said.length, 2, `${t} ${after}`); }
});

/* ── A yes comes from a closed list, a thing is named as it is, a no is for the question he heard ── */
const ask = (title: string, more: Partial<VoiceAsk> = {}) => call(change({ title, detail: "tee a", ...more }));
test("r3.A,B a yes that says the thing again is never a yes: it may hold a condition, or half of it", () => {
  for (const [title, said] of [
    ["Restart the service upon successful completion of the backup", "Yes, restart the service upon successful completion of the backup."], ["הפעל מחדש לאחר הגיבוי", "כן, הפעל מחדש לאחר הגיבוי"],
    ["Archive the folder & delete the original", "Yes, archive it."], ["Archive the folder. Then delete the original", "Yes, archive it."], ["Archive the folder and delete the original", "Yes, archive the folder and…"], ["Archive the folder and delete the original", "Yes, archive the folder and"],
    ["Archive the folder", "Yes, archive the folder."], ["Archive the folder", "Yes, archive it."],
  ]) {
    const c = ask(title), got = c.say(said);
    assert.deepEqual(c.s.answers, [], said);
    if (said.split(" ").length <= 4) { assert.equal(got, "taken", said); assert.match(c.s.said[1], /^I did not get a clear answer\. One word is enough\. I want to/); }
    else { assert.equal(got, "pass", said); assert.deepEqual(c.s.released, ["a1"], said); }
  }
});
test("r3.C nothing is left out of a name: what holds a yes or a no, or is too long to say whole, is for the screen, after one line", () => {
  for (const m of [{ tool: "Write", title: "Write Definitely Final.md", detail: "/work/Definitely Final.md\n\nx" }, { title: "Save the value yes to configuration" }, { title: "Record the owner's conditional yes to publish" }, { title: `Archive ${"the very old folder ".repeat(6)}and delete the original` }, { tool: "Write", title: "Write goAhead.md", detail: "/a/goAhead.md\n\nx" }, { tool: "Write", title: "Write doit.sh", detail: "/a/doit.sh\n\nx" }]) {
    const c = call(change({ detail: "tee a", ...m }));
    assert.match(c.s.said[0], /waiting on your screen/, m.title); assert.equal(c.say("Yes."), "pass", m.title); assert.deepEqual(c.s.answers, []); c.wait(); assert.equal(c.s.said.length, 1, "one line, once"); assert.deepEqual(c.s.released, ["a1"]);
  }
});
test("r3.D a no after the line that sends one to the screen is for that one; the next is asked only after it, and has its own no", () => {
  const two = () => { const c = call(); c.asks.add(change({ id: "a2", title: "Write the note", detail: "tee note" })); for (const t of ["Jest.", "Çü?", "What?"]) c.say(t); assert.match(c.s.said.at(-1)!, /waiting on your screen/); assert.equal(c.s.said.length, 4, "the next one waits"); return c; };
  for (const after of [-2_000, 300, 2_400]) { const c = two(), began = c.s.until! + after; if (after < 0) c.cut(began); c.on(began + 700); assert.equal(c.asks.hear("No.", began), "taken", `${after}`); assert.deepEqual(c.s.answers, ["a1 no"], `${after}`); assert.match(c.s.said.at(-1)!, /write the note/, "and then the next"); }
  // Nobody said anything: then the next is asked. A no before he has heard it is not one to it.
  let c = two(); c.wait(4_000); assert.match(c.s.said[4], /write the note/); assert.deepEqual(c.s.released, ["a1"]);
  const from = c.s.t; c.cut(from + 700); c.on(from + 1_400); assert.equal(c.asks.hear("No.", from + 700), "taken"); assert.deepEqual(c.s.answers, [], "neither of the two"); assert.match(c.s.said.at(-1)!, /^Let me be sure\. .*write the note/);
  assert.equal(c.say("No."), "taken"); assert.deepEqual(c.s.answers, ["a2 no"]);
  // It was on its way when the next was asked: still for the one before, and the next is asked again.
  c = two(); const began = c.s.until! + 2_300; c.on(began + 1_600); assert.match(c.s.said.at(-1)!, /write the note/); c.cut(c.s.t + 100); c.on(c.s.t + 100);
  assert.equal(c.asks.hear("No.", began), "taken"); assert.deepEqual(c.s.answers, ["a1 no"]); assert.match(c.s.said.at(-1)!, /write the note/);
});
test("r3.D a no over the question counts once he had heard what it is about, and at once when it is asked again", () => {
  let c = ask("Move the four old folders to the box"); c.cut(c.s.t + 3_000); assert.equal(c.asks.hear("No, don't.", c.s.t), "taken"); assert.deepEqual(c.s.answers, ["a1 no"]);
  c = ask("Move the four old folders to the box"); c.cut(c.s.t + 800); assert.equal(c.asks.hear("No.", c.s.t), "taken"); assert.deepEqual(c.s.answers, [], "he had heard a word of it"); assert.match(c.s.said[1], /^Let me be sure/);
  c = ask("Move the four old folders to the box"); c.say("Hmm."); c.cut(c.s.t + 500); assert.equal(c.asks.hear("No!", c.s.t), "taken"); assert.deepEqual(c.s.answers, ["a1 no"], "he had heard it the first time");
  c = ask("Move the four old folders to the box"); c.s.after = true; assert.equal(c.say("No."), "taken"); assert.deepEqual(c.s.answers, [], "something else was said in between");
});
test("r3.E a refusal with a yes word inside it is a no, and all of it goes to the agent", () => {
  for (const t of ["No, I do not want you to run that.", "No, I'm not sure that's safe. Show me the command.", "לא, זה לא בסדר. תראה לי את הקובץ", "No, of course I do not want that", "No, that's not okay", "No, it is fine the way it is now, leave the old one"]) {
    const c = call(), got = c.say(t); if (/it is fine/.test(t)) { assert.deepEqual(c.s.answers, [], t); assert.equal(got, "pass", "he hears it"); continue; }
    assert.equal(got, "pass", t); assert.deepEqual(c.s.answers, ["a1 no"], t);
  }
});
test("r3.F a no never eats what he says after it, with a stop in between or without", () => {
  for (const t of ["don't run it call Dana", "Don't run it. Call Dana.", "no call Dana", "No, show me", "not now tell Ruth", "אל תריץ את זה תתקשר לדנה", "No. Wait for Ruth."]) { const c = call(); assert.equal(c.say(t), "pass", t); assert.deepEqual(c.s.answers, ["a1 no"], t); }
  for (const t of ["No.", "No, thank you.", "Don't run it.", "No, no, don't do that.", "Please don't.", "אל תריץ את זה", "אל תעשה", "לא, תודה"]) { const c = call(); assert.equal(c.say(t), "taken", t); assert.deepEqual(c.s.answers, ["a1 no"], t); }
});
test("r3.G the Hebrew word for 'to' is no refusal by itself, only before something to do", () => {
  for (const t of ["אל מי אתה שולח?", "אל תדאג", "אל הבנק"]) { const c = call(); assert.equal(c.say(t), "taken", t); assert.deepEqual(c.s.answers, [], t); assert.match(c.s.said[1], /clear answer/); }
  { const c = call(); assert.equal(c.say("אל מי בדיוק אתה שולח את זה"), "pass"); assert.deepEqual([c.s.answers, c.s.released], [[], ["a1"]]); }
  for (const t of ["אל תשלח", "אל תעשה את זה", "לא, אל תמחק את זה"]) assert.equal(readAnswer(t), "no", t);
});
test("r3.H a quoted answer in a name is for the screen: it comes back without its quotes", () => {
  for (const name of ["'go ahead'", "‘yes’", "\"do it\"", "o'yes", "d'o it"]) { const c = call(change({ tool: "Write", title: `Write ${name}`, detail: `/a/${name}\n\nx` })); if (name === "o'yes") { assert.match(c.s.said[0], /Should I/); continue; } assert.match(c.s.said[0], /waiting on your screen/, name); assert.equal(c.say("Go ahead.", 300), "pass"); assert.deepEqual(c.s.answers, []); }
});
test("r3.I what the reader is not certain of is not asked about: the whole command goes to the screen", () => {
  for (const detail of ['./backup"-and-prune" now', "mask=$((1 << 3))\nrm -r old", "(( x = 1 << 3 ))\nrm -r old", "cat <<$'END-NOTE'\nhi\nEND-NOTE\nrm -r old", "tee x <<EOF\n$(rsync a b)\nEOF", "tee x <<\\EOF\na\nEOF", "$TOOL --all", '"$HOME/bin/x" go', "\\rm -r old", "r'm' -r old", "case $x in a) rm b;; esac", "files=(a b)\nrm c", "> out rm c", "`which rm` c", "sudo -u root rm c", "/bin/r? c", "tee <<A \"x\ny\"\nA\nrm c", "echo $'it\\'s' ; rm c # '", "rm c)", "no --now", "curl https://yes.example.org"]) {
    const c = call(change({ title: "Calculate the permissions mask", detail })); assert.match(c.s.said[0], /waiting on your screen/, detail); assert.equal(c.say("Yes."), "pass"); assert.deepEqual(c.s.answers, [], detail);
  }
  const uses = (detail: string) => /uses (.*?)(?:, reaching|$)/.exec(nameOf(change({ detail })) ?? "")?.[1] ?? null;
  for (const [detail, names] of [["f() { rm -r x; }; f", "f, rm"], ["x=$(date +%s) node a.js > log 2>&1 &", "date, node"], ["if [ -f a ]; then npm test; else rm a; fi", "npm, rm"], ["diff <(sort a) <(jq . b)", "jq, diff"], ["rs\\\nync a b", "rsync"], ["git log --format='%h' | head -3 && ./go.sh", "git, go.sh"], ["{ npm ci; } 2>/dev/null || true", "npm"], ["A=1 B=\"x y\" node a", "node"]]) assert.equal(uses(detail), names, detail);
});
test("follow-ups: speech in between, the line's own echo, and a yes the gate refuses", async () => {
  const left = () => { const c = call(); for (const t of ["Jest.", "Çü?", "What?"]) c.say(t); return c; };
  let c = left(); c.s.after = true; assert.equal(c.say("No.", 1_800), "pass", "it answers what was said since"); assert.deepEqual(c.s.answers, []);
  c = left(); assert.equal(c.say("on your screen", 200), "taken"); assert.deepEqual(c.s.released, []); c.on(c.s.until! + 2_200); assert.equal(c.asks.hear("No.", c.s.until! + 1_600), "taken"); assert.deepEqual(c.s.answers, ["a1 no"]);
  c = call(); c.say("Hmm."); c.say("What?"); c.s.refuses = true; assert.equal(c.say("Yes."), "taken"); await Promise.resolve(); await Promise.resolve();
  assert.match(c.s.said.at(-1)!, /^That did not go through/); c.s.refuses = false; c.wait(); assert.deepEqual(c.s.released, ["a1"]);
  c.asks.add(change({ id: "a2" })); assert.doesNotMatch(c.s.said.at(-1)!, /Should I/, "never a fourth time"); assert.equal(c.say("Hmm."), "pass"); assert.equal(c.s.said.filter((x) => /Should I/.test(x)).length, 3);
});
test("fifty things that are no plain yes: none is one, whatever was asked", () => {
  const NOT = ["Yes, but only after the backup", "Yes, if the tests pass", "Yes, once Ruth signs", "Yes, when I say so", "Yes, unless it is Friday", "Yes, except the last one", "Yes, only the first", "Yes, upon completion", "Yes, following the backup", "Yes, assuming it works", "Yes, provided it is safe", "Yes, tomorrow", "Yes, later", "Yes, do it later", "Yes, run it after lunch", "Yes, run it twice", "Yes and", "Yes, and then delete it", "Yes, and send it to Ruth", "Yes, the first one", "Yes, half of it", "Yes, archive it", "Yes, archive the folder", "Yes, run the other command", "Yes, run that one first", "Go ahead and archive the folder", "Go ahead with the first", "Do it tomorrow", "Do it?", "Yes?", "Yes, go ahead?", "Should I say yes", "Did I say yes", "I said yes yesterday", "She said yes", "He said go ahead", "Yes or no", "Yes no", "No yes", "Yes, but", "Yes, not that", "Yes, don't", "Yes, wait", "Yes, stop", "Yeah right", "Yeah, no", "Yes, I think so maybe", "Yes, I was telling her", "Okay", "Sure", "Sure thing", "Fine", "Run it", "To run the command", "With that", "כן, אבל רק אחרי", "כן, מחר", "כן?", "כן, תמחק", "קדימה עם הראשון", "Yes, with it and that", "Approved by Ruth", "Definitely not", "Of course not", "Absolutely, when it is ready"];
  assert.ok(NOT.length >= 50);
  for (const t of NOT) { assert.notEqual(readAnswer(t), "yes", t); for (const title of ["Archive the folder", "Run the backup", t.replace(/^(?:yes|yeah|כן),? /i, "")]) { const c = ask(title); c.say(t); assert.deepEqual(c.s.answers.filter((x) => /yes/.test(x)), [], `${t} / ${title}`); } }
});
test("plain yeses, alone, joined and with their fixed ends, in both languages", () => {
  for (const t of ["Yes.", "Yes, go ahead with it.", "Yeah, to run the command.", "Yes, run it.", "Yes, go ahead and run it.", "Yes, run that command, please.", "Yes, do it.", "I approve.", "Okay, go ahead.", "Sure, do it.", "Go ahead with that, Michael.", "Yes, yes, go ahead.", "Yes, you should.", "כן", "כֵּן", "כן, תריץ את זה", "כן, קדימה", "אני מאשר", "Michael, yes, do it."]) { const c = call(); assert.equal(c.say(t), "taken", t); assert.deepEqual(c.s.answers, ["a1 yes"], t); }
});
test("a page's question is never let go of by a call: it stays with its step, nobody asks it again, a yes is for his hand and a no still stops it", () => {
  const page = change({ hand: true, tool: "Page: shop.example", title: "On shop.example: press the button" });
  for (const go of ["else", "screen"]) {
    const { s, say, asks, wait } = call(page);
    if (go === "else") assert.equal(say("Tell me what that page is about first, would you"), "pass");
    else { for (let i = 0; i < 3; i++) say("Hmm what."); wait(12_000); }
    assert.deepEqual(s.released, ["a1"], go);
    assert.equal(asks.waiting, true);
    const n = s.said.length;
    wait(120_000);
    assert.equal(say("What about tomorrow?"), "pass", "his own words, short ones too");
    assert.equal(s.said.length, n, "nothing asks it again");
    assert.equal(say("Yes."), "taken");
    assert.equal(s.said.at(-1), "It is waiting on your screen.");
    assert.deepEqual(s.answers, []);
    assert.equal(say("Tell me about the other thing we had, please"), "pass");
    assert.deepEqual(s.released, ["a1"], "once");
    assert.equal(say("No."), "taken");
    assert.deepEqual(s.answers, ["a1 no"]);
  }
});

test("what follows \"no, I said\" makes it a yes only when all of it is one", () => {
  for (const no of ["No, I said absolutely not.", "No, I mean definitely not.", "No, I said do it tomorrow.", "No, wait, do it after lunch", "No, actually go ahead with the other one", "No, sorry, yes to the first one only", "No, wait."]) {
    assert.equal(readAnswer(no), "no", no);
    const { s, say } = call();
    say(no);
    assert.deepEqual(s.answers, ["a1 no"], no);
  }
  assert.equal(call().say("No, I said do it tomorrow."), "pass", "and Michael hears when");
  for (const both of ["No, I mean yes.", "No, I said go ahead", "No, wait, actually yes, do it", "No, sorry, yes please"]) assert.equal(readAnswer(both), "unclear", both);
});
test("any piece of the line that sends it to the screen is its echo, and his no after it still counts", () => {
  for (const piece of ["It is waiting", "take that by voice", "waiting on your", "so it is"]) {
    const { s, asks, say, on } = call();
    asks.add(change({ id: "b1", title: "Write the notes", detail: "touch notes" }));
    say("Jest."); say("Çü?"); say("What?");
    assert.match(s.said.at(-1)!, /waiting on your screen/);
    const end = s.until!;
    on(end + 700);
    assert.equal(asks.hear(piece, end + 200), "taken", piece);
    on(end + 1_500);
    assert.equal(asks.hear("No.", end + 900), "taken");
    assert.deepEqual(s.answers, ["a1 no"], piece);
  }
  // His own words are his: not in that order, or long after it.
  const { s, asks, say, on } = call();
  say("Jest."); say("Çü?"); say("What?");
  on(s.until! + 700);
  assert.equal(asks.hear("Is it waiting on me?", s.until! + 200), "pass");
});
test("a command that starts another one is not asked out loud", () => {
  const all = ["env MODE=cleanup ./backup-and-prune", "exec ./backup-and-prune", "nohup ./x &", "ls | xargs rm", "bash -c 'rm x'", "sh run.sh", "eval \"$X\"", "command rm x", "timeout 5 rm x", "nice -n 5 make", "ssh box reboot", "/usr/bin/env python x.py", "sudo bash go.sh", "find . -name x -exec rm {} ;", "find . -ok rm {} ;", "source go.sh", "watch rm x"];
  for (const detail of all) {
    assert.equal(nameOf(change({ detail })), null, detail);
    assert.match(call(change({ detail })).s.said[0], /waiting on your screen/, detail);
  }
  assert.match(nameOf(change({ detail: "find . -name '*.ts' | head" }))!, /This uses find/);
});
test("an address with more than its host is not shortened in a title: it goes to the screen", () => {
  for (const title of ["Set the callback to https://api.example.com/delete-account", "Set the flag to https://api.example.com/yes", "Open https://a.example/?q=1", "Open https://a.example#x", "Open https://me@a.example"]) assert.equal(nameOf(change({ title })), null, title);
  assert.match(nameOf(change({ title: "Check https://api.example.com/." }))!, /check api\.example\.com/);
  assert.match(nameOf(change({ title: "Check https://api.example.com" }))!, /check api\.example\.com/);
});
test("when the line to the screen never sounded, a no for that one runs out by the clock", () => {
  for (const [late, takes] of [[1_500, true], [60_000, false]] as const) {
    const { s, asks, say, on, mute } = call();
    say("Jest."); say("Çü?");
    mute(); // the next line never plays
    say("What?");
    while (!s.released.length) on(s.t + 500);
    on(s.t + late);
    asks.hear("No.", s.t);
    assert.deepEqual(s.answers, takes ? ["a1 no"] : [], `${late}`);
  }
});
test("after \"no, I said\" only the whole rest decides, never a piece of it between commas", () => {
  for (const no of ["No, I said, do it, tomorrow.", "No, I mean, definitely, not today.", "No. Wait. Yes. But later.", "No, I said, yes, for the other one."]) {
    assert.equal(readAnswer(no), "no", no);
    const { s, say } = call();
    assert.equal(say(no), "pass", `${no}: Michael hears all of it`);
    assert.deepEqual(s.answers, ["a1 no"], no);
  }
  for (const both of ["No, I mean, yes.", "No, I said, go ahead, do it.", "No. Yes.", "No, no, yes"]) assert.equal(readAnswer(both), "unclear", both);
});
test("find with an option that is quoted or put together goes to the screen", () => {
  for (const detail of ["find backups -type f '-exec' ./backup-and-prune {} +", 'find . "-exec" rm {} +', "find . -e'xec' rm {} +", "find . -\\exec rm {} +", "find . $OPTS", "find . -name $X", "find . -{exec,x} rm", "find . -print '-exec' rm", "find . -name '*.ts' '-ok' rm", "find . -$(echo exec) rm", "find . -execdir rm {} +", "find . -okdir rm {} +", "find . -newer -name '-exec' rm x ';'", "find . -printf -name -exec rm x +"]) {
    assert.equal(nameOf(change({ detail })), null, detail);
    assert.match(call(change({ detail })).s.said[0], /waiting on your screen/, detail);
  }
  for (const detail of ["find . -name '*.ts' | head", "find src test -type f -iname \"*.md\" -mtime -2 2>/dev/null | wc -l", "find /srv/a -maxdepth 2 > list.txt", "find . -name 'a' -o -not -path './b/*'"]) assert.match(nameOf(change({ detail }))!, /This uses find/, detail);
});
test("what is shown is not all of it: nothing is said of what it uses, and it is for his hand", () => {
  const { s, say } = call(change({ hand: true, cut: true }));
  assert.equal(s.said[0], "This one needs a tap from you. It is waiting on your screen.");
  assert.equal(nameOf(change({ cut: true })), null);
  say("Yes.");
  assert.deepEqual(s.answers, []);
});
test("a no long after he last heard that a page waits is an ordinary word, and it goes on waiting", () => {
  const page = change({ kind: "message", hand: true, tool: "Page: Shop", title: "press Send" });
  const { s, asks, say, on } = call(page);
  assert.equal(say("What is the weather like where she lives today?"), "pass");
  on(s.until! + 120_000);
  assert.equal(asks.hear("No.", s.t - 500), "pass", "to something else");
  assert.equal(asks.hear("No thanks.", s.t - 100), "pass");
  assert.deepEqual(s.answers, []);
  assert.ok(asks.waiting, "the page goes on waiting");
  // He hears again that it waits: from there his no is for it.
  assert.equal(say("Yes."), "taken");
  assert.match(s.said.at(-1)!, /waiting on your screen/);
  assert.equal(say("No."), "taken");
  assert.deepEqual(s.answers, ["a1 no"]);
});
/** His question on a turn's own lane of the real mouth. `send` puts its sound out; `asks` decides. */
function onLane() {
  const { m, c, to, app } = mouth(), l = m.lane({ turnId: "t" }), answers: string[] = [], said: string[] = [];
  let send = (sec: number) => l.frame(Buffer.alloc(Math.round(sec * 1000) * 2)), at = 0;
  l.start(1000);
  const put = (text: string, sec: number, id?: number) => { if (id) l.ask!(id, text); else l.handed!(text); l.words(quickTimings(text, at, sec)); at += sec; send(sec); };
  const asks: SpokenAsks = new SpokenAsks({ now: () => c.t, say: (t, id) => { said.push(t); put(t, 6, id); }, playedUntil: () => null, heard: (id, by, some) => m.lineHeard(id, by, some), answer: async (_, a) => { answers.push(a); asks.settled("a1"); }, release: () => true });
  return { m, c, l, to, app, asks, answers, said, put, sendBy: (f: typeof send) => (send = f) };
}
test("what the listener says he did not hear was not heard, whatever the clock says", () => {
  // The question ends at 8 s of the lane; the second report is before its last words, in the middle of its last word, or its end.
  for (const [heardSec, word, answer] of [[6, "Yes.", null], [7.7, "Yes.", null], [undefined, "Yes.", null], [6, "No.", "no"], [8, "Yes.", "yes"], [7.98, "Yes.", "yes"]] as const) {
    const { m, c, to, asks, answers, said, put, app } = onLane(), how = `${heardSec} ${word}`;
    app.silent = heardSec === undefined;
    put("One moment.", 2);
    to(1_500); m.doorClosed(); to(2_000);
    assert.ok(m.reattached({ lost: true, heardSec: 0.2 }), "the one time it is said again"); m.doorOpen();
    to(4_500);
    asks.add(change());
    to(20_000); m.doorClosed(); to(21_000);
    assert.equal(m.reattached({ lost: true, ...(heardSec === undefined ? {} : { heardSec }) }), null); m.doorOpen();
    to(22_500);
    assert.equal(asks.hear(word, c.t - 500), "taken", how);
    assert.deepEqual(answers, answer ? [answer] : [], how);
    if (!answer) assert.match(said.at(-1)!, /^Let me be sure\. I want to .*Should I\?$/, "he is asked again");
  }
});
test("what he did not hear was not heard, also when that speech is let go around the break", () => {
  const ways: Record<string, (r: ReturnType<typeof onLane>, when: "before" | "shut") => void> = {
    "finished, then cancelled while it is shut": (r, when) => { if (when === "before") r.l.done(); else r.m.cancel("superseded"); },
    "finished and cancelled just before it": (r, when) => { if (when === "before") { r.l.done(); r.m.cancel("superseded"); } },
    "cancelled unfinished while it is shut": (r, when) => { if (when === "shut") r.m.cancel("superseded"); },
    "the next turn began while it is shut": (r, when) => { if (when === "shut") r.m.lane({ turnId: "next" }).start(1000); },
  };
  for (const [how, step] of Object.entries(ways)) for (const [heardSec, answer] of [[6, null], [7.7, null], [undefined, null], [8, "yes"]] as const) {
    const r = onLane(), { m, c, to, asks, answers, said, put } = r;
    r.app.silent = heardSec === undefined;
    put("One moment.", 2);
    to(1_500); m.doorClosed(); to(2_000);
    assert.ok(m.reattached({ lost: true, heardSec: 0.2 })); m.doorOpen();
    to(4_500);
    asks.add(change());
    to(20_000); step(r, "before"); m.doorClosed(); to(20_500); step(r, "shut"); to(21_000);
    assert.equal(m.reattached({ lost: true, ...(heardSec === undefined ? {} : { heardSec }) }), null); m.doorOpen();
    to(22_500);
    assert.equal(asks.hear("Yes.", c.t - 500), "taken", how);
    assert.deepEqual(answers, answer ? [answer] : [], `${how}, heard ${heardSec}`);
    if (!answer) assert.match(said.at(-1)!, /Should I\?$/, `${how}: he is asked again`);
  }
});
test("speech let go while the door is shut is not said again behind the question he heard", () => {
  const { m, l, to, asks, put } = onLane();
  asks.add(change());
  put("The weather is fine today.", 3);
  l.done();
  to(20_000); m.doorClosed(); m.cancel("superseded"); to(21_000);
  assert.equal(m.reattached({ lost: true, heardSec: 6 }), null);
  assert.match(m.takeDoorNote() ?? "", /did not reach him/, "the next turn is told");
});
test("many small gaps in its sound are part of its length: a yes before its real end does not count", () => {
  for (const [began, counts] of [[6_300, false], [6_800, false], [7_000, true]] as const) {
    const { m, to, asks, answers, sendBy } = onLane();
    sendBy(() => {}); // it comes in sixty pieces, each 15 ms after the one before has ended
    asks.add(change());
    const l = (m as unknown as { onAir: { frame(b: Buffer): void } }).onAir;
    for (let i = 0; i < 60; i++) { to(i * 115); l.frame(Buffer.alloc(200)); }
    to(8_000);
    asks.hear("Yes.", began);
    assert.deepEqual(answers, counts ? ["yes"] : [], `${began}`);
  }
});
test("a reminder that never sounded gives his no no more time", () => {
  for (const sounds of [true, false]) {
    const { s, asks, say, on, mute } = call(change({ hand: true, tool: "Page: Shop", title: "press Send" }));
    assert.equal(say("What is the weather like where she lives today?"), "pass");
    on(s.until! + 120_000);
    if (!sounds) mute();
    assert.equal(asks.hear("Yes.", s.t - 500), "taken");
    assert.match(s.said.at(-1)!, /waiting on your screen/);
    on(s.t + 6_000);
    asks.hear("No.", s.t - 500);
    assert.deepEqual(s.answers, sounds ? ["a1 no"] : [], String(sounds));
  }
});

test("the agents' own names go around a yes, whatever they are called, and no other name does", () => {
  setAgentNames(["noor", "a.b"]);
  try {
    assert.equal(readAnswer("Yes, Noor."), readAnswer("Yes."));
    assert.equal(readAnswer("Noor, yes"), readAnswer("Yes."));
    assert.notEqual(readAnswer("Yes, Michael."), readAnswer("Yes."));
  } finally {
    setAgentNames(["michael", "zali"]);
  }
});

test("the clock of the app is no word that the question was there: frames that never came leave it running", () => {
  // The last two of six seconds never reach the phone. Its clock runs on through the gap, and on the resume it says 8 s.
  for (const lost of [true, false]) {
    const { m, c, to, asks, answers, said, put, app } = onLane();
    put("One moment.", 2);
    to(3_000);
    asks.add(change());
    to(6_500); app.silent = true; m.doorClosed(); to(11_000);
    m.reattached({ lost, heardSec: 8 }); m.doorOpen();
    to(20_000);
    assert.equal(asks.hear("Yes.", c.t - 500), "taken");
    assert.deepEqual(answers, [], `lost ${lost}`);
    assert.match(said.at(-1)!, /waiting on your screen|Should I\?$/);
    asks.close();
  }
});
test("a sign the ear loses takes his hand", () => {
  const app = (title: string) => nameOf({ tool: "Harbor: Create", title, detail: "{}" });
  for (const t of ["Budget < 500", "Budget > 500", "Balance -1200", "Move -5 days", "a * b", "Rename a_b to ab", "x = 5", "#4", "a | b", "drop {x}", "not ~5", "5\" pipe", "C:\\x", "[draft] go", "x ^ 2", "10 + 5", "go → left", "👍 done", "a --force b", "500 - 200"]) assert.equal(app(`Harbor: Create, “${t}”`), null, t);
  for (const [t, is] of [["Budget 500", "Budget 500"], ["Dana's list, part 2 (new)", "Dana's list, part 2 (new)"], ["Well-known names", "Well-known names"], ["Mon-Fri", "Mon-Fri"], ["555-1234", "555-1234"], ["$500 & 20%", "$500 & 20%"], ["12/29 at 9:00", "12/29 at 9:00"], ["הצעה חדשה", "הצעה חדשה"], ["one - two", "one - two"]]) assert.equal(app(`Harbor: Create, “${t}”`), `harbor: Create, ${is}`, t);
  assert.equal(nameOf(change({ title: "Run `npm test`", detail: "npm test" })), "run a command to run npm test. This uses npm");
});
