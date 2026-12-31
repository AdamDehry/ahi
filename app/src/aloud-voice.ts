/**
 * An answer spoken at the computer that asked while it is still being made (aloud.ts says whose it is and what became of it).
 *
 * Its words go to the voice a call speaks with, sentence by sentence, as soon as it is likely that they ARE the answer:
 * once it is finished, or once more is written than a line like "Let me check." before a tool. The voice note in the
 * conversation is made as always, on its own path; its words are the measure. What is said here is a beginning of them,
 * or it ends, and the note is heard.
 */
import type { BotConfig } from "./config.js";
import { placeChunk } from "./dashboard-turns.js";
import { formatForVoice } from "./voice-format.js";
import { logSpokenLive } from "./voice-out.js";
import { stripAudioTags } from "./voice-tts-eleven.js";
import type { CallTtsStream } from "./voice-tts-stream.js";
import { callTtsProviderFor, createCallTtsStream } from "./voice/call-tts.js";
import { sayText } from "./voice/say-text.js";
import { sentenceEnds, splitSentences } from "./voice/speech-boundary.js";

/** How a stream ends: all of it; it broke off, so the note is heard; it was not the answer after all; nothing more is wanted. */
export type SpeechEnd = "whole" | "cut" | "aside" | "stop";

/** This much of a message is written before it is taken to be the answer. */
const AHEAD = 200;
/** Sentences go to the voice in pieces up to this long, the first one alone. */
const PIECE = 300;
const BYTES_MAX = 64 * 1024 * 1024, PART = 32 * 1024;
export const PATIENCE = { /** No sound from the voice for this long: it broke off. */ voice: 15_000, /** So that no proxy takes the stream for dead. */ beat: 10_000, /** From its first moment, whatever happens: a turn may hang. */ life: 15 * 60_000 };
/** What is said for these depends on what comes after them, so it waits for the whole answer. */
const WAITS = /\[\[|`|\||https?:|\]\(|^\W*(?:sources?|references?|links?|citations?|further reading|read more|useful links|מקורות|קישורים)\b/im;

/** One stretch of sound, kept from its first byte so that a computer that lost the connection goes on where it was. */
export class Speech {
  private parts: Buffer[] = [];
  private bytes = 0;
  private end: SpeechEnd | null = null;
  private isAllThere = false;
  private readonly waiting = new Set<() => void>();
  private watch: NodeJS.Timeout | null = null;
  private readonly life = setTimeout(() => this.drop("cut"), PATIENCE.life).unref();
  /** Connected: until then words would be lost. */
  private readonly up: Promise<void>;
  said = "";

  /** `begins`: there is sound. False = nobody wants it. */
  constructor(private readonly voice: CallTtsStream, private readonly begins: (s: Speech) => boolean, private readonly spent: (chars: number) => void = () => {}) {
    voice.on({
      onAudio: (pcm) => this.guard(() => this.sound(pcm)),
      onDone: () => this.close("whole"),
      onError: (err) => this.fault(err),
    });
    this.up = (async () => voice.connect())().then(() => void (this.over || voice.beginTurn())).catch((err) => this.fault(err));
  }
  private tell(what: () => void): void {
    void this.up.then(() => this.over || this.guard(what));
  }
  private guard(what: () => void): void {
    try {
      what();
    } catch (err) {
      this.fault(err);
    }
  }
  /** The voice is gone: the note is heard. */
  private fault(err: unknown): void {
    if (!this.over) console.warn(`[aloud] the voice broke off, the note is heard: ${this.voice.provider}, ${kindOf(err)}`);
    this.close("cut");
  }
  get rate(): number {
    return this.voice.sampleRate;
  }
  get over(): boolean {
    return this.end !== null;
  }

  /** The next words of the answer. */
  add(text: string): void {
    if (this.over || !text) return;
    let piece = "", at = this.said.length;
    const say = () => {
      const lineStart = at === 0 || this.said[at - 1] === "\n";
      this.said += piece;
      at = this.said.length;
      const words = sayText(piece, { lineStart });
      if (words.trim()) this.tell(() => this.voice.speakPiece(words, "punct"));
      piece = "";
    };
    for (const s of splitSentences(text)) {
      if (piece && piece.length + s.length > PIECE) say();
      piece += s;
      if (!this.said.trim() && piece.trim()) say();
    }
    say();
    this.patience();
  }
  /** These are all its words. */
  finish(all: string): void {
    if (!stripAudioTags(all).trim()) return this.close("stop");
    // Not what was said so far.
    if (!all.startsWith(this.said)) return this.close("cut");
    if (this.over) return;
    this.isAllThere = true;
    this.add(all.slice(this.said.length));
    this.tell(() => this.voice.endTurn());
    this.patience();
  }
  close(end: SpeechEnd): void {
    if (this.over) return;
    this.end = end;
    if (this.watch) clearTimeout(this.watch);
    // Each by itself: the voice is closed whatever becomes of the books.
    for (const what of [() => this.voice.close(), () => this.spent(this.voice.charsSent)]) {
      try {
        what();
      } catch (err) {
        console.warn(`[aloud] at the end of what was said: ${this.voice.provider}, ${kindOf(err)}`);
      }
    }
    this.wake();
  }
  /** Nobody hears any more of it, or its time is up: the sound goes, and whoever still asks for it hears that it ended like this. */
  drop(end: SpeechEnd = "stop"): void {
    clearTimeout(this.life);
    this.close(end);
    this.end = end;
    this.parts = [];
  }
  /** Of all of it, in seconds, once it is all here. */
  get length(): number | undefined {
    return this.end === "whole" ? this.bytes / 2 / this.rate : undefined;
  }
  /** The sound from byte `from` on, as it is made, and then how it ended. Null = still here, nothing new. */
  async *read(from: number, gone: AbortSignal): AsyncGenerator<Buffer | SpeechEnd | null> {
    for (let i = 0, start = 0; !gone.aborted; ) {
      const part = this.parts[i];
      if (part) {
        if (start + part.length > from) yield part.subarray(Math.max(0, from - start));
        start += part.length;
        i++;
      } else if (this.end) return yield this.end;
      else if (!(await this.more(gone))) yield null;
    }
  }

  private sound(pcm: Buffer): void {
    if (this.over || !pcm.length) return;
    if (!this.bytes && !this.begins(this)) return this.close("stop");
    for (let i = 0; i < pcm.length; i += PART) this.parts.push(pcm.subarray(i, i + PART));
    this.bytes += pcm.length;
    this.patience();
    this.wake();
    if (this.bytes > BYTES_MAX) this.close("cut");
  }
  private patience(): void {
    if (this.watch) clearTimeout(this.watch);
    if (this.over || !this.isAllThere) return; // still being written: a turn may think for minutes
    this.watch = setTimeout(() => this.close("cut"), PATIENCE.voice);
    this.watch.unref();
  }
  private wake(): void {
    for (const go of [...this.waiting]) go();
  }
  private more(gone: AbortSignal): Promise<boolean> {
    return new Promise((done) => {
      const end = (news: boolean) => {
        clearTimeout(timer);
        gone.removeEventListener("abort", woken);
        this.waiting.delete(woken);
        done(news);
      };
      const woken = () => end(true), timer = setTimeout(() => end(false), PATIENCE.beat);
      this.waiting.add(woken);
      gone.addEventListener("abort", woken);
    });
  }
}

/** What went wrong, in words of ours: the voice service's own may hold an address, a key or the answer. */
function kindOf(err: unknown): string {
  const said = String((err as Error)?.message ?? ""), code = /\b[45]\d\d\b/.exec(said)?.[0];
  return `${/time.?out|abort|no audio/i.test(said) ? "too slow" : /connect|socket|ECONN|fetch/i.test(said) ? "connection" : "error"}${code ? ` ${code}` : ""}`;
}

/** The off switch. */
export const aloudLive = (): boolean => process.env.ALOUD_LIVE !== "off";
type VoiceMaker = (bot: BotConfig) => CallTtsStream | null;
/** Only where a call speaks with the voice the notes have: an agent has one voice. */
const callVoice: VoiceMaker = (bot) => (callTtsProviderFor(bot) === bot.ttsProvider ? createCallTtsStream(bot, undefined, "aloud") : null);
let makeVoice = callVoice;
export function __setLiveVoiceForTests(fn: VoiceMaker | null): void {
  makeVoice = fn ?? callVoice;
}

/** The computer that asked, and what is written down about it (aloud.ts). */
export interface Listener {
  /** Somebody is there to hear it now. */
  wants(): boolean;
  /** The first sound is here. False = not to be heard after all. */
  begins(s: Speech): boolean;
  /** It was not the answer. */
  aside(s: Speech): void;
}
/** One turn's answer on its way to the computer that asked. Whatever goes wrong here, the turn and its note go on. */
export class SpokenAnswer {
  private text = "";
  /** Where the message being written begins. */
  private from = 0;
  private speech: Speech | null = null;
  private finished = false;

  constructor(private readonly bot: BotConfig, private readonly to: Listener) {}

  /** The agent begins to think: the voice is connected meanwhile. */
  warm(): void {
    this.safely(() => this.ready());
  }
  hear(e: Record<string, unknown>): void {
    if (this.finished) return;
    this.safely(() => {
      if (e.type === "stream-start") this.restart(0);
      else if (e.type === "stream-tool-use") this.restart(this.text.length);
      else if (e.type === "stream-chunk" && typeof e.chunk === "string") {
        this.text = placeChunk(this.text, e.chunk, typeof e.at === "number" ? e.at : this.text.length);
        this.ahead();
      }
    });
  }
  /** `words` = what the voice note says, all of it. */
  finish(words: string): void {
    if (this.finished) return;
    this.finished = true;
    this.safely(() => (this.ready(), this.speech?.finish(words)));
  }
  /** The turn is over. Without an answer in words, nothing more is said. */
  close(): void {
    if (!this.finished) this.speech?.close("stop");
    this.finished = true;
  }

  private safely(what: () => void): void {
    try {
      what();
    } catch (err) {
      console.warn(`[aloud] not said as it is made: ${kindOf(err)}`);
      this.finished = true;
      this.speech?.close("cut");
    }
  }
  private ready(): void {
    if (!this.speech && this.to.wants()) this.speech = this.open();
  }
  /** What was written so far was on the way to the answer, not the answer. */
  private restart(from: number): void {
    if (from === 0) this.text = "";
    this.from = from;
    if (!this.speech?.said) return;
    this.speech.close("aside");
    this.to.aside(this.speech);
    this.speech = null;
    this.ready();
  }
  private ahead(): void {
    if (this.speech?.over) return;
    const now = this.text.slice(this.from).trimStart();
    if (now.length < AHEAD || WAITS.test(now)) return;
    // A number that ends the text may open the next line of a list.
    const cut = sentenceEnds(now).filter((at) => !/(?:^|\n)\s*\d+\.\s*$/.test(now.slice(0, at))).at(-1);
    if (!cut) return;
    const words = formatForVoice(now.slice(0, cut)).speakable, said = this.speech?.said ?? "";
    // A mark still open (** or [) is other text once it closes.
    if (words.length <= said.length || !words.startsWith(said) || /[*#]|(?<!\w)_|_(?!\w)|\[[^\]]*$|\]$/.test(words)) return;
    this.ready();
    this.speech?.add(words.slice(said.length));
  }
  private open(): Speech | null {
    const voice = makeVoice(this.bot);
    return voice && new Speech(voice, (s) => this.to.begins(s), (chars) => logSpokenLive(this.bot, voice, chars));
  }
}
