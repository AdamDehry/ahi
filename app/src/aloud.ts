/**
 * Answers played out loud on a computer: somebody holds a key there, talks, lets go, and the answer plays there.
 *
 * The note itself goes the way every voice note goes (dashboard.ts takeInVoiceNote). What is kept here is only
 * who should hear the answer: its alert is held back while the computer that asked may still play it. The
 * computer says it is starting, then that it was heard. Without that in time, or when it says it could not be
 * heard, the phone gets the normal alert. Files that come with an answer wait with it, and alert when nothing came
 * to play.
 *
 * An answer may be heard while it is still being made (aloud-voice.ts): it is offered with its first sound, before
 * there is a message, and becomes that message when it lands in the thread. If its stream breaks off, the finished
 * note plays from its beginning; one heard to its end never plays again.
 *
 * A note may come in parts. All that come before its turn is over are one answer: offered then and not sooner, with one
 * deadline and one alert.
 *
 * On disk, because a restart of the gateway is ordinary and an answer must not fall between the two.
 */
import { randomUUID } from "node:crypto";
import { openSync } from "node:fs";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Speech } from "./aloud-voice.js";
import { StateFile } from "./app-next/kit.js";
import { signOut, talkDevice, type Device } from "./devices.js";
import { sendFile } from "./file-range.js";
import { resolveMedia } from "./media-store.js";
import { voiceReady } from "./setup/index.js";
import { isShuttingDown } from "./turn-journal.js";
import type { UserConfig } from "./users.js";
import type { MessageEvent } from "./websocket.js";

/** How long the computer has, in ms. */
export const WAIT = {
  /** To say it is starting. */
  claim: 20_000,
  /** To finish, beyond the length of the answer and of what it plays first. */
  margin: 30_000,
  /** An answer this long after he spoke is not played into the room. */
  fresh: 30 * 60_000,
  /** From when it is offered, beyond its own length: however often the computer says it is starting, no later. */
  most: 15 * 60_000,
};
const KEEP = 2 * 86_400_000, POLL_MAX_SEC = 25, POLLS_MAX = 3;
/** A computer that asked for sound as it is made this lately still does. */
const LISTENS = 60_000;

interface Answer {
  /** Its message in the thread. Heard before there is one: the same as `live`. */
  id: string;
  /** The name of its stream, if it is or was heard as it was made. */
  live?: string;
  /** The stream broke off: it is the note that is heard. */
  cut?: true;
  /** When its turn to play comes, after what the computer plays first. */
  starts?: number;
  media: string;
  /** Its further parts, each with its message. Only what is said has this, not a file. */
  more?: Array<{ id: string; media: string; sec: number }>;
  /** Of all its parts. */
  sec: number;
  /** `file` = nothing to play, waiting for what comes with it. `due` = the phone is being told; `told` = it was. */
  state: "ready" | "playing" | "file" | "heard" | "due" | "told";
  /** When the phone is told instead (due: when that is tried again). */
  by: number;
  /** `by` is never put later than this. */
  end: number;
}
interface Note {
  /** The id the computer gave its note (clientMessageId). */
  id: string;
  userId: string;
  bot: string;
  device: string;
  saidAt: number;
  /** Its turn has ended, or its answer is not one to play: nothing more comes for the computer. */
  over?: true;
  answers: Answer[];
}
export interface AloudView {
  /** `rate`: still being made, to be had as a stream at this sample rate. `parts`: how many recordings, if more than one. */
  answers: Array<{ id: string; note: string; sec: number; rate?: number; parts?: number }>;
  /** Notes still waiting for an answer. */
  waiting: string[];
}
/** Still the computer's to play. */
const open = (a: Answer, now = Date.now()) => (a.state === "ready" || a.state === "playing") && now < a.by && now < a.end;
const settled = (a: Answer) => a.state === "heard" || a.state === "told";
const spoken = (n: Note) => n.answers.some((a) => a.media);
/** `<answer>.<n>` is its nth part, from 0. No message or stream has a full stop in its name. */
const partOf = (id: string): number | undefined => (/\.\d+$/.test(id) ? Number(id.slice(id.lastIndexOf(".") + 1)) : undefined);
/** Heard as it is made, and not in the thread yet. */
const early = (a: Answer) => a.id === a.live;
/** Heard as it is made, or offered so, and may be no longer. */
const lapses = (a: Answer) => early(a) && !a.cut && (a.state === "ready" || a.state === "playing");

/** So many calls of one kind a computer may have open at once. */
class Few {
  private readonly open = new Map<string, number>();
  /** Null = no more now; else what to call, once, when this one is over. */
  enter(device: string): (() => void) | null {
    const n = this.open.get(device) ?? 0;
    if (n >= POLLS_MAX) return null;
    this.open.set(device, n + 1);
    return () => {
      const left = this.open.get(device)! - 1;
      if (left) this.open.set(device, left);
      else this.open.delete(device);
    };
  }
}

export class Aloud {
  private readonly file = new StateFile<{ notes: Note[] }>("aloud.json", () => ({ notes: [] }));
  private notes: Note[];
  private timer: NodeJS.Timeout | null = null;
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly polls = new Few();
  private readonly telling = new Set<string>();
  /** The sound of answers being made, by stream. In memory only: a restart ends them. */
  private readonly streams = new Map<string, Speech>();
  private readonly listens = new Map<string, number>();
  /** Streams that were not the answer after all, and whose they are: what the computer has of one may play out. */
  private readonly asides = new Map<string, { device: string; userId: string }>();

  /** `tell` = give this message its normal alert after all. Done once that alert is out, or safely held for later. `mayPlay`: not into a call, not into Shabbat. */
  constructor(private readonly tell: (messageId: string, userId: string, bot: string) => Promise<void>, private readonly mayPlay: (userId: string) => boolean = () => true) {
    this.notes = this.file.read().notes;
  }

  /** After a start: a computer that was waiting gets time to come back before the phone is told, but never past `end`. */
  start(): void {
    const soon = Date.now() + WAIT.claim;
    // Its stream is gone and it never landed: its turn is picked up again, and that answer is a new one. Not for him
    // if he heard this one: it lands as heard.
    // No more parts will come of what is in the thread.
    for (const n of this.notes) {
      n.answers = n.answers.filter((a) => !early(a) || a.state === "heard");
      if (n.answers.some((a) => a.media && !settled(a))) n.over = true;
    }
    for (const a of this.notes.flatMap((n) => n.answers)) if (!settled(a) && a.state !== "due") a.by = Math.min(Math.max(a.by, soon), a.end);
    this.arm();
  }

  /** A note from a computer is about to be stored. Once per note. */
  take(n: Pick<Note, "id" | "userId" | "bot" | "device" | "saidAt">): void {
    this.listens.set(n.device, Date.now());
    if (this.find(n.userId, n.bot, n.id)) return;
    this.notes = [...this.notes.filter((x) => Date.now() - x.saidAt < KEEP || !x.answers.every(settled)), { ...n, answers: [] }];
    this.save();
  }
  has(userId: string, bot: string, id: string | undefined): boolean {
    return !!this.find(userId, bot, id);
  }

  /** Would an answer to this note be heard now, as it is made? */
  wants(userId: string, bot: string, id: string | undefined): boolean {
    const note = this.find(userId, bot, id);
    return !!note && !note.over && !note.answers.some((a) => a.media || a.live) && Date.now() - note.saidAt <= WAIT.fresh && Date.now() - (this.listens.get(note.device) ?? 0) < LISTENS && this.mayPlay(userId);
  }
  /** The first sound of an answer that is still being made. False = it is not to be heard like this. */
  begin(userId: string, bot: string, id: string | undefined, speech: Speech): boolean {
    if (!this.wants(userId, bot, id)) return false;
    const live = randomUUID(), end = Date.now() + WAIT.most;
    this.streams.set(live, speech);
    if (this.kept(this.find(userId, bot, id)!, { id: live, live, media: "", more: [], sec: 0, state: "ready", by: end, end })) return true;
    this.streams.delete(live);
    return false;
  }
  /** What was said was on the way to the answer: that one is still to come. What the computer has of it may play out. */
  aside(speech: Speech): void {
    for (const [live, s] of this.streams) {
      if (s !== speech) continue;
      this.streams.delete(live);
      for (const n of this.notes) if (n.answers.some((a) => a.live === live)) this.asides.set(live, { device: n.device, userId: n.userId }), (n.answers = n.answers.filter((a) => a.live !== live)), this.changed(n);
    }
  }
  streamOf(device: string, live: string): Speech | null {
    return (this.answer(device, live) && this.streams.get(live)) ?? null;
  }

  /** A message is about to alert. True = not now: the computer that asked gets to play it, and that is on disk, so a restart does not lose the alert. */
  hold(event: MessageEvent): boolean {
    const file = event.meta?.agentFiles?.note;
    const note = this.find(event.userId, event.bot, file ?? event.meta?.replyTo?.clientMessageId), id = event.meta?.messageId;
    if (!note || !id) return false;
    const known = note.answers.find((a) => a.id === id || a.more?.some((p) => p.id === id)), now = Date.now();
    // (The alert of an answer is that of its first part.)
    if (known) return known.id !== id || (known.state !== "told" && known.state !== "due");
    if (file) {
      if (note.over || spoken(note)) return spoken(note);
      return this.kept(note, { id, media: "", sec: 0, state: "file", by: now + WAIT.fresh, end: now + WAIT.fresh });
    }
    const said = note.answers.find((a) => a.more);
    if (said && early(said)) return this.land(note, said, event, id);
    if (event.contentType !== "voice" || !event.media) {
      this.close(note);
      return false;
    }
    const media = event.media.id, sec = event.meta?.voiceDuration ?? 1;
    if (said && !note.over) return this.part(note, said, { id, media, sec });
    const a: Answer = { id, media, more: [], sec, state: "ready", by: now + WAIT.claim, end: now + sec * 1000 + WAIT.most };
    if (now - note.saidAt <= WAIT.fresh && this.mayPlay(event.userId) && this.kept(note, a)) return true;
    note.answers = [...note.answers, a];
    return this.refused(note, a);
  }
  /** The phone is told of it now. Its further parts are not told of again. */
  private refused(note: Note, a: Answer): false {
    Object.assign(a, { state: "told", media: "" });
    this.release(note);
    this.changed(note);
    return false;
  }
  /** An answer that was offered as it was made is in the thread now. False = the phone is to be told of it as of any other. */
  private land(note: Note, a: Answer, event: MessageEvent, id: string): boolean {
    const now = Date.now(), sec = event.meta?.voiceDuration ?? 1, media = (event.contentType === "voice" && event.media?.id) || "";
    Object.assign(a, { id, media, sec, end: now + sec * 1000 + WAIT.most });
    this.timed(a);
    const held = a.state === "heard" || ((a.state === "playing" || (a.state === "ready" && !!media)) && this.mayPlay(note.userId));
    if (held) for (const x of note.answers) if (x.state === "file") x.state = "heard";
    if (!held || !this.save()) return this.refused(note, a);
    this.woken(note);
    return true;
  }
  /** One more part: what becomes of the answer goes for this one too. */
  private part(note: Note, a: Answer, p: NonNullable<Answer["more"]>[number]): boolean {
    const { more, sec: before, by, end } = a;
    Object.assign(a, { more: [...more!, p], sec: before + p.sec, end: end + p.sec * 1000 });
    if (!settled(a) && a.state !== "due") this.timed(a);
    if (this.save()) return this.woken(note), true;
    Object.assign(a, { more, sec: before, by, end });
    return false;
  }
  /** From now on: the time to play all of it once its turn comes, or to take it up. */
  private timed(a: Answer): void {
    const now = Date.now();
    a.by = Math.min(a.state === "playing" ? Math.max(now, a.starts ?? 0) + a.sec * 1000 + WAIT.margin : now + WAIT.claim, a.end);
  }
  /** Holds one more, once that is on disk. False = it could not be written, so it is not held. */
  private kept(note: Note, a: Answer): boolean {
    const before = note.answers;
    // Files that came before a spoken answer: from here on it speaks for them.
    note.answers = [...(a.media ? before.map((x) => (x.state === "file" ? { ...x, state: "heard" as const } : x)) : before), a];
    if (!this.save()) {
      note.answers = before;
      return false;
    }
    this.woken(note);
    return true;
  }

  /** The note's turn has ended, whatever came of it. */
  over(userId: string, bot: string, id: string | undefined): void {
    const note = this.find(userId, bot, id);
    // Cut short by a restart: the turn is picked up again and its answer is still to come.
    if (note && !isShuttingDown()) this.close(note);
  }

  view(device: string): AloudView {
    const mine = this.notes.filter((n) => n.device === device);
    return {
      answers: mine.flatMap((n) => n.answers.filter((a) => a.state === "ready" && open(a) && (early(a) ? !a.cut : n.over)).map((a) => {
        const rate = early(a) && this.streams.get(a.id)?.rate;
        return { id: a.id, note: n.id, sec: a.sec, ...(rate ? { rate } : {}), ...(a.more?.length ? { parts: 1 + a.more.length } : {}) };
      })),
      waiting: mine.filter((n) => !n.over && !n.answers.some((a) => a.more && !early(a) && settled(a)) && Date.now() - n.saidAt <= WAIT.fresh).map((n) => n.id),
    };
  }
  /** The view, once there is something to play or nothing left to wait for; else after `ms`. Null = too many are waiting already. */
  async next(device: string, ms: number, gone?: AbortSignal): Promise<AloudView | null> {
    this.listens.set(device, Date.now() + ms);
    const leave = this.polls.enter(device);
    if (!leave) return null;
    try {
      for (const until = Date.now() + ms; ; ) {
        const v = this.view(device), left = until - Date.now();
        if (v.answers.length || !v.waiting.length || left <= 0 || gone?.aborted) return v;
        await this.wake(device, left, gone);
      }
    } finally {
      leave();
    }
  }

  /** The computer starts on an answer, after `ahead` seconds of others. False = the phone has it already. */
  playing(device: string, id: string, ahead: number): boolean {
    const a = this.answer(device, id), now = Date.now();
    if (!a || !this.still(device, id)) return false;
    a.state = "playing";
    a.starts = now + Math.max(ahead || 0, 0) * 1000;
    // One still being made is timed once it has landed and its length is known.
    if (early(a)) a.by = a.end;
    else this.timed(a);
    this.save();
    this.arm();
    return true;
  }
  /** May it (go on to) play? The computer asks this all the while. A call or Shabbat that began meanwhile ends it, and it was not heard. */
  still(device: string, id: string): boolean {
    const a = this.answer(device, id), aside = this.asides.get(id);
    if (aside?.device === device) return this.mayPlay(aside.userId);
    if (!a || !open(a)) return false;
    if (this.mayPlay(this.noteOf(a).userId)) return true;
    this.ends(a, false);
    return false;
  }
  played(device: string, id: string, heard: boolean): boolean {
    const a = this.answer(device, id);
    if (!a || !open(a) || (heard && a.state !== "playing")) return false;
    this.ends(a, heard);
    return true;
  }
  private ends(a: Answer, heard: boolean): void {
    if (heard) a.state = "heard";
    // Before it is in the thread there is nothing to tell the phone yet: that happens when it lands.
    else if (early(a)) a.state = "due";
    else a.by = 0;
    // It may still be written: no more of it is said, or kept.
    if (a.live) this.streams.get(a.live)?.drop();
    this.save();
    this.sweep();
  }
  /** Its stream broke off after `sec` seconds, all of them heard. Unless that was all of it, the note is next. */
  broke(device: string, id: string, sec: number): boolean {
    const a = this.answer(device, id);
    if (!a?.live || a.cut || a.state !== "playing" || !open(a)) return false;
    const s = this.streams.get(a.live), length = s?.length;
    if (length && sec >= length - 0.05) return this.ends(a, true), true;
    Object.assign(a, { cut: true, state: "ready" });
    if (!early(a) && a.media) this.timed(a);
    else if (!early(a)) a.by = 0;
    s?.drop();
    this.save();
    this.sweep();
    this.woken(this.noteOf(a));
    return true;
  }
  mediaOf(device: string, id: string): string | null {
    const a = this.answer(device, id), part = partOf(id);
    return (part ? a?.more?.[part - 1]?.media : a?.media) || null;
  }

  private find(userId: string, bot: string, id: string | undefined): Note | undefined {
    return id ? this.notes.find((n) => n.id === id && n.userId === userId && n.bot === bot) : undefined;
  }
  private answer(device: string, id: string): Answer | undefined {
    const part = partOf(id), name = part === undefined ? id : id.slice(0, id.lastIndexOf("."));
    return this.notes.filter((n) => n.device === device).flatMap((n) => n.answers).find((a) => ((a.id === name && a.media) || (a.live && a.live === name)) && (part ?? 0) <= (a.more?.length ?? 0));
  }
  private noteOf(a: Answer): Note {
    return this.notes.find((n) => n.answers.includes(a))!;
  }
  private close(note: Note): void {
    note.over = true;
    note.answers = note.answers.filter((a) => !early(a));
    this.release(note);
    for (const live of this.asides.keys()) if (this.asides.size > 20) this.asides.delete(live);
    this.changed(note);
  }
  /** Files that waited for something to play: there is none. */
  private release(note: Note): void {
    for (const a of note.answers) if (a.state === "file") a.by = 0;
  }
  private changed(note: Note): void {
    this.save();
    this.woken(note);
  }
  private woken(note: Note): void {
    this.arm();
    for (const go of this.waiters.get(note.device) ?? []) go();
  }
  private wake(device: string, ms: number, gone?: AbortSignal): Promise<void> {
    return new Promise((done) => {
      const set = this.waiters.get(device) ?? new Set();
      this.waiters.set(device, set);
      const go = () => {
        clearTimeout(timer);
        gone?.removeEventListener("abort", go);
        set.delete(go);
        if (!set.size) this.waiters.delete(device);
        done();
      };
      const timer = setTimeout(go, ms);
      gone?.addEventListener("abort", go);
      set.add(go);
    });
  }
  /** False = it could not be written. What is in memory still holds; the disk is only for a restart. */
  private save(): boolean {
    try {
      this.file.change((v) => void (v.notes = this.notes));
      return true;
    } catch (err) {
      console.error("[aloud] could not be saved:", err);
      return false;
    }
  }

  /** Everything whose time is up goes to the phone; one that is still being made, once it is in the thread. */
  private sweep(): void {
    const all = this.notes.flatMap((n) => n.answers.map((a) => ({ n, a }))), late = all.filter(({ a }) => this.pending(a) && a.by <= Date.now()), lapsed = all.filter(({ a }) => lapses(a) && !open(a));
    for (const { a } of [...late, ...lapsed]) a.state = "due";
    for (const { a } of lapsed) this.streams.get(a.id)?.drop();
    if (late.length || lapsed.length) this.save();
    for (const { n, a } of late) void this.tellOne(n, a);
    for (const { n } of lapsed) this.woken(n);
    this.arm();
  }
  /** It counts as told only once the alert is on its way. Stopped before that, the next start tells it. */
  private async tellOne(n: Note, a: Answer): Promise<void> {
    this.telling.add(a.id);
    try {
      await this.tell(a.id, n.userId, n.bot);
      a.state = "told";
    } catch (err) {
      console.error("[aloud] the phone could not be told, trying again:", err);
      a.by = Date.now() + WAIT.claim;
    } finally {
      this.telling.delete(a.id);
    }
    this.save();
    this.arm();
  }
  private readonly pending = (a: Answer) => !settled(a) && !early(a) && !this.telling.has(a.id);
  private arm(): void {
    const wanted = new Set(this.notes.flatMap((n) => n.answers.filter((a) => a.live && (early(a) || !settled(a))).map((a) => a.live)));
    for (const [live, s] of this.streams) if (!wanted.has(live)) s.drop(), this.streams.delete(live);
    if (this.timer) clearTimeout(this.timer);
    const next = Math.min(...this.notes.flatMap((n) => n.answers.filter((a) => this.pending(a) || lapses(a)).map((a) => a.by)));
    this.timer = Number.isFinite(next) ? setTimeout(() => this.sweep(), Math.max(0, next - Date.now())) : null;
    this.timer?.unref();
  }
}

/** The calls a computer's own key may make, besides sending a voice note. */
export const aloudPath = (method: string, path: string): boolean => (method === "POST" && path === "/ui/voice-send") || path === "/ui/aloud" || path.startsWith("/ui/aloud/");

export function aloudRoutes(app: Hono<{ Variables: { user: UserConfig; talker?: Device } }>, aloud: Aloud, bots: () => string[]): void {
  // It may have been signed out while its call waited or was still coming in.
  const stillIn = (c: Context) => !!talkDevice(c.req.header("X-AHI-Token"));
  const refused = (c: Context) => c.json({ error: "Unauthorized" }, 401);
  /** What it says, or null when it may not say it any more. */
  const body = async (c: Context): Promise<Record<string, unknown> | null> => {
    const text = await c.req.text();
    if (!stillIn(c)) return null;
    try {
      const v = JSON.parse(text || "{}");
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  };
  app.use("/ui/aloud/*", async (c, next) => {
    if (!c.get("talker")) return c.json({ error: "Only a computer's own key can do this." }, 403);
    c.header("Cache-Control", "no-store");
    return next();
  });
  app.use("/ui/aloud/*", bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: "Too much." }, 413) }));
  app.get("/ui/aloud", async (c) => {
    const wait = Math.min(Math.max(Number(c.req.query("wait")) || 0, 0), POLL_MAX_SEC);
    const view = await aloud.next(c.get("talker")!.id, wait * 1000, c.req.raw.signal);
    return !stillIn(c) ? refused(c) : view ? c.json(view) : c.json({ error: "Too many calls are waiting." }, 429);
  });
  // Who a note goes to, and whether this AHI can hear it and answer out loud.
  app.get("/ui/aloud/about", (c) => {
    const user = c.get("user"), id = bots().find((b) => user.agents.includes(b));
    return c.json({ user: { id: user.userId, name: user.name }, agent: id ? { id, name: id[0].toUpperCase() + id.slice(1) } : null, ...voiceReady() });
  });
  // As it is kept: the desktop app plays every kind this AHI speaks in, and a computer without ffmpeg can make no other.
  app.get("/ui/aloud/audio/:id", (c) => {
    const media = aloud.mediaOf(c.get("talker")!.id, c.req.param("id")), record = media && resolveMedia(c.get("user").userId, media);
    try {
      if (record) return sendFile(openSync(record.path, "r"), { "Content-Type": record.mime || "application/octet-stream" }, { method: "GET" });
    } catch {
      // gone from the disk
    }
    return c.json({ error: "Not found" }, 404);
  });
  /** The sound as it is made, from byte `from`: base64 in server-sent events, which nothing on the way holds back. Without an `end` it broke off. */
  const reading = new Few();
  app.get("/ui/aloud/live/:id", (c) => {
    const device = c.get("talker")!.id, speech = aloud.streamOf(device, c.req.param("id")), from = Math.max(0, Math.floor(Number(c.req.query("from")) || 0));
    if (!speech) return c.json({ error: "Not found" }, 404);
    const over = reading.enter(device);
    if (!over) return c.json({ error: "Too many calls are open." }, 429);
    const gone = new AbortController(), parts = speech.read(from, gone.signal), text = new TextEncoder();
    const leave = () => {
      if (gone.signal.aborted) return;
      gone.abort();
      over();
    };
    c.req.raw.signal.addEventListener("abort", leave);
    const body = new ReadableStream<Uint8Array>({
      async pull(to) {
        const { value, done } = await parts.next();
        if (!done && !gone.signal.aborted && stillIn(c)) return to.enqueue(text.encode(value === null ? ":\n\n" : typeof value === "string" ? `event: end\ndata: ${value}\n\n` : `data: ${value.toString("base64")}\n\n`));
        leave();
        to.close();
      },
      cancel: leave,
    });
    return c.body(body, 200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform" });
  });
  const answered = (c: Context, ok: boolean) => (ok ? c.json({ ok }) : c.json({ error: "That answer is not this computer's to play any more." }, 409));
  app.post("/ui/aloud/playing", async (c) => {
    const b = await body(c);
    return !b ? refused(c) : answered(c, b.still === true ? aloud.still(c.get("talker")!.id, String(b.id)) : aloud.playing(c.get("talker")!.id, String(b.id), Number(b.ahead)));
  });
  app.post("/ui/aloud/played", async (c) => {
    const b = await body(c);
    return !b ? refused(c) : answered(c, aloud.played(c.get("talker")!.id, String(b.id), b.heard === true));
  });
  app.post("/ui/aloud/broke", async (c) => {
    const b = await body(c);
    return !b ? refused(c) : answered(c, aloud.broke(c.get("talker")!.id, String(b.id), Number(b.sec)));
  });
  app.post("/ui/aloud/out", (c) => {
    signOut(c.get("user").userId, c.get("talker")!.id);
    return c.json({ ok: true });
  });
}
