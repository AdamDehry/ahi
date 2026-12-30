/**
 * events.ts — single things on a single day, beside the repeating week of week.json.
 *
 *   $SCHEDULE_DIR/events.jsonl   APPEND-ONLY, like decisions.jsonl: the app and scripts/schedule.mjs both write it
 *     {"type":"add","id":"e-…","at":ISO,"by":"sam","date":"2026-01-14","start":"14:30","end":"15:00","title":"…","note":"…"}
 *     {"type":"change","id":"e-…","at":ISO,"by":"michael","date"?,"start"?,"end"?,"title"?,"note"?,"why"?}
 *     {"type":"remove"|"restore","id":"e-…"|"<block id>","at":ISO,"by":"sam"}   a week block's id takes it off that one day
 *     {"type":"seen","id":…,"at":ISO,"by":"sam"}
 *
 * An event an agent moved keeps where it was and why, until he overrules it or has seen it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { randomBytes } from "crypto";
import { dirname } from "path";
import { plainLine } from "./decisions.js";
import { parseHHMM } from "./week.js";
import { dateKey, parseDateKey } from "./blocks.js";

export interface CalEvent {
  id: string;
  date: string;
  start: string;
  end: string;
  title: string;
  note: string;
  by: string;
  at: string;
  removed: boolean;
  /** Set when somebody else moved it: the place it had, and the reason. */
  moved: { by: string; date: string; start: string; end: string; why: string; at: string } | null;
  seenAt: string | null;
}
export interface Events {
  events: Map<string, CalEvent>;
  /** Week blocks taken off their one day. */
  off: Set<string>;
}
const EVENT_ID = /^e-[0-9a-z]+-[0-9a-f]{6}$/;
export const isEventId = (id: string) => EVENT_ID.test(id);
export const newEventId = (now: Date) => `e-${now.getTime().toString(36)}-${randomBytes(3).toString("hex")}`;
const later = (start: string, min: number) => {
  const t = parseHHMM(start)!, m = Math.min(23 * 60 + 59, t.hour * 60 + t.minute + min);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const minutes = (s: string) => { const t = parseHHMM(s)!; return t.hour * 60 + t.minute; };

/** What is wrong with a day and its times, in words, or null. */
export function badTimes(date: unknown, start: unknown, end: unknown): string | null {
  const day = typeof date === "string" ? parseDateKey(date) : null;
  if (!day || dateKey(day) !== date) return "Pick a day."; // February 31 is not March 3
  if (typeof start !== "string" || !parseHHMM(start)) return "Pick a time.";
  if (end !== undefined && end !== "" && (typeof end !== "string" || !parseHHMM(end) || minutes(end) <= minutes(start))) return "It has to end after it starts.";
  return null;
}
export function readEvents(path: string): Events {
  const events = new Map<string, CalEvent>(), off = new Set<string>();
  for (const line of existsSync(path) ? readFileSync(path, "utf8").split("\n") : []) {
    let r: Record<string, any>;
    try {
      r = JSON.parse(line);
    } catch {
      continue; // blank or torn
    }
    if (!r || typeof r.id !== "string") continue;
    const e = events.get(r.id), by = String(r.by ?? ""), at = String(r.at ?? "");
    if (r.type === "add" && !e && !badTimes(r.date, r.start, r.end)) {
      events.set(r.id, { id: r.id, date: r.date, start: r.start, end: r.end || later(r.start, 30), title: plainLine(r.title), note: plainLine(r.note, 600), by, at, removed: false, moved: r.from && typeof r.from === "object" ? { ...r.from, by, why: plainLine(r.why), at } : null, seenAt: null });
    } else if (r.type === "change" && e) {
      const next = { date: r.date ?? e.date, start: r.start ?? e.start, end: r.end ?? (r.start ? later(r.start, minutes(e.end) - minutes(e.start)) : e.end) };
      if (badTimes(next.date, next.start, next.end)) continue;
      const shifted = next.date !== e.date || next.start !== e.start;
      const moved = r.back || !shifted ? (r.back ? null : e.moved) : by !== e.by && by !== "" ? { by, date: e.date, start: e.start, end: e.end, why: plainLine(r.why), at } : null;
      Object.assign(e, next, { moved, seenAt: shifted && moved ? null : e.seenAt }, r.title ? { title: plainLine(r.title) } : {}, r.note !== undefined ? { note: plainLine(r.note, 600) } : {});
    } else if (r.type === "remove") e ? (e.removed = true) : off.add(r.id);
    else if (r.type === "restore") e ? (e.removed = false) : off.delete(r.id);
    else if (r.type === "seen" && e) e.seenAt = at;
  }
  return { events, off };
}
export function writeEvent(path: string, rec: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ ...rec, at: rec.at ?? new Date().toISOString() })}\n`);
}
