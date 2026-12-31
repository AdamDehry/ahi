/* ============================================================
   aloud-voice.test.ts — an answer said at the computer that asked while it is made.

   What must hold: what is said is always a beginning of what the voice note
   says; a line on the way to the answer is not taken for it; a voice that
   breaks off leaves it to the note, played from its beginning; what was
   heard to its end never plays again; the phone's alert waits as it does for a note.
   ============================================================ */
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import { FakeVoice, texts, until } from "./helpers/fake-live-voice.js";

process.env.AHI_GATEWAY_STATE_DIR = mkdtempSync(join(tmpdir(), "ahi-aloud-voice-"));
const { PATIENCE, Speech, SpokenAnswer, __setLiveVoiceForTests } = await import("../src/aloud-voice.js");
const { Aloud, WAIT } = await import("../src/aloud.js");
const { formatForVoice } = await import("../src/voice-format.js");
type Ends = import("../src/aloud-voice.js").SpeechEnd;

const bot = { name: "michael", ttsProvider: "elevenlabs", eleven: {}, cartesia: {} } as never;
let voices: FakeVoice[] = [];
let make: () => FakeVoice | null = () => new FakeVoice();
__setLiveVoiceForTests(() => {
  const v = make();
  if (v) voices.push(v);
  return v;
});
beforeEach(() => {
  rmSync(join(process.env.AHI_GATEWAY_STATE_DIR!, "app", "aloud.json"), { force: true });
  voices = [];
  make = () => new FakeVoice();
});
const tick = () => new Promise((r) => setTimeout(r, 5));
/** All of a speech from byte `from`, and how it ended. */
async function all(s: InstanceType<typeof Speech>, from = 0): Promise<{ bytes: number; end: Ends | null }> {
  let bytes = 0;
  for await (const p of s.read(from, new AbortController().signal)) {
    if (typeof p === "string") return { bytes, end: p };
    bytes += p?.length ?? 0;
  }
  return { bytes, end: null };
}
/** A turn that hears `text` in pieces of `size`, and what was begun or put aside. */
function turn(wants = true) {
  const begun: InstanceType<typeof Speech>[] = [], aside: InstanceType<typeof Speech>[] = [];
  const spoken = new SpokenAnswer(bot, { wants: () => wants, begins: (s) => (begun.push(s), wants), aside: (s) => void aside.push(s) });
  let at = 0;
  const write = (text: string, size = 7) => {
    for (let i = 0; i < text.length; i += size) spoken.hear({ type: "stream-chunk", chunk: text.slice(i, i + size), at }), (at += Math.min(size, text.length - i));
  };
  spoken.hear({ type: "stream-start" });
  /** The nth one, once it is heard of. */
  const heard = async (n = 0) => (await until(() => begun.length > n, 1000), begun[n]);
  return { spoken, write, begun, aside, heard, tool: () => spoken.hear({ type: "stream-tool-use", toolName: "Read" }) };
}
const LONG = "The sky looks blue because sunlight is scattered by the air. Short waves are scattered far more than long ones, so blue reaches your eyes from every side. At sunset the light comes a longer way. Then most of the blue is gone, and red is what is left of it.";

describe("what is said ahead", () => {
  it("whatever the text and however it comes in: a beginning of the note's words, and all of them in the end", async () => {
    const answers = [
      LONG,
      `**Yes.** ${LONG}\n\n${LONG}`,
      `# The sky\n\n${LONG}\n\n- first the *blue* light\n- then the red\n\n${LONG}`,
      `${LONG}\n\n1. One thing at 3.5 percent.\n2. Another, by Dr. Cohen.\n\nThat is it. ${LONG}`,
      `${LONG}\n\nSources:\n- https://example.com/a`,
      `${LONG} See [the page](https://example.com) and \`some code\`. ${LONG}`,
      `${LONG}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${LONG}`,
      "Canberra.",
      "שלום, הנה התשובה. היא קצרה, אבל יש בה שני משפטים.",
      `${LONG} 5 * 3 is 15, and snake_case stays. ${LONG}`,
      // What a piece of it would be said as is not what the whole is.
      `${LONG} See [this. Page](https://a.b/c.d). And more. Yes.`,
      `${LONG}\n\`\`\`\nfoo. bar\nbaz. x\n\`\`\`\nThat was it. Good.`,
      `${LONG}\n\n| a. b | c |\n|---|---|\n| 1. x | 2 |\n\nThat is it. Good.`,
      `${LONG} **Bold. More** then. End it.`,
    ];
    let early = 0;
    for (const text of answers) for (const size of [1, 3, 17, 60, 5000]) {
      const t = turn(), words = formatForVoice(text).speakable;
      t.write(text, size);
      await tick();
      const before = voices.at(-1) ? texts(voices.at(-1)!) : "";
      if (before) early++;
      t.spoken.finish(words);
      const s = await t.heard();
      assert.ok(s, `something is heard of: ${text.slice(0, 40)}`);
      assert.equal((await all(s)).end, "whole", `${size}: ${text.slice(0, 60)}`);
      assert.equal(s.said, words, `${size}: ${text.slice(0, 60)}`);
      assert.equal(t.begun.length, 1);
    }
    assert.ok(early > 25, `only ${early} of 70 began before the end`);
  });
  it("a short line before a tool is not said, and the answer after it is", async () => {
    const t = turn();
    t.write("Let me check. I will look at the calendar for you. ");
    t.tool();
    t.write("You have two meetings.");
    await tick();
    assert.deepEqual([t.begun.length, t.aside.length], [0, 0]);
    t.spoken.finish("You have two meetings.");
    assert.equal((await all(await t.heard())).end, "whole");
    assert.equal(t.begun[0].said, "You have two meetings.");
  });
  it("a long one that was said already is put aside, and the answer is a new one", async () => {
    const t = turn();
    t.write(LONG);
    await tick();
    assert.equal(t.begun.length, 1);
    t.tool();
    assert.deepEqual([t.aside, (await all(t.begun[0])).end], [[t.begun[0]], "aside"]);
    t.write("Two meetings.");
    t.spoken.finish("Two meetings.");
    assert.equal((await all(await t.heard(1))).end, "whole");
    assert.equal(t.begun[1].said, "Two meetings.");
  });
  it("nobody listens: no voice is made at all", () => {
    const t = turn(false);
    t.spoken.warm();
    t.write(LONG);
    t.spoken.finish(LONG);
    assert.equal(voices.length, 0);
  });
  it("words that came before the voice was connected are said once it is", async () => {
    make = () => new FakeVoice({ connectMs: 60 });
    const t = turn();
    t.write(LONG);
    t.spoken.finish(LONG);
    assert.equal((await all(await t.heard())).end, "whole");
    assert.equal(texts(voices[0]).replace(/\s+/g, " ").trim(), LONG);
  });
  it("the turn ends without an answer in words: no more is said", async () => {
    const t = turn();
    t.write(LONG);
    await tick();
    t.spoken.close();
    assert.equal((await all(t.begun[0])).end, "stop");
    assert.ok(voices[0].closed);
  });
});

describe("a voice that does not go to the end", () => {
  it("it breaks off, cannot connect, or says nothing: the note is heard", async () => {
    const patience = PATIENCE.voice;
    PATIENCE.voice = 50;
    try {
      for (const fault of [{ failAfter: 5 }, { connectFails: true }, { mute: true }]) {
        make = () => new FakeVoice(fault);
        const t = turn();
        t.spoken.warm();
        t.write(LONG);
        t.spoken.finish(LONG);
        assert.ok(await until(() => voices.at(-1)!.closed), JSON.stringify(fault));
        if ("failAfter" in fault) assert.deepEqual(await all(t.begun[0]), { bytes: 5 * 200, end: "cut" });
        else assert.equal(t.begun.length, 0);
      }
    } finally {
      PATIENCE.voice = patience;
    }
  });
  it("whatever the voice throws, and wherever: the stream ends as cut, readers are woken, and nothing escapes", async () => {
    const lost: unknown[] = [], note = (e: unknown) => void lost.push(e), lines: string[] = [], warn = console.warn;
    process.on("unhandledRejection", note);
    console.warn = (...a) => void lines.push(a.join(" "));
    const secret = "wss://voice.example/?key=SECRET-VALUE 429 The sky looks blue";
    try {
      for (const where of ["connect", "beginTurn", "speakPiece", "endTurn", "close"] as const) {
        make = () => Object.assign(new FakeVoice(), { [where]: () => { throw new Error(secret); } });
        const t = turn();
        t.spoken.warm();
        t.write(LONG);
        await tick();
        t.spoken.finish(LONG);
        await tick();
        if (t.begun[0]) assert.equal((await all(t.begun[0])).end, where === "close" ? "whole" : "cut", where);
      }
      make = () => Object.assign(new FakeVoice(), { close: () => { throw new Error(secret); } });
      const half = turn();
      half.write(LONG);
      await tick();
      assert.doesNotThrow(() => half.begun[0].drop());
      make = () => { throw new Error(secret); };
      const t = turn();
      t.spoken.warm();
      t.write(LONG);
      t.spoken.finish(LONG);
      t.spoken.close();
      await tick();
      assert.deepEqual(lost, []);
      assert.ok(lines.length > 4 && lines.every((l) => !l.includes("SECRET") && !l.includes("sky")), lines.join("\n"));
      assert.ok(lines.some((l) => l.includes("elevenlabs") && l.includes("429")), "what kind it was is said");
    } finally {
      process.off("unhandledRejection", note);
      console.warn = warn;
    }
  });
  it("a turn that hangs keeps neither its voice nor its sound for ever, also when all of it was said", async () => {
    const life = PATIENCE.life;
    PATIENCE.life = 40;
    try {
      for (const whole of [false, true]) {
        const t = turn();
        t.write(LONG);
        if (whole) t.spoken.finish(LONG);
        const s = await t.heard();
        if (whole) assert.equal((await all(s)).end, "whole");
        await new Promise((r) => setTimeout(r, 80));
        assert.ok(voices.at(-1)!.closed);
        assert.deepEqual(await all(s), { bytes: 0, end: "cut" });
      }
    } finally {
      PATIENCE.life = life;
    }
  });
  it("the final words are others: it stops, and the note is heard", async () => {
    const t = turn();
    t.write(LONG);
    await tick();
    t.spoken.finish(LONG.replace("At sunset", "Every evening"));
    assert.equal((await all(t.begun[0])).end, "cut");
  });
  it("the books fail: the voice is closed all the same", async () => {
    const voice = new FakeVoice(), s = new Speech(voice, () => true, () => { throw new Error("stand-in: no books"); });
    s.add(LONG);
    s.finish(LONG);
    assert.equal((await all(s)).end, "whole");
    assert.ok(voice.closed);
  });
  it("read again from the byte he has: the rest, and nothing twice", async () => {
    const t = turn();
    t.write(LONG);
    t.spoken.finish(LONG);
    const { bytes } = await all(await t.heard());
    assert.deepEqual(await all(t.begun[0], 1234), { bytes: bytes - 1234, end: "whole" });
    assert.deepEqual(await all(t.begun[0], bytes + 10), { bytes: 0, end: "whole" });
  });
});

describe("whose it is, before and after it is in the thread", () => {
  Object.assign(WAIT, { claim: 200, margin: 200, most: 3000 });
  const message = (note: string, id: string, over: object = {}, meta: object = {}) =>
    ({ type: "message", bot: "michael", direction: "out", contentType: "voice", text: "words", media: { id: `media-${id}` }, timestamp: new Date().toISOString(), userId: "omer", ...over, meta: { messageId: id, voiceDuration: 10, replyTo: { clientMessageId: note }, ...meta } }) as never;
  let n = 0;
  /** A note from a computer that can play a stream, and an answer that is being said. `words` = how many are said so far. */
  async function begun(words = 10, streamed = true) {
    const told: string[] = [], may = { play: true }, book = new Aloud(async (id) => void told.push(id), () => may.play), note = `n-${++n}`, voice = new FakeVoice(), text = Array.from({ length: 10 }, (_, i) => `w${i}`).join(" ");
    book.take({ id: note, userId: "omer", bot: "michael", device: "d", saidAt: Date.now() });
    const speech = new Speech(voice, (s) => streamed && book.begin("omer", "michael", note, s));
    speech.add(text.split(" ").slice(0, words).join(" "));
    await tick();
    const offer = book.view("d").answers.find((a) => a.note === note);
    const first = (over = {}, meta = {}) => book.hold(message(note, `m-${note}`, over, meta)), over = () => book.over("omer", "michael", note);
    /** Its note, which is all there is, and the turn is over. */
    const land = (...a: Parameters<typeof first>) => [first(...a), over()][0];
    return { told, may, book, note, voice, text, speech, offer, id: offer?.id ?? "", first, over, land, state: () => book.view("d") };
  }
  const later = () => new Promise((r) => setTimeout(r, WAIT.claim + WAIT.margin + 200));

  it("offered with its first sound to the computer that asked, and to no other", async () => {
    const x = await begun();
    assert.equal(x.offer?.rate, 1000);
    assert.equal(x.book.streamOf("other", x.id), null);
    assert.equal(x.book.playing("other", x.id, 0), false);
  });
  it("heard to the end before or after it is in the thread: no alert, and the note is not offered", async () => {
    for (const first of ["heard", "landed"]) {
      const x = await begun();
      assert.ok(x.book.playing("d", x.id, 0));
      x.speech.finish(x.text);
      if (first === "heard") assert.ok(x.book.played("d", x.id, true));
      assert.equal(x.land(), true);
      assert.deepEqual(x.state().answers, []);
      if (first === "landed") assert.ok(x.book.played("d", x.id, true));
      await later();
      assert.deepEqual([x.told, x.state().answers], [[], []]);
    }
  });
  it("it could not be heard: the phone is told, once there is something to tell of", async () => {
    const x = await begun();
    x.book.playing("d", x.id, 0);
    assert.ok(x.book.played("d", x.id, false));
    await later();
    assert.deepEqual(x.told, []);
    assert.equal(x.land(), false, "it alerts like any other message");
  });
  it("nobody took it up: it is offered as a note when it lands, and the phone is told when nobody takes that", async () => {
    const x = await begun();
    x.speech.finish(x.text);
    assert.equal(x.land(), true);
    assert.deepEqual(x.state().answers, [{ id: `m-${x.note}`, note: x.note, sec: 10 }]);
    assert.ok(await until(() => x.told.length === 1, 1500));
  });
  it("playing when it lands, and then nothing more is heard of the computer: the phone is told", async () => {
    const x = await begun();
    x.book.playing("d", x.id, 0);
    x.land({}, { voiceDuration: 0.1 });
    assert.ok(await until(() => x.told.length === 1, 1500));
    assert.equal(x.book.played("d", x.id, true), false);
  });
  it("it broke off half way: the note is next, once, whichever of the two came first", async () => {
    for (const first of ["broke", "landed"]) {
      const x = await begun(5);
      x.book.playing("d", x.id, 0);
      x.voice.fail();
      x.speech.finish(x.text);
      if (first === "landed") x.land();
      assert.ok(x.book.broke("d", x.id, 0.5));
      if (first === "broke") {
        assert.deepEqual(x.state().answers, [], "not before there is a note");
        x.land();
      }
      assert.deepEqual(x.state().answers, [{ id: `m-${x.note}`, note: x.note, sec: 10 }]);
      assert.equal(x.book.mediaOf("d", `m-${x.note}`), `media-m-${x.note}`);
      assert.ok(x.book.playing("d", `m-${x.note}`, 0));
      assert.ok(x.book.played("d", `m-${x.note}`, true));
      await later();
      assert.deepEqual(x.told, []);
    }
  });
  it("the line broke after the last word: he heard it all, so there is nothing more to play and nothing to tell", async () => {
    for (const first of ["broke", "landed"]) {
      const x = await begun();
      x.book.playing("d", x.id, 0);
      x.speech.finish(x.text);
      await tick();
      if (first === "landed") x.land();
      x.book.broke("d", x.id, 1);
      if (first === "broke") assert.equal(x.land(), true);
      await later();
      assert.deepEqual([x.state().answers, x.told], [[], []]);
    }
  });
  it("it broke off and the answer lands as text alone (the voice is down): the phone is told", async () => {
    const x = await begun(5);
    x.book.playing("d", x.id, 0);
    x.voice.fail();
    x.speech.finish(x.text);
    x.book.broke("d", x.id, 0.5);
    assert.equal(x.land({ contentType: "text", media: undefined }), false);
    const y = await begun(5);
    y.book.playing("d", y.id, 0);
    y.voice.fail();
    y.speech.finish(y.text);
    assert.equal(y.land({ contentType: "text", media: undefined }), true, "still playing what there is");
    y.book.broke("d", y.id, 0.5);
    assert.ok(await until(() => y.told.length === 1, 1000));
  });
  it("a call or Shabbat begins: a claim is refused, what plays is told to stop, and the phone is told by the rules of that moment, once", async () => {
    const early = await begun(5);
    early.may.play = false;
    assert.equal(early.book.playing("d", early.id, 0), false, "not claimed yet");
    assert.deepEqual([early.voice.closed, early.state().answers, early.land()], [true, [], false], "no more of it is said, and it alerts when it lands");

    const plays = await begun(5);
    plays.book.playing("d", plays.id, 0);
    assert.equal(plays.book.still("d", plays.id), true);
    plays.may.play = false;
    assert.equal(plays.book.still("d", plays.id), false, "stops while it is being made");
    assert.deepEqual([plays.book.played("d", plays.id, true), plays.land()], [false, false]);

    const note = await begun();
    note.book.playing("d", note.id, 0);
    note.speech.finish(note.text);
    note.land();
    assert.equal(note.book.still("d", note.id), true, "the same name once it is in the thread");
    note.may.play = false;
    assert.equal(note.book.still("d", note.id), false);
    await later();
    assert.deepEqual(note.told, [`m-${note.note}`], "once");

    const lands = await begun();
    lands.book.playing("d", lands.id, 0);
    lands.may.play = false;
    assert.equal(lands.land(), false, "it lands during the call: an alert like any other");
    assert.equal(lands.book.still("d", lands.id), false);
    await later();
    assert.deepEqual([early.told, plays.told, lands.told], [[], [], []]);
  });
  it("one that waits its turn behind a long one keeps that time when it lands", async () => {
    const x = await begun();
    x.book.playing("d", x.id, 1.2);
    x.speech.finish(x.text);
    x.land({}, { voiceDuration: 0.1 });
    await new Promise((r) => setTimeout(r, 900));
    assert.deepEqual([x.told, x.book.still("d", x.id)], [[], true]);
    assert.ok(await until(() => x.told.length === 1, 1500), "and not for ever");
  });
  it("a note in parts is one answer: heard, broken off or not heard goes for all of it, and its time is that of all", async () => {
    const start = async (claim = true) => {
      const x = await begun(5);
      if (claim) x.book.playing("d", x.id, 0);
      x.first({}, { voiceDuration: 0.3 });
      // (p3 comes twice, and counts once.)
      assert.deepEqual(["p2", "p3", "p3"].map((p) => x.book.hold(message(x.note, `${p}-${x.note}`, {}, { voiceDuration: 0.3 }))), [true, true, true]);
      x.over();
      return x;
    };
    // (Each book also has the notes of the ones before it, from the disk.)
    const told = (x: Awaited<ReturnType<typeof begun>>) => x.told.filter((id) => id.endsWith(x.note));
    const note = (x: Awaited<ReturnType<typeof begun>>) => [{ id: `m-${x.note}`, note: x.note, sec: 0.3 + 0.3 + 0.3, parts: 3 }];
    const heard = await start();
    assert.deepEqual(heard.state().answers, []);
    heard.book.played("d", heard.id, true);
    const broke = await start();
    broke.book.broke("d", broke.id, 0.5);
    assert.deepEqual(broke.state().answers, note(broke));
    assert.deepEqual([0, 1, 2, 3].map((p) => broke.book.mediaOf("d", `m-${broke.note}.${p}`)), [`media-m-${broke.note}`, `media-p2-${broke.note}`, `media-p3-${broke.note}`, null]);
    broke.book.playing("d", `m-${broke.note}`, 0), broke.book.played("d", `m-${broke.note}`, true);
    const mute = await start();
    mute.book.played("d", mute.id, false);
    const nobody = await start(false);
    assert.deepEqual(nobody.state().answers, note(nobody));
    const slow = await start();
    slow.book.playing("d", slow.id, 0); // asked again right before it plays
    await new Promise((r) => setTimeout(r, 700));
    assert.deepEqual([told(slow), slow.book.still("d", slow.id)], [[], true], "all three together take 0.9 s");
    await later();
    assert.deepEqual([heard, broke, mute, nobody, slow].map(told), [[], [], [`m-${mute.note}`], [`m-${nobody.note}`], [`m-${slow.note}`]]);
    const early = await begun(5);
    early.book.playing("d", early.id, 0);
    early.book.played("d", early.id, false);
    assert.deepEqual([early.first(), early.book.hold(message(early.note, "p2")), early.state().answers], [false, true, []], "not heard before it landed: one alert, and the second part is not played alone");
  });
  it("the computer asks before the first part is there: it hears of the answer once all of it is, streamed before or not", async () => {
    for (const streamed of [true, false]) {
      const x = await begun(5, streamed), ids = () => x.told.filter((id) => id.endsWith(x.note));
      if (streamed) x.book.playing("d", x.id, 0), x.book.broke("d", x.id, 0.5);
      let got: Awaited<ReturnType<typeof x.book.next>> | undefined;
      void x.book.next("d", 2000).then((v) => (got = v));
      x.first({}, { voiceDuration: 1 });
      await tick();
      assert.equal(got, undefined, "not with its first part alone, and not that nothing comes");
      assert.equal(x.book.hold(message(x.note, `p2-${x.note}`, {}, { voiceDuration: 1 })), true);
      await tick();
      assert.equal(got, undefined);
      x.over();
      await tick();
      assert.deepEqual(got!.answers.filter((a) => a.note === x.note), [{ id: `m-${x.note}`, note: x.note, sec: 2, parts: 2 }]);
      assert.equal(x.book.hold(message(x.note, `late-${x.note}`)), true);
      assert.deepEqual(x.state().answers.filter((a) => a.note === x.note).map((a) => a.id), [`m-${x.note}`, `late-${x.note}`], "one after that was not in the offer: an answer of its own");
      x.book.playing("d", `m-${x.note}`, 0);
      x.book.played("d", `m-${x.note}`, true);
      await later();
      assert.deepEqual(ids(), [`late-${x.note}`]);
      const open = await begun(5, streamed);
      if (streamed) open.book.playing("d", open.id, 0), open.book.broke("d", open.id, 0.5);
      open.first();
      open.book.hold(message(open.note, `p2-${open.note}`));
      await later();
      assert.deepEqual([open.told.filter((id) => id.endsWith(open.note)), open.state().answers.filter((a) => a.note === open.note)], [[`m-${open.note}`], []], "a turn that never ends: the phone, once");
    }
  });
  it("a note in parts that never was a stream: one offer and one alert, also into a call", async () => {
    const start = async (play = true) => {
      const x = await begun(5, false);
      x.may.play = play;
      const held = [x.first({}, { voiceDuration: 0.3 }), ...["p2", "p3"].map((p) => x.book.hold(message(x.note, `${p}-${x.note}`, {}, { voiceDuration: 0.2 })))];
      x.over();
      return { held, id: `m-${x.note}`, offers: x.state().answers.filter((a) => a.note === x.note).map((a) => [a.id, a.parts]), mine: () => x.told.filter((id) => id.endsWith(x.note)) };
    };
    const nobody = await start(), call = await start(false);
    assert.deepEqual([nobody.held, nobody.offers, call.held, call.offers], [[true, true, true], [[nobody.id, 3]], [false, true, true], []]);
    await later();
    assert.deepEqual([nobody.mine(), call.mine()], [[nobody.id], []]);
  });
  it("every sound of it was heard and only word of its end was lost: heard, all its parts", async () => {
    const x = await begun();
    x.book.playing("d", x.id, 0);
    x.speech.finish(x.text);
    await tick();
    x.first();
    x.book.hold(message(x.note, `p2-${x.note}`));
    x.over();
    assert.ok(x.book.broke("d", x.id, 1));
    await later();
    assert.deepEqual([x.state().answers, x.told], [[], []]);
  });
  it("he had enough, or it could not be heard, while it is still written: nothing more is said or kept", async () => {
    for (const heard of [true, false]) {
      const x = await begun(5);
      x.book.playing("d", x.id, 0);
      x.book.played("d", x.id, heard);
      assert.ok(x.voice.closed);
      assert.deepEqual(await all(x.speech), { bytes: 0, end: "stop" });
    }
  });
  it("the same once it is in the thread and the voice still speaks", async () => {
    const x = await begun(5);
    x.book.playing("d", x.id, 0);
    assert.equal(x.land(), true);
    assert.equal(x.voice.closed, false);
    x.book.played("d", x.id, false);
    assert.ok(x.voice.closed);
    assert.ok(await until(() => x.told.length === 1, 1500));
  });
  it("offered as it is made and past its time: no more offered, whoever waits hears so, and the phone is told once it lands", async () => {
    const most = WAIT.most;
    WAIT.most = 150;
    try {
      for (const plays of [false, true]) {
        const x = await begun(5);
        if (plays) assert.ok(x.book.playing("d", x.id, 0));
        const from = Date.now(), polled = plays ? x.book.next("d", 5000) : until(() => !x.state().answers.length, 5000);
        await until(() => x.voice.closed, 2000);
        assert.ok(x.voice.closed && Date.now() - from < 1000, "the voice stops at that time, by itself");
        assert.deepEqual([x.state(), x.book.playing("d", x.id, 0)], [{ answers: [], waiting: [x.note] }, false]);
        assert.equal(x.land(), false, "it alerts like any other message");
        await polled;
      }
    } finally {
      WAIT.most = most;
    }
  });
  it("it was not the answer: gone from the offers, and the real one is offered", async () => {
    const x = await begun();
    x.book.playing("d", x.id, 0);
    x.speech.close("aside");
    x.book.aside(x.speech);
    assert.deepEqual([x.book.still("d", x.id), x.book.still("other", x.id), x.book.playing("d", x.id, 0)], [true, false, false], "what he has of it plays out");
    x.may.play = false;
    assert.equal(x.book.still("d", x.id), false, "but not into a call");
    x.may.play = true;
    assert.equal(x.book.played("d", x.id, true), false);
    assert.equal(x.land(), true);
    assert.deepEqual(x.state().answers.map((a) => a.id), [`m-${x.note}`]);
    x.book.playing("d", `m-${x.note}`, 0);
    x.book.played("d", `m-${x.note}`, true);
  });
  it("the turn ends without an answer: the sound stops and nothing is left waiting", async () => {
    const x = await begun();
    x.book.playing("d", x.id, 0);
    x.book.over("omer", "michael", x.note);
    assert.deepEqual([await all(x.speech), x.state()], [{ bytes: 0, end: "stop" }, { answers: [], waiting: [] }]);
  });
  it("more parts of an answer heard whole are heard; a file with it is not told of", async () => {
    const x = await begun();
    x.book.playing("d", x.id, 0);
    x.book.hold(message(x.note, `f-${x.note}`, { contentType: "file" }, { agentFiles: { by: "michael", note: x.note } }));
    x.speech.finish(x.text);
    x.book.played("d", x.id, true);
    assert.equal(x.first(), true);
    assert.equal(x.book.hold(message(x.note, `part2-${x.note}`)), true);
    await later();
    assert.deepEqual([x.told, x.state().answers], [[], []]);
  });
  it("a restart: one not yet in the thread is made anew, unless he heard it; one in the thread is played as its note", async () => {
    const half = await begun(5);
    half.book.playing("d", half.id, 0);
    const heard = await begun();
    heard.book.playing("d", heard.id, 0);
    heard.speech.finish(heard.text);
    heard.book.played("d", heard.id, true);
    const landed = await begun(5);
    landed.book.playing("d", landed.id, 0);
    landed.land();
    const told: string[] = [], next = new Aloud(async (id) => void told.push(id)), poll = async () => (await next.next("d", 0))!.answers;
    next.start();
    assert.equal(next.streamOf("d", half.id), null);
    assert.deepEqual([next.broke("d", half.id, 0.5), next.playing("d", half.id, 0)], [false, false]);
    assert.ok(next.broke("d", landed.id, 0.5), "in the thread: its note is next");
    assert.deepEqual((await poll()).map((a) => a.id), [`m-${landed.note}`]);
    assert.ok(next.wants("omer", "michael", half.note), "the answer made anew may be said");
    assert.ok(!next.wants("omer", "michael", heard.note));
    assert.equal(next.hold(message(heard.note, `again-${heard.note}`)), true, "no alert either");
    assert.ok(!(await poll()).some((a) => a.id === `again-${heard.note}`), "and not played a second time");
  });
});
