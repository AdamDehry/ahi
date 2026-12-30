/** The app says what it really played of a call's speech; a spoken yes rests on it. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { FakeAudioContext, installVoiceBrowserEnv } from "./helpers/webaudio-fake.js";

const env = installVoiceBrowserEnv();
const bus = await import("../web/src/lib/voicebus.js");
let sent: Array<{ lane: number; from: number; sec: number }> = [];
const RATE = 44_100, start = (more = {}) => bus.dispatchVoiceEvent({ type: "voice-tts-start", sampleRate: RATE, lane: 7, ...more });
const frame = (sec = 1) => bus.pushVoiceFrame(new ArrayBuffer(RATE * sec * 2));
/** The next source that was not stopped plays to its end. */
const plays = (n = 1) => { for (let i = 0; i < n; i++) { const c = FakeAudioContext.last, s = c.sources.shift()!; c.currentTime += 1; s.onended?.(); } };
const last = () => { const { lane, from, sec } = sent.at(-1) ?? { lane: 0, from: 0, sec: 0 }; return [lane, Math.round(from), Math.round(sec)]; };

beforeEach(() => {
  env.reset(); sent = [];
  bus.registerVoiceWs({ send: (p: Record<string, unknown>) => void (p.type === "voice-played" && sent.push(p as never)), sendBinary: () => {} } as never);
});
afterEach(() => { bus.endVoiceStream(); bus.registerVoiceWs(null); });

test("it tells up to where it played, and at once when nothing is left", () => {
  start(); frame(); frame(); frame();
  assert.deepEqual(sent, [], "coming in is not playing");
  plays(3);
  assert.deepEqual(last(), [7, 0, 3]);
});
test("the call screen starts the same speech afresh too: nothing is lost by it", () => {
  start(); bus.resetVoiceTurnAudio("next-turn"); frame(); plays();
  assert.deepEqual(last(), [7, 0, 1]);
});
test("what was thrown away was not played: not when he cuts it, and what goes on after it is a stretch of its own", () => {
  start(); frame(); frame(); plays();
  bus.resetVoiceTurnAudio("user-turn"); // the second frame is stopped
  plays(); assert.deepEqual(last(), [7, 0, 1], "a stopped sound ends too");
  frame(); plays();
  assert.deepEqual(last(), [7, 2, 3]);
  bus.stopAgentAudio(); frame(); plays(0);
  assert.equal(sent.length, 2);
});
test("said again from a sentence on: its own second is where it begins", () => {
  start({ resay: true, from: 4 }); frame(); plays();
  assert.deepEqual(last(), [7, 4, 5]);
});
test("a line that broke: what was on its way is not known, so nothing is told; an older gateway gives no number", () => {
  start(); frame(); bus.noteVoiceDoorDown(); bus.takeVoiceDoorReport(); frame(); plays(2);
  start({ lane: undefined }); frame(); plays();
  assert.deepEqual(sent, []);
});
