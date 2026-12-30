/* ============================================================
   voice-mouth.test.ts — one call, one mouth (src/voice/mouth.ts, voice step 3):
   one lane on air at a time, in priority order, never over audio still
   playing; barge-in cancels by id; what was PLAYED decides the re-say after
   a broken door — once, from the sentence start.
   ============================================================ */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { AIR_GAP_MS, CallMouth, KEEP_SEC } from "../src/voice/mouth.js";
import { doorReportFrom } from "../src/websocket.js";
import type { CallAudioOut } from "../src/voice/turn-audio.js";

const RATE = 16_000;
/** `sec` of PCM at RATE. */
const pcm = (sec: number, fill = 1): Buffer => Buffer.alloc(Math.round(sec * RATE) * 2, fill);

function rig() {
  let t = 10_000;
  const timers: Array<{ at: number; fn: () => void; dead: boolean }> = [];
  const wire: string[] = [];
  const bytes = new Map<number, number>();
  const logs: string[] = [];
  const mouth = new CallMouth({
    callId: "voice-test",
    now: () => t,
    schedule: (fn, ms) => {
      const timer = { at: t + ms, fn, dead: false };
      timers.push(timer);
      return () => void (timer.dead = true);
    },
    log: (l) => logs.push(l),
    open: ({ laneId, label }): CallAudioOut => {
      wire.push(`open ${label}#${laneId}`);
      return {
        start: () => wire.push(`start ${label}`),
        frame: (p) => {
          bytes.set(laneId, (bytes.get(laneId) ?? 0) + p.length);
          wire.push(`frame ${label}`);
        },
        words: () => wire.push(`words ${label}`),
        done: () => wire.push(`done ${label}`),
      };
    },
  });
  return {
    mouth,
    wire,
    bytes,
    logs,
    now: () => t,
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const next = timers.filter((x) => !x.dead && x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        t = Math.max(t, next.at);
        next.dead = true;
        next.fn();
      }
      t = end;
    },
    say(label: string, opts: { turnId?: string; priority?: "door" | "turn" | "line" | "notice"; sec?: number; maxWaitMs?: number } = {}) {
      const lane = mouth.lane({ turnId: opts.turnId ?? label, priority: opts.priority ?? "turn", label, maxWaitMs: opts.maxWaitMs });
      lane.start(RATE);
      lane.frame(pcm(opts.sec ?? 1));
      lane.done();
      return lane;
    },
  };
}

describe("the air: one lane at a time, never over audio still playing", () => {
  it("a line said while a reply plays waits for its last sample, then goes on air", () => {
    const r = rig();
    r.say("answer", { sec: 2 });
    r.say("status", { priority: "line", sec: 0.5 });
    assert.deepEqual(r.wire, ["open answer#1", "start answer", "frame answer", "done answer"], "nothing of the line yet");
    assert.equal(r.mouth.audible, true);
    r.advance(2_000 + AIR_GAP_MS - 1);
    assert.ok(!r.wire.includes("start status"), "still playing out");
    r.advance(1);
    assert.deepEqual(r.wire.slice(4), ["open status#2", "start status", "frame status", "done status"]);
  });

  it("waiting lanes go on air by priority (door, turn, line, notice), then in order", () => {
    const r = rig();
    r.say("first", { sec: 1 });
    r.say("notice", { priority: "notice", sec: 0.2 });
    r.say("line", { priority: "line", sec: 0.2 });
    r.say("door", { priority: "door", sec: 0.2 });
    r.say("line2", { priority: "line", sec: 0.2 });
    r.advance(10_000);
    const opened = r.wire.filter((w) => w.startsWith("open")).map((w) => w.split(" ")[1].split("#")[0]);
    assert.deepEqual(opened, ["first", "door", "line", "line2", "notice"]);
  });

  it("a notice that would wait past its maxWaitMs is dropped, and says so", () => {
    const r = rig();
    r.say("answer", { sec: 5 });
    r.say("still-with-me", { priority: "notice", sec: 0.5, maxWaitMs: 3_000 });
    r.advance(10_000);
    assert.ok(!r.wire.some((w) => w.includes("still-with-me")));
    assert.ok(r.logs.some((l) => l.includes("dropped still-with-me: waited 3000ms")));
  });

  it("a lane still being synthesized holds the air until it says done", () => {
    const r = rig();
    const answer = r.mouth.lane({ turnId: "t1", label: "answer" });
    answer.start(RATE);
    answer.frame(pcm(0.2));
    r.say("status", { priority: "line", sec: 0.2 });
    r.advance(5_000);
    assert.ok(!r.wire.includes("start status"), "never between two sentences of a reply");
    answer.frame(pcm(0.2));
    answer.done();
    r.advance(400 + AIR_GAP_MS);
    assert.ok(r.wire.includes("start status"));
  });
});

describe("cancel by id, supersede, the listener's own cut", () => {
  it("a barge-in kills what is on air and what waits: nothing more of either leaves", () => {
    const r = rig();
    const answer = r.mouth.lane({ turnId: "t1", label: "answer" });
    answer.start(RATE);
    answer.frame(pcm(0.5));
    r.say("status", { priority: "line", sec: 0.2 });
    assert.equal(r.mouth.cancel("barge-in"), 2);
    answer.frame(pcm(0.5));
    answer.done();
    r.advance(5_000);
    assert.deepEqual(r.wire, ["open answer#1", "start answer", "frame answer"]);
    // The next thing said goes straight on air: the cut freed it.
    r.say("next", { sec: 0.2 });
    assert.ok(r.wire.includes("start next"));
  });

  it("cancel by turn id leaves the other lanes alone", () => {
    const r = rig();
    r.say("a", { turnId: "t1", sec: 1 });
    r.say("b", { turnId: "t2", priority: "line", sec: 0.2 });
    r.say("c", { turnId: "t3", priority: "line", sec: 0.2 });
    r.mouth.cancel("superseded", { turnId: "t2" });
    r.advance(5_000);
    assert.ok(!r.wire.some((w) => w.includes(" b")));
    assert.ok(r.wire.includes("start c"));
  });

  it("a new turn's speech retires the old turn's lane that never said done (a cancelled synthesis)", () => {
    const r = rig();
    const old = r.mouth.lane({ turnId: "turn:1", label: "old" });
    old.start(RATE);
    old.frame(pcm(0.3));
    const fresh = r.mouth.lane({ turnId: "turn:2", label: "fresh" });
    fresh.start(RATE);
    assert.ok(r.wire.includes("start fresh"), "no wait on a lane nobody will finish");
    old.frame(pcm(0.3));
    assert.equal(r.wire.filter((w) => w === "frame old").length, 1, "nothing more of the old turn");
    assert.ok(r.logs.some((l) => l.includes("old retired: turn turn:2 began")));
  });

  it("the app stopped its queue (a real turn began): nothing waits on the old playout", () => {
    const r = rig();
    r.say("answer", { sec: 10 });
    r.say("line", { priority: "line", sec: 0.2 });
    r.mouth.listenerCut();
    assert.ok(r.wire.includes("start line"));
  });

  it("closed: nothing more leaves, and new lanes are dead on arrival", () => {
    const r = rig();
    r.mouth.close();
    r.say("late", { sec: 0.2 });
    r.advance(1_000);
    assert.equal(r.wire.length, 0);
  });
});

/** A reply of three sentences, 1 s each, with word timings. */
function threeSentences(r: ReturnType<typeof rig>) {
  const lane = r.mouth.lane({ turnId: "t1", label: "answer" });
  lane.start(RATE);
  lane.frame(pcm(1, 1));
  lane.words({ words: ["First", "one."], start: [0, 0.5], end: [0.4, 0.9] });
  lane.frame(pcm(1, 2));
  lane.words({ words: ["Second", "one."], start: [1, 1.5], end: [1.4, 1.9] });
  lane.frame(pcm(1, 3));
  lane.words({ words: ["Third", "one."], start: [2, 2.5], end: [2.4, 2.9] });
  return lane;
}

describe("what was PLAYED decides the re-say (once, from the sentence start)", () => {
  it("Twilio played 1.2 s of 3 s before its stream died: re-say from the second sentence, its audio exactly", () => {
    const r = rig();
    const lane = threeSentences(r);
    r.mouth.ack(lane.laneId, 1.2);
    r.mouth.doorClosed();
    const re = r.mouth.reattached({ lost: true });
    assert.ok(re);
    assert.equal(re.fromSec, 1);
    assert.equal(re.toSec, 3);
    assert.equal(re.pcm.length, pcm(2).length, "sentences two and three");
    assert.equal(re.pcm[0], 2, "starts on the second sentence's audio");
    assert.equal(re.close, false, "the lane had not said done: the rest of it closes it");
    assert.ok(r.logs.some((l) => l.includes("re-saying answer from 1.0s (heard 1.2s of 3.0s sent)")));
    assert.equal(r.mouth.takeDoorNote(), null, "re-said: nothing to tell him");
  });

  it("once: a second break on the same lane is not re-said again — Michael is told what reached him", () => {
    const r = rig();
    const lane = threeSentences(r);
    r.mouth.doorClosed();
    assert.ok(r.mouth.reattached({ lost: true }));
    r.mouth.doorClosed();
    assert.equal(r.mouth.reattached({ lost: true, heardSec: 1.7 }), null);
    const note = r.mouth.takeDoorNote();
    assert.match(note ?? "", /He heard you up to: "First one\. Second one\." — the rest of that did not reach him/);
    assert.equal(r.mouth.takeDoorNote(), null, "told once");
    void lane;
  });

  it("the app says its audio survived (lost=false): nothing is re-said; an older app says nothing: the same", () => {
    const r = rig();
    threeSentences(r);
    r.mouth.doorClosed();
    assert.equal(r.mouth.reattached({ lost: false, heardSec: 0.5 }), null);
    r.mouth.doorClosed();
    assert.equal(r.mouth.reattached(doorReportFrom(undefined)), null);
  });

  it("the app played to 2.6 s and its audio was suspended: re-say the third sentence only", () => {
    const r = rig();
    threeSentences(r);
    r.mouth.doorClosed();
    const re = r.mouth.reattached(doorReportFrom({ sec: 2.6, lost: true }));
    assert.equal(re?.fromSec, 2);
    assert.equal(re?.pcm[0], 3);
  });

  it("almost nothing unheard (< 0.3 s) is not worth a re-say", () => {
    const r = rig();
    const lane = threeSentences(r);
    r.mouth.ack(lane.laneId, 2.8);
    r.mouth.doorClosed();
    assert.equal(r.mouth.reattached({ lost: true }), null);
    assert.equal(r.mouth.takeDoorNote(), null);
  });

  it("a finished lane re-said is closed again (the app needs its done)", () => {
    const r = rig();
    const lane = threeSentences(r);
    lane.done();
    r.mouth.doorClosed();
    assert.equal(r.mouth.reattached({ lost: true, heardSec: 0.2 })?.close, true);
  });

  it("audio older than the kept window cannot be re-said: the note instead", () => {
    const r = rig();
    const lane = r.mouth.lane({ turnId: "t1", label: "long" });
    lane.start(RATE);
    lane.words({ words: ["A", "long", "story."], start: [0, 1, 2] });
    for (let i = 0; i < KEEP_SEC + 10; i++) lane.frame(pcm(1));
    r.mouth.doorClosed();
    assert.equal(r.mouth.reattached({ lost: true, heardSec: 3 }), null);
    assert.match(r.mouth.takeDoorNote() ?? "", /He heard you up to: "A long story\."/);
  });

  it("a cut lane (barge-in) is never re-said", () => {
    const r = rig();
    threeSentences(r);
    r.mouth.cancel("barge-in");
    r.mouth.doorClosed();
    assert.equal(r.mouth.reattached({ lost: true }), null);
  });
});

describe("the echo window's words", () => {
  it("playedNear returns the words played around a moment, by the playout clock", () => {
    const r = rig();
    threeSentences(r);
    const at = r.now() + 1_600; // mid "Second one."
    assert.equal(r.mouth.playedNear(at, 0.7, 0.2), "Second one.");
    assert.equal(r.mouth.playedNear(at, 2, 2), "First one. Second one. Third one.");
  });
});

describe("doorReportFrom", () => {
  it("reads the app's resume report, defensively", () => {
    assert.deepEqual(doorReportFrom({ sec: 1.5, lost: true }), { lost: true, heardSec: 1.5 });
    assert.deepEqual(doorReportFrom({ sec: -1, lost: "yes" }), { lost: false, heardSec: null });
    assert.deepEqual(doorReportFrom(null), { lost: false });
  });
});

describe("what reached the owner, part 1", () => {
  it("P1: a finished reply waiting for the air is not retired by the next turn — both play, in order", () => {
    const r = rig();
    r.say("line", { priority: "line", sec: 2 });
    r.say("reply1", { turnId: "turn:1", sec: 1 }); // finished, waiting
    r.say("reply2", { turnId: "turn:2", sec: 1 });
    r.advance(10_000);
    const opened = r.wire.filter((w) => w.startsWith("open")).map((w) => w.split(" ")[1].split("#")[0]);
    assert.deepEqual(opened, ["line", "reply1", "reply2"]);
  });

  it("P1: while the door is shut no second lane goes on air; on the door's return they play one after another, each in its own time", () => {
    const r = rig();
    const a = r.mouth.lane({ turnId: "turn:1", label: "a" });
    a.start(RATE);
    a.frame(pcm(1));
    r.mouth.doorClosed();
    a.frame(pcm(1)); // held by the transport
    a.done();
    r.say("b", { priority: "line", sec: 1 });
    r.say("c", { priority: "line", sec: 1 });
    r.advance(60_000);
    assert.ok(!r.wire.includes("start b"), "nothing new on air while the door is shut");
    r.mouth.reattached({ lost: false });
    r.mouth.doorOpen();
    assert.ok(!r.wire.includes("start b"), "a's held second plays first");
    r.advance(1_000 + AIR_GAP_MS);
    assert.ok(r.wire.includes("start b"));
    assert.ok(!r.wire.includes("start c"));
    r.advance(1_000 + AIR_GAP_MS);
    assert.ok(r.wire.includes("start c"));
  });

  it("P1: the re-say holds the air for its own length (and the held rest after it)", () => {
    const r = rig();
    threeSentences(r).done();
    r.mouth.doorClosed();
    r.say("status", { priority: "line", sec: 0.5 });
    const re = r.mouth.reattached({ lost: true, heardSec: 0.5 });
    r.mouth.doorOpen();
    assert.equal(re?.fromSec, 0);
    r.advance(2_999);
    assert.ok(!r.wire.includes("start status"), "not over the re-said reply");
    r.advance(1 + AIR_GAP_MS);
    assert.ok(r.wire.includes("start status"));
  });

  it("P2: words played late after a synthesis gap are placed where the listener heard them", () => {
    const r = rig();
    const lane = r.mouth.lane({ turnId: "t1", label: "answer" });
    lane.start(RATE);
    lane.frame(pcm(1));
    lane.words({ words: ["One."], start: [0.2], end: [0.6] });
    r.advance(3_000); // the next sentence took 3 s to synthesize: 2 s of silence on his side
    lane.frame(pcm(1));
    lane.words({ words: ["Two."], start: [1.2], end: [1.6] });
    const t0 = r.now() - 3_000;
    assert.equal(r.mouth.playedNear(t0 + 3_200, 0.1, 0.1), "Two.", "heard at 3.2 s, not at 1.2 s");
    assert.equal(r.mouth.playedNear(t0 + 1_200, 0.1, 0.1), "");
  });

  it("P2: after a cut, the reply's unheard rest is not 'played' (it can never make his words echo)", () => {
    const r = rig();
    threeSentences(r);
    r.advance(1_000);
    r.mouth.cancel("barge-in");
    assert.equal(r.mouth.playedNear(r.now() + 1_500, 0.2, 0.2), "", "the third sentence was never heard");
    assert.match(r.mouth.playedNear(r.now(), 1.2, 0), /First one\./);
  });
});

describe("what reached the owner, part 2", () => {
  it("P1: a door that breaks with nothing on air is shut too — lanes wait for doorOpen, then go one at a time", () => {
    const r = rig();
    r.mouth.doorClosed();
    r.say("a", { sec: 0.5 });
    r.say("b", { sec: 0.5 });
    r.advance(30_000);
    assert.equal(r.wire.length, 0, "nothing on air while the door is shut");
    r.mouth.reattached({ lost: false });
    r.mouth.doorOpen();
    assert.ok(r.wire.includes("start a") && !r.wire.includes("start b"));
    r.advance(500 + AIR_GAP_MS);
    assert.ok(r.wire.includes("start b"));
  });

  it("P2: audio dropped past the wait cap takes its words with it — never echo evidence", () => {
    const r = rig();
    r.say("on-air", { sec: 100 }); // holds the air
    const late = r.mouth.lane({ turnId: "t9", priority: "line", label: "late" });
    late.start(RATE);
    late.frame(pcm(31)); // past WAIT_HOLD_SEC: dropped
    late.words({ words: ["Dropped", "words."], start: [0, 0.5], end: [0.4, 0.9] });
    late.done();
    r.advance(200_000);
    assert.ok(r.logs.some((l) => l.includes("late waited past 30s of audio")));
    assert.doesNotMatch(r.mouth.playedNear(r.now(), 200, 200), /Dropped/);
  });

  it("P2: a re-said stretch was heard twice — its words count at both times", () => {
    const r = rig();
    const lane = threeSentences(r);
    const t0 = r.now();
    r.mouth.ack(lane.laneId, 1.2);
    r.advance(1_300);
    r.mouth.doorClosed();
    r.advance(10_000);
    const re = r.mouth.reattached({ lost: true });
    r.mouth.doorOpen();
    assert.equal(re?.fromSec, 1);
    const t1 = r.now();
    // "Second" is at 1.0 s of the lane, "Third" at 2.0 s.
    assert.match(r.mouth.playedNear(t0 + 1_100, 0.2, 0.2), /Second/, "the first time, before the break");
    assert.match(r.mouth.playedNear(t1 + 100, 0.2, 0.2), /Second/, "and again in the re-say");
    assert.match(r.mouth.playedNear(t1 + 1_100, 0.2, 0.2), /Third/, "the rest follows the re-say");
    assert.doesNotMatch(r.mouth.playedNear(t0 + 2_100, 0.2, 0.2), /Third/, "never heard before the break (it came after the cut)");
  });
});

const heardAt = (r: ReturnType<typeof rig>, lane: { ask?(id: number, line: string): void; words(w: { words: string[]; start: number[]; end: number[] }): void }, id: number, line: string, from: number, each: number) => {
  const w = line.split(" ");
  lane.ask!(id, line);
  lane.words({ words: w, start: w.map((_, i) => from + i * each), end: w.map((_, i) => from + (i + 1) * each) });
};

describe("when a question was heard (the spoken yes, part 4)", () => {
  const Q = "I want to write notes. Should I?"; // seven words
  it("1: a lane whose first sound comes late was not heard before it: the question, the echo rule and the end of it all begin with the first frame", () => {
    const r = rig(), t0 = r.now(), lane = r.mouth.lane({ turnId: "t", label: "q" });
    lane.start(RATE);
    heardAt(r, lane as never, 71, Q, 0, 3 / 7);
    r.advance(3_000);
    assert.equal(r.mouth.lineHeard(71, r.now()), null, "nothing of it has sounded");
    assert.equal(r.mouth.playedNear(r.now() - 1_000, 1, 0.5), "", "nor can any of it be an echo");
    lane.frame(pcm(3));
    const q = r.mouth.lineHeard(71, t0 + 3_300)!;
    assert.deepEqual([q.from, Math.round(q.to)], [t0 + 3_000, t0 + 6_000]);
    assert.equal(r.mouth.playedNear(t0 + 1_500, 1.5, 1), "");
    assert.match(r.mouth.playedNear(t0 + 5_800, 1, 0), /Should/);
  });
  it("1: a line with no timings is not an echo before its first sound either", () => {
    const r = rig(), t0 = r.now(), lane = r.mouth.lane({ turnId: "t", label: "fixed", text: "One moment please" });
    lane.start(RATE);
    r.advance(2_000);
    lane.frame(pcm(1));
    assert.equal(r.mouth.playedNear(t0 + 500, 1, 1), "");
    assert.equal(r.mouth.playedNear(t0 + 2_500, 1, 1), "One moment please");
  });
  it("2: something said after it whose timings are still to come is after it", () => {
    const r = rig(), t0 = r.now(), lane = r.mouth.lane({ turnId: "t", label: "q" });
    lane.start(RATE);
    heardAt(r, lane as never, 72, Q, 0, 3 / 7);
    lane.frame(pcm(3));
    r.advance(3_000);
    assert.equal(r.mouth.lineHeard(72, r.now())!.after, false);
    lane.untimedText!("Shall I explain it first?");
    assert.equal(r.mouth.lineHeard(72, r.now())!.after, false, "nothing of that has sounded yet");
    lane.frame(pcm(2));
    r.advance(1_500);
    assert.equal(r.mouth.lineHeard(72, t0 + 4_500)!.after, true);
    assert.equal(r.mouth.lineHeard(72, t0 + 2_990)!.after, false, "he began before that sounded");
  });
  it("2: and so is a filler, and text that was given to say and is in no timing yet", () => {
    for (const how of ["filler", "handed"] as const) {
      const r = rig(), lane = r.mouth.lane({ turnId: "t", label: "q" }) as ReturnType<CallMouth["lane"]> & { handed(t: string): void };
      lane.start(RATE);
      heardAt(r, lane as never, 73, Q, 0, 3 / 7);
      lane.frame(pcm(3));
      r.advance(3_000);
      lane[how]!("Shall I explain it first?");
      lane.frame(pcm(2));
      r.advance(1_500);
      assert.equal(r.mouth.lineHeard(73, r.now())!.after, true, how);
    }
  });
  it("2: silence at the end of the question is nothing said", () => {
    const r = rig(), lane = r.mouth.lane({ turnId: "t", label: "q" });
    lane.start(RATE);
    lane.filler!("One moment.");
    lane.frame(pcm(1));
    heardAt(r, lane as never, 74, Q, 1, 3 / 7);
    lane.frame(pcm(3.6));
    lane.done();
    r.advance(6_000);
    assert.equal(r.mouth.lineHeard(74, r.now())!.after, false);
  });
});

describe("when a question was heard (the spoken yes, part 5)", () => {
  const Q = "I want to write notes. Should I?"; // seven words
  type Asked = ReturnType<CallMouth["lane"]>;
  const start = (r: ReturnType<typeof rig>): Asked => { const l = r.mouth.lane({ turnId: "t", label: "q" }); l.start(RATE); return l; };
  const at = (r: ReturnType<typeof rig>, id: number, by = r.now()) => r.mouth.lineHeard(id, by);

  it("1: the line breaks before the first sound: what was held for it plays from when the line is back, lost or not", () => {
    for (const lost of [true, false]) for (const pieces of [1, 3]) {
      const r = rig(), t0 = r.now(), lane = start(r);
      heardAt(r, lane as never, 81, Q, 0, 3 / 7);
      r.advance(500);
      r.mouth.doorClosed();
      for (let i = 0; i < pieces; i++) { r.advance(500); lane.frame(pcm(3 / pieces)); }
      assert.equal(r.mouth.playedNear(r.now(), 5, 5), "", "nothing sounds while the line is down");
      assert.equal(at(r, 81, t0 + 7_000), null);
      r.advance(8_000 - (r.now() - t0));
      r.mouth.reattached({ lost });
      r.mouth.doorOpen();
      const q = at(r, 81, t0 + 8_300)!;
      assert.deepEqual([q.from, Math.round(q.to)], [t0 + 8_000, t0 + 11_000], `lost ${lost}, in ${pieces}`);
      assert.doesNotMatch(r.mouth.playedNear(t0 + 3_000, 2, 2), /\w/);
    }
  });
  it("1: and in the middle of it: the held rest plays after what was still playing, or from now when that was lost", () => {
    for (const lost of [true, false]) {
      const r = rig(), t0 = r.now(), lane = start(r);
      (lane as never as { handed(t: string): void }).handed("One moment.");
      lane.words({ words: ["One", "moment."], start: [0, 1], end: [1, 2] });
      lane.frame(pcm(2));
      r.advance(1_900);
      heardAt(r, lane as never, 82, Q, 2, 3 / 7);
      r.mouth.doorClosed();
      for (let i = 0; i < 3; i++) { r.advance(1_000); lane.frame(pcm(1)); } // in pieces, each late by our clock
      r.advance(3_100);
      r.mouth.reattached({ lost, heardSec: 1.9 });
      r.mouth.doorOpen();
      const q = r.mouth.lineHeard(82, r.now())!;
      if (q) assert.deepEqual([q.from, Math.round(q.to)], [t0 + 8_000, t0 + 11_000], `lost ${lost}`);
      else assert.fail(`lost ${lost}: not heard at all`);
    }
    // Back before what he had was played out: the rest waits behind it.
    const r = rig(), t0 = r.now(), lane = start(r);
    (lane as never as { handed(t: string): void }).handed("One moment.");
    lane.words({ words: ["One", "moment."], start: [0, 1], end: [1, 2] });
    lane.frame(pcm(2));
    heardAt(r, lane as never, 83, Q, 2, 3 / 7);
    r.advance(500);
    r.mouth.doorClosed();
    lane.frame(pcm(3));
    r.advance(500);
    r.mouth.reattached({ lost: false });
    r.mouth.doorOpen();
    const q = at(r, 83)!;
    assert.deepEqual([q.from, Math.round(q.to)], [t0 + 2_000, t0 + 5_000]);
  });
  it("2: its lane goes on sounding after the listener had stopped it: something else was said, with its timings or before them", () => {
    for (const how of ["to come", "there", "nothing told"] as const) {
      const r = rig(), t0 = r.now(), lane = start(r);
      heardAt(r, lane as never, 84, Q, 0, 3 / 7);
      lane.frame(pcm(3));
      r.advance(3_200);
      r.mouth.listenerCut();
      assert.equal(at(r, 84)!.after, false, "nothing sounded since");
      r.advance(800);
      if (how === "to come") lane.untimedText!("Shall I explain it first?");
      if (how === "there") lane.words({ words: ["Shall", "I", "explain?"], start: [3, 3.5, 4], end: [3.5, 4, 5] });
      lane.frame(pcm(2));
      r.advance(2_500);
      assert.equal(at(r, 84)!.after, true, how);
      assert.equal(at(r, 84, t0 + 3_900)!.after, false, "he began before that");
    }
  });
  it("2: what the listener threw away at the cut stays unheard when the lane goes on, a line that breaks in between included", () => {
    for (const door of [false, true]) {
      const r = rig(), t0 = r.now(), lane = start(r);
      heardAt(r, lane as never, 85, Q, 0, 3 / 7);
      lane.frame(pcm(3));
      r.advance(1_500);
      r.mouth.listenerCut();
      if (door) { r.advance(100); r.mouth.doorClosed(); r.advance(100); r.mouth.reattached({ lost: false }); r.mouth.doorOpen(); }
      r.advance(500);
      heardAt(r, lane as never, 86, Q, 3, 3 / 7);
      lane.frame(pcm(3));
      const from = r.now();
      r.advance(4_000);
      assert.equal(at(r, 85), null, "it was cut in the middle");
      assert.equal(r.mouth.lineHeard(85, r.now(), true)!.part, true);
      assert.doesNotMatch(r.mouth.playedNear(t0 + 1_750, 0.2, 0.2), /\w/);
      assert.deepEqual([at(r, 86)!.from, at(r, 86)!.after], [from, false], "the one after it was heard whole");
    }
  });
  it("3: the last word: one whose sound never began was not heard; a gap inside it is part of it; timings that run a little past the sound still count", () => {
    const sent = (sec: number, more = 0) => {
      const r = rig(), t0 = r.now(), lane = start(r);
      lane.ask!(87, "Should I?");
      lane.words({ words: ["Should", "I?"], start: [0, 2.8], end: [2.8, 3] });
      lane.frame(pcm(sec));
      if (more) { r.advance(sec * 1000 + 2_000); lane.frame(pcm(more)); }
      r.advance(6_000);
      const q = at(r, 87);
      return q && Math.round(q.to - t0);
    };
    assert.equal(sent(2.8), null, "its sound never began");
    assert.equal(sent(3), 3_000);
    assert.equal(sent(2.9), 3_000, "a little short of its timing");
    assert.equal(sent(2.9, 0.1), 5_000, "two seconds of nothing inside it");
  });
  it("4: before the first sound nothing was played", () => {
    const r = rig(), t0 = r.now(), lane = start(r);
    heardAt(r, lane as never, 88, Q, 0, 3 / 7);
    r.advance(1_000);
    assert.equal(r.mouth.playedNear(t0, 0, 2.5), "");
    assert.equal(r.mouth.lineHeard(88, r.now(), true), null);
  });
});

describe("when a question was heard (the spoken yes, part 6)", () => {
  it("2: the map of what plays when follows the clock through every gap, small ones too, and stays short where there is none", () => {
    for (const [every, gaps] of [[115, 60], [101, 60], [100, 1], [60, 1]] as const) {
      const r = rig(), t0 = r.now(), lane = r.mouth.lane({ turnId: "t", label: "q" });
      lane.start(RATE);
      heardAt(r, lane as never, 91, "Should I?", 0, 3);
      for (let i = 0; i < 60; i++) { lane.frame(pcm(0.1)); if (i < 59) r.advance(every); }
      const end = Math.max(t0 + 6_000, r.now() + 100), l = lane as never as { endsAt: number; segments: unknown[] };
      assert.ok(Math.abs(l.endsAt - end) < 0.01);
      assert.ok(Math.abs(r.mouth.lineHeard(91, end + 500)!.to - end) <= 1.01, `every ${every} ms`);
      assert.ok(l.segments.length <= gaps, `${l.segments.length} pieces`);
      assert.match(r.mouth.playedNear(end - 100, 5, 0.05), /I\?/);
    }
  });
});
