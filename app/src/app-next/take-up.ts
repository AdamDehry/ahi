/**
 * Who carries on a yes he gave after the turn that asked had let go of it: his live app call with that agent, in the
 * call's own conversation, or a turn in the chat. Never both.
 *
 * It is owed, on disk with the question (gate.ts), until a turn has taken it to its end or the yes was used. So a call
 * that ends first, or a restart, leaves it here to be given out again. Handing it on opens nothing: what may run is
 * still the one exact thing he approved, once, by the gate itself, and only in the turn that carries it (`yes` in gate.ts).
 *
 * That a turn is given it is on disk before the turn is: when that cannot be written, it is not given. So after a restart
 * it is known which may have run. Those are asked again, unless the chat has their turn on disk and carries it on itself.
 *
 * If he cuts in before it ran, it is not started over behind him: his next words on the call carry it, so they can call
 * it off. A plain "stop" ends it, and the yes with it.
 *
 * What is owed may not be readable just then. Nothing here throws for that into a call, a timer or the start of the
 * gateway: it is logged, nothing is started, and what is owed stays owed.
 */
import type { AskGate, AskRecord } from "./gate.js";

export interface TakeUpDeps {
  gate: Pick<AskGate, "owed" | "ranOut" | "give" | "askAgain" | "taken" | "calledOff">;
  /** His live app call with this agent; "held": a restart cut one that may still come back. */
  call(userId: string, bot: string): { id: string } | "held" | null;
  /** Put a turn for it in line on that call. The turn asks `begin` when its place comes. */
  say(call: string, ask: AskRecord): void;
  /** The chat has a turn for it on disk, which a restart carries on. Throws when that cannot be told now. */
  journaled(id: string): boolean;
  /**
   * Start a turn for it in the chat. "kept": it is on disk there, so a restart carries it on. "started": it runs, but
   * only this process knows; `over` when it has ended, false if it broke before it was a turn. Null: there is nobody to give it to.
   */
  chat(ask: AskRecord, over: (ran: boolean) => void): "kept" | "started" | null;
  /** The call's turn broke before it ran, and he is still there: say so on the call. */
  failed(call: string, ask: AskRecord): void;
  /** The call ended while its turn worked: what that turn said, in the chat. */
  tell(ask: AskRecord, said: string): void;
  /** Tests only. */
  later?(go: () => void, ms: number): void;
}
/** Tried again after so many ms: a place in line on a call that was lost, and what the disk refused. */
const AGAIN_MS = { line: 1_500, disk: 30_000 };

/** What the turn that carries it is handed, so it has nothing to look for. Beside its message, not in it: that is read for memory later. */
export function approvedNote(a: AskRecord, cutIn = false): string {
  if (a.job) return `(They just gave the go-ahead for the whole job “${a.job.name}”. Until ${a.job.until}, publishing for it to ${a.job.to.join(", ")} runs without asking. Money and messages still ask. If you had stopped for this, carry the job on to its end now; if not, say so in one line.)`;
  return [
    `(${cutIn ? "This was approved in the app, and you were cut in on before it ran. Do it in this turn, unless what is said now calls it off or changes it." : "This was just approved in the app. Do it now, unless it has been called off since, then say how it went."}`,
    `What it is: “${a.title}”. ${a.cut ? "What you asked for was too long to keep, so the copy below is cut short: use the whole of it as you asked it." : "Below is exactly what you asked for: use it as it stands, and do not look for what it was about."}`,
    `${a.loose ? "Not all of what it sends could be read beforehand, so when it runs they are asked once more: wait for that answer." : "The yes is good for that one thing, once; anything changed is asked again."})\n\n<approved tool="${a.tool}">\n${a.detail}\n</approved>`,
  ].join(" ");
}

const RESTART = "You said yes to this, and then AHI was started again before it was known to be done. It may have run, so look first. Another yes runs it again.";
const LATE = "You said yes to this, but nobody took it up within a day, so it did not run. Say yes again if you still want it.";
const NOBODY = "You said yes to this, but there was nobody to give it to, so it did not run. Say yes again to have it tried once more.";

export class TakeUp {
  /** Those somebody has: standing in line on a call, in a turn that runs, cut before they ran, ended without a word while it could not be read whether they ran, or stopped, had by a turn or to be asked again and not written yet. */
  private readonly at = new Map<string, { call: string; is: "waiting" | "running" | "cut" | "silent" | "stopped" | "had" | "asked"; over?: boolean; why?: string }>();
  /** Those given to a turn since this process began: of these it is known here whether they ran. */
  private readonly gave = new Set<string>();
  /** Those that lost their place in line once and were tried again by themselves; after that a call that begins or ends does it. */
  private readonly again = new Set<string>();
  private started = false;
  /** The timers that run: one of each kind, whatever else places meanwhile. */
  private readonly waits = new Set<keyof typeof AGAIN_MS>();

  constructor(private readonly d: TakeUpDeps) {}

  /** `fn`, and what goes wrong in it goes to the log and no further. */
  private safe<T>(what: string, fn: () => T): T | null {
    try {
      return fn();
    } catch (err) {
      console.error(`[take-up] ${what}:`, (err as Error).message);
      return null;
    }
  }
  /** Null: it cannot be read now. */
  private owed(): AskRecord[] | null {
    return this.safe("what he approved cannot be read, so nothing is started for it now", () => this.d.gate.owed());
  }

  /** Off the disk with what is stopped, had or to be asked again; what could not be written is tried again in a while, and before anything is given out. */
  private settle(): void {
    const silent = [...this.at].filter(([, has]) => has.is === "silent"), owed = silent.length ? this.owed() : [];
    if (!owed) this.soon("disk");
    else for (const [id, has] of silent) {
      if (this.at.get(id) !== has) continue; // settled on the way here
      const a = owed.find((x) => x.id === id);
      if (a) this.safe(`${id} did not run, and that could not be said`, () => this.broke(a, has.call));
      else this.at.delete(id);
    }
    for (const [id, { is, over, why }] of this.at)
      if (is === "stopped" || is === "had" || is === "asked") {
        this.safe(`${id} was ${is === "had" ? "taken up" : is === "asked" ? "to be asked again" : "stopped"}, but that could not be written`, () => {
          if (is === "had") this.d.gate.taken(id, !!over);
          else if (is === "asked") this.d.gate.askAgain(id, why!);
          else this.d.gate.calledOff(id);
          this.at.delete(id);
        });
        if (this.at.has(id)) this.soon("disk");
      }
  }
  private soon(what: keyof typeof AGAIN_MS): void {
    if (this.waits.has(what)) return;
    this.waits.add(what);
    const go = () => (this.waits.delete(what), this.place());
    if (this.d.later) this.d.later(go, AGAIN_MS[what]);
    else setTimeout(go, AGAIN_MS[what]).unref();
  }
  private askAgain(id: string, why: string): void {
    this.at.set(id, { call: "", is: "asked", why });
    this.settle();
  }
  /** False: it could not be written, so no turn gets it now. */
  private give(asks: AskRecord[]): boolean {
    const given = !!this.safe("that a turn is given what he approved could not be written, so it is not given", () => (this.d.gate.give(asks.map((a) => a.id)), true));
    if (given) for (const a of asks) this.gave.add(a.id);
    else this.soon("disk");
    return given;
  }

  /** From here on it is known which calls a restart left. */
  start(): void {
    this.started = true;
    this.place();
  }

  /** Give out what is owed and nobody has: after a yes, and when a call begins or ends. */
  place(): void {
    if (!this.started) return;
    this.tidy();
    const owed = this.owed();
    if (!owed) this.soon("disk");
    for (const a of owed ?? []) this.safe(`${a.id} could not be handed on`, () => (a.given && !this.gave.has(a.id) && !this.at.has(a.id) ? this.left(a) : this.hand(a)));
  }
  /** Writes down what has to be, and asks again where a yes ran out unused. It starts nothing. */
  tidy(): void {
    if (!this.started) return;
    this.settle();
    const late = this.safe("what ran out cannot be read", () => this.d.gate.ranOut());
    if (!late) this.soon("disk");
    for (const a of late ?? []) if (!this.at.has(a.id)) a.given ? this.left(a) : this.askAgain(a.id, LATE);
  }
  /** A turn was given it, and nobody here knows of that turn: the chat's journal has it, or he is asked. Until that can be told, neither. */
  private left(a: AskRecord): void {
    const has = this.safe("the chat's turns on disk cannot be read, so it waits", () => this.d.journaled(a.id));
    if (has === null) this.soon("disk");
    else if (has) this.done(a.id, false);
    else this.askAgain(a.id, RESTART);
  }
  /** Its turn on that call is over and did not do it: said there, or another turn in the chat when the call is over too. */
  private broke(a: AskRecord, call: string): void {
    const live = this.d.call(a.userId, a.bot);
    if (live === "held" || live?.id !== call) return this.toChat(a);
    this.done(a.id, true);
    this.d.failed(call, a);
  }

  private hand(a: AskRecord): void {
    const has = this.at.get(a.id), call = this.d.call(a.userId, a.bot);
    if (call === "held" || (has && (has.call === call?.id || !["waiting", "cut"].includes(has.is)))) return;
    if (!call) return this.toChat(a);
    this.at.set(a.id, { call: call.id, is: "waiting" });
    try {
      this.d.say(call.id, a);
    } catch (err) {
      this.lost(a.id);
      throw err;
    }
  }

  /** It stands in no line after all, so it can be put in one again. */
  private lost(id: string): void {
    this.at.delete(id);
    if (this.again.has(id)) return;
    this.again.add(id);
    this.soon("line");
  }

  private toChat(a: AskRecord): void {
    if (!this.give([a])) return void this.at.delete(a.id);
    // Before anything else, and until it is off the disk: whatever fails after this, it is not started a second time.
    this.at.set(a.id, { call: "", is: "running" });
    const how = this.safe(`the chat could not take ${a.id}`, () => this.d.chat(a, (ran) => (ran ? this.done(a.id, true) : void this.at.delete(a.id))) ?? "nobody");
    if (how === "kept") this.done(a.id, false);
    else if (how === "nobody") this.askAgain(a.id, NOBODY);
    else if (!how) this.at.delete(a.id);
  }

  /** `over`: the turn that had it has ended. */
  private done(id: string, over: boolean): void {
    this.at.set(id, { call: "", is: "had", over });
    this.settle();
  }

  /** A turn of the call begins: the one it is for (`id`), or those his cut-in left. None: that one is not this turn's to do any more. */
  begin(call: string, id?: string): AskRecord[] {
    if (!this.at.size) return [];
    this.settle();
    const owed = this.owed(), place = id ? this.at.get(id) : undefined;
    if (!owed && place?.is === "waiting" && place.call === call) this.lost(id!);
    const mine = (owed ?? []).filter((a) => {
      const has = this.at.get(a.id), live = this.d.call(a.userId, a.bot);
      return has?.call === call && (id ? a.id === id && has.is === "waiting" : has.is === "cut") && live !== "held" && live?.id === call;
    });
    if (mine.length && !this.give(mine)) {
      if (id) this.at.delete(id); // it stands in no line now, and is put in one again
      return [];
    }
    for (const a of mine) this.at.set(a.id, { call, is: "running" });
    return mine;
  }

  /** That turn is over. `cut`: he spoke over it. `failed`: it broke. One that said nothing and left the yes unused broke too. */
  end(call: string, asks: AskRecord[], how: "done" | "cut" | "failed", said = ""): void {
    if (!asks.length) return;
    this.settle();
    this.safe("the end of a call's turn", () => {
      const live = this.d.call(asks[0].userId, asks[0].bot), here = live !== "held" && live?.id === call, owed = this.owed();
      for (const a of asks) {
        if (this.at.get(a.id)?.is !== "running") continue; // he stopped it
        const left = owed?.some((x) => x.id === a.id), silent = how === "done" && !said.trim();
        // It ran; or it broke and nobody can say now whether it had run: the next call that begins or ends sees to it. One without a word is settled once that can be read.
        if (left === false || (!owed && how === "failed")) this.at.delete(a.id);
        else if (how === "cut") this.at.set(a.id, { call, is: "cut" });
        else if (!owed && silent) this.at.set(a.id, { call, is: "silent" }), this.soon("disk");
        else if (how === "failed" || silent) this.broke(a, call);
        else this.done(a.id, true);
      }
      if (here) return;
      if (how === "done" && said.trim()) this.d.tell(asks[0], said);
      this.place();
    });
  }

  /** "Stop": he calls off what this call had begun, and the yes with it. What only stands in line there was not what he stopped. */
  stop(call: string): void {
    for (const has of this.at.values()) if (has.call === call && has.is !== "waiting") has.is = "stopped";
    this.settle();
  }
}
