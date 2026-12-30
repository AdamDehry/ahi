import type { WordTimestamps } from "../voice-tts-stream.js";
import { stripAudioTags } from "../voice-tts-eleven.js";
import type { CallAudioOut, QuickLine } from "./turn-audio.js";

/* ============================================================
   mouth.ts — one call, one mouth (voice step 3, plan design item 3).

   Before this, every producer opened its own downlink straight onto the
   transport: the turn (its fast line, hold line, answer and check-ins ride
   one TurnAudioSequencer), a fixed line (a command reply, a status line, a
   backchannel), and on the phone its own lines (the opener, passphrase
   prompts, "Still with me?", the goodbye, an error said aloud). Nothing
   arbitrated between them:
     - on the app a second `voice-tts-start` resets the client's turn audio,
       so a fixed line sent while a reply was still PLAYING cut the reply's
       tail (synthesis had finished; playback had not);
     - on the phone two downlinks interleave their 20 ms frames into one
       Twilio stream: an error line said during a turn came out shredded.

   The mouth is the one way out. A producer asks for a LANE — a CallAudioOut
   with a turn id and a priority — and the mouth puts one lane ON AIR at a
   time. A lane that starts while another is audible waits, in priority order,
   until the one on air is done AND its audio has played out (by the same
   playout clock the echo window keeps), so nothing ever talks over anything:

     door    the line's own gate: the phone's passphrase prompts, goodbye
     turn    a turn's speech (fast line or hold, answer, check-ins in it)
     line    a fixed line with no model turn (commands, status, backchannel)
     notice  proactive and droppable ("Still with me?"): dropped if it would
             have to wait longer than its maxWaitMs

   A barge-in cancels by id (`cancel`): every lane opened before it, on air
   or waiting, is dead — nothing more of it leaves. The transport does its own
   physical cut (Twilio `clear`, the app's local stop); the mouth makes sure
   no producer can put audio back on top of it.

   ── What was PLAYED, not what was sent ────────────────────────────────────
   Each lane keeps its sentence starts (from the word timings), the last
   KEEP_SEC of its audio, and what the listener has acknowledged playing:
   the phone's marks (one every ACK_EVERY_SEC of audio), the app's own report
   when it comes back. When a door breaks mid-lane and the listener cannot
   vouch for the rest (Twilio's buffer dies with its stream; an app whose
   audio was suspended says so), the mouth re-says from the start of the
   sentence that was playing — ONCE, at that one unacknowledged boundary —
   before anything held behind it. When it cannot (too old to be kept, or
   already re-said once), Michael is told on his next turn what reached the owner
   (`takeDoorNote`), so he knows what was heard instead of guessing.
   ============================================================ */

export type MouthPriority = "door" | "turn" | "line" | "notice";
const RANK: Record<MouthPriority, number> = { door: 0, turn: 1, line: 2, notice: 3 };

/** Audio kept per lane for a re-say. */
export const KEEP_SEC = 30;
/** The phone asks Twilio to acknowledge playback this often (seconds of audio). */
export const ACK_EVERY_SEC = 1;
/** After the on-air lane's estimated playout end, before the next goes on air (network + jitter). */
export const AIR_GAP_MS = 150;
/** Audio a lane may hold while it waits for the air (a door shut for minutes must not queue minutes of speech). */
export const WAIT_HOLD_SEC = 30;
/** A door break with less than this unacknowledged is no loss worth re-saying. */
export const RESAY_MIN_LOST_SEC = 0.3;
/** The listener's count of a position on a lane and ours are rounded apart; within this (50 ms) they are taken as the same. */
const SAME_SEC = 0.05;
/** The app tells what it played a few times a second, and the telling takes a moment to get here. */
const TOLD_LATE_MS = 400;

export interface LaneOpts {
  /** The turn this speech belongs to (cancel by id). */
  turnId: string;
  priority?: MouthPriority;
  /** For the log only: "answer", "opener", "status"… */
  label?: string;
  /** notice lanes: dropped if not on air within this. */
  maxWaitMs?: number;
  /** The line's text when it is known up front and comes with no word timings (a fixed line). */
  text?: string;
}

/** What the transport needs to open a raw downlink for one lane. */
export interface LaneInfo {
  laneId: number;
  label: string;
}

export interface MouthDeps {
  /** The transport's raw downlink for one lane, opened when the lane goes on air. */
  open(info: LaneInfo): CallAudioOut;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => () => void;
  log?: (line: string) => void;
  /** For the log line (read when a line is written: a phone call learns its id late). */
  callId?: string | (() => string);
}

/** A re-say for the transport to send, before anything it held. */
export interface Resay {
  laneId: number;
  sampleRate: number;
  pcm: Buffer;
  fromSec: number;
  toSec: number;
  /** The lane had finished synthesis before the break: close the re-said audio too. */
  close: boolean;
}

type Op =
  | { k: "frame"; pcm: Buffer }
  | { k: "words"; wt: WordTimestamps }
  | { k: "done" }
  | { k: "filler"; text: string }
  | { k: "untimedText"; text: string }
  | { k: "quick"; line: QuickLine; onSent?: () => void };

const realSchedule = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

/** Letters and digits only: how a line and its spoken words are compared. */
const flat = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

class Lane implements CallAudioOut {
  state: "idle" | "waiting" | "air" | "over" | "dead" = "idle";
  sampleRate = 0;
  readonly ops: Op[] = [];
  raw: CallAudioOut | null = null;
  startedAt = 0;
  onAirAt = 0;
  /** Playout clock: when the audio sent so far finishes playing (ms epoch). */
  endsAt = 0;
  sentBytes = 0;
  doneSent = false;
  /** The producer said done (forwarded or still queued behind the air): nothing more is coming. */
  finished = false;
  /**
   * Where the lane's clock meets the wall. Each segment maps [sec0, sec1) of
   * the lane to playback starting at wall0; a new one opens wherever playback
   * had a gap (an underrun, a door). A re-said stretch is its own segment, so
   * its words were heard twice — both times count.
   */
  readonly segments: Array<{ sec0: number; wall0: number; sec1: number }> = [];

  /** The stream continues from `sec`, played from `wall`. */
  openSegment(sec: number, wall: number): void {
    const last = this.segments[this.segments.length - 1];
    if (last && last.sec1 === Number.POSITIVE_INFINITY) last.sec1 = Math.max(last.sec0, sec);
    this.segments.push({ sec0: sec, wall0: wall, sec1: Number.POSITIVE_INFINITY });
  }
  /** Sentence starts, seconds on the lane's clock (0 always). */
  readonly sentences: number[] = [0];
  readonly spoken: Array<{ word: string; start: number; end: number }> = [];
  /** The questions of this lane: each with all that was given to say before it, and how many words were here by then. */
  readonly asks: Array<{ id: number; want: string; given: string; words: number }> = [];
  /** All the voice was given to say here, in order, whether its sound or its timings are back yet or not. */
  private given = "";
  /** Words said with no timings (a fixed line, a filler): played somewhere while the lane was on air. */
  untimed = "";
  /** Where on this lane's clock the last filler begins. */
  private fillerAt = -1;
  /** Sentences playing whose timings have not come yet (untimedText), oldest first; each words op retires one. */
  readonly awaitingTimings: string[] = [];
  /** The kept tail of the lane's audio, and the byte offset where it begins. */
  kept: Buffer[] = [];
  keptBytes = 0;
  keptFrom = 0;
  /** Seconds of this lane the listener has acknowledged playing. */
  ackedSec = 0;
  /** What the app itself says it really played while there was a question here: from second `from` to `sec`, unbroken, told at `at`. */
  private readonly told: Array<{ from: number; sec: number; at: number }> = [];
  tell(from: number, sec: number): void {
    if (this.asks.length) this.told.push({ from, sec, at: this.mouth.now() });
  }
  /** When the app had told that it played all from `from` to `to` (ms), or null. */
  toldAt(from: number, to: number): number | null {
    return this.told.find((t) => t.from <= from + SAME_SEC && t.sec >= to - SAME_SEC)?.at ?? null;
  }
  resaid = false;
  cancelWait: (() => void) | null = null;

  /** Nothing of this lane is audible from now on (a cut, a broken door): no playout to wait for. */
  silence(now: number): void {
    this.endsAt = Math.min(this.endsAt, now);
    this.cutShort = true;
    // Words scheduled after this were never heard: they are not "played" for the echo rule.
    if (!this.cutAt || now < this.cutAt) this.cutAt = now;
  }
  /** When the listener stopped hearing this lane (ms), 0 if never cut. */
  cutAt = 0;
  /** Every time the listener threw away what it had of it, with the lane still on air (ms). */
  readonly cuts: number[] = [];
  /** Playback ended at `wall`, with `sent` seconds sent: what was to come after that was never heard. */
  endAt(wall: number, sent: number): void {
    const kept = this.segments.filter((g) => g.sec0 < sent && g.wall0 < wall);
    for (const g of kept) g.sec1 = Math.min(g.sec1, sent, g.sec0 + (wall - g.wall0) / 1000);
    this.segments.splice(0, this.segments.length, ...kept);
  }
  /** Where on this lane's clock the listener says it stopped playing, at a cut (the app knows it better than our clock). */
  playedTo = Number.POSITIVE_INFINITY;
  /** Set by silence(): the air is free at endsAt, with no jitter gap after it. */
  cutShort = false;

  constructor(
    readonly id: number,
    readonly turnId: string,
    readonly priority: MouthPriority,
    readonly label: string,
    readonly maxWaitMs: number,
    private readonly mouth: CallMouth,
  ) {}

  get bytesPerSec(): number {
    return this.sampleRate * 2;
  }
  sec(bytes: number): number {
    return this.bytesPerSec ? Math.floor(bytes / 2) / this.sampleRate : 0;
  }
  get sentSec(): number {
    return this.sec(this.sentBytes);
  }

  start(sampleRate: number): void {
    if (this.state !== "idle") return;
    this.sampleRate = sampleRate;
    this.startedAt = this.mouth.now();
    this.state = "waiting";
    this.mouth.wantsAir(this);
  }
  frame(pcm: Buffer): void {
    this.push({ k: "frame", pcm });
  }
  words(wt: WordTimestamps): void {
    this.push({ k: "words", wt });
  }
  done(): void {
    if (this.state !== "dead" && this.state !== "over") this.finished = true;
    this.push({ k: "done" });
  }
  filler(text: string): void {
    this.push({ k: "filler", text });
  }
  untimedText(text: string): void {
    this.push({ k: "untimedText", text });
  }
  handed(text: string): void {
    this.given += flat(stripAudioTags(text)); // "[laughs]" is not said
  }
  ask(id: number, line: string): void {
    const want = flat(line);
    this.asks.push({ id, want, given: this.given, words: this.ops.reduce((n, op) => n + (op.k === "words" ? op.wt.words.length : 0), this.spoken.length) });
    this.given += want;
  }
  quick(line: QuickLine, onSent?: () => void): void {
    this.push({ k: "quick", line, onSent });
  }

  /** Bytes of audio waiting in `ops`; past WAIT_HOLD_SEC the newest is dropped (and said so once). */
  private waitingBytes = 0;
  private waitDropped = false;

  private push(op: Op): void {
    if (this.state === "dead" || this.state === "over") {
      // A talker line cut by the barge-in that killed this lane, sent again by what he heard (turn-audio.ts
      // stopFiller): text, no audio, and the app (and the record) wait on it. Nothing else of it counts.
      if (op.k === "quick" && op.line.cut && this.raw) this.forward(op);
      return;
    }
    if (this.state === "air") return this.forward(op);
    // Past the wait cap the rest of the lane is gone, words included: never played, never echo evidence.
    if (this.waitDropped && (op.k === "frame" || op.k === "words")) return;
    if (op.k === "frame" && this.bytesPerSec) {
      if (this.waitingBytes + op.pcm.length > WAIT_HOLD_SEC * this.bytesPerSec) {
        if (!this.waitDropped) this.mouth.noteWaitDrop(this);
        this.waitDropped = true;
        return;
      }
      this.waitingBytes += op.pcm.length;
    }
    this.ops.push(op);
  }

  /** On air: everything queued, in order. */
  air(raw: CallAudioOut): void {
    this.raw = raw;
    this.state = "air";
    this.onAirAt = this.mouth.now();
    this.endsAt = this.onAirAt;
    raw.start(this.sampleRate, this.id);
    for (const op of this.ops.splice(0)) {
      if (this.state !== "air") return;
      this.forward(op);
    }
  }

  forward(op: Op): void {
    const raw = this.raw!;
    switch (op.k) {
      case "frame": {
        if (!op.pcm.length) return;
        const now = this.mouth.now();
        // A gap (synthesis slower than playback): the listener plays this frame late, and so its words.
        // The first one is where it begins at all: nothing was heard while the voice was still being made.
        // Behind a shut door nothing plays: what is held is placed when the door is back (reattached()).
        if (!this.mouth.shut) {
          if (!this.sentBytes) this.segments.length = 0;
          if (this.cutAt) this.endAt(this.cutAt, this.sentSec);
          // Measured from what the segments say, so that gaps too small to matter alone never add up to one that does.
          const last = this.segments[this.segments.length - 1], plays = Math.max(now, this.endsAt);
          if (!this.sentBytes || this.cutAt || !last || plays > last.wall0 + (this.sentSec - last.sec0) * 1000 + 1) this.openSegment(this.sentSec, plays);
          this.cutAt = 0; // its segments end there now
        }
        this.endsAt = Math.max(this.endsAt, now) + (op.pcm.length / this.bytesPerSec) * 1000;
        this.cutShort = false; // more of it after a cut plays from now, as any audio does
        this.keep(op.pcm);
        this.sentBytes += op.pcm.length;
        raw.frame(op.pcm);
        return;
      }
      case "words": {
        const { wt } = op;
        this.awaitingTimings.shift();
        for (let i = 0; i < wt.words.length; i++) {
          const start = wt.start[i] ?? 0;
          const prev = this.spoken[this.spoken.length - 1];
          if (prev && /[.!?…]["'”’)]*$/.test(prev.word) && start > this.sentences[this.sentences.length - 1]) this.sentences.push(start);
          this.spoken.push({ word: wt.words[i], start, end: Math.max(start, wt.end?.[i] ?? start) });
        }
        raw.words(wt);
        return;
      }
      case "filler":
        this.untimed = `${this.untimed} ${op.text}`.trim();
        this.fillerAt = this.sentSec;
        raw.filler?.(op.text);
        return;
      case "untimedText":
        // Heard, not shown: its timings follow, and each words op retires the oldest (a sentence
        // that sent its text always sends timings; Gemini fails a sentence only with no audio).
        this.awaitingTimings.push(op.text);
        return;
      case "quick":
        raw.quick?.(op.line);
        op.onSent?.();
        return;
      case "done":
        this.doneSent = true;
        raw.done();
        this.mouth.laneDone(this);
        return;
    }
  }

  private keep(pcm: Buffer): void {
    this.kept.push(pcm);
    this.keptBytes += pcm.length;
    const max = KEEP_SEC * this.bytesPerSec;
    while (this.kept.length > 1 && this.keptBytes - this.kept[0].length >= max) {
      this.keptBytes -= this.kept[0].length;
      this.keptFrom += this.kept[0].length;
      this.kept.shift();
    }
  }

  /** The kept audio from `fromSec` to what was sent; null if that part is no longer kept. */
  audioFrom(fromSec: number): Buffer | null {
    let from = Math.floor(fromSec * this.sampleRate) * 2;
    if (from < this.keptFrom) return null;
    from -= this.keptFrom;
    const all = Buffer.concat(this.kept);
    return from < all.length ? all.subarray(from) : null;
  }

  /** Every time the listener played second `sec` of this lane (ms) — twice for a re-said stretch. */
  wallsAt(sec: number): number[] {
    if (sec >= this.sentSec) return []; // never sent (or dropped): never played
    return this.segments.filter((g) => sec >= g.sec0 && sec < g.sec1).map((g) => g.wall0 + (sec - g.sec0) * 1000);
  }

  /** When its first sound played, null before that. */
  get soundAt(): number | null {
    return this.sentBytes ? (this.segments[0]?.wall0 ?? null) : null;
  }

  /**
   * More of it may have been heard after second `sec`, by `by`, than its timings tell: a sentence whose timings are still
   * to come, a filler (which has none), or text that was given to say and is in no timing yet (`placed` letters are).
   */
  unplacedAfter(sec: number, placed: number, by: number): boolean {
    if (this.sentSec <= sec || !(this.awaitingTimings.length || this.fillerAt >= sec - 0.25 || this.given.length > placed)) return false;
    const next = Math.min(sec + 0.02, this.sentSec - 0.001);
    return this.segments.some((g) => {
      const from = Math.max(g.sec0, next), t = g.wall0 + (from - g.sec0) * 1000;
      return from < Math.min(g.sec1, this.sentSec) && t < by && (!this.cutAt || t < this.cutAt);
    });
  }
  /** It went on sounding, before `by`, after the listener had thrown the rest of it away: whatever that was, it came after second `to` (ms). */
  soundedAfterCut(to: number, by: number): boolean {
    return this.cuts.some((c) => to <= c && this.segments.some((g) => g.wall0 >= c && g.wall0 < by && g.sec0 < this.sentSec));
  }

  /** When the last audio sent finishes playing, by the segments. */
  endWall(): number {
    const open = this.segments.find((g) => g.sec1 === Number.POSITIVE_INFINITY);
    if (open) return open.wall0 + Math.max(0, this.sentSec - open.sec0) * 1000;
    return Math.max(this.onAirAt, ...this.segments.map((g) => g.wall0 + (g.sec1 - g.sec0) * 1000));
  }

  /** When the listener had heard this word to its end (ms, the last time it was played), or null when they did not. */
  heardWord(w: { start: number; end: number }): { from: number; to: number } | null {
    // Timings can run a little past the audio; a word whose sound was never sent, or never began, was not heard.
    if (w.end > this.playedTo || this.sentSec < w.end - 0.25 || w.start >= this.sentSec) return null;
    const last = Math.min(w.end, this.sentSec), over = (w.end - last) * 1000;
    let heard: { from: number; to: number } | null = null;
    this.segments.forEach((g, i) => {
      if (w.start < g.sec0 || w.start >= g.sec1) return;
      // Its sound may go on in the next stretch, after a gap; where nothing goes on from there, its end was never played.
      let end: typeof g | undefined = g;
      while (end && last > end.sec1 + 0.001) { const at: number = end.sec1; end = this.segments.slice(++i).find((n) => Math.abs(n.sec0 - at) < 0.001); }
      if (!end) return;
      const to = end.wall0 + (last - end.sec0) * 1000 + over;
      if (!this.cutAt || to <= this.cutAt) heard = { from: g.wall0 + (w.start - g.sec0) * 1000, to };
    });
    return heard;
  }

  /** The words the listener heard by `sec` on this lane's clock. */
  heardBy(sec: number): string {
    return this.spoken
      .filter((w) => w.start < sec)
      .map((w) => w.word)
      .join(" ");
  }
}

export interface DoorReport {
  /**
   * The listener could not play what was in flight: Twilio's buffer died with
   * its stream; an app reports its audio was suspended or the page is new.
   * False = what was sent is (being) played — nothing to re-say.
   */
  lost: boolean;
  /** How far the listener played the lane on air at the break, if it says (the app). Else the acknowledged position. */
  heardSec?: number | null;
}

export class CallMouth {
  readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => () => void;
  private readonly log: (line: string) => void;
  private readonly lanes: Lane[] = [];
  private onAir: Lane | null = null;
  /** The last lane that went on air, whatever became of it. */
  private lastAir: Lane | null = null;
  /** The lane that was on air (or last on air) when the door broke. */
  private brokenAt: { lane: Lane; sentSec: number; doneSent: boolean; cutAt: number } | null = null;
  private doorNote: string | null = null;
  private nextId = 0;
  /** The door is shut: the lane on air keeps going (the transport holds it); nothing new goes on air until it is back. */
  private doorShut = false;
  private pumpTimer: (() => void) | null = null;
  private closed = false;
  get shut(): boolean {
    return this.doorShut;
  }

  constructor(private readonly deps: MouthDeps) {
    this.now = deps.now ?? Date.now;
    this.schedule = deps.schedule ?? realSchedule;
    this.log = deps.log ?? ((l) => console.log(l));
  }

  private get tag(): string {
    const id = typeof this.deps.callId === "function" ? this.deps.callId() : this.deps.callId;
    return `[mouth] ${id || "call"}`;
  }

  /** A lane for one piece of speech. Nothing is sent until it goes on air. */
  lane(opts: LaneOpts): CallAudioOut & { readonly laneId: number } {
    const lane = new Lane(++this.nextId, opts.turnId, opts.priority ?? "turn", opts.label ?? opts.priority ?? "turn", opts.maxWaitMs ?? 0, this);
    if (opts.text) lane.untimed = opts.text;
    if (this.closed) lane.state = "dead";
    this.lanes.push(lane);
    return Object.assign(lane, { laneId: lane.id });
  }

  /** Is anything audible right now (on air and not yet played out)? */
  get audible(): boolean {
    const a = this.onAir;
    return !!a && (!a.doneSent || this.now() < a.endsAt);
  }

  /** The air is free: a lane that starts now goes straight on air. */
  get free(): boolean {
    const a = this.onAir;
    if (this.doorShut) return false;
    return !a || a.state !== "air" || (a.doneSent && this.now() >= a.endsAt + (a.cutShort ? 0 : AIR_GAP_MS));
  }

  /** Lanes waiting for the air (for tests and the log). */
  get waiting(): number {
    return this.lanes.filter((l) => l.state === "waiting").length;
  }

  noteWaitDrop(lane: Lane): void {
    this.log(`${this.tag} ${lane.label} waited past ${WAIT_HOLD_SEC}s of audio for the air: the rest of it is dropped`);
  }

  wantsAir(lane: Lane): void {
    if (lane.priority === "turn") {
      // Turns run one at a time (the turn gate): a new turn's speech means the
      // one before is over. Its lane, if it never said done (a cancelled
      // synthesis never does), must not hold the air.
      for (const l of this.lanes) {
        if (l === lane || l.priority !== "turn" || l.turnId === lane.turnId || l.finished) continue;
        if (l.state !== "waiting" && l.state !== "air") continue;
        l.state = "dead";
        l.cancelWait?.();
        if (this.onAir === l) l.silence(this.now());
        this.log(`${this.tag} ${l.label} retired: turn ${lane.turnId} began`);
      }
    }
    if (lane.priority === "notice" && lane.maxWaitMs > 0) {
      lane.cancelWait = this.schedule(() => {
        if (lane.state !== "waiting") return;
        lane.state = "dead";
        this.log(`${this.tag} dropped ${lane.label}: waited ${lane.maxWaitMs}ms for the air`);
        this.prune();
      }, lane.maxWaitMs);
    }
    this.pump();
  }

  laneDone(lane: Lane): void {
    if (this.onAir !== lane) return;
    this.pump();
  }

  /** Put the next lane on air if the air is free; otherwise come back when it will be. */
  private pump(): void {
    this.pumpTimer?.();
    this.pumpTimer = null;
    if (this.closed) return;
    const a = this.onAir;
    // While the door is shut nothing is playing and the transport replays what it
    // holds back to back: a second lane now would be a second start the app
    // lets cut the first. The next lane waits for the door (reattached()).
    if (this.doorShut) return;
    if (a && a.state === "air") {
      if (!a.doneSent) return; // laneDone() pumps again
      // Still playing out on the listener's side: the next lane waits for its last sample.
      const wait = a.endsAt + (a.cutShort ? 0 : AIR_GAP_MS) - this.now();
      if (wait > 0) {
        if (this.lanes.some((l) => l.state === "waiting")) this.pumpTimer = this.schedule(() => this.pump(), wait);
        return;
      }
      a.state = "over";
    }
    this.onAir = null;
    const next = this.lanes
      .filter((l) => l.state === "waiting")
      .sort((x, y) => RANK[x.priority] - RANK[y.priority] || x.id - y.id)[0];
    if (next) {
      next.cancelWait?.();
      this.onAir = this.lastAir = next;
      const waited = this.now() - next.startedAt;
      if (waited >= 50) this.log(`${this.tag} ${next.label} (${next.priority}) on air after ${waited}ms`);
      next.air(this.deps.open({ laneId: next.id, label: next.label }));
    }
    this.prune();
  }

  /** Forget lanes nobody can ask about any more (keep the last few for acks and re-say). */
  private prune(): void {
    const keep = new Set<Lane>([...(this.onAir ? [this.onAir] : []), ...(this.brokenAt ? [this.brokenAt.lane] : [])]);
    const finished = this.lanes.filter((l) => (l.state === "over" || l.state === "dead") && !keep.has(l));
    // Nothing of a finished lane's queue will go out: let its audio and queued callbacks go.
    for (const l of this.lanes) if (l.state === "over" || l.state === "dead") l.ops.length = 0;
    for (const l of finished.slice(0, Math.max(0, finished.length - 3))) this.lanes.splice(this.lanes.indexOf(l), 1);
  }

  /**
   * Barge-in, supersede, hang-up: every lane opened so far — or only `turnId`'s —
   * stops. On air or waiting, nothing more of it leaves. Returns how many.
   */
  cancel(why: string, only?: { turnId?: string }): number {
    let n = 0;
    for (const l of this.lanes) {
      if (l.state === "dead" || l.state === "over") continue;
      if (only?.turnId !== undefined && l.turnId !== only.turnId) continue;
      if (l.state === "air" && l.doneSent && this.now() >= l.endsAt) {
        l.state = "over";
        continue;
      }
      l.state = "dead";
      l.cancelWait?.();
      n++;
    }
    if (this.onAir && this.onAir.state === "dead") {
      // The listener's playback was cut where it was: the playout clock ends now.
      this.onAir.silence(this.now());
    }
    if (n) this.log(`${this.tag} cancelled ${n} lane(s) (${why}${only?.turnId ? ` ${only.turnId}` : ""})`);
    this.pump();
    return n;
  }

  /**
   * The listener stopped what it had queued (the app does on `voice-thinking`:
   * a real turn is starting). The lane on air stays on air — more of it may
   * still come and will be played from now — but nothing of it is audible
   * any more, so nothing waits on its old playout end.
   */
  listenerCut(): void {
    const a = this.onAir;
    if (a && a.state === "air") {
      a.silence(this.now());
      a.cuts.push(this.now());
    }
    this.pump();
  }

  /**
   * The turn is over: nothing more of it will be said. A lane of it that
   * never said done (a synthesis that failed after its fast line played)
   * says it now, so it does not hold the air for whatever is next.
   */
  turnOver(turnId: string): void {
    for (const l of this.lanes) {
      if (l.turnId !== turnId || l.finished) continue;
      if (l.state !== "air" && l.state !== "waiting") continue;
      l.done();
    }
  }

  /** The listener confirmed playing lane `laneId` up to `sec`, with nothing left out since second `from` (a phone mark, an app report). */
  ack(laneId: number, sec: number, from = 0): void {
    const lane = this.lanes.find((l) => l.id === laneId);
    if (!lane) return;
    if (sec > lane.ackedSec) lane.ackedSec = sec;
    lane.tell(from, sec);
  }

  /** The door broke: what was on air, and how much of it had been sent, is the boundary to settle. */
  doorClosed(): void {
    const lane = this.onAir ?? null;
    // Nothing sent yet is a boundary too: all that is held for it is heard after the break.
    this.brokenAt = lane && { lane, sentSec: lane.sentSec, doneSent: lane.doneSent, cutAt: lane.cutAt };
    // Nothing is playing anywhere now. The lane on air may go on (the transport
    // holds it); no other goes on air until the door is back (pump()).
    if (lane && lane.state === "air") lane.silence(this.now());
    // Shut whatever was on air — or nothing: no lane goes on air until doorOpen().
    this.doorShut = true;
    this.pump();
  }

  /**
   * The door is back. Returns the re-say to send before anything held, or
   * null. At most once per lane; when a re-say is not possible, the next turn
   * is told what reached him (`takeDoorNote`).
   */
  reattached(report: DoorReport): Resay | null {
    const b = this.brokenAt;
    this.brokenAt = null;
    const resay = b ? this.settleBoundary(b, report) : null;
    // Lost: his audio died at the break, and what was sent before it ends there, and where the listener says it stopped: our
    // clock ran on while his sound stood still. So it is for the last speech he was sent, also when that is over or cancelled.
    const last = b?.lane ?? this.lastAir;
    // How far his clock ran is no word that the sound was there: frames that never arrived leave it running. So nothing is told of it (lineHeard).
    if (report.lost && last) {
      const sent = b?.sentSec ?? last.sentSec, heard = this.heardOf(last, sent, report);
      last.endAt(last.cutAt || Number.POSITIVE_INFINITY, sent - heard <= SAME_SEC ? sent : heard);
    }
    // The lane that was on air plays again from now: the re-say, then what was
    // held for it — the next lane waits for that, not for a clock that ran on
    // while the door was shut. Nothing new goes on air until doorOpen(), which
    // the transport calls once it has replayed what it held.
    const a = this.onAir;
    if (a && a.state === "air") {
      const mine = b && b.lane === a ? b : null, brokeAt = mine ? mine.sentSec : a.sentSec;
      const heldSec = Math.max(0, a.sentSec - brokeAt);
      const resaySec = resay ? resay.toSec - resay.fromSec : 0;
      // Not lost: it played on, unless he had cut it himself.
      if (!report.lost) a.endAt(mine?.cutAt || Number.POSITIVE_INFINITY, brokeAt);
      const now = report.lost ? this.now() : Math.max(this.now(), a.endWall());
      a.endsAt = now + (resaySec + heldSec) * 1000;
      a.cutShort = resaySec + heldSec === 0; // nothing to play out: no gap to wait
      // The re-said stretch is its own (heard again); the rest, all that was held, follows it.
      if (resay) a.segments.push({ sec0: resay.fromSec, wall0: now, sec1: resay.toSec });
      a.segments.push({ sec0: brokeAt, wall0: now + resaySec * 1000, sec1: Number.POSITIVE_INFINITY });
      // Heard again from now on: the cut no longer bounds it (the segments do).
      a.cutAt = 0;
    }
    return resay;
  }

  /** The transport has replayed what it held: the air is open again. Always call after reattached(). */
  doorOpen(): void {
    this.doorShut = false;
    this.pump();
  }

  /** How far the listener had heard a lane of which `sent` seconds were sent. */
  private heardOf = (lane: Lane, sent: number, report: DoorReport): number => Math.max(0, Math.min(sent, report.heardSec ?? lane.ackedSec));

  private settleBoundary(b: { lane: Lane; sentSec: number; doneSent: boolean }, report: DoorReport): Resay | null {
    if (!report.lost) return null;
    const { lane } = b;
    const heard = this.heardOf(lane, b.sentSec, report);
    if (b.sentSec - heard < RESAY_MIN_LOST_SEC) return null;
    const from = [...lane.sentences].reverse().find((s) => s <= heard) ?? 0;
    const pcm = lane.state !== "air" || lane.resaid ? null : lane.audioFrom(from);
    if (!pcm || !pcm.length) {
      const words = lane.heardBy(heard);
      this.doorNote = lane.spoken.length
        ? `(The call's audio dropped while you were speaking. He heard you up to: "${words.slice(-200)}" — the rest of that did not reach him.)`
        : "(The call's audio dropped while you were speaking; some of what you said did not reach him.)";
      this.log(`${this.tag} door: ${(b.sentSec - heard).toFixed(1)}s of ${lane.label} unheard, not re-said (${lane.state !== "air" ? "it was let go" : lane.resaid ? "already re-said once" : "no longer kept"}) — the next turn is told`);
      return null;
    }
    lane.resaid = true;
    const end = Math.min(pcm.length, Math.max(0, Math.round((b.sentSec - from) * lane.sampleRate) * 2));
    this.log(`${this.tag} door: re-saying ${lane.label} from ${from.toFixed(1)}s (heard ${heard.toFixed(1)}s of ${b.sentSec.toFixed(1)}s sent)`);
    return { laneId: lane.id, sampleRate: lane.sampleRate, pcm: pcm.subarray(0, end), fromSec: from, toSec: b.sentSec, close: b.doneSent };
  }

  /** What the next turn should be told about a door break (once), or null. */
  takeDoorNote(): string | null {
    const n = this.doorNote;
    this.doorNote = null;
    return n;
  }

  /**
   * The words played on this call within [atMs - backSec, atMs + aheadSec],
   * by the playout clock — what could be coming back through his mic at that
   * moment (the echo rule's window, voice/echo-rule.ts).
   */
  playedNear(atMs: number, backSec: number, aheadSec: number): string {
    const from = atMs - backSec * 1000;
    const to = atMs + aheadSec * 1000;
    const out: string[] = [];
    for (const l of this.lanes) {
      if (!l.raw) continue; // never on air
      // Untimed words (a fixed line, a filler) count if the lane was audible in the window at all.
      // Nothing after a cut was heard: a word he never heard cannot be echo (and must not eat his words).
      const heardTo = l.cutAt || Number.POSITIVE_INFINITY;
      const audibleTo = Math.min(l.endWall(), heardTo);
      // In the order they play (the verbatim echo rule reads order): a fixed line or filler, the
      // timed words, then the sentences still waiting for their timings, which always come after them.
      const audible = l.soundAt !== null && l.soundAt <= to && audibleTo >= from;
      if (audible && l.untimed) out.push(l.untimed);
      for (const w of l.spoken) {
        if (l.wallsAt(w.start).some((at) => at >= from && at <= to && at <= heardTo)) out.push(w.word);
      }
      if (audible) out.push(...l.awaitingTimings);
    }
    return out.join(" ");
  }

  /**
   * What the echo rule compares his words with, on every door: the words
   * played in the window, plus `replyText()` when speech with no words at all
   * was audible in it (a voice that sends none) — the same rule over the only
   * words there are.
   */
  echoText(atMs: number, backSec: number, aheadSec: number, replyText: () => string): string {
    const played = this.playedNear(atMs, backSec, aheadSec);
    return this.untimedSpeechNear(atMs, backSec, aheadSec) ? `${played} ${replyText()}` : played;
  }

  /** Speech with no word timings and no text was audible in the window (echoText's fallback case). */
  untimedSpeechNear(atMs: number, backSec: number, aheadSec: number): boolean {
    const from = atMs - backSec * 1000;
    const to = atMs + aheadSec * 1000;
    return this.lanes.some((l) => {
      if (!l.raw || l.spoken.length || l.untimed || l.awaitingTimings.length || l.soundAt === null) return false;
      const audibleTo = Math.min(l.endWall(), l.cutAt || Number.POSITIVE_INFINITY);
      return l.soundAt <= to && audibleTo >= from;
    });
  }

  /** The app's own word on how far it had played when he talked over the voice. Before `cancel`. */
  cutHeard(sec: number | undefined): void {
    if (this.onAir && sec !== undefined) this.onAir.playedTo = Math.min(this.onAir.playedTo, sec);
  }

  /**
   * When question `id` was heard: every word of it, by its own timings, to its end. Null when any of it was not (not
   * said yet, cut, its sound never came, or a voice that gives no timings). `after`: something else was, or may have been,
   * said on the call between its end and `by`. It is the saying it was handed over for, never the same words said for another:
   * a lane says things in the order it got them, so its place is right behind all that was given before it, and no word
   * that was here before it was asked is part of it. If any of that never came, its place is not known: not heard.
   * `some`: as much of it as was heard; `part` when that is not all of it.
   * All of this is by our clock. `untold`: the app has not said that it really played it, all of it.
   */
  lineHeard(id: number, by: number, some = false): { from: number; to: number; after: boolean; part?: boolean; untold?: boolean } | null {
    const l = this.lanes.find((x) => x.asks.some((a) => a.id === id)), ask = l?.asks.find((a) => a.id === id);
    if (!l?.raw || !ask?.want) return null;
    const ends: number[] = [];
    let all = "";
    for (const w of l.spoken) ends.push((all += flat(w.word)).length);
    const at = ask.given.length, end = at + ask.want.length;
    if (!all.startsWith(ask.given + ask.want) || at < (ends[ask.words - 1] ?? 0)) return null;
    const mine = l.spoken.filter((_, i) => ends[i] > at && (ends[i - 1] ?? 0) < end), heard = mine.map((w) => l.heardWord(w)).filter((h) => !!h), part = heard.length < mine.length;
    if (!heard.length || (part && !some)) return null;
    const told = l.toldAt(Math.min(...mine.map((w) => w.start)), Math.min(l.sentSec, Math.max(...mine.map((w) => w.end))));
    // Where the app was behind our clock, the question was over when it says so.
    const from = Math.min(...heard.map((h) => h.from)), to = Math.max(...heard.map((h) => h.to), some || told === null ? 0 : told - TOLD_LATE_MS);
    const after = l.soundedAfterCut(to, by) || l.unplacedAfter(Math.max(...mine.map((w) => w.end)), all.length, by) || this.lanes.some((x) => !!x.raw && ((x !== l && x.sentBytes > 0 && x.onAirAt >= to && x.onAirAt < by) || x.spoken.some((w) => !mine.includes(w) && x.wallsAt(w.start).some((t) => t >= to && t < by && (!x.cutAt || t < x.cutAt)))));
    return { from, to, after, ...(part ? { part } : {}), ...(told === null ? { untold: true } : {}) };
  }

  /** The call is over: nothing more leaves. */
  close(): void {
    this.cancel("call-ended");
    this.closed = true;
    this.pumpTimer?.();
  }
}

/* ── The call's mouth, by call id ───────────────────────────────────────────
   Transports own their call's mouth (they hold its doors); the call core in
   index.ts reaches it by id for a barge-in, a supersede and the door note. */
const mouths = new Map<string, CallMouth>();
export function registerMouth(callId: string, mouth: CallMouth): void {
  mouths.set(callId, mouth);
}
export function mouthFor(callId: string): CallMouth | null {
  return mouths.get(callId) ?? null;
}
export function forgetMouth(callId: string, mouth?: CallMouth): void {
  if (!mouth || mouths.get(callId) === mouth) mouths.delete(callId);
}
