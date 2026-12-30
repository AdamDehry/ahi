import type { Step } from "./app-next/shapes.js";
import type { Steps } from "./app-next/steps.js";

/** One app turn the gateway is holding for a user: waiting behind another in its lane, or with the agent now. */
export interface LiveTurn {
  userId: string;
  bot: string;
  messageId: string | null;
  clientMessageId: string | null;
  state: "queued" | "running";
}

interface QueuedTurn {
  run: (signal: AbortSignal) => Promise<any>;
  resolve: (value: any) => void;
  reject: (error: unknown) => void;
  live: LiveTurn | null;
  onState?: (turn: LiveTurn) => void;
  canSteer?: () => boolean;
}

interface TurnLane {
  active: AbortController | null;
  /** The running turn may be steered (false while a voice note's words are not in yet). */
  activeCanSteer?: () => boolean;
  queue: QueuedTurn[];
}

const lanes = new Map<string, TurnLane>();
const liveTurns = new Set<LiveTurn>();

function turnKey(userId: string, botName: string): string {
  return `${userId}:${botName.toLowerCase()}`;
}

/** The turns the gateway holds for this user right now (what a reconnecting app is told). */
export function liveTurnsFor(userId: string): LiveTurn[] {
  return [...liveTurns].filter((t) => t.userId === userId);
}

/**
 * Run a turn in the user's per-agent lane, one at a time. `track` names the message the turn answers:
 * it is then listed by liveTurnsFor, and `onState` hears "queued" (only when it has to wait) and "running".
 */
export function runDashboardTurn<T>(
  userId: string,
  botName: string,
  run: (signal: AbortSignal) => Promise<T>,
  track?: { messageId: string | null; clientMessageId: string | null; onState?: (turn: LiveTurn) => void; canSteer?: () => boolean },
): Promise<T> {
  const key = turnKey(userId, botName);
  const lane = lanes.get(key) ?? { active: null, queue: [] };
  lanes.set(key, lane);

  const live: LiveTurn | null = track ? { userId, bot: botName, messageId: track.messageId, clientMessageId: track.clientMessageId, state: "queued" } : null;
  if (live) {
    liveTurns.add(live);
    if (lane.active) track?.onState?.(live);
  }
  const promise = new Promise<T>((resolve, reject) => {
    lane.queue.push({ run, resolve, reject, live, onState: track?.onState, canSteer: track?.canSteer });
  });
  pumpLane(key, lane);
  return promise;
}

function pumpLane(key: string, lane: TurnLane): void {
  if (lane.active || lane.queue.length === 0) return;
  const job = lane.queue.shift()!;
  const controller = new AbortController();
  lane.active = controller;
  lane.activeCanSteer = job.canSteer;
  if (job.live) {
    job.live.state = "running";
    job.onState?.(job.live);
  }
  // Off the list before the caller hears the outcome, so the list never names a finished turn.
  const settle = <A>(pass: (a: A) => void) => (a: A) => {
    if (job.live) liveTurns.delete(job.live);
    pass(a);
  };
  void job.run(controller.signal).then(settle(job.resolve), settle(job.reject)).finally(() => {
    if (lane.active === controller) lane.active = null;
    if (!lane.active && lane.queue.length === 0) lanes.delete(key);
    else pumpLane(key, lane);
  });
}

export function stopDashboardTurn(userId: string, botName: string): boolean {
  const key = turnKey(userId, botName);
  const lane = lanes.get(key);
  if (!lane?.active) return false;
  lane.active.abort("manual_cancel");
  for (const job of lane.queue.splice(0)) {
    if (job.live) liveTurns.delete(job.live);
    job.reject(new Error("AbortError: queued turn cancelled"));
  }
  return true;
}

export function steerDashboardTurn(userId: string, botName: string): boolean {
  const lane = lanes.get(turnKey(userId, botName));
  if (!lane?.active || lane.queue.length === 0) return false;
  // A voice note whose words are not in yet has nothing to steer away from: cutting it here would drop
  // the note unanswered. Not steered; the queued message simply goes after it.
  if (lane.activeCanSteer && !lane.activeCanSteer()) return false;
  lane.active.abort("steered");
  return true;
}

export function isManualTurnCancel(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /AbortError|aborted by signal/i.test(message);
}

/**
 * The reply an agent is writing right now, as an app would be showing it: kept so that an app which was
 * closed, in the background or reconnecting gets the text so far and the true status, and then carries on
 * live. It is held from the stream's start until the turn is over (a spoken reply lands seconds after its
 * text is finished), in memory only, and only its owner is ever sent it.
 */
export interface LiveReply {
  userId: string;
  bot: string;
  streamId: string;
  messageId: string | null;
  clientMessageId: string | null;
  text: string;
  tools: string[];
  /** Where the current assistant message starts inside `text` (moves on at each tool call). */
  messageStart: number;
  done: boolean;
  /** What it did on the way so far (app-next/steps.ts). */
  steps: Step[];
}

const liveReplies = new Set<LiveReply>();

export function liveRepliesFor(userId: string): LiveReply[] {
  return [...liveReplies].filter((r) => r.userId === userId);
}

/**
 * Follow one turn's stream events. `note` returns the event to send on: a chunk gains `at`, the place in
 * the text where it belongs. An app that knows `at` WRITES the chunk there instead of adding it to the
 * end, so a chunk that comes twice changes nothing, and text restored after a reconnect continues
 * without a seam.
 *
 * A piece of a message being written always goes at the end: two pieces with the same text ("ha", "ha")
 * are two pieces. Only a FINISHED block, which the stream marks as such where it is made (`block`,
 * claude-invoke.ts), can be a repeat. The same block again (same id) goes where it already is. A block
 * seen for the first time goes over its own pieces if those were just written and no block has claimed
 * them yet; otherwise it is new text and goes at the end. It is never compared with anything earlier:
 * three different blocks that each say "ha" are "hahaha".
 */
export function placeChunk(text: string, chunk: string, at: number): string {
  return text.slice(0, at) + chunk + text.slice(at + chunk.length);
}

export function followReply(userId: string, bot: string, answers: { messageId: string | null; clientMessageId: string | null }, steps?: Steps): { note<E extends Record<string, unknown>>(event: E): E; end(): void } {
  let reply: LiveReply | null = null;
  /** Where the pieces no finished block has claimed yet begin; null when there are none. */
  let piecesFrom: number | null = null;
  const blocks = new Map<string, number>();
  const drop = () => {
    if (reply) liveReplies.delete(reply);
    reply = null;
  };
  return {
    note(event) {
      switch (event.type) {
        case "stream-start":
          drop();
          reply = { userId, bot, streamId: String(event.streamId), messageId: answers.messageId, clientMessageId: answers.clientMessageId, text: "", tools: [], messageStart: 0, done: false, steps: steps?.all() ?? [] };
          piecesFrom = null;
          blocks.clear();
          liveReplies.add(reply);
          // Whose answer it is, so that no app has to guess.
          return { ...event, messageId: answers.messageId, clientMessageId: answers.clientMessageId };
        case "stream-chunk": {
          const chunk = typeof event.chunk === "string" ? event.chunk : "";
          if (!reply || !chunk) return event;
          const block = typeof event.block === "string" ? event.block : null;
          let at = reply.text.length;
          if (block) {
            const before = blocks.get(block);
            if (before !== undefined) at = before;
            else if (piecesFrom !== null && reply.text.startsWith(chunk, piecesFrom)) {
              at = piecesFrom;
              piecesFrom = at + chunk.length < reply.text.length ? at + chunk.length : null; // the next block's pieces, if any
            } else piecesFrom = null; // new text: whatever pieces there were are not this message's
            blocks.set(block, at);
          } else if (piecesFrom === null) piecesFrom = at;
          reply.text = placeChunk(reply.text, chunk, at);
          return { ...event, at };
        }
        case "stream-tool-use":
          if (reply) {
            steps?.said(reply.text.slice(reply.messageStart));
            reply.messageStart = reply.text.length;
            piecesFrom = null;
            const tool = String(event.toolName ?? "tool");
            if (!reply.tools.includes(tool)) reply.tools.push(tool);
          }
          return event;
        case "stream-end":
          if (reply) {
            reply.done = true;
            // The turn's final text replaces the running text, here as on the screen of an app that stayed
            // open (store.ts streamEnd): after a tool call that is the last message alone.
            if (typeof event.finalText === "string" && event.finalText) {
              reply.text = event.finalText;
              reply.messageStart = 0;
            }
          }
          return event;
        case "stream-error":
          drop();
          return event;
        default:
          return event;
      }
    },
    end: drop,
  };
}
