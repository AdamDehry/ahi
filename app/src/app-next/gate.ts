/**
 * What an agent may do in a chat turn, held by the gateway and not by the prompt.
 *
 * A turn opens a gate: Claude gets a hook in front of every tool (scripts/ask-gate.mjs) and a key that is
 * good for that turn only. What has to be asked becomes one card in the app, and the tool waits for the
 * answer. No answer in time = not done; the card stays on his list, and a later yes lets that one exact
 * thing run once, in a fresh turn. A question about a real page of the web is the exception (`onPage`).
 *
 * Codex and Gemini get the same hook, for that launch only (runtimes/hooked.ts). "look" and "ask" also run them
 * read-only by their own sandbox; "ask" then offers one card that runs the whole job (turn.ts). "act" is there
 * only for a program whose hook was tried on this server and held.
 *
 * Publishing for a job he told them to take all the way runs without asking, to the places on that one card (go-ahead.ts).
 *
 * Someone is known when he wrote to that exact address himself, by his own mailbox. A message he approved makes nobody
 * known, and neither does what an app says it did with it: the next one asks again.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import { hookCommand } from "../runtimes/hooked.js";
import { askedJob, covering, isJob, jobCard, recent, running, shown, type HisWords, type Job } from "./go-ahead.js";
import { AppError, StateFile } from "./kit.js";
import type { GoAhead, Perm } from "./shapes.js";
import { APP_URL } from "../app-url.js";
import type { HeldLine } from "../reply-lines.js";
import type { UserConfig } from "../users.js";

export type AskKind = "change" | "money" | "message" | "publish";
export interface AskRecord {
  id: string;
  userId: string;
  bot: string;
  kind: AskKind;
  tool: string;
  /** One plain line. */
  title: string;
  /** Exactly what runs. */
  detail: string;
  /** `title` or `detail` is not all of it: it was too long to keep. */
  cut?: boolean;
  /** What is said of it out loud is not all of it, or nobody could read it whole: no voice approves it. */
  hand?: boolean;
  to: string[];
  /** The one thing a yes is good for. */
  key: string;
  at: string;
  state: "open" | "yes" | "no";
  decidedAt?: string;
  how?: "tap" | "fingerprint" | "voice";
  /** What he said, when he answered out loud on a call. */
  words?: string;
  /** Why it had to be asked, true at the moment it was. */
  why?: string;
  /** The turn is still holding for the answer. */
  waiting?: boolean;
  /** A yes given after the turn had ended, not used yet: for the turn that carries it on, and gone with it. */
  grant?: boolean;
  /** What it would send is not all known from here, so no yes is kept for it: when it runs it asks again. */
  loose?: boolean;
  /** The same thing whatever it would send. */
  thing?: string;
  /** A line of a reply that waits for his yes (reply-lines.ts). */
  line?: HeldLine;
  /** No turn has carried it on yet (take-up.ts). */
  owed?: boolean;
  /** A turn was given it. Still owed after a restart, it may have run, so it is not given out again by itself. */
  given?: boolean;
  /** So often it was asked again: he said yes, and that came to nothing or may have. `why` says which. An answer is good for one asking. */
  again?: number;
  /** The whole job of a brain that ran read-only: what the conversation was set to when it asked. */
  under?: string;
  /** It asks for the go-ahead of a whole job. */
  job?: Job;
}
/** What an agent asks to do on a real page of the web goes by this and the page's name (panel-live.ts). */
export const PAGE = "Page: ";
/** Too long is cut, and that it was is kept with it. */
const kept = (title: string, detail: string, most = 20_000) => ({ title: title.slice(0, 200), detail: detail.slice(0, most), ...(title.length > 200 || detail.length > most ? { cut: true } : {}) });
/** What a yes that takes a fingerprint is told where he has none: what to do, which depends on who he is and on how this AHI is reached. A browser takes one only at an https address or at localhost, never at a number. */
export function noFinger(admin: boolean, at = APP_URL): string {
  if (!admin) return "This takes a fingerprint, and only an admin of this AHI can register one. Ask its owner to do this one, or do it yourself outside AHI.";
  const { protocol, hostname } = new URL(at);
  if (hostname !== "localhost" && (protocol !== "https:" || /^[\d.]+$|:/.test(hostname))) return `This takes your fingerprint, and none can be registered while this AHI is at ${at}: a browser allows it only at an https address. AHI Setup gives it one, under Access anywhere. After that, add your fingerprint in Settings, under Approvals.`;
  return `This takes your fingerprint, and you have none registered yet. Add one in Settings, under Approvals, with AHI open at ${at}. On a computer without a fingerprint reader, its own PIN or password does the same.`;
}
/** What the cards of one job go by. */
const jobKey = (name: string) => `job:${name.replace(/\s+/g, " ").trim().toLowerCase()}`;
/** Without a fingerprint this waits: a tap is not enough, whatever else he has set up. */
const onlyByFinger = (a: AskRecord) => a.kind === "money" || isJob(a);
/** A yes to it takes his hand. Of what is not shown whole a voice would judge a part. By ear nobody can judge a stranger's page: its own words are in the question, and what stands around it and where it leads are only on the card. */
export const byHand = (a: Pick<AskRecord, "kind" | "tool" | "cut" | "hand">): boolean => a.kind !== "change" || !!a.cut || !!a.hand || a.tool === "rerun" || onPage(a);
/** A yes to it is for the step that waits, never for a later one: two orders at one address look the same from here. So it goes with its step, and no yes to it is ever kept. */
const onPage = (a: Pick<AskRecord, "tool">): boolean => a.tool.startsWith(PAGE);
/** What a line of a reply asks for goes by this. */
export const LINE = "line";
const GONE = "That is already settled.";
/** Where a turn came from, written down by the server when it opens: he typed it, it is beside the conversation (`call`: the app call it answers, if it is one), or nobody sits with it. */
export type TurnFrom = { how: "typed"; /** The question whose late yes started it. */ yes?: string } | { how: "alone" } | { how: "aside"; call: string | null; /** The questions whose late yes it carries on. */ yes?: string[] };
/** The late yeses a turn has with it. Every other turn has none. */
const carries = (from?: TurnFrom): string[] => (from && from.how !== "alone" ? [from.yes ?? []].flat() : []);
interface GateTurn { userId: string; bot: string; perm: Perm; from?: TurnFrom }
export interface GateAsk {
  tool: string;
  title?: string;
  input: unknown;
  kind: AskKind;
  to: string[];
  /** What a yes is tied to besides the thing itself: another connection of the same app is another question. */
  tie?: string;
  /** The mark of the files it reads (scripts/ask-lines.mjs, sentWith). */
  sent?: string;
  /** More goes with it than its words and those files. */
  loose?: boolean;
  /** False where he has not allowed sending as such: then knowing the person changes nothing. */
  maySend?: boolean;
  /** The title leaves something out, or it could not be read whole. Said by whoever made the title, where it was cut. */
  hand?: boolean;
  /** Every place it would be published to, where that is certain (scripts/ask-lines.mjs). */
  where?: string[];
}
interface AskState {
  asks: AskRecord[];
}

/** More than these at once is not somebody he knows (scripts/ask-gate.mjs counts the same). */
const MOST_PEOPLE = 50;
const HOLD_MS = 8 * 60_000;
/** After this a yes that no turn took up starts none any more. */
const DAY_MS = 24 * 3_600_000, OWED_MS = DAY_MS;
const KEEP = 400;

export interface GateDeps {
  notify(userId: string, bot: string): void;
  push(ask: AskRecord): void;
  /** Work that came from a call asks out loud on that very call as well (voice/spoken-ask.ts); `over` = nothing waits on it now. */
  aloud?: { ask(ask: AskRecord, finger: boolean, call: string): void; over(id: string): void };
  /** He has the older screens open, which cannot show a question. */
  older?(userId: string): boolean;
  /** Carry on with his yes (the turn that asked is over). `approved`: it was to a whole job; any other is owed now (`owed`). */
  resume(user: UserConfig, bot: string, text: string, approved: boolean): void;
  /** Do what a line of a reply asked for. */
  line?(userId: string, bot: string, line: HeldLine): Promise<void>;
  user(userId: string): UserConfig | null;
  passkeys: { count(userId: string): number; authOptions(userId: string, purpose: string): Promise<unknown>; verifyAssertion(userId: string, purpose: string, proof: unknown): Promise<{ ok: boolean; reason?: string }> } | null;
  url(): string;
  /** What is in force in the conversation right now (session.ts). */
  setting(userId: string, bot: string): { perm: Perm; runtime: string };
  /** What he wrote or said to this agent himself, by the gateway's own record. */
  hisWords?(userId: string, bot: string): HisWords[];
  /** Has he written to this address himself (his mailbox knows)? */
  wrote(userId: string, address: string): Promise<boolean>;
  now?: () => number;
}

export interface OpenGate {
  /** For the Claude spawn. */
  settings: Record<string, unknown>;
  childEnv: Record<string, string>;
  /** The same check for the other brains (runtimes/hooked.ts). */
  hook: string;
  close(): void;
}

const ASK_FIRST = "This conversation is set to Ask first, so nothing changes until you say so.";
/** The true reason this one asks, whatever the conversation is set to. */
export function whyAsk(perm: Perm, a: Pick<GateAsk, "kind" | "to" | "tool" | "maySend">): string {
  if (a.kind === "money") return "It spends or moves money, so it always asks.";
  if (a.kind === "publish") return perm === "act" ? "It puts something live. That asks, unless you gave this job your go-ahead for exactly this place." : "It puts something in public, so it always asks.";
  if (a.kind === "message") {
    if (!a.to.length) return "It writes to someone, and who cannot be read for certain, so it asks each time.";
    return perm !== "act" ? "It writes to someone, and this conversation is set to Ask first." : a.maySend === false ? "It writes to someone, and sending without asking is not switched on for this app." : "It writes to someone you have not emailed yourself, so it asks each time.";
  }
  if (perm !== "act") return ASK_FIRST;
  if (a.tool !== "Bash") return a.maySend === false ? "Changing things without asking is not switched on for this app." : "It changes something, and that could not be checked first.";
  return "This conversation works without asking. What does something in your name on a web page, or could not be read, still asks.";
}
const WHY_JOB = "You told them to finish this job. One yes covers putting it live, so it does not ask you again at each step.";
const OLDER = "It did not run. It needs their yes, and the older view they are using cannot ask for one. Say in one plain line what is waiting, and that they can approve it in the new view. Do not try it another way.";
const TITLES: Record<AskKind, string> = { change: "wants to make a change", money: "wants to spend or move money", message: "wants to write to someone", publish: "wants to publish" };

/** The change in words he can read, from the tool's own input. */
function describeAsk(tool: string, input: unknown): { title: string | null; detail: string } {
  const i = (input ?? {}) as Record<string, unknown>;
  const s = (k: string) => (typeof i[k] === "string" ? (i[k] as string) : "");
  const file = s("file_path") || s("notebook_path");
  const name = file.split("/").pop();
  if (tool === "Write") return { title: `Write ${name}`, detail: `${file}\n\n${s("content")}` };
  if (tool === "Edit") return { title: `Change ${name}`, detail: `${file}\n\nFrom:\n${s("old_string")}\n\nTo:\n${s("new_string")}` };
  if (tool === "Bash" || tool === "apply_patch") return { title: s("description") || null, detail: s("command") || JSON.stringify(i, null, 2) };
  return { title: null, detail: JSON.stringify(i, null, 2) };
}

export class AskGate {
  private readonly file = new StateFile<AskState>("asks.json", () => ({ asks: [] }));
  private readonly turns = new Map<string, GateTurn & { ended: Set<() => void> }>();
  private readonly holds = new Map<string, (yes: boolean | null, message?: string) => void>();
  private readonly now: () => number;

  constructor(private readonly deps: GateDeps) {
    this.now = deps.now ?? Date.now;
    // A restart ended every turn that was holding.
    const over = (a: AskRecord) => onPage(a) && a.state === "open";
    try {
      if (this.file.read().asks.some((a) => a.waiting || over(a))) this.file.change((s) => (s.asks = s.asks.filter((a) => !over(a))).forEach((a) => delete a.waiting));
    } catch (err) {
      console.error("[gate] asks file unreadable:", (err as Error).message);
    }
  }

  /** `other`: what the hook of a brain that is not Claude goes by (runtimes/hooked.ts). */
  open(userId: string, bot: string, perm: Perm, other: "boxed" | "act" = perm === "act" ? "act" : "boxed", from: TurnFrom = { how: "alone" }): OpenGate {
    const token = randomBytes(24).toString("hex");
    const turn = { userId, bot, perm, from, ended: new Set<() => void>() };
    this.turns.set(token, turn);
    // "act" only has to look at commands and connected apps; the other two look at everything.
    const matcher = perm === "act" ? "Bash|mcp__.*" : "", command = hookCommand();
    return {
      settings: { hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command, timeout: 600 }] }] } },
      hook: hookCommand({ mode: other }),
      childEnv: { AHI_GATE_MODE: perm, AHI_GATE_URL: this.deps.url(), AHI_GATE_TOKEN: token },
      close: () => {
        this.turns.delete(token);
        for (const end of turn.ended) end();
        // One that is still owed goes on to the next turn that carries it.
        const mine = carries(from), spent = (a: AskRecord) => mine.includes(a.id) && !!a.grant && !a.owed;
        if (mine.length && this.file.read().asks.some(spent)) this.file.change((s) => s.asks.filter(spent).forEach((a) => delete a.grant));
      },
    };
  }

  turnFor(header: string | undefined) {
    const given = Buffer.from(header?.replace(/^Bearer /, "") ?? "");
    for (const [token, turn] of this.turns) {
      const t = Buffer.from(token);
      if (t.length === given.length && timingSafeEqual(t, given)) return turn;
    }
    return null;
  }

  /** Each yes that no turn has carried on yet. */
  owed(): AskRecord[] {
    return this.file.read().asks.filter((x) => x.owed && x.state === "yes" && this.now() - Date.parse(x.decidedAt ?? "") < OWED_MS);
  }
  /** Owed for so long that it starts nothing any more. */
  ranOut(): AskRecord[] {
    return this.file.read().asks.filter((x) => x.owed && x.state === "yes" && this.now() - Date.parse(x.decidedAt ?? "") >= OWED_MS);
  }
  /** Written before a turn has it. */
  give(ids: string[]): void {
    const now = (a: AskRecord) => ids.includes(a.id) && !a.given;
    if (this.file.read().asks.some(now)) this.file.change((s) => s.asks.filter(now).forEach((a) => (a.given = true)));
  }
  /** Back on his list as an open question, and `why` says what became of his yes. */
  askAgain(id: string, why: string): void {
    const a = this.file.change((s) => {
      const x = s.asks.find((y) => y.id === id && y.owed && y.state === "yes");
      if (!x) return null;
      // His go-ahead for a job stands whether or not a turn was told of it: only the telling was owed.
      if (x.job) return delete x.owed, null;
      for (const k of ["owed", "grant", "given", "decidedAt", "how", "words"] as const) delete x[k];
      return Object.assign(x, { state: "open" as const, again: (x.again ?? 0) + 1, why });
    });
    if (!a) return;
    this.deps.notify(a.userId, a.bot);
    this.deps.push(a);
  }
  /** A turn has it, and it goes with that turn. `over`: that turn has ended already. */
  taken(id: string, over: boolean): void {
    this.file.change((s) => {
      const x = s.asks.find((y) => y.id === id);
      delete x?.owed;
      if (over) delete x?.grant;
    });
  }
  /** It was called off: nothing may use that yes any more. What was answered stays as it was. */
  calledOff(id: string): void {
    this.taken(id, true);
    this.file.change((s) => {
      const x = s.asks.find((y) => y.id === id);
      if (x && running(x, this.now())) this.finishJob(s, x, "him");
    });
  }

  /** What runs, not how it was described: the same command asked again after a yes is the same thing. */
  private key = (turn: { userId: string; bot: string }, a: Pick<GateAsk, "tool" | "input" | "tie">, sent?: string) => createHash("sha256").update(JSON.stringify([turn.userId, turn.bot, a.tool, describeAsk(a.tool, a.input).detail, ...(a.tie ? [a.tie] : []), ...(sent ? [{ sent }] : [])])).digest("hex");
  /** He wrote to every one of them himself. */
  private async known(userId: string, to: string[]): Promise<boolean> {
    for (const p of to) if (!(await this.deps.wrote(userId, p).catch(() => false))) return false;
    return to.length > 0;
  }
  /** `over`: it does not matter any more, so the question goes away. `gone`: whoever waited for the answer is not there any more; the question stays. */
  async ask(turn: GateTurn & { ended: Set<() => void> }, a: GateAsk, over?: AbortSignal, gone?: AbortSignal): Promise<{ allow: boolean; message?: string }> {
    // To people he writes to himself: only where he lets them work, and send, without asking.
    if (a.kind === "message" && !onPage(a) && turn.perm === "act" && a.maySend !== false && (await this.known(turn.userId, a.to))) return { allow: true };
    const { title, detail } = describeAsk(a.tool, a.input), key = this.key(turn, a, a.sent), thing = a.sent ? this.key(turn, a) : key, late = carries(turn.from);
    if (this.underJob(turn, a, title ?? "A command", detail)) return { allow: true };
    const id = `ask-${randomBytes(8).toString("hex")}`;
    const why = whyAsk(turn.perm, a), call = turn.from?.how === "aside" ? turn.from.call : null;
    // Of a tool of some other server only its name is said.
    const hand = !!a.hand || (a.tool.startsWith("mcp__") && Object.keys((a.input ?? {}) as object).length > 0);
    // The older screens cannot show it, so nothing waits for them: it is on his list in the new ones. On a call a voice can still ask.
    const unseen = !!this.deps.older?.(turn.userId) && !(call && !byHand({ ...a, hand }));
    const had = this.file.change((s) => {
      const grant = !onPage(a) && !a.loose && s.asks.find((x) => late.includes(x.id) && x.grant && x.key === key && x.state === "yes");
      if (grant) {
        delete grant.grant;
        delete grant.owed;
        return true;
      }
      // The very same thing, still open from a turn that did not wait for it: one question, not two.
      s.asks = s.asks.filter((x) => (x.thing ?? x.key) !== thing || x.state !== "open" || this.holds.has(x.id));
      s.asks.push({ id, why, userId: turn.userId, bot: turn.bot, kind: a.kind, tool: a.tool, ...kept(a.title ?? title ?? TITLES[a.kind], detail), ...(hand ? { hand } : {}), ...(a.loose ? { loose: true } : {}), to: a.to, key, ...(thing === key ? {} : { thing }), at: new Date(this.now()).toISOString(), state: "open", ...(unseen ? {} : { waiting: true }) });
      // Open ones are never dropped for being old.
      while (s.asks.length > KEEP) {
        const old = s.asks.findIndex((x) => x.state !== "open" && !recent(x, this.now()));
        if (old < 0) break;
        s.asks.splice(old, 1);
      }
      return false;
    });
    if (had) return { allow: true };
    this.deps.notify(turn.userId, turn.bot);
    const rec = this.file.read().asks.find((x) => x.id === id)!;
    this.deps.push(rec);
    if (unseen) return { allow: false, message: OLDER };
    let instead: string | undefined;
    const yes = await new Promise<boolean | null>((done) => {
      const finish = (v: boolean | null, message?: string) => {
        instead = message;
        this.deps.aloud?.over(id);
        clearTimeout(timer);
        turn.ended.delete(end);
        for (const s of [over, gone]) s?.removeEventListener("abort", end);
        this.holds.delete(id);
        done(v);
      };
      const end = () => finish(null);
      const timer = setTimeout(end, HOLD_MS);
      turn.ended.add(end);
      for (const s of [over, gone]) s?.addEventListener("abort", end);
      if (over?.aborted || gone?.aborted) return end();
      this.holds.set(id, finish);
      // Last, when an answer can be taken.
      if (call) this.deps.aloud?.ask(rec, this.needsFinger(rec), call);
    });
    if (yes === null && (onPage(a) || over?.aborted)) {
      this.file.change((s) => void (s.asks = s.asks.filter((x) => x.id !== id)));
      this.deps.notify(turn.userId, turn.bot);
      return { allow: false, message: over?.aborted ? "It is not needed any more. It did not run." : "No answer came, so it did not happen. Nothing is waiting on their list, and a yes can no longer be given to it. Look again, and if it is still wanted, do it anew: they are asked again." };
    }
    if (yes === null) {
      this.file.change((s) => void delete s.asks.find((x) => x.id === id)?.waiting);
      this.deps.notify(turn.userId, turn.bot);
      return { allow: false, message: instead ?? "No answer yet. It did not run; the question stays on their list, and you will be told if they say yes. Say in one line what is waiting for their yes, and stop there." };
    }
    return yes ? { allow: true } : { allow: false, message: "They said no to this. It did not run. Do not try it another way; say so and ask what they want instead." };
  }

  /** Is this for a job he gave the go-ahead, to places on its cards? Then it runs, and is written down first, on every card it leans on. */
  private underJob(turn: GateTurn, a: GateAsk, title: string, detail: string): boolean {
    if (a.kind !== "publish" || !a.where?.length || !this.sitsWith(turn)) return false;
    const now = this.now();
    if (!covering(this.file.read().asks, turn, a.where, now).length) return false;
    const used = this.file.change((s) => {
      const cards = covering(s.asks, turn, a.where!, now);
      for (const c of cards) c.job.uses.push({ at: new Date(now).toISOString(), ...kept(title, detail, 1_000) });
      return cards.length > 0;
    });
    this.deps.notify(turn.userId, turn.bot);
    return used;
  }
  /** Only where he lets them work without asking, and never a turn nobody sits with. */
  private sitsWith = (turn: GateTurn): boolean => turn.perm === "act" && !!turn.from && turn.from.how !== "alone";
  /** One card for a whole job. Nothing waits on it: the work goes on, and it changes nothing about what asks until his yes. */
  askJob(turn: GateTurn, b: Record<string, unknown>): string {
    if (!this.sitsWith(turn)) throw new AppError(403, "A go-ahead is only for a conversation of theirs that is set to work without asking.");
    const now = this.now(), job = askedJob(b, () => this.deps.hisWords?.(turn.userId, turn.bot) ?? [], now), key = jobKey(job.name);
    // Only this job's own cards count: what another one covers ends with that one.
    const had = covering(this.file.read().asks.filter((x) => x.key === key), turn, job.to, now);
    if (had.length) return `They already gave the go-ahead for “${had[0]!.job.name}”, which covers all of it, until ${had.map((a) => a.job.until!).sort()[0]}. Go on.`;
    const id = `ask-${randomBytes(8).toString("hex")}`;
    this.file.change((s) => {
      s.asks = s.asks.filter((x) => x.state !== "open" || x.key !== key || x.userId !== turn.userId || x.bot !== turn.bot);
      s.asks.push({ id, userId: turn.userId, bot: turn.bot, kind: "publish", tool: "job", job, ...kept(`Take “${job.name}” all the way, publishing included`, jobCard(job)), to: [], key, at: new Date(now).toISOString(), state: "open", why: WHY_JOB });
    });
    this.deps.notify(turn.userId, turn.bot);
    this.deps.push(this.mine(turn.userId, id));
    return `One card for the whole job is ${this.deps.older?.(turn.userId) ? "on their list in the new view; the older one they are using cannot show it, so tell them where it is" : "on their screen"}. Nothing waits on it: go on with the work, and say in one line that the card is there. Until they say yes, it changes nothing about what asks.`;
  }
  /** Those that run, and those that were over this week. */
  jobsFor(userId: string): GoAhead[] {
    const now = this.now();
    return this.file.read().asks.filter((a): a is AskRecord & { job: Job } => a.userId === userId && recent(a, now)).map((a) => shown(a, now)).reverse();
  }
  /** The job is over: every go-ahead of it that runs, and its card that waits for an answer. False: there was none. */
  private finishJob(s: AskState, of: Pick<AskRecord, "userId" | "bot" | "key">, by: "him" | "agent"): boolean {
    const now = this.now(), its = s.asks.filter((x) => isJob(x) && x.userId === of.userId && x.bot === of.bot && x.key === of.key && (x.state === "open" || running(x, now)));
    for (const x of its) {
      if (x.state === "open") s.asks.splice(s.asks.indexOf(x), 1);
      else x.job!.ended = { at: new Date(now).toISOString(), by };
      delete x.grant;
      delete x.owed;
    }
    return its.length > 0;
  }
  /** Over from this moment, by him (one of his that still runs, by its id: an old card says nothing about a newer job of that name) or by the agent (its own, by the job's name). Nothing starts one again. */
  endJob(userId: string, which: { id: string } | { bot: string; job: string }): void {
    const of = this.file.change((s) => {
      const a = "id" in which ? s.asks.find((x) => x.id === which.id && x.userId === userId && running(x, this.now())) : { userId, bot: which.bot, key: jobKey(which.job) };
      if (!a || !this.finishJob(s, a, "id" in which ? "him" : "agent")) throw new AppError(404, "id" in which ? "That go-ahead is already over." : "There is no go-ahead by that name.");
      return a.bot;
    });
    this.deps.notify(userId, of);
  }

  /** The same question from a part of the gateway that stands in the way itself (connections.ts), for the turn that is running. */
  askFor(turn: GateTurn, a: GateAsk, over?: AbortSignal): Promise<{ allow: boolean; message?: string }> {
    const live = [...this.turns.values()].find((t) => t === turn);
    return live ? this.ask(live, a, over) : Promise.resolve({ allow: false, message: "This turn is over. It did not run." });
  }

  /** A brain without a hook ran read-only: one card that runs the work for real. */
  offerRerun(userId: string, bot: string, title: string, said: string): void {
    this.file.change((s) => void s.asks.push({ id: `ask-${randomBytes(8).toString("hex")}`, userId, bot, kind: "change", tool: "rerun", under: this.under(userId, bot), why: ASK_FIRST, ...kept(title, said), to: [], key: "", at: new Date(this.now()).toISOString(), state: "open" }));
    this.deps.notify(userId, bot);
  }

  /** A reply wants to change something here, and the conversation is set to ask first: one card, and his yes does just that. */
  offerLine(userId: string, bot: string, title: string, detail: string, line: HeldLine): void {
    this.file.change((s) => {
      if (s.asks.some((a) => a.state === "open" && a.userId === userId && a.bot === bot && a.line?.kind === line.kind && a.line.raw === line.raw && a.line.was === line.was)) return;
      s.asks.push({ id: `ask-${randomBytes(8).toString("hex")}`, userId, bot, kind: "change", tool: LINE, line, why: ASK_FIRST, ...kept(title, detail), to: [], key: "", at: new Date(this.now()).toISOString(), state: "open" });
    });
    this.deps.notify(userId, bot);
  }

  private under = (userId: string, bot: string) => { const s = this.deps.setting(userId, bot); return `${s.perm}/${s.runtime}`; };
  /** Asked for a brain, or under a setting, the conversation has left since. */
  private left = (a: AskRecord) => a.tool === "rerun" && a.under !== this.under(a.userId, a.bot);
  openFor(userId: string): AskRecord[] {
    return this.file.read().asks.filter((a) => a.userId === userId && a.state === "open" && !this.left(a));
  }
  recentFor(userId: string, sinceMs: number): AskRecord[] {
    return this.file.read().asks.filter((a) => a.userId === userId && a.state !== "open" && Date.parse(a.decidedAt ?? "") >= sinceMs);
  }

  /** Which asking of it this is, from 0. Null: it is not on file. */
  asking(id: string): number | null {
    const a = this.file.read().asks.find((x) => x.id === id);
    return a ? (a.again ?? 0) : null;
  }

  /** His own, still on file. */
  mine(userId: string, id: string): AskRecord {
    const a = this.file.read().asks.find((x) => x.id === id && x.userId === userId);
    if (!a) throw new AppError(404, GONE);
    return a;
  }
  /** Money and the go-ahead for a whole job always take a fingerprint. A message and one publish do where he has one registered, so that nobody without one is stuck. */
  needsFinger(a: AskRecord): boolean {
    return onlyByFinger(a) || (a.kind !== "change" && this.registered(a.userId));
  }
  private registered = (userId: string): boolean => (this.deps.passkeys?.count(userId) ?? 0) > 0;

  /** His answer (needs.ts asks for it and for the fingerprint). `asking`: the one he answered, when that was a while ago. */
  async decide(user: UserConfig, id: string, answer: "yes" | "no", webauthn?: unknown, words?: string, asking?: number): Promise<void> {
    const a = this.mine(user.userId, id);
    if (a.state !== "open") throw new AppError(409, "You already answered this.");
    // Out loud: a yes only while the work waits on that very question, and only to a change. The rest takes a hand; a no stops it whenever it comes.
    if (words !== undefined && answer === "yes" && !this.holds.has(a.id)) throw new AppError(409, "Nothing is waiting on that any more.");
    if (words !== undefined && answer === "yes" && byHand(a)) throw new AppError(403, "This one cannot be approved out loud.");
    if (answer === "yes" && this.left(a)) throw new AppError(409, "The model, or what they may do, has changed since they asked. Ask them again.");
    if (answer === "yes" && this.deps.setting(user.userId, a.bot).perm === "look") throw new AppError(409, "This conversation is set to Only look now, so nothing runs. Change that first, then say yes.");
    let how: AskRecord["how"] = words !== undefined ? "voice" : "tap";
    if (answer === "yes" && this.needsFinger(a)) {
      if (!this.registered(user.userId)) throw new AppError(409, noFinger(user.admin), { code: "no-passkey" });
      const proof = await this.deps.passkeys!.verifyAssertion(user.userId, `ask:${a.id}`, webauthn);
      if (!proof.ok) throw new AppError(403, proof.reason ?? "The fingerprint didn't match.", { code: "fingerprint" });
      how = "fingerprint";
    }
    const hold = this.holds.get(a.id);
    const now = this.file.change((s) => {
      const x = s.asks.find((y) => y.id === a.id);
      // Its step may have stopped waiting while his fingerprint was read.
      if (!x || (onPage(x) && !hold)) throw new AppError(404, GONE);
      if (x.state !== "open") throw new AppError(409, "You already answered this.");
      if (asking !== undefined && asking !== (x.again ?? 0)) throw new AppError(409, "This was asked again since you answered.");
      Object.assign(x, { state: answer, decidedAt: new Date(this.now()).toISOString(), how, ...(words !== undefined ? { words: words.slice(0, 200) } : {}) });
      delete x.waiting;
      if (answer === "yes" && !hold && x.tool !== "rerun" && !x.line) {
        x.owed = true;
        if (x.job) x.job.until = new Date(this.now() + x.job.days * DAY_MS).toISOString();
        else if (!x.loose) x.grant = true;
      }
      return x;
    });
    if (hold) hold(answer === "yes");
    else if (answer === "yes" && a.line) {
      try {
        await this.deps.line!(user.userId, a.bot, a.line);
      } catch (err) {
        // It did not happen, so it is not answered.
        this.file.change((s) => { const x = s.asks.find((y) => y.id === a.id); if (x) (x.state = "open"), delete x.decidedAt, delete x.how; });
        this.deps.notify(user.userId, a.bot);
        throw new AppError(409, (err as Error).message);
      }
    }
    else if (answer === "yes") this.deps.resume(user, a.bot, `Yes, go ahead: ${now.title}`, now.tool === "rerun");
    this.deps.notify(user.userId, a.bot);
  }
  /** Not now: the turn stops holding; the question stays open. False: it was one that goes with its step. */
  release(userId: string, id: string, message?: string): boolean {
    const a = this.mine(userId, id);
    this.holds.get(id)?.(null, message);
    return !onPage(a);
  }
  /** On a call he talks about something else, so the turn is let go. False: not this one, he would lose the question; it stays, and so does the turn. */
  aside(userId: string, id: string, message: string): boolean {
    return !onPage(this.mine(userId, id)) && this.release(userId, id, message);
  }

  routes(app: Hono<any>): void {
    // From the hook, on this machine, with this turn's key.
    app.post("/api/app/gate", async (c) => {
      const turn = this.turnFor(c.req.header("authorization"));
      if (!turn) return c.json({ allow: false, message: "This turn is over." }, 401);
      const b = (await c.req.json().catch(() => null)) as { tool?: unknown; input?: unknown; kind?: unknown; to?: unknown; hand?: unknown; sent?: unknown; whole?: unknown; where?: unknown } | null;
      const kind = (["change", "money", "message", "publish"] as const).find((k) => k === b?.kind);
      if (!b || typeof b.tool !== "string" || !kind) return c.json({ allow: false, message: "That could not be read, so it did not run." }, 400);
      // Never a part of the list: who was left off would go unasked. One that cannot be taken whole names nobody, and asks.
      const to = Array.isArray(b.to) && b.to.length <= MOST_PEOPLE && b.to.every((x): x is string => typeof x === "string") ? b.to : [];
      const bound = kind !== "change" || b.hand === true;
      const where = Array.isArray(b.where) && b.where.every((x): x is string => typeof x === "string") ? b.where : [];
      return c.json(await this.ask(turn, { tool: b.tool, input: b.input, kind, to, where, hand: b.hand === true, ...(typeof b.sent === "string" ? { sent: b.sent.slice(0, 100) } : {}), ...(bound && b.whole !== true ? { loose: true } : {}) }, undefined, c.req.raw.signal));
    });
    // From scripts/job-yes.mjs, with the same key.
    app.post("/api/app/gate/job", async (c) => {
      const turn = this.turnFor(c.req.header("authorization"));
      if (!turn) return c.json({ message: "This turn is over." }, 401);
      const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      try {
        if (b.do === "ask") return c.json({ message: this.askJob(turn, b) });
        if (b.do === "end") {
          this.endJob(turn.userId, { bot: turn.bot, job: String(b.job) });
          return c.json({ message: "That job is over, with every go-ahead for it." });
        }
        return c.json({ jobs: this.jobsFor(turn.userId).filter((j) => j.live && j.bot === turn.bot).map(({ id, job, places, until, uses }) => ({ id, job, places, until, used: uses.length })) });
      } catch (err) {
        if (err instanceof AppError) return c.json({ message: err.message }, err.status);
        throw err;
      }
    });
  }
}
