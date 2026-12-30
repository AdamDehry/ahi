/**
 * The calendar: his repeating week, and beside it single things on single days (schedule/events.ts).
 *
 *   GET  /app/calendar?week=0            seven days, each with what is on it, in order
 *   POST /app/calendar/events            {title,date,start,end?,note?}
 *   PUT  /app/calendar/events/:id        the same, in part
 *   POST /app/calendar/remove|restore    {id}: an event, or one day's copy of a week block (the week itself is not changed)
 *   POST /app/calendar/seen              {id}
 *   POST /app/calendar/overrule          {id}: put back where it was before an agent moved it, and tell that agent
 *
 * The Schedule page of today's app keeps its own view; it shows the week only.
 */
import { agentScript, shellText, shellWord } from "../agent-scripts.js";
import { join } from "node:path";
import { wallTimeToUtc } from "../local-time.js";
import { parseDateKey } from "../schedule/blocks.js";
import { badTimes, isEventId, newEventId, readEvents, writeEvent, type CalEvent } from "../schedule/events.js";
import type { ScheduleService } from "../schedule/service.js";
import { parseHHMM } from "../schedule/week.js";
import type { UserConfig } from "../users.js";
import { AppError, str, type Route } from "./kit.js";
import type { CalDay, CalItem, CalView } from "./shapes.js";

const BLOCK_ID = /^(\d{4}-\d{2}-\d{2}@\d{2}:\d{2}|sacred@[\w:.+-]{4,60})$/;

export class Calendar {
  constructor(private readonly d: { schedule: ScheduleService; tell(user: UserConfig, text: string): void; changed(userId: string): void }) {}
  private get path(): string {
    return join(this.d.schedule.decisionsPath, "..", "events.jsonl");
  }
  private instant(date: string, hhmm: string, zone: string): string {
    return wallTimeToUtc({ ...parseDateKey(date)!, ...parseHHMM(hhmm)! }, zone).toISOString();
  }
  private item(e: CalEvent, zone: string, now: number): CalItem {
    const start = this.instant(e.date, e.start, zone), end = this.instant(e.date, e.end, zone);
    const status = Date.parse(end) <= now ? "past" : Date.parse(start) <= now ? "now" : "later";
    return {
      id: e.id, kind: "event", start, end, title: e.title, sub: e.note, by: e.by, sacred: false, approx: false, status, seen: !!e.seenAt, unread: 0,
      moved: e.moved ? { by: e.moved.by, from: this.instant(e.moved.date, e.moved.start, zone), why: e.moved.why } : null,
    };
  }
  /** One week, his events laid into it. A thing he took off a day is not in it. */
  view(user: UserConfig, week = 0): CalView {
    const v = this.d.schedule.view(user.userId, week), { events, off } = readEvents(this.path), now = Date.parse(v.now);
    const days: CalDay[] = v.days.map((d) => {
      const items: CalItem[] = Object.values(v.blocks).filter((b) => b.date === d.date && !off.has(b.id)).map((b) => ({
        id: b.id, kind: "block", start: b.start, end: b.end, title: b.title, sub: b.detail ?? "", by: "", sacred: b.sacred, approx: b.approx, status: b.status === "next" ? "later" : b.status, seen: false, unread: b.unread, moved: null,
      }));
      for (const e of events.values()) if (!e.removed && e.date === d.date) items.push(this.item(e, v.zone, now));
      return { date: d.date, today: d.isToday, items: items.sort((a, b) => a.start.localeCompare(b.start)) };
    });
    return { zone: v.zone, today: v.today, weekStart: v.weekStart, note: v.note, error: v.error, days };
  }
  /** What is ahead, for Today: this week and the next. */
  ahead(user: UserConfig): CalItem[] {
    const now = Date.now(), seen = new Set<string>();
    return [0, 1].flatMap((w) => this.view(user, w).days.flatMap((d) => d.items)).filter((i) => Date.parse(i.start) > now && !seen.has(i.id) && seen.add(i.id));
  }
  /** What an agent moved and he has not looked at. */
  moved(user: UserConfig): CalItem[] {
    const zone = this.d.schedule.view(user.userId).zone, now = Date.now();
    return [...readEvents(this.path).events.values()].filter((e) => !e.removed && e.moved && !e.seenAt).map((e) => this.item(e, zone, now)).filter((i) => i.status !== "past");
  }
  private find(user: UserConfig, id: string): CalItem | null {
    const e = isEventId(id) ? readEvents(this.path).events.get(id) : null;
    if (e) return e.removed ? null : this.item(e, this.d.schedule.view(user.userId).zone, Date.now());
    const b = BLOCK_ID.test(id) && !readEvents(this.path).off.has(id) ? this.d.schedule.briefing(user.userId, id)?.block : null;
    return b ? { id: b.id, kind: "block", start: b.start, end: b.end, title: b.title, sub: b.detail ?? "", by: "", sacred: b.sacred, approx: b.approx, status: "later", seen: false, unread: b.unread, moved: null } : null;
  }
  /** For a message that carries one of these: how it stands now, and how it is moved. */
  describe(user: UserConfig, id: string): string | null {
    const i = this.find(user, id);
    if (!i) return null;
    const at = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: this.d.schedule.view(user.userId).zone, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
    return [
      `On the calendar: ${i.title}. ${at(i.start)} to ${at(i.end).split(" at ").pop()}.${i.sub ? ` ${i.sub}` : ""}`,
      i.kind === "block" ? "It is part of the repeating week (week.json)." : "It is a single event.",
      ...(i.moved ? [`${i.moved.by} moved it from ${at(i.moved.from)}. Reason: ${i.moved.why || "none given"}.`] : []),
      `To move only this one: ${agentScript("schedule.mjs")} event move ${shellWord(i.id)} --date YYYY-MM-DD --start HH:MM --why "the reason"${i.kind === "block" ? ` ${shellText("title", i.title)} --was "${this.wasOf(user, i)}"` : ""}. They see the reason and can overrule it.`,
    ].join("\n");
  }
  private wasOf(user: UserConfig, i: CalItem): string {
    const zone = this.d.schedule.view(user.userId).zone, t = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
    return `${t(i.start)}-${t(i.end)}`;
  }

  routes(on: Route): void {
    const must = (user: UserConfig, raw: unknown) => {
      const id = str(raw, "The event", 120), i = this.find(user, id);
      if (!i) throw new AppError(404, "That is not on the calendar any more.");
      return i;
    };
    on("get", "/app/calendar", "admin", ({ c, user }) => this.view(user, Number(c.req.query("week") ?? 0) || 0));
    on("post", "/app/calendar/events", "admin", ({ user, body }) => {
      const title = str(body.title, "A name", 200), bad = badTimes(body.date, body.start, body.end || undefined);
      if (bad) throw new AppError(400, bad);
      const id = newEventId(new Date());
      writeEvent(this.path, { type: "add", id, by: user.userId, date: body.date, start: body.start, end: body.end || undefined, title, note: typeof body.note === "string" ? body.note.slice(0, 600) : "" });
      this.d.changed(user.userId);
      return { id };
    });
    on("put", "/app/calendar/events/:id", "admin", ({ c, user, body }) => {
      const id = c.req.param("id") ?? "", was = readEvents(this.path).events.get(id);
      if (!was || was.removed) throw new AppError(404, "That is not on the calendar any more.");
      const next = { date: body.date ?? was.date, start: body.start ?? was.start, end: body.end || undefined }, bad = badTimes(next.date, next.start, next.end);
      if (bad) throw new AppError(400, bad);
      writeEvent(this.path, { type: "change", id, by: user.userId, ...next, back: true, title: body.title === undefined ? undefined : str(body.title, "A name", 200), note: typeof body.note === "string" ? body.note.slice(0, 600) : undefined });
      this.d.changed(user.userId);
    });
    on("post", "/app/calendar/remove", "admin", ({ user, body }) => {
      const i = must(user, body.id);
      if (i.sacred) throw new AppError(400, "Shabbat and Yom Tov stay on the calendar.");
      writeEvent(this.path, { type: "remove", id: i.id, by: user.userId });
      this.d.changed(user.userId);
    });
    on("post", "/app/calendar/restore", "admin", ({ user, body }) => {
      const id = str(body.id, "The event", 120);
      if (!isEventId(id) && !BLOCK_ID.test(id)) throw new AppError(404, "That was never on the calendar.");
      writeEvent(this.path, { type: "restore", id, by: user.userId });
      this.d.changed(user.userId);
    });
    on("post", "/app/calendar/seen", "admin", ({ user, body }) => {
      const i = must(user, body.id);
      if (i.kind === "event") writeEvent(this.path, { type: "seen", id: i.id, by: user.userId });
      else {
        const b = this.d.schedule.briefing(user.userId, i.id);
        if (b) this.d.schedule.markRead(user.userId, b.attention.map((a) => a.id));
      }
      this.d.changed(user.userId);
    });
    on("post", "/app/calendar/overrule", "admin", ({ user, body }) => {
      const i = must(user, body.id), e = readEvents(this.path).events.get(i.id);
      if (!e?.moved) throw new AppError(409, "Nobody moved this.");
      const m = e.moved, from = (m as { block?: string }).block;
      // One that stood in the repeating week goes back there; its copy goes.
      if (from) {
        writeEvent(this.path, { type: "remove", id: e.id, by: user.userId });
        writeEvent(this.path, { type: "restore", id: from, by: user.userId });
      } else writeEvent(this.path, { type: "change", id: e.id, by: user.userId, date: m.date, start: m.start, end: m.end, back: true });
      this.d.changed(user.userId);
      this.d.tell(user, `${user.name} overruled a move on the calendar: "${e.title}" is back on ${m.date} at ${m.start}. You had moved it to ${e.date} at ${e.start}${m.why ? ` (your reason: ${m.why})` : ""}. Re-plan around it and tell them in one line only if something else has to change.`);
    });
  }
}
