/**
 * The one list of what waits on him: questions a turn asked (gate.ts), the review desk's items, and builds
 * that ask something or are ready to ship. Today, Review, the shelf and the cards in the conversation all
 * show this list; nothing else decides what "needs you" means.
 *
 * It holds no truth of its own. Each answer goes through the desk that owns the thing, with that desk's own
 * checks. What is kept here: what he put off and until when, and a plain tap's few seconds of Undo (the
 * answer is handed over when they are up, or at the next start if the gateway stopped in between).
 */
import { randomUUID } from "node:crypto";
import type { FeedDesk } from "../review/feed-desk.js";
import type { ReviewDesk } from "../review/desk.js";
import { restrictionAt } from "../review/sacred-time.js";
import type { ReviewItem } from "../review/types.js";
import { userCanAccessAgent, type UserConfig } from "../users.js";
import { noFinger, type AskGate, type AskRecord } from "./gate.js";
import { jobGood, placeName, type Job } from "./go-ahead.js";
import { AppError, cut, StateFile, oneOf, str, type Route } from "./kit.js";
import type { Need, NeedList } from "./shapes.js";

type Answer = "yes" | "no";
interface Mine {
  /** until: a time, null = until he says, "desk" = when the app is next opened on a computer. */
  later: Record<string, { until: string | null; title: string; from: string }>;
  /** `mark`: which tap this was. `going`: its time to be taken back is over, and it is on its way to the desk. `asking`: of a turn's question, which asking of it he answered. */
  pending: Record<string, { answer: Answer; due: number; mark: string; need: Need; going?: true; asking?: number }>;
  done: Need[];
}
type NeedsFile = Record<string, Mine>;

const KEEP_DONE = 80;
const DESK = "desk";
const FINGER: Record<AskRecord["kind"], string | null> = { change: null, money: "spends money", message: "writes to someone", publish: "publishes" };
const ASK_BODY: Record<AskRecord["kind"], string> = {
  change: "It could not be checked first, so it asks before it runs.",
  money: "It spends or moves money, so it always asks.",
  message: "It writes to someone, so it waits for your yes.",
  publish: "It puts something in public, so it always asks.",
};
/** A note without its marks. Addresses stay whole: the one behind a link's words, one in a code block, and a path with spaces keeps the marks that hold it together. */
export const plain = (md: string) => md
  .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, code: string) => (/https?:\/\/|(^|\s)~\//.test(code) ? code : " "))
  .replace(/^#+\s*/gm, "")
  .replace(/`([^`\n]*)`/g, (all, said: string) => (/^(~|\/)\S* /.test(said) ? all : said))
  .replace(/\*\*|(?<![\w/])__|__(?![\w/])/g, "")
  .replace(/\[([^\]]+)\]\(<?([^)>\s]+)>?[^)]*\)/g, (_, words: string, to: string) => (words.replace(/\/$/, "") === to.replace(/\/$/, "") ? to : `${words} (${to})`))
  .trim();
/** Cut to a length, but never inside an address or a path: half of one opens nothing. */
export function cutWhole(s: string, n: number): string {
  if (s.length <= n) return s;
  const from = s.lastIndexOf(" ", n - 1), start = Math.max(from, s.lastIndexOf("\n", n - 1)) + 1, word = /^\S*/.exec(s.slice(start))![0];
  if (start + word.length < n || !/[/]/.test(word)) return cut(s, n);
  return word.length <= 300 ? `${s.slice(0, start + word.length)}${start + word.length < s.length ? " …" : ""}` : `${s.slice(0, start).trimEnd()}…`;
}

export interface NeedsDeps {
  gate: AskGate;
  review: ReviewDesk | null;
  feed: FeedDesk | null;
  may(user: UserConfig): boolean;
  changed(userId: string): void;
  now?: () => number;
  /** How long a plain tap can be taken back. */
  undoMs?: number;
}

export class Needs {
  private readonly file = new StateFile<NeedsFile>("needs.json", () => ({}));
  private readonly now: () => number;
  private readonly undoMs: number;
  constructor(private readonly d: NeedsDeps) {
    this.now = d.now ?? Date.now;
    this.undoMs = d.undoMs ?? 6_000;
  }
  private mine(f: NeedsFile, userId: string): Mine {
    const me = (f[userId] ??= { later: {}, pending: {}, done: [] });
    me.pending = this.pendingOf(me);
    return me;
  }
  /** Without those to an earlier asking of a question that was asked again: they answer nothing any more. */
  private pendingOf(me: Mine): Mine["pending"] {
    return Object.fromEntries(Object.entries(me.pending).filter(([id, p]) => {
      try {
        const now = this.asking(id);
        return now === null || now === (p.asking ?? 0);
      } catch {
        return true; // it cannot be told now; the gate looks again before it takes one
      }
    }));
  }
  private asking(id: string): number | null {
    return id.startsWith("ask:") ? this.d.gate.asking(id.slice(4)) : null;
  }

  private ofAsk = (a: AskRecord): Need => (a.job ? this.ofJob(a, a.job) : {
    id: `ask:${a.id}`, kind: "approve", from: a.bot, at: a.at, biz: "", title: a.title.charAt(0).toUpperCase() + a.title.slice(1), body: a.why ?? ASK_BODY[a.kind],
    conseq: (a.cut ? "It is longer than what is shown here, and a yes is for all of it. " : "") + (a.tool === "rerun" ? "A yes runs the whole job it described." : a.line ? "Nothing has changed yet. A yes does just this." : a.waiting ? "The work is waiting on your answer." : a.loose ? "The step is no longer waiting. A yes has it tried again, and you are asked once more when it runs: what it sends can still change." : "The step is no longer waiting. A yes lets this one thing run once."),
    action: a.tool === "rerun" ? "Yes, do it" : "Yes, go ahead", payload: [[a.cut ? "The beginning of it" : "Exactly this", a.detail], ...(a.to.length ? ([["To", a.to.join(", ")]] as Array<[string, string]>) : [])],
    bio: this.d.gate.needsFinger(a) ? FINGER[a.kind] : null, review: false, state: "open",
  });
  /** All of what he agrees to stands on the card itself, not behind a fold. */
  private ofJob = (a: AskRecord, job: Job): Need => ({
    id: `ask:${a.id}`, kind: "approve", from: a.bot, at: a.at, biz: "", title: a.title, body: `${a.why}\n\n${a.detail}`, conseq: jobGood(job),
    job: { places: job.to.map((t) => placeName(t, job.names)!), words: job.said.text, how: job.said.how, at: job.said.at },
    action: "Yes, all the way", payload: [["All of your words", job.said.text]], bio: FINGER.publish, review: false, state: "open",
  });
  private ofItem = (i: ReviewItem): Need => {
    const brief = plain(i.brief);
    // A note from the check of his accounts: nothing runs on a yes, so it says so and leads to where it is settled.
    const what = i.ref?.startsWith("vault:") ? /^What\n([\s\S]*?)(?:\n\nWhy\n|$)/.exec(brief)?.[1] : undefined;
    return {
      id: `item:${i.id}`, kind: "approve", from: i.created_by, at: i.created, biz: i.desk, title: i.title, body: cutWhole(what ?? brief, 420), conseq: i.cost_risk || "", action: what ? "Got it" : "Approve",
      ...(what ? { money: / needs you to sign in again$/.test(i.title) ? "banks" as const : "accounts" as const } : {}),
      payload: [["The full note", brief], ["Asked by", i.created_by], ["Kind", i.lane === "RED" ? "Takes your fingerprint" : "One tap"]],
      bio: i.lane === "RED" ? "is a big one" : null, review: true, ...(i.track ? { card: i.track } : {}), state: "open",
    };
  };

  /** Everything open for him, whatever he put off included. */
  private all(user: UserConfig): Need[] {
    const out = this.d.gate.openFor(user.userId).filter((a) => userCanAccessAgent(user, a.bot)).map(this.ofAsk);
    const desk = this.d.review;
    if (!desk || !this.d.may(user)) return out;
    for (const i of desk.itemsFor(user.userId)) if (i.status === "waiting" || i.status === "held") out.push(this.ofItem(i));
    if (!this.d.feed) return out;
    const board = desk.buildsView(user.userId).sections;
    const cards = new Map(Object.values(board).flat().map((c) => [c.id, c]));
    for (const r of this.d.feed.view(user.userId).rows) {
      const base = { from: r.from ?? "michael", at: r.at, biz: "", title: r.what, payload: [] as Array<[string, string]>, bio: null, review: false, state: "open" as const, ...(r.card ? { card: r.card } : {}) };
      if (r.kind === "needs_you" && r.action.kind === "answer") {
        const q = r.action.question_build && r.action.question_record ? { build: r.action.question_build, record: r.action.question_record } : undefined;
        out.push({ ...base, id: `build:${r.id}`, kind: "question", body: r.where, conseq: "", action: "Answer", ...(q ? { question: q } : {}) });
      } else if (r.status === "built") {
        const c = r.card ? cards.get(r.card) : null, ship = c?.ship;
        const checks = c?.checks ? ([["Checks", `${c.checks.passed} of ${c.checks.total} passed`]] as Array<[string, string]>) : [];
        if (ship?.pending) {
          const m = ship.manifest;
          out.push({ ...base, id: `ship:${r.id}`, kind: "approve", review: true, body: cutWhole(ship.summary ?? c!.close_note ?? "Built and reviewed.", 420), conseq: ship.costs ?? "The app restarts once. It waits for a live call to end.", action: "Approve and ship",
            payload: [...checks, ["Reviewed by", ship.ready_by ?? "Michael"], ...(m?.head ? ([["Version", m.head.slice(0, 7)]] as Array<[string, string]>) : [])], bio: desk.passkeys.count(user.userId) > 0 ? "publishes" : null });
        } else if (!ship?.active) out.push({ ...base, id: `close:${r.id}`, kind: "approve", review: true, quiet: true, body: c?.close_note ?? "Finished. Nothing else is planned on it.", conseq: "Closing it takes it off your list. Nothing is deleted.", action: "Looks right, close it", payload: checks });
      }
    }
    return out;
  }

  /** The Shabbat or Yom Tov he is in, or one that starts within a day and a half: what "after Shabbat" means right now. */
  private rest(user: UserConfig): { restEnds: string | null; restName: string | null } {
    const place = this.d.review?.cfg.place;
    if (place && this.d.may(user)) {
      for (let h = 0; h <= 36; h += 3) {
        const r = restrictionAt(new Date(this.now() + h * 3_600_000), place);
        if (r.restricted && r.until) return { restEnds: r.until.toISOString(), restName: r.reason ?? "Shabbat" };
      }
    }
    return { restEnds: null, restName: null };
  }

  view(user: UserConfig, onDesk = false): NeedList {
    if (onDesk && Object.values(this.file.read()[user.userId]?.later ?? {}).some((l) => l.until === DESK)) {
      this.file.change((f) => {
        const { later } = this.mine(f, user.userId);
        for (const k of Object.keys(later)) if (later[k].until === DESK) delete later[k];
      });
    }
    const me = this.file.read()[user.userId] ?? { later: {}, pending: {}, done: [] }, waits = this.pendingOf(me);
    const now = this.now(), open: Need[] = [], later: Need[] = [];
    for (const n of this.all(user)) {
      if (waits[n.id]) continue;
      const l = me.later[n.id];
      // The review desk's own "held" counts as put off, wherever it was held from.
      const held = n.id.startsWith("item:") && this.d.review?.store.get(n.id.slice(5))?.status === "held";
      if (l ? l.until === null || l.until === DESK || Date.parse(l.until) > now : held) later.push({ ...n, state: "later", until: l?.until ?? null });
      else open.push(n);
    }
    const day = now - 7 * 86_400_000;
    const pending = Object.values(waits).map((p) => ({ ...p.need, state: p.answer === "yes" ? ("done" as const) : ("no" as const), result: this.said(p.need, p.answer), doneAt: new Date(p.due - this.undoMs).toISOString(), canUndo: !p.going }));
    open.sort((a, b) => a.at.localeCompare(b.at));
    // A yes that came to nothing is an open question again, and no longer one he approved.
    const again = new Set(this.d.gate.openFor(user.userId).filter((a) => a.again).map((a) => `ask:${a.id}`));
    return { open, later, done: [...pending, ...me.done.filter((n) => Date.parse(n.doneAt ?? "") > day && !again.has(n.id))], ...this.rest(user), jobs: this.d.gate.jobsFor(user.userId).filter((j) => userCanAccessAgent(user, j.bot)) };
  }
  openCount(user: UserConfig): number {
    return this.view(user).open.filter((n) => !n.quiet).length;
  }
  /** Answered, put off, or asked again under a new id (an open one is never dropped otherwise): nothing to tell him about any more. */
  isSettled(user: UserConfig, id: string): boolean {
    const v = this.view(user);
    return !v.open.some((n) => n.id === id) && (id.startsWith("ask:") || [...v.done, ...v.later].some((n) => n.id === id));
  }
  find(user: UserConfig, id: string): Need {
    const n = this.all(user).find((x) => x.id === id);
    if (!n) throw new AppError(404, "That is already settled.");
    return n;
  }
  /** What a message about one of these carries: the thing as it stands now, whatever he already answered. */
  describe(user: UserConfig, id: string): string | null {
    const v = this.view(user), n = [...v.open, ...v.later, ...v.done].find((x) => x.id === id);
    if (!n) return null;
    return [`${n.title} (${n.state === "open" ? "waiting for an answer" : n.state === "later" ? `put off${n.until ? ` until ${n.until}` : ""}` : (n.result ?? "answered")})`, `From: ${n.from}`, n.body, n.conseq && `If yes: ${n.conseq}`, ...n.payload.map(([k, w]) => `${k}: ${w}`), n.card && `The work behind it: ${n.card}`].filter(Boolean).join("\n");
  }
  /** The build question an answer to this item settles, while it still waits. */
  question(user: UserConfig, id: string): { build: string; record: string } | null {
    const v = this.view(user);
    return [...v.open, ...v.later].find((n) => n.id === id)?.question ?? null;
  }
  private said(n: Need, a: Answer): string {
    return a === "no" ? "You said no" : n.id.startsWith("ship:") ? "Approved. It is shipping" : n.id.startsWith("close:") ? "Closed" : "Approved";
  }

  async challenge(user: UserConfig, id: string): Promise<unknown> {
    const n = this.find(user, id), ref = id.slice(id.indexOf(":") + 1);
    if (!n.bio) return null;
    const p = this.d.review?.passkeys;
    if (!p?.count(user.userId)) throw new AppError(409, noFinger(user.admin), { code: "no-passkey" });
    const r = id.startsWith("ask:") ? await p.authOptions(user.userId, `ask:${ref}`) : id.startsWith("item:") ? await this.d.review!.approveChallenge(user.userId, ref) : await this.d.review!.shipChallenge(user.userId, ref);
    if ((r as { ok?: boolean }).ok === false) throw new AppError(409, (r as { reason?: string }).reason ?? "Your fingerprint could not be asked for.");
    return "options" in (r as object) ? (r as { options: unknown }).options : r;
  }

  /** Hand the answer to the desk that owns the thing. */
  private async settle(user: UserConfig, n: Need, answer: Answer, webauthn?: unknown, words?: string, asking?: number): Promise<void> {
    const ref = n.id.slice(n.id.indexOf(":") + 1), kind = n.id.slice(0, n.id.indexOf(":"));
    const fail = (r: { ok: boolean; reason?: string; status?: number }) => {
      if (!r.ok) throw new AppError(([400, 403, 404, 409, 503].includes(r.status ?? 0) ? r.status : 409) as 409, r.reason ?? "That did not go through.");
    };
    if (kind === "ask") await this.d.gate.decide(user, ref, answer, webauthn, words, asking);
    else if (kind === "item") fail(await this.d.review!.decide(user.userId, ref, answer === "yes" ? "approve" : "deny", webauthn, user.userId));
    else if (kind === "ship") fail(answer === "yes" ? await this.d.review!.buildShip(user.userId, ref, "wait", user.name || user.userId, webauthn) : this.d.review!.buildClose(user.userId, ref, "cancelled"));
    else if (kind === "close") fail(this.d.feed!.close(user.userId, ref, answer === "yes" ? "closed" : "cancelled"));
    else throw new AppError(400, "This one wants an answer in words.");
  }
  private record(userId: string, n: Need, answer: Answer, result: string): void {
    this.file.change((f) => {
      const me = this.mine(f, userId);
      delete me.later[n.id];
      delete me.pending[n.id];
      me.done = [{ ...n, payload: [], state: answer === "yes" ? ("done" as const) : ("no" as const), result, doneAt: new Date(this.now()).toISOString() }, ...me.done.filter((x) => x.id !== n.id)].slice(0, KEEP_DONE);
    });
    this.d.changed(userId);
  }

  /** Whether a yes to this is one tap, with no fingerprint and no words. */
  oneTap(user: UserConfig, id: string): boolean {
    const n = this.all(user).find((x) => x.id === id);
    return !!n && n.kind === "approve" && !n.bio;
  }
  /** `words`: what he said, when the answer was given out loud on a call (gate.ts holds what a voice may answer). */
  async answer(user: UserConfig, id: string, answer: Answer, webauthn?: unknown, words?: string): Promise<{ undoMs: number }> {
    const n = this.find(user, id);
    if (n.kind === "question") throw new AppError(400, "This one wants an answer in words.");
    if (answer === "yes" && n.bio && !webauthn) throw new AppError(403, "This takes your fingerprint.", { code: "fingerprint" });
    // A turn holding for the answer gets it now, and a fingerprint is its own second thought.
    const wait = !(answer === "yes" && n.bio) && !(id.startsWith("ask:") && n.conseq.includes("waiting on your answer"));
    if (!wait || words !== undefined) {
      await this.settle(user, n, answer, webauthn, words);
      this.record(user.userId, n, answer, words === undefined ? this.said(n, answer) : answer === "yes" ? "You said yes on the call" : "You said no on the call");
      return { undoMs: 0 };
    }
    const mark = randomUUID(), asking = this.asking(id);
    this.file.change((f) => {
      const { pending } = this.mine(f, user.userId);
      if (pending[id]?.going) throw new AppError(409, "It has already gone through.");
      pending[id] = { answer, due: this.now() + this.undoMs, mark, need: n, ...(asking ? { asking } : {}) };
    });
    this.arm(user, id, this.undoMs, mark);
    this.d.changed(user.userId);
    return { undoMs: this.undoMs };
  }
  private arm(user: UserConfig, id: string, ms: number, mark: string): void {
    setTimeout(() => void this.finish(user, id, mark), ms).unref?.();
  }
  /** `mark` names the answer this timer was set for: one that was taken back or given again has a timer of its own. */
  private async finish(user: UserConfig, id: string, mark: string): Promise<void> {
    const p = this.file.change((f) => {
      const x = this.mine(f, user.userId).pending[id];
      return x && x.mark === mark ? ((x.going = true), { ...x }) : null;
    });
    if (!p) return;
    try {
      await this.settle(user, p.need, p.answer, undefined, undefined, p.asking ?? 0);
      this.record(user.userId, p.need, p.answer, this.said(p.need, p.answer));
    } catch (err) {
      // It stays open, and what happened is on the list.
      console.error(`[needs] ${id} not settled:`, (err as Error).message);
      this.record(user.userId, p.need, p.answer, `Did not go through: ${(err as Error).message}`);
    }
  }
  /** Answers whose Undo ran out while the gateway was down. */
  resume(user: (id: string) => UserConfig | null): void {
    for (const [userId, me] of Object.entries(this.file.read())) {
      const u = user(userId);
      if (u) for (const [id, p] of Object.entries(me.pending)) this.arm(u, id, Math.max(0, p.due - this.now()), p.mark);
    }
  }

  undo(user: UserConfig, id: string): void {
    const was = this.file.change((f) => {
      const me = this.mine(f, user.userId);
      if (me.pending[id]) return !me.pending[id].going && delete me.pending[id];
      return !!me.later[id] && delete me.later[id];
    });
    const item = id.startsWith("item:") ? this.d.review?.store.get(id.slice(5)) : null;
    if (item?.status === "held" && item.owner === user.userId) this.d.review!.unhold(user.userId, item.id);
    else if (!was) throw new AppError(409, "It has already gone through, so it can't be taken back here. Ask in the chat to reverse what can be reversed.");
    this.d.changed(user.userId);
  }
  /** `until` null = held until he says. */
  async later(user: UserConfig, id: string, until: string | null): Promise<void> {
    const n = this.find(user, id);
    // Put off after all: a yes he gave a moment ago does not go through meanwhile.
    this.file.change((f) => {
      const { pending } = this.mine(f, user.userId);
      if (pending[id]?.going) throw new AppError(409, "It has already gone through.");
      delete pending[id];
    });
    const item = id.startsWith("item:") ? this.d.review!.store.get(id.slice(5)) : null;
    // "Hold it until I say" is the desk's own hold, so its reminders and the old app agree.
    if (item?.status === "waiting" && until === null) await this.d.review!.decide(user.userId, item.id, "hold", undefined, user.userId);
    if (id.startsWith("ask:") && !this.d.gate.release(user.userId, id.slice(4))) throw new AppError(409, "This one cannot be put off: the page would not wait. It was not done, and it is off your list.");
    this.file.change((f) => void (this.mine(f, user.userId).later[id] = { until, title: n.title, from: n.from }));
    this.d.changed(user.userId);
  }

  routes(on: Route): void {
    on("get", "/app/needs", "user", ({ c, user }) => this.view(user, c.req.query("form") === "desktop"));
    on("post", "/app/needs/challenge", "user", async ({ user, body }) => ({ options: await this.challenge(user, str(body.id, "Which one", 300)) }));
    on("post", "/app/needs/answer", "user", ({ user, body }) => this.answer(user, str(body.id, "Which one", 300), oneOf(body.answer, ["yes", "no"] as const, "The answer"), body.webauthn ?? undefined));
    on("post", "/app/needs/job-end", "user", ({ user, body }) => this.d.gate.endJob(user.userId, { id: str(body.id, "Which one", 300) }));
    on("post", "/app/needs/undo", "user", ({ user, body }) => this.undo(user, str(body.id, "Which one", 300)));
    on("post", "/app/needs/later", "user", async ({ user, body }) => {
      const until = body.until === null ? null : str(body.until, "Until when", 40);
      if (until === DESK) return this.later(user, str(body.id, "Which one", 300), DESK);
      const at = until === null ? null : Date.parse(until);
      if (at !== null && !(at > this.now() && at < this.now() + 60 * 86_400_000)) throw new AppError(400, "Pick a time ahead, within two months.");
      await this.later(user, str(body.id, "Which one", 300), at === null ? null : new Date(at).toISOString());
    });
  }
}
