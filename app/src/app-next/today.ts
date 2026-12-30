/**
 * Today: what was done since he last looked and what is coming up. Nothing is written here but what he has
 * seen; each line is read from the part of the system that owns it.
 *
 *   GET  /app/today               POST /app/today/seen {ids}     POST /app/today/brief → the brief in the lead agent's voice
 */
import { ANSWERED_FINISHED } from "../foreman-messages/answer.js";
import { createHash } from "node:crypto";
import { nextDue, readBills } from "../bills.js";
import type { ForemanTimeline } from "../foreman-messages/timeline.js";
import { timelineItems } from "../review/builds.js";
import type { Calendar } from "./calendar.js";
import type { BotInstance } from "../telegram.js";
import { userCanAccessAgent, type UserConfig } from "../users.js";
import { withoutCode } from "../review/ledger.js";
import type { WorkRun } from "../work-tree/tree.js";
import { StateFile, cut, type Route } from "./kit.js";
import { say, type Speak } from "./say.js";
import type { Done, NeedList, TodayView, Upcoming } from "./shapes.js";

const HOUR = 3_600_000;
const BACK = 24 * HOUR;
const AHEAD = 30 * HOUR;
const KEEP_SEEN = 400;
const seen = new StateFile<Record<string, string[]>>("today-seen.json", () => ({}));

export interface TodayDeps {
  instances: BotInstance[];
  timeline: Pick<ForemanTimeline, "builds" | "read">;
  runs(): WorkRun[];
  calendar: Pick<Calendar, "ahead"> | null;
  /** The routines that ran or run next, once there are any. */
  routines?(user: UserConfig): Array<{ id: string; title: string; next: string | null; last: { at: string; ok: boolean; said: string } | null; quiet?: boolean }>;
  needs(user: UserConfig): NeedList;
  /** Who his routines run as. */
  lead(user: UserConfig): string;
  mayBuilds(user: UserConfig): boolean;
  mayCalendar(user: UserConfig): boolean;
  now?: () => number;
  speak?: Speak;
}

const dayOf = (at: number, zone: string) => new Date(at).toLocaleDateString("en-CA", { timeZone: zone });

export class Today {
  private readonly now: () => number;
  constructor(private readonly d: TodayDeps) {
    this.now = d.now ?? Date.now;
  }

  private done(user: UserConfig): Done[] {
    const from = this.now() - BACK, out: Array<Omit<Done, "seen">> = [];
    if (this.d.mayBuilds(user)) {
      const runs = new Map(this.d.runs().map((r) => [r.id, r]));
      for (const { build, updated } of this.d.timeline.builds()) {
        if (Date.parse(updated) < from) break;
        // One line for each job: how it ended, or the last thing it finished.
        const all = timelineItems(this.d.timeline.read(build)).filter((e) => Date.parse(e.at) >= from && e.finished && e.finished !== ANSWERED_FINISHED && e.kind !== "note" && e.kind !== "needs_operator");
        const e = all.find((x) => x.kind === "closed" || x.kind === "failed" || (x.kind === "ship" && x.cause !== "candidate" && x.cause !== "ready")) ?? all[0], r = runs.get(build);
        if (!e) continue;
        out.push({ id: `${build}@${e.at}`, who: r?.agent ?? "", text: cut(e.finished!, 160), at: e.at, sub: withoutCode(r?.title ?? "") || (r?.name ?? ""), ...(e.kind === "failed" || e.cause === "rolled_back" ? { bad: true as const } : {}), to: { place: "work", sub: { node: `bld-${build}` } } });
      }
    }
    for (const r of this.d.routines?.(user) ?? []) {
      if (!r.last || Date.parse(r.last.at) < from || (r.quiet && r.last.ok)) continue;
      out.push({ id: `${r.id}@${r.last.at}`, who: this.d.lead(user), text: r.last.ok ? `${r.title}: ${cut(r.last.said, 120) || "ran clean"}` : `${r.title} did not finish: ${cut(r.last.said, 120)}`, at: r.last.at, sub: "Routine", ...(r.last.ok ? {} : { bad: true as const }), to: { place: "routines", sub: { routine: r.id } } });
    }
    const had = new Set(seen.read()[user.userId] ?? []);
    return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 14).map((x) => ({ ...x, seen: had.has(x.id) }));
  }

  private up(user: UserConfig): { up: Upcoming[]; rests: boolean } {
    const now = this.now(), out: Upcoming[] = [];
    let rests = false;
    if (this.d.calendar && this.d.mayCalendar(user)) {
      try {
        const next = this.d.calendar.ahead(user);
        rests = next.some((b) => b.sacred && Date.parse(b.start) < now + AHEAD);
        for (const b of next) if (Date.parse(b.start) < now + AHEAD) out.push({ id: `cal-${b.id}`, at: b.start, title: b.title, sub: b.sub, to: { place: "calendar", sub: { block: b.id } } });
      } catch (err) {
        console.error("[today] the calendar could not be read:", (err as Error).message);
      }
    }
    for (const r of this.d.routines?.(user) ?? []) {
      if (r.next && Date.parse(r.next) > now && Date.parse(r.next) < now + AHEAD) out.push({ id: `rt-${r.id}`, at: r.next, title: r.title, sub: "Routine", to: { place: "routines", sub: { routine: r.id } } });
    }
    const today = dayOf(now, user.timezone);
    for (const b of readBills(user.userId).bills) {
      const due = b.active ? nextDue(b, today) : null, left = due ? (Date.parse(due) - Date.parse(today)) / (24 * HOUR) : 99;
      // The name and the day; the sum stays behind the lock.
      if (due && left <= 3 && b.paidFor !== due) out.push({ id: `bill-${b.id}`, at: `${due}T12:00:00.000Z`, day: true, title: b.name, sub: b.autopay ? "A bill, on autopay" : "A bill is due", to: { place: "money", sub: { moneyTab: "bills" } } });
    }
    return { up: out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 8), rests };
  }

  view(user: UserConfig): TodayView {
    return { done: this.done(user), ...this.up(user) };
  }

  /** The brief as it is said: what needs him, what was done, what is next. */
  words(user: UserConfig): string {
    const need = this.d.needs(user).open.filter((n) => !n.quiet), v = this.view(user), done = v.done.filter((x) => !x.seen);
    const time = (at: string) => new Date(at).toLocaleTimeString("en-US", { timeZone: user.timezone, hour: "numeric", minute: "2-digit" });
    const dot = (s: string) => `${s.replace(/[.!?…]+$/, "")}.`;
    return [
      need.length ? `${need.length === 1 ? "One thing needs you" : `${need.length} things need you`}. ${need.slice(0, 4).map((n) => dot(n.title)).join(" ")}` : "Nothing needs you right now.",
      done.length ? `Since you last looked: ${done.slice(0, 5).map((x) => dot(x.text)).join(" ")}${done.length > 5 ? ` And ${done.length - 5} more.` : ""}` : "",
      v.up.length ? `Coming up: ${v.up.slice(0, 3).map((u) => dot(u.day ? `${u.title}, ${u.sub.toLowerCase()}` : `${u.title} at ${time(u.at)}`)).join(" ")}` : "",
    ].filter(Boolean).join("\n\n");
  }

  routes(on: Route): void {
    on("get", "/app/today", "user", ({ user }) => this.view(user));
    on("post", "/app/today/seen", "user", ({ user, body }) => {
      const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string" && x.length < 200).slice(0, 50) : [];
      seen.change((s) => void (s[user.userId] = [...new Set([...(s[user.userId] ?? []), ...ids])].slice(-KEEP_SEEN)));
    });
    on("post", "/app/today/brief", "user", async ({ user }) => {
      const bot = this.d.instances.map((i) => i.config.name).find((b) => userCanAccessAgent(user, b)) ?? "", text = this.words(user);
      return { bot, text, media: await say({ instances: this.d.instances, userId: user.userId, bot, key: `brief-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`, text, speak: this.d.speak }) };
    });
  }
}
