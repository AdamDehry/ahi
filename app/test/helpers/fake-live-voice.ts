import type { CallTtsStream, VoiceTtsStreamHandlers } from "../../src/voice-tts-stream.js";

/** A voice that says every word in a tenth of a second: 200 bytes each at 1000 samples a second. */
export class FakeVoice implements CallTtsStream {
  readonly provider = "elevenlabs" as const;
  readonly activeModel = "stand-in";
  readonly sampleRate = 1000;
  charsSent = 0;
  closed = false;
  ready = false;
  readonly pieces: string[] = [];
  private words = 0;
  private to: VoiceTtsStreamHandlers = {};
  constructor(private readonly is: { connectMs?: number; connectFails?: boolean; mute?: boolean; failAfter?: number } = {}) {}
  on(handlers: VoiceTtsStreamHandlers): void {
    this.to = handlers;
  }
  async connect(): Promise<void> {
    if (this.is.connectMs) await new Promise((r) => setTimeout(r, this.is.connectMs));
    if (this.is.connectFails) throw new Error("stand-in: no connection");
    this.ready = true;
  }
  beginTurn(): string {
    return "turn";
  }
  /** Like the real ones, it drops what comes before it is connected. */
  speakPiece(text: string): void {
    if (!this.ready || this.closed) return;
    this.pieces.push(text);
    this.charsSent += text.length;
    for (const word of text.split(/\s+/).filter(Boolean)) {
      if (this.is.mute || this.closed) return;
      if (this.words === this.is.failAfter) return this.fail();
      this.words++;
      this.to.onAudio?.(Buffer.alloc(200, this.words % 256), "turn");
    }
  }
  endTurn(): void {
    if (!this.is.mute && !this.closed) this.to.onDone?.("turn");
  }
  fail(): void {
    this.to.onError?.(new Error("stand-in: broke off"));
  }
  cancel(): void {}
  close(): void {
    this.closed = true;
  }
}
export const texts = (v: FakeVoice): string => v.pieces.join(" ");
export async function until(pred: () => boolean, ms = 3000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) if (pred()) return true;
  return pred();
}
