/**
 * The alerts nothing else sends: something on the calendar in ten minutes, a thing an agent moved,
 * new mail, a bill, each step of a build. One look a minute; every alert goes once, and whether it
 * goes at all is his switch (push-sources.ts). What was already there when this first runs is not news.
 */
import { deliverHeld, getPushSettings, sendPushToUser } from "../push.js";
import { sourceAllows } from "../push-sources.js";
import { loadUsers, type UserConfig } from "../users.js";
import { StateFile } from "./kit.js";
import { remindBills } from "./money.js";
import type { CalItem, InboxItem } from "./shapes.js";

export interface AlertDeps {
  /** What is on his calendar now and next; null where he has none. */
  calendar(user: UserConfig): { ahead: CalItem[]; moved: CalItem[] } | null;
  /** What waits in the inbox. Mail is asked for only when he wants to hear of it. */
  waiting(user: UserConfig, mail: boolean): Promise<InboxItem[]>;
  name(bot: string): string;
  send?: typeof sendPushToUser;
  users?: () => UserConfig[];
  now?: () => number;
}
const MIN = 60_000, KEEP = 14 * 24 * 60 * MIN, AHEAD = 10 * MIN;

export class Alerts {
  private readonly file = new StateFile<{ sent: Record<string, number>; began: string[] }>("alerts-sent.json", () => ({ sent: {}, began: [] }));
  private mailAt = 0;
  private busy = false;
  constructor(private readonly d: AlertDeps) {}

  private get send() {
    return this.d.send ?? sendPushToUser;
  }
  /** Sends one, and where it could not be delivered forgets that it was told, so the next look tries again. */
  private async tell(u: UserConfig, keys: string[], push: Parameters<typeof sendPushToUser>[1]): Promise<void> {
    if ((await this.send(u.userId, push)) === "failed") this.file.change((s) => keys.forEach((k) => delete s.sent[`${u.userId}:${k}`]));
  }
  /** True the first time only. The first look at a kind of thing marks what is there and says nothing. */
  private news(user: UserConfig, kind: string, ids: string[]): string[] {
    const key = `${user.userId}:${kind}`, now = this.d.now?.() ?? Date.now(), f = this.file.read(), first = !f.began.includes(key), fresh = ids.filter((id) => !f.sent[`${key}:${id}`]);
    if (first || fresh.length) this.file.change((s) => {
      if (first) s.began.push(key);
      for (const id of ids) s.sent[`${key}:${id}`] = now;
      for (const [k, at] of Object.entries(s.sent)) if (now - at > KEEP) delete s.sent[k];
    });
    return first ? [] : fresh;
  }

  async look(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const now = this.d.now?.() ?? Date.now(), mail = now - this.mailAt > 5 * MIN;
    if (mail) this.mailAt = now;
    try {
      const users = (this.d.users ?? loadUsers)();
      for (const u of users) {
        await this.forOne(u, now, mail).catch((err) => console.error(`[alerts] ${u.userId}:`, (err as Error).message));
      }
      await remindBills(users, (id, p) => this.send(id, { ...p, source: "finances", event: "due" }), new Date(now));
    } finally {
      this.busy = false;
    }
  }

  private async forOne(u: UserConfig, now: number, mail: boolean): Promise<void> {
    const s = getPushSettings(u.userId);
    if (!s.deviceCount || !s.enabled) return;
    const cal = this.d.calendar(u);
    if (cal) {
      // His own single things: the blocks of the repeating week come round every day and would only be noise.
      const soon = cal.ahead.filter((i) => i.kind === "event" && Date.parse(i.start) > now && Date.parse(i.start) - now <= AHEAD);
      const all = this.file.read().sent;
      for (const i of soon) {
        const key = `${u.userId}:soon:${i.id}@${i.start}`;
        if (all[key]) continue;
        this.file.change((f) => void (f.sent[key] = now));
        await this.tell(u, [`soon:${i.id}@${i.start}`], { title: i.title, body: `In ${Math.max(1, Math.round((Date.parse(i.start) - now) / MIN))} minutes`, url: "/#calendar", tag: `soon-${i.id}`, source: "calendar", event: "reminders", timeSensitive: true, onCall: "still" });
      }
      const moved = cal.moved.filter((i) => i.moved && i.moved.by !== u.userId && !i.seen);
      const fresh = this.news(u, "moved", moved.map((i) => `${i.id}@${i.start}`));
      for (const i of moved) if (fresh.includes(`${i.id}@${i.start}`)) await this.tell(u, [`moved:${i.id}@${i.start}`], { title: `${this.d.name(i.moved!.by)} moved something`, body: i.title, url: "/#calendar", tag: `moved-${i.id}`, source: "calendar", event: "changes" });
    }
    const wantMail = sourceAllows(s.sources, "gmail", "new"), items = await this.d.waiting(u, mail && wantMail), of = (src: string) => items.filter((i) => i.src === src);
    if (mail && wantMail) {
      // A conversation that got a new letter is news again: it is known by its newest one.
      const key = (i: InboxItem) => `${i.to.mail ?? i.id}@${i.at}`, got = this.news(u, "mail", of("gmail").map(key)), list = of("gmail").filter((i) => got.includes(key(i)));
      if (list.length) await this.tell(u, list.map((i) => `mail:${key(i)}`), list.length === 1 ? { title: list[0].title, body: list[0].sub, url: "/#inbox", tag: list[0].id, source: "gmail", event: "new" } : { title: `${list.length} new letters`, body: [...new Set(list.map((i) => i.title))].slice(0, 4).join(", "), url: "/#inbox", tag: "mail", source: "gmail", event: "new" });
    }
  }

  start(): void {
    // What was held through quiet time is told soon after it ends.
    setInterval(() => void Promise.all((this.d.users ?? loadUsers)().map((u) => deliverHeld(u.userId))).catch((err) => console.error("[alerts] held:", (err as Error).message)), 15_000).unref();
    setInterval(() => void this.look().catch((err) => console.error("[alerts]", (err as Error).message)), MIN).unref();
  }
}

/** "Every step": the line a builder just wrote. Off unless he turns it on. */
export function stepAlert(read: (build: string) => Array<{ [k: string]: any }>, title: (build: string) => string, send: typeof sendPushToUser = sendPushToUser, users: () => UserConfig[] = loadUsers): (build: string) => void {
  return (build) => {
    const last = read(build).at(-1);
    if (last?.kind !== "progress" || !last.finished) return;
    for (const u of users()) if (u.admin && sourceAllows(getPushSettings(u.userId).sources, "builds", "step")) void send(u.userId, { title: title(build), body: String(last.finished), url: `/#work/builds/${encodeURIComponent(build)}`, tag: `step-${build}`, source: "builds", event: "step" });
  };
}
