/** What he said becomes one turn, and the turn says when it may not be all he said. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { OpenAiStt } from "../src/voice/stt-openai.js";
import { TurnComposer, type TurnMeta } from "../src/voice/turn-composer.js";

mock.timers.enable({ apis: ["setTimeout", "Date"] });
function composer() {
  const turns: Array<[string, boolean]> = [], c = new TurnComposer({ awaitMs: 1_200 });
  c.onTurn = (text: string, meta: TurnMeta) => void turns.push([text, meta.unsure === true]);
  const says = (text: string) => { c.speechStart(); c.speechEnd(); c.fragment(text); };
  return { c, turns, says, on: (ms: number) => mock.timers.tick(ms) };
}

test("one whole sentence is all he said", () => {
  const { turns, says, on } = composer();
  says("Yes."); on(9_000);
  assert.deepEqual(turns, [["Yes.", false]]);
});
test("he is still talking when the time is up", () => {
  const { c, turns, on } = composer();
  c.speechStart(); c.speechEnd(); c.speechStart(); c.fragment("Yes."); on(9_000);
  assert.deepEqual(turns, [["Yes.", true]]);
});
test("words of his are still being written down, before it or after it", () => {
  const a = composer();
  a.says("Yes."); a.c.speechStart(); a.c.speechEnd(); a.on(9_000);
  assert.deepEqual(a.turns, [["Yes.", true]]);
  // They do come, and the next is whole again.
  a.c.fragment("but not today"); a.on(9_000); a.says("Yes."); a.on(9_000);
  assert.deepEqual(a.turns.slice(1), [["but not today", false], ["Yes.", false]]);
  const b = composer();
  b.c.speechStart(); b.c.speechEnd(); b.on(5_000); b.says("Yes."); b.on(9_000);
  assert.deepEqual(b.turns, [["Yes.", true]], "the wait for them is over, they are still out");
});
test("words of his that never come: the turn after them is not sure, the one after that is", () => {
  const { c, turns, says, on } = composer();
  c.speechStart(); c.speechEnd(); c.nothing(true); on(3_000);
  assert.deepEqual(turns, []);
  says("Yes."); on(9_000); says("Yes."); on(9_000);
  assert.deepEqual(turns, [["Yes.", true], ["Yes.", false]]);
  c.missed(); says("Yes."); on(9_000);
  assert.deepEqual(turns[2], ["Yes.", true], "the line went down in the middle of a sentence");
});
test("a cough takes nothing from it, and nobody waits for its words", () => {
  const { c, turns, says, on } = composer();
  says("Yes, write it to the file in my folder."); c.speechStart(); c.speechEnd(); c.nothing(false); on(500);
  assert.deepEqual(turns, [["Yes, write it to the file in my folder.", false]]);
});
test("starting afresh forgets what was kept, not what is still being written down", () => {
  const { c, turns, says, on } = composer();
  c.speechStart(); c.speechEnd(); c.reset(); says("Yes."); on(9_000);
  assert.deepEqual(turns, [["Yes.", true]]);
});

test("every end of speech gets its answer: words, none, or that they failed", async () => {
  const got: string[] = [], stt = new OpenAiStt({ apiKey: "k", partialIntervalMs: 0 }) as unknown as { transcribeOnce: () => Promise<string>; transcribe: (pcm: Buffer) => Promise<void>; onTurnEnd: (t: string) => void; onNothing: (f: boolean) => void; onError: () => void };
  stt.onTurnEnd = (t) => void got.push(t);
  stt.onNothing = (f) => void got.push(f ? "failed" : "none");
  stt.onError = () => {};
  const second = Buffer.alloc(32_000);
  stt.transcribeOnce = async () => "Yes."; await stt.transcribe(second);
  stt.transcribeOnce = async () => ""; await stt.transcribe(second);
  stt.transcribeOnce = async () => { throw new Error("busy"); }; await stt.transcribe(second);
  await stt.transcribe(Buffer.alloc(100));
  assert.deepEqual(got, ["Yes.", "none", "failed", "none"]);
});

test("the recognizer goes away while his yes waits here: what he adds is only heard later, so it may not be all he said", () => {
  const a = composer();
  a.says("Yes."); a.on(100); a.c.brokeOff(); a.on(9_000);
  assert.deepEqual(a.turns, [["Yes.", true]]);
  a.says("but not to him"); a.on(9_000); a.says("Yes."); a.on(9_000);
  assert.deepEqual(a.turns.slice(1), [["but not to him", false], ["Yes.", false]], "what came after it is whole again");
  const b = composer();
  b.c.brokeOff("yes b"); b.says("Yes."); b.on(9_000);
  assert.deepEqual(b.turns, [["Yes.", true]], "in the middle of a sentence, as before");
  const c = composer();
  c.c.brokeOff(); c.says("Yes."); c.on(9_000);
  assert.deepEqual(c.turns, [["Yes.", false]], "nothing was waiting, so nothing is in doubt");
});
