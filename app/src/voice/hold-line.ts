/* ============================================================
   hold-line.ts — "One sec.", the bottom rung of the answer ladder.

   The fast gate (front-gate.ts) buys the main brain a second with a line of
   its own. The gate's line often fails its checker, and a rejected line meant NOTHING was said until the answer — 5–13 s
   of silence. So: a short neutral line, rendered once per voice ahead of
   time, played at the hold point when nothing else has started.

   ── When ───
   "One sec." at 1.4 s is the default, for the quick lookup mid-conversation,
   when nothing above it on the ladder has
   claimed the turn (answer-ladder.ts owns the decision):
     1. the fast layer's instant answer wins (and cancels this line if it
        claims the turn first, within ~3 s);
     2. a contextual line only when the main answer is 10 s+ away;
     3. this line at 1.4 s;
     4. never two holding sounds, never a filler AND "One sec.".
   The 1.4 s is counted from his end of speech (answer-ladder.ts, "The clock").

   Never on a bare greeting, yes/no or thanks (front-gate.ts needsWork): there
   the fast voice's reply may be the whole answer, and "One sec." before
   "Morning." is worse than a beat of quiet.

   CALL_HOLD_MS     the hold point, ms after his speech ended (default 1400,
                    4000 = as late as the ElevenLabs call; 0 = off)
   CALL_HOLD_LINES  the lines, "|"-separated (default "One sec.")

   ── Talker first ─────────
   With CALL_TALKER=on the talker claims nearly every turn, so this line
   plays only when the talker itself was late or said nothing. When it
   does, it comes from a pool of short varied lines (TALKER_HOLD_LINES),
   least recently said first, so none repeats until the rest have been
   said. CALL_HOLD_LINES still overrides. The talker off: "One sec." alone.
   ============================================================ */

/** Picked after a test call (over step 3's 4 s). */
export const HOLD_MS_DEFAULT = 1_400;
export const HOLD_LINES_DEFAULT = ["One sec."];
/** The pool when the talker is on: short, neutral, none of them an answer or a promise. */
export const TALKER_HOLD_LINES = [
  "One sec.", "Hang on.", "Give me a moment.", "Bear with me.", "Just a second.", "Let me think.", "One moment.",
  "Hold that thought.", "Okay, a moment.", "Right, give me a beat.", "Stay with me.", "Let me see.", "Just a moment.",
  "Bear with me a second.", "Hmm, one moment.", "Give me a second.",
];

export function holdMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.CALL_HOLD_MS;
  if (raw === undefined || raw.trim() === "") return HOLD_MS_DEFAULT;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : HOLD_MS_DEFAULT;
}

export function holdLines(env: NodeJS.ProcessEnv = process.env, talker = false): string[] {
  const lines = (env.CALL_HOLD_LINES ?? "")
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  return lines.length ? lines : [...(talker ? TALKER_HOLD_LINES : HOLD_LINES_DEFAULT)];
}

export interface HoldLine {
  text: string;
  pcm: Buffer;
}

/**
 * The rendered hold lines for one voice (bot + provider + model), shared by
 * every call that speaks in it: rendered once per process, on first use.
 * A line that failed to render is retried on the next warm().
 */
export class HoldLineBank {
  private readonly ready = new Map<string, Buffer>();
  private readonly pending = new Set<string>();
  /** When each line was last said (a counter, not a clock): the least recent goes next (`leastRecent`). */
  private readonly saidAt = new Map<string, number>();
  private said = 0;
  private last: string | null = null;

  constructor(
    private readonly render: (text: string) => Promise<Buffer>,
    private readonly lines: readonly string[] = HOLD_LINES_DEFAULT,
    private readonly log: (line: string) => void = () => {},
    /** The talker's pool: least recently said first. Off (the default, the talker off): never the line said last, as before. */
    private readonly leastRecent = false,
  ) {}

  warm(): void {
    for (const text of this.lines) {
      if (this.ready.has(text) || this.pending.has(text)) continue;
      this.pending.add(text);
      this.render(text).then(
        (pcm) => {
          this.pending.delete(text);
          if (pcm.length >= 2) this.ready.set(text, pcm);
        },
        (err: Error) => {
          this.pending.delete(text);
          this.log(`[hold] could not render a hold line: ${err.message}`);
        },
      );
    }
  }

  /**
   * The next line to say, null when none is rendered yet. With `leastRecent`
   * (the talker's pool): the rendered line said least recently, so none
   * repeats until every other one has been said. Without it: never the one
   * said last, when there is a choice (unchanged behaviour with the talker off).
   */
  next(): HoldLine | null {
    const all = this.lines.filter((t) => this.ready.has(t));
    if (!all.length) return null;
    const pick = this.leastRecent
      ? all.reduce((a, b) => ((this.saidAt.get(b) ?? -1) < (this.saidAt.get(a) ?? -1) ? b : a))
      : (all.find((t) => t !== this.last) ?? all[0]);
    this.saidAt.set(pick, ++this.said);
    this.last = pick;
    return { text: pick, pcm: this.ready.get(pick)! };
  }
}
