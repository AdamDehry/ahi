/**
 * The real browser, as the gateway knows it: one room for each person who may have one (host.ts, in a process and a
 * memory limit of its own), the live picture to his open app and his hands back to it, and the steps of an agent
 * he handed a page to. Nothing here runs a page; nothing here writes down where he was or what he typed.
 *
 *   WS   /app/live?tab=       one page of one open app: orders as words, the picture as bytes
 *   GET  /app/live/about      is it there, is it on, what lies in its folders
 *   POST /app/live/switch     {on}           the off switch
 *   POST /app/live/set-up                    put the browser in once more, where Setup made the server and it failed
 *   POST /app/live/forget                    sign-ins, history and files of the browser are deleted
 *   GET  /app/live/file?id=   POST /app/live/file/remove {id}      a file that came down, to his own device or gone
 *
 * It is there only when its engine is (scripts/browser-engine.mjs). Off: the switch above, APP_BROWSER=off, or
 * remove the engine's folder; the panel then reads pages as it did before.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { AppError, StateFile, str, type Route } from "../app-next/kit.js";
import { gatewayStateRoot } from "../multi-user-paths.js";
import type { UserConfig } from "../users.js";
import { drop, openFile, sizeOfFile, used, wipe, wipeBut } from "./folder.js";
import { isSaid, isView } from "./shape.js";
import type { Hand, Order, PageState, Said, Size, Start, View, Wanted } from "./host.js";
import { personName } from "../person-names.js";

/** Swappable: what one person's browser may use of this server. */
export const LIMITS = { memory: "2400M", /** Of the whole server. With less, a browser leaves too little for everything else of AHI (Hostinger's 4 GB servers have more). */ memoryMin: 3400 * 1048576, /** So long the system may take to put in what the browser needs (onboarding/src/server-script.cjs). */ partsMs: 20 * 60_000, cpus: "300%", tasks: 1500, pages: 6, idleMs: 10 * 60_000, fileMax: 200e6, filesMax: 1e9, filesMs: 7 * 86_400_000, /** All of it, what came down counted in. */ diskMax: 2e9, engineMs: 60 * 86_400_000, checkMs: 7 * 86_400_000, /** Open pages of his apps at once, all devices together. */ lines: 16 };
const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, "../.."), START_MS = 25_000, /** A step may wait for his yes to something the page wants to send, so it has the time a question has; so has a look that waits for it to end. */ STEP_MS = 9 * 60_000;
const CLOSED = "That page is closed.", UNSEEN = "Their app is not open with this page in it, so nobody would see it. It did not happen.", TAKEN = "They took the page back. It did not happen.";

/** What one room may have: never more than half of the server. */
export const roomMemory = (all = totalmem()): string => (all / 2 < parseInt(LIMITS.memory) * 1048576 ? `${Math.floor(all / 2 / 1048576)}M` : LIMITS.memory);

interface Settings { on: boolean }
interface FileNote { id: string; name: string; size: number; at: number }
interface Tab {
  id: string; url: string; ws: WebSocket | null; state: PageState | null; seen: boolean; usedAt: number;
  bot: string | null; /** What the agent saw last: the numbers it gives are of this look. */ view: View | null;
  leaves: ((list: Wanted[], over: AbortSignal) => Promise<boolean>) | null; /** What the page wants to send is being asked about; ends when it does not matter any more. */ asking?: AbortController; taken: (() => void) | null;
  /** Goes up with every hand-over: what was asked in one is no answer in another. */ drives: number;
  /** It is being handed over: he has it only once the browser says so. */ handing?: object | null;
}
interface Room { user: string; /** What runs in it, and when that was last seen to be the newest. */ engine: { dir: string; at: number }; /** Why it is being closed, where that is not that it stopped. */ over?: string; proc: ChildProcess; run: string; /** The folder in which the system keeps the list of what runs in it (`group`). */ cgroup?: string; up: Promise<void>; tabs: Map<string, Tab>; n: number; waits: Map<number, { ok(v: unknown): void; no(e: Error): void }>; usedAt: number }

export interface LiveDeps {
  may(user: UserConfig): boolean;
  user(userId: string): UserConfig | null;
  /** Who is at the other end of a socket, on a device of his that is signed in, and that it ends when that is signed out. */
  who(req: IncomingMessage): UserConfig | null;
  join(ws: WebSocket, req: IncomingMessage): void;
  /** Names this gateway is reached by. */
  names: string[];
}

export class Live {
  private readonly rooms = new Map<string, Room>();
  /** Rooms on their way out. */
  private readonly old = new Set<Room>();
  /** One thing after another with a person's folders: a browser has ended, what it left is put in order or deleted, the next one opens. */
  private readonly turns = new Map<string, Promise<void>>();
  private readonly settings = new StateFile<Settings>("browser/settings.json", () => ({ on: true }));
  private readonly files = new StateFile<{ list: Record<string, FileNote[]> }>("browser/files.json", () => ({ list: {} }));
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  private readonly names: Set<string>;
  private readonly lines = new Map<string, number>();
  /** So long a browser may take to be seen within its limits. */
  private readonly placeMs = 10_000;
  /** On a server that Setup made: how putting the browser in goes. Null once it is there, and everywhere else. */
  private putting: { state: "working" | "failed" | "small"; until: number } | null = null;
  private failed: { at: number; n: number; why: string } = { at: 0, n: 0, why: "" };
  constructor(private readonly d: LiveDeps) {
    this.names = new Set(d.names);
    setInterval(() => this.tidy(), 30_000).unref();
    setTimeout(() => this.renew(), 60_000).unref();
    setInterval(() => (this.renew(), this.putIn()), 6 * 3_600_000).unref();
    this.putIn();
    process.once("exit", () => { for (const r of this.rooms.values()) r.proc.kill(); });
  }

  /* ── Is it there ── */
  private engines(): string { return process.env.APP_BROWSER_ENGINE || join(gatewayStateRoot(), "app/browser/engine"); }
  private engine(): { dir: string; version: string; at: number } | null {
    const root = this.engines(), num = (v: string) => v.split(".").reduce((n, x) => n * 100_000 + Number(x), 0);
    const v = (existsSync(root) ? readdirSync(root) : []).filter((x) => /^\d+(\.\d+){3}$/.test(x) && existsSync(join(root, x, "ready"))).sort((a, b) => num(b) - num(a))[0];
    return v ? { dir: join(root, v), version: v, at: statSync(join(root, v, "ready")).mtimeMs } : null;
  }
  /** null = it is there; otherwise why it is not, in words for him. */
  why(): string | null {
    if (process.env.APP_BROWSER === "off") return "The live browser is switched off on this server.";
    if (!this.settings.read().on) return "The live browser is switched off in Settings.";
    const e = this.engine();
    if (!e) return "The live browser is not set up on this server.";
    // A browser that missed two months of repairs does not go out on the web.
    if (Date.now() - e.at > LIMITS.engineMs) return "The live browser is too old to be safe and is being renewed.";
    return this.failed.n > 2 && Date.now() - this.failed.at < LIMITS.idleMs ? `The live browser did not start: ${this.failed.why}` : null;
  }
  has = (user: UserConfig): boolean => this.d.may(user) && this.why() === null;
  /** The newest browser once a week, where there is one. */
  private renew(): void {
    const e = this.engine();
    if (!e || process.env.APP_BROWSER === "off" || Date.now() - e.at < LIMITS.checkMs) return;
    this.fetch((ok) => ok || console.error("[browser] the newest browser could not be fetched; the one here stays"));
  }
  /** Fetch it, try it once in its room, and only then is it the one that is used (scripts/browser-engine.mjs). */
  private fetch(done: (ok: boolean) => void): void {
    const p = spawn("nice", ["-n", "15", process.execPath, join(ROOT, "scripts/browser-engine.mjs"), "update", "--to", this.engines()], { env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    p.stderr!.on("data", (d) => { said = (said + d).slice(-4000); });
    p.once("close", (code) => { if (code) console.error("[browser]", /^\w*Error: .*/m.exec(said)?.[0].slice(0, 300) ?? `ended with ${code}`); done(code === 0); });
    p.once("error", () => done(false));
  }
  /**
   * Where Setup made the server for AHI (APP_BROWSER_SETUP), the browser comes by itself: once the system has what it
   * needs, which the file named there says, it is fetched and tried. Nothing waits for it, and it runs behind the same
   * walls or not at all. On any other computer it is put in by hand, or not (docs/BROWSER.md).
   */
  putIn(): void {
    const parts = process.env.APP_BROWSER_SETUP;
    if (!parts || process.env.APP_BROWSER === "off" || this.engine() || this.putting?.state === "working") return;
    if (totalmem() < LIMITS.memoryMin) return void (this.putting = { state: "small", until: 0 });
    const now = (this.putting = { state: "working", until: Date.now() + LIMITS.partsMs });
    const end = (ok: boolean) => { this.putting = ok && this.engine() ? null : { ...now, state: "failed" }; if (!ok) console.error("[browser] it could not be put in; everything else goes on"); };
    const look = () => {
      if (existsSync(parts)) this.fetch(end);
      else if (Date.now() > now.until) end(false);
      else setTimeout(look, 10_000).unref();
    };
    look();
  }

  /* ── A room ── */
  private folder = (user: string, what: string) => join(gatewayStateRoot(), "app/browser", personName(user), what);
  private room(user: string): Room {
    const had = this.rooms.get(user);
    if (had) return had;
    const e = this.engine()!, run = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "ahi-browser-"));
    const env = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS };
    const caps = [`MemoryMax=${roomMemory()}`, "MemorySwapMax=0", `CPUQuota=${LIMITS.cpus}`, "CPUWeight=40", `TasksMax=${LIMITS.tasks}`, "OOMPolicy=continue"].flatMap((p) => ["-p", p]);
    const proc = spawn("systemd-run", ["--user", "--scope", "-q", "--collect", "--unit", unitOf(run), ...caps, process.execPath, "--max-old-space-size=256", join(ROOT, "dist/browser/host.js")], { env, stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", cwd: "/" });
    const r: Room = { user, engine: e, proc, run, up: Promise.resolve(), tabs: new Map(), n: 0, waits: new Map(), usedAt: Date.now() };
    this.rooms.set(user, r);
    const gone = (why: string) => {
      if (this.rooms.get(user) === r) this.rooms.delete(user);
      this.old.add(r);
      this.inTurn(user, async () => { await this.over(user); await this.sweep(user); }).catch((e: Error) => console.error("[browser]", e.message));
      for (const w of r.waits.values()) w.no(new Error(why));
      r.waits.clear();
      for (const t of r.tabs.values()) (this.end(t), this.tell(t, { ev: "gone", why }));
    };
    this.listens(r);
    proc.on("error", () => gone("The browser could not be started."));
    proc.on("exit", () => gone(r.over ?? "The browser stopped. Open the page again to go on."));
    const user_ = this.d.user(user), c: Start = {
      run, engine: e.dir, profile: this.folder(user, "profile"), downloads: this.folder(user, "files"), jail: join(ROOT, "scripts/browser-jail.py"), sight: join(ROOT, "scripts/browser-sight.js"),
      tz: user_?.timezone ?? "UTC", names: [...this.names], allow: (process.env.APP_BROWSER_ALLOW ?? "").split(",").filter(Boolean), pages: LIMITS.pages, fileMax: LIMITS.fileMax, diskMax: LIMITS.diskMax,
    };
    const start = async () => {
      await this.inTurn(user, () => this.over(user));
      mkdirSync(this.folder(user, "."), { recursive: true, mode: 0o700 });
      // It is told nothing, and so has started nothing, before it was seen within its limits (`ended`).
      for (let t = 0; !this.group(r); t += 25) { if (t > this.placeMs || proc.exitCode !== null) throw new Error("its limits are not there"); await new Promise((ok) => setTimeout(ok, 25)); }
      await this.order(r, { do: "start", c }, START_MS);
    };
    r.up = start().then(() => void (this.failed.n = 0), (err: Error) => {
      this.failed = { at: Date.now(), n: this.failed.n + 1, why: err.message };
      console.error("[browser] it did not start:", err.message);
      proc.kill("SIGKILL");
      throw err;
    });
    r.up.catch(() => {});
    return r;
  }
  private order<T = unknown>(r: Room, o: Order, ms = 60_000): Promise<T> {
    r.usedAt = Date.now();
    return new Promise((ok, no) => {
      const id = ++r.n, timer = setTimeout(() => (r.waits.delete(id), no(new Error("The page did not answer in time."))), ms), end = <V>(f: (v: V) => void) => (v: V) => (clearTimeout(timer), f(v));
      r.waits.set(id, { ok: end(ok as (v: unknown) => void), no: end(no) });
      if (!r.proc.connected) return end(no)(new Error("The browser stopped."));
      r.proc.send({ ...o, id } as Order, (e) => e && r.waits.get(id)?.no(new Error("The browser stopped.")));
    });
  }
  /** Where the system lists what runs in this room, with its limits. Nothing else is in it: it has the room's own name. */
  private group(r: Room): string | null {
    try { const at = readFileSync(`/proc/${r.proc.pid}/cgroup`, "utf8").trim().split("::")[1]; if (basename(at) === `${unitOf(r.run)}.scope`) r.cgroup = `/sys/fs/cgroup${at}`; } catch { /* gone, or not begun */ }
    return r.cgroup ?? null;
  }
  /**
   * Until not one process of the room is left. It has `ms` to go by itself; then all of it is ended at once. That it
   * ended is said by the system: nobody is in the group, or there is no such group in the place where it was. What
   * cannot be read says nothing. One that was never seen in its group was told nothing, so there is only itself. Its
   * own end is heard a moment after the system's word, and until then the next page would be sent to it (`gone`).
   */
  private async ended(r: Room, ms: number): Promise<void> {
    const g = this.group(r), left = () => {
      if (r.proc.pid && r.proc.exitCode === null && r.proc.signalCode === null) return true;
      if (!g) return false;
      try { return !/^populated 0$/m.test(readFileSync(`${g}/cgroup.events`, "utf8")); } catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT" || existsSync(g) || !existsSync(dirname(g)); }
    };
    for (let t = 0; left(); t += 25) {
      if (t > ms + 8000) throw new Error("The browser could not be ended.");
      if (t >= ms) { r.proc.kill("SIGKILL"); if (g) try { writeFileSync(`${g}/cgroup.kill`, "1"); } catch { /* it just went */ } }
      await new Promise((ok) => setTimeout(ok, 25));
    }
  }
  private inTurn(user: string, f: () => Promise<void>): Promise<void> {
    const p = (this.turns.get(user) ?? Promise.resolve()).then(f, f);
    this.turns.set(user, p);
    return p;
  }
  /** This person's earlier browsers are gone, down to the last process. */
  private async over(user: string): Promise<void> {
    for (const r of this.old) if (r.user === user) {
      await this.ended(r, 1000);
      this.old.delete(r);
      rmSync(r.run, { recursive: true, force: true });
    }
  }
  /** For what has no answer: his hand, and that a picture was drawn. */
  private pass(r: Room, o: Order): void { if (r.proc.connected) r.proc.send(o, () => {}); }

  private listens(r: Room): void {
    r.proc.on("message", (m) => { try { if (isSaid(m)) return this.heard(r, m); } catch (e) { console.error("[browser]", (e as Error).message); } this.broken(r); });
  }
  /** It says what it never would. Nothing more is taken from it; the rest follows from its end (`gone`). */
  private broken(r: Room): void {
    r.proc.removeAllListeners("message");
    console.error("[browser] it said something that is not in its language, so it was ended");
    r.proc.kill("SIGKILL");
  }
  private heard(r: Room, m: Said): void {
    if ("re" in m) {
      const w = r.waits.get(m.re);
      r.waits.delete(m.re);
      return m.ok ? w?.ok(m.v) : w?.no(new Error(m.why));
    }
    const t = r.tabs.get(m.tab);
    if (m.ev === "file") this.came(r, m);
    if (!t) return;
    if (m.ev === "frame") {
      if (!t.ws || t.ws.bufferedAmount > 4e6) return this.pass(r, { do: "ack", tab: t.id, fine: m.fine });
      const head = Buffer.alloc(6);
      head.writeUInt16LE(Math.round(m.w), 0);
      head.writeUInt16LE(Math.round(m.h), 2);
      head.writeUInt16LE(m.fine ? 1 : 0, 4);
      return t.ws.send(Buffer.concat([head, m.jpg]));
    }
    if (m.ev === "leaving") {
      const say = (yes: boolean) => this.pass(r, { do: "let", tab: t.id, ask: m.ask, yes });
      t.asking = new AbortController();
      return void (t.bot && t.leaves ? t.leaves(m.list, t.asking.signal).then(say, () => say(false)) : say(false));
    }
    if (m.ev === "moot") return t.asking?.abort();
    if (m.ev === "page") Object.assign(t, { state: m.s, url: m.s.url || t.url });
    if (m.ev === "gone") (this.end(t), r.tabs.delete(t.id));
    this.tell(t, m);
  }
  private tell(t: Tab, m: object): void { if (t.ws?.readyState === 1) t.ws.send(JSON.stringify(m)); }
  private end(t: Tab): void {
    const f = t.taken;
    Object.assign(t, { bot: null, leaves: null, taken: null, view: null, handing: null });
    f?.();
  }
  /** The one that runs here can be older than the newest on the disk, which is all `why` looks at. */
  private tooOld(r: Room): boolean {
    try { r.engine.at = statSync(join(r.engine.dir, "ready")).mtimeMs; } catch { /* taken away since: what was known of it stands */ }
    return Date.now() - r.engine.at > LIMITS.engineMs;
  }
  /** What nobody looks at and nobody drives is closed; a browser without pages goes, and so does one that is too old, whoever has it open. */
  private tidy(): void {
    const old = Date.now() - LIMITS.idleMs;
    for (const r of this.rooms.values()) {
      if (r.proc.connected && this.tooOld(r)) { r.over = "It was closed for a newer browser. Open the page again to go on."; r.proc.disconnect(); continue; }
      for (const t of r.tabs.values()) if ((!t.ws || !t.seen) && !(t.bot && t.ws) && t.usedAt < old) (this.pass(r, { do: "close", tab: t.id }), this.end(t), r.tabs.delete(t.id), this.tell(t, { ev: "gone", why: "" }));
      if (!r.tabs.size && r.usedAt < old) r.proc.disconnect();
    }
  }

  /* ── His app ── */
  upgrade(req: IncomingMessage, socket: import("node:net").Socket, head: Buffer): boolean {
    if (!/^\/app\/live\?/.test(req.url ?? "")) return false;
    const no = (s: string) => (socket.end(`HTTP/1.1 ${s}\r\nConnection: close\r\n\r\n`), true), host = String(req.headers.host ?? "");
    let from = "";
    try { from = new URL(String(req.headers.origin)).host; } catch { /* none */ }
    if (!host || from !== host) return no("403 Forbidden"); // another site's page has his cookie too
    const user = this.d.who(req), tab = new URL(req.url!, "http://x").searchParams.get("tab") ?? "";
    if (!user) return no("401 Unauthorized");
    if (!this.d.may(user) || !/^[\w-]{1,80}$/.test(tab)) return no("404 Not Found");
    const had = this.lines.get(user.userId) ?? 0;
    if (had >= LIMITS.lines) return no("429 Too Many Requests");
    this.know(host);
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.lines.set(user.userId, (this.lines.get(user.userId) ?? 0) + 1);
      ws.once("close", () => this.lines.set(user.userId, this.lines.get(user.userId)! - 1));
      this.d.join(ws, req);
      this.sits(user.userId, tab, ws);
    });
    return true;
  }
  /** A name the app is opened by is never opened in the browser. */
  private know(host: string): void {
    const name = host.toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    if (this.names.has(name) || this.names.size > 200) return;
    this.names.add(name);
    for (const r of this.rooms.values()) this.pass(r, { do: "names", names: [...this.names] });
  }
  private sits(user: string, id: string, ws: WebSocket): void {
    const find = () => { const r = this.rooms.get(user); return { r, t: r?.tabs.get(id) }; };
    const out = (why: string) => ws.readyState === 1 && ws.send(JSON.stringify({ ev: "off", why }));
    ws.on("error", () => ws.close());
    ws.on("close", () => { const { r, t } = find(); if (r && t?.ws === ws) (Object.assign(t, { ws: null, seen: false, usedAt: Date.now() }), this.take(user, id), this.pass(r, { do: "ack", tab: id }), void this.order(r, { do: "seen", tab: id, seen: false }).catch(() => {})); });
    ws.on("message", (raw, binary) => {
      if (binary) return;
      let m: Record<string, any>;
      try { m = JSON.parse(String(raw)); } catch { return; }
      void this.asked(user, id, ws, m, find).catch((e: Error) => out(e.message));
    });
  }
  private async asked(user: string, id: string, ws: WebSocket, m: Record<string, any>, find: () => { r?: Room; t?: Tab }): Promise<void> {
    if (m.do === "show") {
      const u = this.d.user(user), why = !u || !this.d.may(u) ? "It is not offered here." : this.why();
      if (why) throw new Error(why);
      const r = this.room(user), url = String(m.url ?? ""), size = sizeOf(m.size);
      if (!/^https?:\/\/[^\s/]/i.test(url) || url.length > 8000) throw new Error("That is not a web address.");
      let t = r.tabs.get(id);
      const fresh = !t || m.fresh === true;
      if (t && fresh) this.take(user, id);
      if (!t) r.tabs.set(id, (t = { id, url, ws, state: null, seen: true, usedAt: Date.now(), bot: null, view: null, leaves: null, taken: null, drives: 0 }));
      if (t.ws && t.ws !== ws) t.ws.close(4000, "opened again");
      Object.assign(t, { ws, seen: m.seen !== false, usedAt: Date.now() });
      if (fresh) t.url = url;
      await r.up;
      await this.order(r, { do: "show", tab: id, url, size, seen: t.seen, fresh, ...(fresh && this.expects(user, url) ? { agent: true } : {}) });
      if (!fresh && t.state) this.tell(t, { ev: "page", tab: id, s: t.state });
      return;
    }
    const { r, t } = find();
    if (!r || t?.ws !== ws) return;
    t.usedAt = Date.now();
    if (m.do === "ack") return this.pass(r, { do: "ack", tab: id, fine: m.fine === true });
    if (m.do === "take") return this.take(user, id);
    if (m.do === "in") {
      const e = handOf(m.e);
      if (e && !t.bot) this.pass(r, { do: "in", tab: id, e });
      return;
    }
    if (m.do === "seen") return ((t.seen = m.seen === true), void (await this.order(r, { do: "seen", tab: id, seen: t.seen })));
    if (m.do === "go" && /^https?:\/\/[^\s/]/i.test(String(m.url)) && String(m.url).length < 8000) return (this.take(user, id), void (await this.order(r, { do: "go", tab: id, url: String(m.url), ...(this.expects(user, String(m.url)) ? { agent: true } : {}) })));
    if (m.do === "nav") return (this.take(user, id), void (await this.order(r, { do: "nav", tab: id, by: m.by === 0 ? 0 : m.by > 0 ? 1 : -1 }).catch(() => {})));
    if (m.do === "dialog") return void (await this.order(r, { do: "dialog", tab: id, ok: m.ok === true, ...(typeof m.text === "string" ? { text: m.text.slice(0, 4000) } : {}) }).catch(() => {}));
    if (m.do === "words") return this.tell(t, { ev: "words", text: String(await this.order(r, { do: "words", tab: id }).catch(() => "")).slice(0, 100_000) });
    if (m.do === "close") return (this.end(t), r.tabs.delete(id), this.pass(r, { do: "close", tab: id }), ws.close());
  }

  /* ── An agent he handed a page to ── */
  /** His app shows this page live right now. */
  on(user: string, tab: string): { url: string; title: string; state: PageState | null; view: View | null; bot: string | null; drive: number } | null {
    const t = this.rooms.get(user)?.tabs.get(tab);
    return t?.ws?.readyState === 1 ? { url: t.state?.url || t.url, title: t.state?.title ?? "", state: t.state, view: t.view, bot: t.bot, drive: t.drives } : null;
  }
  async drive(user: string, tab: string, bot: string, o: { leaves: Tab["leaves"]; taken: () => void }): Promise<void> {
    for (let i = 0; !this.on(user, tab); i++) { if (i > 80) throw new Error(UNSEEN); await new Promise((ok) => setTimeout(ok, 100)); }
    const r = this.rooms.get(user)!, t = r.tabs.get(tab)!;
    await r.up;
    this.take(user, tab); // whoever had it has it no more, and what was asked for them is over
    const mine = (t.handing = {});
    // It is there once it was opened; until then the order waits its turn.
    for (let i = 0; ; i++) try { await this.order(r, { do: "drive", tab, on: true }); break; } catch (e) {
      if (i < 41 && (e as Error).message === CLOSED) { await new Promise((ok) => setTimeout(ok, 100)); continue; }
      if (t.handing === mine) ((t.handing = null), this.tell(t, { ev: "drive", bot: null, why: (e as Error).message }));
      throw e;
    }
    if (t.handing !== mine) throw new Error(TAKEN);
    Object.assign(t, { bot, leaves: o.leaves, taken: o.taken, handing: null, drives: t.drives + 1 });
    this.tell(t, { ev: "drive", bot });
  }
  /** An agent opens this address in his app a moment from now. Where it is led on to before he has it, it is led as an agent. */
  expect(user: string, url: string): void { this.coming.set(user, { url, at: Date.now() }); }
  private readonly coming = new Map<string, { url: string; at: number }>();
  private expects(user: string, url: string): boolean {
    const x = this.coming.get(user), it = x?.url === url && Date.now() - x.at < 20_000;
    if (it) this.coming.delete(user);
    return it;
  }
  /** He has it again. The browser hears it first; everything else after. */
  take(user: string, tab: string): void {
    const r = this.rooms.get(user), t = r?.tabs.get(tab);
    if (!r || !(t?.bot || t?.handing)) return;
    this.pass(r, { do: "drive", tab, on: false });
    this.end(t);
    this.tell(t, { ev: "drive", bot: null });
  }
  /** `under`: only while it is still the hand-over of then. */
  private driven(user: string, tab: string, under?: { t: Tab; n: number }): { r: Room; t: Tab; n: number } {
    const r = this.rooms.get(user), t = r?.tabs.get(tab);
    if (!r || !t) throw new Error(CLOSED);
    if (t.ws?.readyState !== 1) throw new Error(UNSEEN);
    if (!t.bot || (under && (t !== under.t || t.drives !== under.n))) throw new Error(TAKEN);
    t.usedAt = Date.now();
    return { r, t, n: t.drives };
  }
  async look(user: string, tab: string): Promise<View> {
    const at = this.driven(user, tab), v = await this.order(at.r, { do: "look", tab }, STEP_MS);
    if (!isView(v)) throw (this.broken(at.r), new Error("The browser stopped."));
    this.driven(user, tab, at);
    return (at.t.view = v);
  }
  async act(user: string, tab: string, o: Extract<Order, { do: "press" | "type" | "scroll" | "back" | "follow" }>): Promise<unknown> {
    const at = this.driven(user, tab), v = await this.order(at.r, o, STEP_MS);
    this.driven(user, tab, at);
    return v;
  }
  /** He wrote on the page that is open there himself. */
  async wrote(user: string, tab: string): Promise<boolean> {
    const at = this.driven(user, tab);
    return (await this.order(at.r, { do: "wrote", tab })) === true;
  }
  /** The step he is reading about right now. */
  doing(user: string, tab: string, say: string): void { const t = this.rooms.get(user)?.tabs.get(tab); if (t) this.tell(t, { ev: "doing", say }); }

  /* ── What came down ── */
  private came(r: Room, m: Extract<Said, { ev: "file" }>): void {
    if (m.state !== "here") return;
    const had = this.files.read().list[r.user] ?? [];
    if (!/^[\w-]{8,64}$/.test(m.id)) return;
    const at = join(this.folder(r.user, "files"), m.id), size = sizeOfFile(at); // what lies there, not what was said of it
    if (size < 0 || size > LIMITS.fileMax || had.reduce((n, f) => n + f.size, size) > LIMITS.filesMax) return (drop(at), void (m.state = "stopped"));
    m.size = size;
    this.files.change((s) => void (s.list[r.user] = [...had.filter((f) => f.id !== m.id), { id: m.id, name: m.name, size: m.size, at: Date.now() }]));
  }
  private mine(user: string): FileNote[] {
    const all = this.files.read().list[user] ?? [], keep = all.filter((f) => Date.now() - f.at < LIMITS.filesMs);
    if (keep.length < all.length) {
      for (const f of all) if (!keep.includes(f)) drop(join(this.folder(user, "files"), f.id));
      this.files.change((s) => void (s.list[user] = keep));
    }
    return keep;
  }
  private remove(user: string, id: string): void {
    const f = this.mine(user).find((x) => x.id === id);
    if (!f) throw new AppError(404, "That file is not there any more.");
    drop(join(this.folder(user, "files"), f.id));
    this.files.change((s) => void (s.list[user] = (s.list[user] ?? []).filter((x) => x.id !== id)));
  }

  /** Only what is on the list, and is a file: half of one, or what a broken browser left there, goes. While a browser of his runs this would be guessing. */
  private async sweep(user: string): Promise<void> {
    const dir = this.folder(user, "files"), list = this.mine(user), keep = list.filter((f) => { const n = sizeOfFile(join(dir, f.id)); return n >= 0 && n <= LIMITS.fileMax; });
    await wipeBut(dir, keep.map((f) => f.id));
    if (keep.length < list.length) this.files.change((s) => void (s.list[user] = keep));
  }

  /** His browser is closed, or everybody's. It is asked, so that a sign-in of a moment ago is written down; after four seconds it is ended. */
  private async shut(user?: string): Promise<void> {
    await Promise.all([...this.rooms.values(), ...this.old].filter((r) => !user || r.user === user).map((r) => { if (r.proc.connected) r.proc.disconnect(); return this.ended(r, 4000); }));
  }
  routes(on: Route): void {
    const may = (u: UserConfig) => { if (!this.d.may(u)) throw new AppError(404, "Not found"); };
    on("get", "/app/live/about", "user", async ({ user }) => {
      may(user);
      const e = this.engine(), profile = this.folder(user.userId, "profile"), kept = existsSync(profile) ? await used([profile]) : 0;
      return { on: this.settings.read().on && process.env.APP_BROWSER !== "off", why: this.why(), setUp: this.putting?.state ?? null, version: e?.version ?? null, checked: e?.at ?? null, open: this.rooms.get(user.userId)?.tabs.size ?? 0, kept: Number.isFinite(kept) ? kept : 0, files: this.mine(user.userId) };
    });
    on("post", "/app/live/switch", "user", async ({ user, body }) => {
      may(user);
      this.settings.change((s) => void (s.on = body.on === true));
      if (body.on !== true) await this.shut();
    });
    on("post", "/app/live/set-up", "user", async ({ user }) => {
      may(user);
      this.putIn();
    });
    on("post", "/app/live/forget", "user", async ({ user }) => {
      may(user);
      const id = user.userId;
      await this.inTurn(id, async () => {
        await this.shut(id);
        await wipe(this.folder(id, "."));
        this.files.change((s) => void delete s.list[id]);
      });
    });
    on("get", "/app/live/file", "user", async ({ c, user }) => {
      may(user);
      const f = this.mine(user.userId).find((x) => x.id === c.req.query("id"));
      if (!f) throw new AppError(404, "That file is not there any more.");
      const it = await openFile(join(this.folder(user.userId, "files"), f.id), LIMITS.fileMax);
      if (!it) throw new AppError(409, "What lies there is not the one that came down, so it was not opened. Delete it here.");
      // Always a file to keep, never a page of this app.
      return new Response(it.body, { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(it.size), "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" } });
    });
    on("post", "/app/live/file/remove", "user", ({ user, body }) => (may(user), this.remove(user.userId, str(body.id, "The file", 80))));
  }
}

const unitOf = (run: string) => basename(run).replace(/[^\w-]/g, "_");
const num = (v: unknown, lo: number, hi: number): number => { const n = Number(v); if (!Number.isFinite(n)) throw new Error("Not understood."); return Math.min(hi, Math.max(lo, n)); };
function sizeOf(v: any): Size {
  const w = Math.round(num(v?.w, 240, 2600)), h = Math.round(num(v?.h, 200, 2000));
  // The picture itself stays within what a phone draws in time.
  return { w, h, scale: Math.min(num(v?.scale, 1, 3), Math.sqrt(4.2e6 / (w * h))), touch: v?.touch === true, dark: v?.dark === true };
}
/** One thing his hand did, or null when it is not one. */
function handOf(v: any): Hand | null {
  try {
    const at = (n: unknown) => num(n, -50, 3000), mod = num(v.mod ?? 0, 0, 15), s = (x: unknown, n: number) => { if (typeof x !== "string" || x.length > n) throw new Error(); return x; };
    if (v.k === "mouse" && ["down", "up", "move"].includes(v.t)) return { k: "mouse", t: v.t, x: at(v.x), y: at(v.y), b: ([0, 1, 2] as const)[num(v.b, 0, 2)] ?? 0, n: Math.round(num(v.n, 0, 3)), mod };
    if (v.k === "wheel") return { k: "wheel", x: at(v.x), y: at(v.y), dx: num(v.dx, -4000, 4000), dy: num(v.dy, -4000, 4000), mod };
    if (v.k === "touch" && ["start", "move", "end", "cancel"].includes(v.t) && Array.isArray(v.p) && v.p.length < 6) return { k: "touch", t: v.t, p: v.p.map((p: unknown[]) => [at(p[0]), at(p[1]), Math.round(num(p[2], 0, 1e9))]) };
    if (v.k === "key" && ["down", "up"].includes(v.t)) return { k: "key", t: v.t, key: s(v.key, 24), code: s(v.code ?? "", 24), vk: Math.round(num(v.vk ?? 0, 0, 255)), mod, ...(v.text ? { text: s(v.text, 4) } : {}) };
    if (v.k === "text") return { k: "text", s: s(v.s, 20_000) };
    if (v.k === "pick") return { k: "pick", i: Math.round(num(v.i, 0, 5000)) };
  } catch { /* not one */ }
  return null;
}
