/**
 * The browser host: one person's real browser, in a process of its own beside the gateway. It opens the room
 * (scripts/browser-jail.py), stands at its one door (egress.ts), and carries out what live.ts orders over the
 * process line. It is started with an empty environment and holds no key; if the gateway goes, it goes.
 *
 * What he types passes through here to the page and nowhere else. Nothing in this file writes a log.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { egress, type Egress } from "./egress.js";
import { clear, used } from "./folder.js";
import { Line, NOT_DONE } from "./line.js";
import { apart, hostOf, isNoise, ledOn, Leave, leavingRisk, LONG_CHOICE, NO_CHOICE, questionRisk, SAME_CHOICE, smallTalk, weight, THEIRS, type Control, type Out, type Risk, type Sent, type Yes } from "./risk.js";
import { fit, URL_MOST } from "./shape.js";
import { Sockets } from "./sockets.js";

export interface Start { run: string; engine: string; profile: string; downloads: string; jail: string; sight: string; tz: string; names: string[]; allow: string[]; pages: number; fileMax: number; diskMax: number }
export interface Size { w: number; h: number; scale: number; touch: boolean; dark: boolean }
/** One thing he did on the picture. */
export type Hand =
  | { k: "mouse"; t: "down" | "up" | "move"; x: number; y: number; b: 0 | 1 | 2; n: number; mod: number }
  | { k: "wheel"; x: number; y: number; dx: number; dy: number; mod: number }
  | { k: "touch"; t: "start" | "move" | "end" | "cancel"; p: Array<[x: number, y: number, id: number]> }
  | { k: "key"; t: "down" | "up"; key: string; code: string; vk: number; mod: number; text?: string }
  | { k: "text"; s: string }
  | { k: "pick"; i: number };
export type Order = { id?: number } & (
  | { do: "start"; c: Start } | { do: "names"; names: string[] }
  | { do: "show"; tab: string; url: string; size: Size; seen: boolean; fresh?: boolean; /** It is an agent that opens it. */ agent?: boolean } | { do: "close"; tab: string } | { do: "seen"; tab: string; seen: boolean } | { do: "go"; tab: string; url: string; agent?: boolean }
  | { do: "nav"; tab: string; by: -1 | 0 | 1 } | { do: "in"; tab: string; e: Hand } | { do: "ack"; tab: string; fine?: boolean } | { do: "words"; tab: string }
  | { do: "dialog"; tab: string; ok: boolean; text?: string } | { do: "drive"; tab: string; on: boolean } | { do: "let"; tab: string; ask: string; yes: boolean }
  | { do: "wrote"; tab: string } | { do: "look"; tab: string } | { do: "back"; tab: string } | { do: "scroll"; tab: string; by: number }
  /* `n` is a number of the look `look`, the one it was judged on, and of no other. */
  | { do: "follow"; tab: string; n: number; look: number; to: string; say: string }
  | { do: "press"; tab: string; n: number; look: number; near?: string; say: string; /** What he already said yes to. */ yes: Yes | null }
  | { do: "type"; tab: string; n: number; look: number; text: string; enter: boolean; near?: string; say: string; yes: Yes | null });
export interface View { /** Its own number: what is done with a number from it says so. */ look: number; title: string; url: string; lang: string; text: string; controls: Control[]; at: number; high: number; all: number; notes: string[] }
export interface PageState { url: string; title: string; loading: boolean; back: boolean; fwd: boolean; fail: string | null; status: number }
/** One thing a page wants to do and he is asked about: to send something to `url`, or to have its own question answered with OK (`words`). `does`: what is in it. `times`: so many of these; of small ones without a name `does` says which. */
export interface Wanted { kind: Risk["kind"]; why: string; url: string; /** How it is sent (POST, …). */ how?: string; words?: string; does?: string; times?: number }
export type Said =
  | { re: number; ok: boolean; v?: unknown; why?: string }
  | { ev: "frame"; tab: string; jpg: Buffer; w: number; h: number; /** At his screen's own sharpness. */ fine: boolean }
  | { ev: "page"; tab: string; s: PageState } | { ev: "ptr"; tab: string; x: number; y: number; say: string } | { ev: "tell"; tab: string; m: Record<string, unknown> }
  | { ev: "fields"; tab: string; list: number[][] } | { ev: "dialog"; tab: string; type: string; text: string; fill: string } | { ev: "gone"; tab: string; why: string }
  | { ev: "file"; tab: string; id: string; name: string; size: number; state: "coming" | "here" | "stopped" } | { ev: "leaving"; tab: string; ask: string; list: Wanted[] }
  | { ev: "moot"; tab: string };

const TAKEN = "They took the page back. It did not happen.", ANEW = "The page was looked at again since, so that number can be something else by now. Nothing was done. Look again.", WORLD = "ahi";
const NOTHING_KEPT = { maxTotalBufferSize: 0, maxResourceBufferSize: 0 };
const ALL = { patterns: [{ urlPattern: "*", requestStage: "Request" }] };
/** What of these comes to be under a page waits, before a line of it runs, until it is let go. */
const held = (...types: string[]) => ({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: types.map((type) => ({ type })) });
const UNWATCHED = (what: string) => `${what} could not be watched, so it was not started.`;
/** For so long after a step he is asked about what still wants to leave. A page that he said yes to can take a while with it (a bank thinks); the yes itself is over by then. */
const AFTER = 4000, LATE = 19_000;
/** More of what has no name is not small talk. */
const SMALL = 2000;
/** One question lists no more than he can read at once; the rest is the next one. */
const LISTED = 6;
/** So many small ones without a name share a line of it. */
const TOGETHER = 5;
const ALIKE = "The page wanted to send several things at once that read the same here and are not the same, so nobody could say yes to them one by one. None of them was sent. This step is theirs to do: ask them to take the page.";
const UNSAVED = "Something on this page is not saved, and leaving it would lose that. So it was not left. Tell them; they can take the page and save it or leave it themselves.";
const BLIND = "More was typed into secret fields in this browser than can be kept track of, so its pages are not shown to you until it has started anew. They can go on themselves.";
const NOT_THERE = "It did not work on the page.", RESTLESS = "A part of the page could not be told to keep still, so nothing was pressed or written. Try again in a moment.";
/** What the helper in a page can say went wrong (browser-sight.js, `no`). Only these are sentences of ours. */
const SAYS = new Map(Object.entries({
  gone: "It is not on the page any more. Look again.", changed: "It is not the same as when it was looked at. Look again.", around: "What stands around it changed after they were asked. Look again.",
  fields: "What is filled in there changed after they were asked. Look again.", hidden: "It is hidden on the page now. Look again.", over: "Something lies over it. Close that first.", secret: "Passwords, codes and card numbers are typed by them only.", untypable: "Nothing can be typed there.",
  late: "What stands around it, or in another field, changed while it was written, so it was not sent off. What was written is in the field. Look again.",
  moved: "The page moved the cursor away from that field, so writing stopped there. Look again.", choice: NO_CHOICE, same: SAME_CHOICE, long: LONG_CHOICE,
}));
/** An error on its way to the gateway. What is not one of ours was made of what the browser sent, and may quote it. */
export const whyOf = (e: Error): string => (e.constructor === Error && !("code" in e) ? e.message : NOT_DONE);
const wait = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
const FLAGS = [
  "--headless", "--remote-debugging-pipe", "--user-data-dir=/profile", "--proxy-bypass-list=<-loopback>", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--deny-permission-prompts", "--disable-extensions", "--disable-sync", "--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-breakpad", "--disable-crash-reporter", "--password-store=basic",
  "--disable-gpu", "--mute-audio", "--hide-scrollbars", "--no-first-run", "--lang=en-US", "--accept-lang=en-US,en,he", "--disk-cache-size=157286400", "--renderer-process-limit=8", "--site-per-process", "--js-flags=--max-old-space-size=700",
];

/** A page, or a window it opened. */
interface Sheet { target: string; session: string; tab: Tab; frames: Map<string, string>; url: string; /** What it and its other addresses have in common, by the browser's own list of endings (“shop.co.uk”). */ home?: string; /** Where it is on its way to. */ going: string; title: string; loading: boolean; /** When its own words were all there. */ readAt: number; status: number; fail: string | null; busy: Map<string, number>; acks: number[]; asked: number; /** Still the empty page it was made with: nothing to show him yet. */ bare: boolean; /** What every part of it was told for now, the parts that come meanwhile too (`still`). */ told?: Told; /** A picture is on its way, and when to stop believing it. */ due?: NodeJS.Timeout }
/** What the app calls a tab: the page, and on top of it the windows it opened. */
interface Tab {
  id: string; sheets: Sheet[]; size: Size; seen: boolean;
  /** An agent has it; `watched` comes first: what leaves every part of it is looked at, the parts that come later too. */ driving: boolean; watched: boolean; /** Goes up when he takes it back; a step that began under another number is over. */ turn: number;
  /** The step before has ended. */ last?: Promise<void>;
  /** The step under way, and a moment after it: until then he is asked about what wants to leave the page. What he said yes to for it, and whether he said no. */ until: number; leave: Leave; no: boolean; /** What it wanted to send could not be told apart. */ alike: boolean; /** He said yes to something in it. */ said: boolean; /** It would have left something that is not saved. */ unsaved: boolean;
  /** The address an agent was let go to, until he has the page himself: from there it is led on to no deed. */ led: string | null;
  /** The page is opening: until then it may load what every visit loads. */ loads: number; /** To whom it wanted to send something by itself, since the last look. */ refused: Set<string>; /** It was said that its live lines are held. */ mute: boolean;
  /** What waits for his answer: one question for all of it. */ held: Held[]; asking: { id: string; of: Held[] } | null; askSoon?: NodeJS.Timeout;
  /** Written on this page: by an agent, and whether by him. */ wrote: string[]; his: boolean;
  /** When he, or an agent, last moved it: then the picture is quick, else sharp. */ movedAt: number; fine: "no" | "soon" | "out"; again: boolean;
  /** The last look there was, and where each of its numbers is. */ look: number; spots: Array<{ from: number; frame: Frame }>; notes: string[]; dialog: ((ok: boolean, text?: string) => void) | null; touchedAt: number;
}
/** Something that wants to leave, and how it is let go or stopped. */
interface Held extends Out { go(yes: boolean): void; words?: string; sent?: Sent }
/** What works behind a page without being one: its own workers (`of` that page), or the shared and the stay-behind ones of a whole site. */
interface Helper { target: string; type: string; url: string; of: Sheet | null }
/** What each part does with a press or a letter that is not for it, and how that ends (browser-sight.js). */
const ENDS = { shield: "disarm", elsewhere: "letGo" } as const;
interface Told { on: keyof typeof ENDS; /** The order that stands in each process of the page. */ ids: Map<string, string>; /** Everyone who was told has heard it. */ all: Promise<void> }
interface Frame { session: string; frame: string; /** The helper in it (`helper`). */ sight: string; dx: number; dy: number }

const read = (p: number | "self", f: string) => { try { return readFileSync(`/proc/${p}/${f}`, "utf8"); } catch { return ""; } };
/** It has ended: it is not there any more, or only its number is. What cannot be read for another reason has not. */
const ended = (p: number) => { try { return /^State:\s+[ZX]/m.test(readFileSync(`/proc/${p}/status`, "utf8")); } catch (e) { return ["ENOENT", "ESRCH"].includes((e as NodeJS.ErrnoException).code!); } };
/** Its number in each process room it is in, the outermost first. */
const numbers = (p: number | "self") => /^NSpid:\s+(.*)$/m.exec(read(p, "status"))?.[1].trim().split(/\s+/) ?? [];
/** Every process that hangs under this one. */
export function below(top: number): number[] {
  const kids = new Map<number, number[]>(), all: number[] = [], add = (p: number) => { for (const k of kids.get(p) ?? []) (all.push(k), add(k)); };
  for (const p of readdirSync("/proc")) if (/^\d+$/.test(p)) { const up = Number(/^PPid:\s+(\d+)/m.exec(read(Number(p), "status"))?.[1] ?? 0); kids.set(up, [...(kids.get(up) ?? []), Number(p)]); }
  add(top);
  return all;
}
/** Each process of the room, from outside: `null` when every wall stands, or what is missing. */
export function wallsOf(jail: number): string | null {
  const ns = (p: number | "self", k: string) => { try { return readlinkSync(`/proc/${p}/ns/${k}`); } catch { return ""; } };
  let pages = 0, own = "";
  for (const p of below(jail)) {
    const cmd = read(p, "cmdline"), st = read(p, "status"), num = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(st)?.[1] ?? 0);
    if (!cmd.startsWith("browser\0") && !cmd.includes("--type=")) continue;
    if (ns(p, "net") === ns("self", "net") || ns(p, "user") === ns("self", "user") || ns(p, "pid") === ns("self", "pid")) return "a part of the browser is outside its room";
    if (num("NoNewPrivs") !== 1 || num("Seccomp") !== 2) return "the kernel filter is not there";
    if (!cmd.includes("--type=")) own = ns(p, "user");
    if (cmd.includes("--no-sandbox")) return "its own sandbox is off";
    if (cmd.includes("--type=renderer")) {
      pages++;
      if (num("Seccomp_filters") < 2 || ns(p, "user") === own) return "a page is outside the browser's own sandbox";
    }
  }
  return own && pages ? null : "the browser's processes were not found";
}

export class Host {
  private line!: Line;
  private c!: Start;
  private jail!: ChildProcess;
  private door!: Egress;
  private sockets!: Sockets;
  private readonly tabs = new Map<string, Tab>();
  private readonly bySession = new Map<string, Sheet>();
  private readonly helpers = new Map<string, Helper>();
  private readonly coming = new Map<string, (session: string) => void>();
  private readonly refusals = new Map<string, string>();
  private readonly files = new Map<string, { tab: string; name: string }>();
  private came = 0;
  private up = false;
  /** What stood in secret fields, as numbers nobody can turn back (browser-sight.js, `mark`). */
  private readonly marks = new Map<string, number>();
  /** The same for a field he is still writing in: only the last word of it counts. */
  private readonly writing = new Map<string, Array<[string, number]>>();
  /** There are more than can be kept: then an agent is shown no page of this browser any more. */
  private blind = false;
  /** Goes up with every look. No two browsers begin at the same. */
  private looks = randomInt(2 ** 30);
  private readonly base = BigInt(randomInt(2 ** 40, 2 ** 47)) * 4096n + BigInt(randomInt(4096));
  private agent = { desk: "", phone: "", version: "" };
  private sight = "";
  constructor(private readonly say: (m: Said) => void) {}

  /* ── Opening the room ── */
  async start(c: Start): Promise<{ version: string }> {
    this.c = c;
    this.sight = `${readFileSync(c.sight, "utf8").trim()}(${JSON.stringify(String(this.base))})`;
    for (const d of [c.run, c.profile, c.downloads]) mkdirSync(d, { recursive: true, mode: 0o700 });
    this.door = egress({ names: () => this.c.names, allow: c.allow, heard: () => this.sockets.heard(), refused: (h, why) => { this.refusals.set(h, why); if (this.refusals.size > 300) this.refusals.delete(this.refusals.keys().next().value!); } });
    const net = join(c.run, "net.sock"), live = join(c.run, "live.sock"), cdp = join(c.run, "cdp.sock"), file = join(c.run, "room.json");
    for (const f of [net, live, cdp]) rmSync(f, { force: true });
    await Promise.all([new Promise<void>((ok) => this.door.listen(net, ok)), new Promise<void>((ok) => this.door.live.listen(live, ok))]);
    // One caller, once: nothing that gets into the room later can take the line over.
    const first = new Promise<Socket>((ok) => { const s = createServer((x) => (s.close(), rmSync(cdp, { force: true }), ok(x))); s.maxConnections = 1; s.listen(cdp); });
    writeFileSync(file, JSON.stringify({ run: c.run, engine: join(c.engine, "chrome"), libs: join(c.engine, "libs"), fonts: join(c.engine, "fonts"), profile: c.profile, downloads: c.downloads, tz: c.tz, args: FLAGS }), { mode: 0o600 });
    let said = "";
    this.jail = spawn("/usr/bin/python3", ["-IB", c.jail, "enter", file], { env: {}, stdio: ["ignore", "ignore", "pipe"] });
    this.jail.stderr!.on("data", (b: Buffer) => { if (!this.up && said.length < 2000) said += b; }); // later it could hold a page's own words
    this.jail.on("exit", () => this.up && this.end("The browser stopped."));
    const line = await Promise.race([first, new Promise<never>((_ok, no) => { this.jail.on("exit", () => no(new Error(`The room did not open: ${said.trim().split("\n").at(-1) ?? ""}`))); setTimeout(() => no(new Error("The room did not open in time.")), 15_000).unref(); })]);
    this.line = new Line(line);
    this.sockets = new Sockets(this.line, this.door, (session) => {
      const t = this.whose(session);
      if (!t || t.mute) return;
      t.mute = true;
      t.notes.push("The page keeps a live line open. Nothing it wants to say on one is let out while you have the page; they can take it back if that is needed.");
    });
    this.listen();
    const v = await this.line.send("Browser.getVersion"), major = /Chrome\/(\d+)/.exec(v.product)?.[1] ?? "0";
    this.agent = { version: major, desk: String(v.userAgent).replace("HeadlessChrome", "Chrome"), phone: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36` };
    await this.line.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: "/downloads", eventsEnabled: true });
    await this.line.send("Target.setAutoAttach", held("page", "shared_worker", "service_worker"));
    const { targetId } = await this.line.send("Target.createTarget", { url: "about:blank" }); // a page to look at from outside
    await this.hello(targetId);
    await this.walled();
    void this.line.send("Target.closeTarget", { targetId }).catch(() => {});
    this.up = true;
    setInterval(() => void this.disk(), 5000).unref();
    return { version: String(v.product).split("/")[1] };
  }
  /** Nothing of a site is opened before the kernel has said that every wall stands. */
  private async walled(): Promise<void> {
    for (let i = 0; ; i++) {
      const lacks = wallsOf(this.jail.pid!);
      if (!lacks) return;
      if (i > 40) throw (this.stop(), new Error(`It was not opened: ${lacks}.`));
      await wait(50);
    }
  }
  stop(): void {
    this.up = false;
    this.jail?.kill("SIGKILL");
    this.door?.close();
    this.door?.live.close();
  }
  /** The folder of the moment. The gateway clears it when it closes a browser; where the gateway itself went, nobody else would. The room sees two sockets of it and cannot write there. */
  tidy(): void { try { if (this.c) rmSync(this.c.run, { recursive: true, force: true }); } catch { /* a few small files stay */ } }
  /** The good way out: it is asked first, so that a sign-in of a moment ago is written down. */
  async leave(): Promise<void> {
    const was = this.up;
    this.up = false;
    if (was) (void this.line.send("Browser.close").catch(() => {}), await Promise.race([new Promise((ok) => this.jail.once("exit", ok)), wait(2500)]));
    this.stop();
  }
  private end(why: string): void {
    for (const t of this.tabs.values()) this.say({ ev: "gone", tab: t.id, why });
    process.exit(0);
  }
  /** A page can store without end; the disk is everyone's. What came down counts too (live.ts clears that, once this has ended). */
  private async disk(): Promise<void> {
    const full = async () => (await used([this.c.profile, this.c.downloads])) >= this.c.diskMax;
    if (!this.up || !(await full()) || !this.up) return;
    if (!(await this.killed())) return this.end("A page filled the browser's space, so it was closed.");
    await this.clear();
    this.end("A page filled the browser's space, so it was closed and that was cleared.");
  }
  private clear = () => clear(this.c.profile);
  /**
   * The room is ended and not one process of it is left, so nobody can swap a folder for a link any more. The first
   * process of a process room is not gone before every other one in it is (the kernel sees to that), so it has to be among these.
   */
  private async killed(): Promise<boolean> {
    const all = below(this.jail.pid!), own = numbers("self").length, first = all.some((p) => { const n = numbers(p); return n.length === own + 1 && n[own] === "1"; }), left = () => !all.every(ended);
    this.stop();
    for (let i = 0; i < 500 && left(); i++) await wait(20);
    return first && !left();
  }

  /* ── What the browser tells ── */
  private listen(): void {
    const l = this.line, on = (m: string, f: (p: Record<string, any>, s: Sheet, session: string) => void) => l.on(m, (p, session) => { const s = this.bySession.get(session); if (s) f(p, s, session); });
    l.on("Target.attachedToTarget", (p, over) => void this.attached(p.sessionId, p.targetInfo, over).catch(() => {}));
    l.on("Target.detachedFromTarget", (p) => this.left(p.sessionId));
    on("Page.screencastFrame", (p, s) => {
      const t = s.tab, m = p.metadata;
      s.due = void clearTimeout(s.due);
      if (t.sheets.at(-1) !== s || !t.seen || s.bare) return void this.to(s, "Page.screencastFrameAck", { sessionId: p.sessionId });
      if (t.size.scale > 1.05 && Date.now() - t.movedAt > 1200) (void this.to(s, "Page.screencastFrameAck", { sessionId: p.sessionId }), this.fine(t));
      else {
        s.acks.push(p.sessionId);
        this.say({ ev: "frame", tab: t.id, jpg: Buffer.from(p.data, "base64"), w: m.deviceWidth, h: m.deviceHeight, fine: false });
        if (t.size.scale > 1.05) this.fine(t, 260);
      }
      if (t.size.touch) this.fieldsSoon(t);
    });
    const came = (session: string, s: Sheet, frame: string) => (void this.helper(session, frame).catch(() => {}), this.tell(s, session)); // it can be gone again already
    on("Page.frameAttached", (p, s, session) => came(session, s, p.frameId));
    on("Page.frameNavigated", (p, s, session) => {
      came(session, s, p.frame.id);
      if (session === s.session && !p.frame.parentId) (Object.assign(s, { bare: s.bare && p.frame.url === "about:blank", url: p.frame.unreachableUrl ?? p.frame.url + (p.frame.urlFragment ?? ""), home: p.frame.domainAndRegistry || undefined }, p.frame.unreachableUrl ? {} : { fail: null }), s.tab.sheets.length === 1 && this.fresh(s.tab), this.stateSoon(s), this.sure(s)); });
    on("Page.navigatedWithinDocument", (p, s) => { if (p.frameId === s.target) ((s.url = p.url), this.stateSoon(s)); });
    on("Page.frameStartedLoading", (p, s) => { if (p.frameId === s.target) (Object.assign(s, { loading: true, readAt: 0 }), this.stateSoon(s)); });
    on("Page.domContentEventFired", (_p, s) => void (s.readAt = Date.now()));
    on("Page.frameStoppedLoading", (p, s) => { if (p.frameId === s.target) ((s.loading = false), this.stateSoon(s)); });
    on("Page.loadEventFired", (_p, s, session) => { if (session === s.session) s.tab.loads = Math.min(s.tab.loads, Date.now() + 2000); this.stateSoon(s); });
    on("Network.requestWillBeSent", (p, s) => { if (!isNoise(p.request.url, s.url)) s.busy.set(p.requestId, Date.now()); if (p.type === "Document" && p.frameId === s.target) s.going = p.request.url; });
    on("Network.loadingFinished", (p, s) => void s.busy.delete(p.requestId));
    on("Network.loadingFailed", (p, s, session) => {
      s.busy.delete(p.requestId);
      if (p.type === "Document" && session === s.session && p.errorText !== "net::ERR_ABORTED") ((s.fail = this.why(p.errorText, s)), this.stateSoon(s));
    });
    on("Network.responseReceived", (p, s) => { if (p.type === "Document" && p.frameId === s.target) ((s.status = p.response.status), this.stateSoon(s)); });
    on("Runtime.bindingCalled", (p, s) => { if (p.name === "ahiTell") this.told(s, String(p.payload)); });
    on("Page.javascriptDialogOpening", (p, s, session) => this.asks(s, session, p));
    on("Page.fileChooserOpened", (_p, s) => this.say({ ev: "tell", tab: s.tab.id, m: { t: "chooser" } }));
    on("Inspector.targetCrashed", (_p, s, session) => { if (session === s.session) ((s.fail = "it used too much memory and was stopped"), (s.loading = false), this.stateSoon(s)); });
    l.on("Fetch.requestPaused", (p, session) => {
      const s = this.bySession.get(session), h = this.helpers.get(session), t = this.whose(session);
      if (t) this.leaves(t, session, p, s?.url ?? h!.url, s?.home ?? h?.of?.home, session === s?.session && p.frameId === s.target && p.resourceType === "Document");
      else this.out({ session, request: p.requestId, top: false }, true);
    });
    // This one kind of helper cannot be held (sockets.ts), so while an agent has a page it has no live line at all.
    l.on("Network.webSocketCreated", (_p, session) => { if (this.watching()) void this.endShared(session).catch(() => {}); });
    l.on("Browser.downloadWillBegin", (p) => {
      const tab = [...this.tabs.values()].find((t) => t.sheets.some((s) => s.target === p.frameId || s.frames.has(p.frameId)))?.id ?? "", name = this.unmark(String(p.suggestedFilename ?? "file").replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069/\\]/g, "").slice(0, 120)).slice(0, 400) || "file";
      if (this.files.size > 2 || this.came > 40) return void this.line.send("Browser.cancelDownload", { guid: p.guid }).catch(() => {}); // a page that throws files at him
      this.came++;
      this.files.set(p.guid, { tab, name });
      this.tabs.get(tab)?.notes.push(`A file came down: ${name}. It is kept apart, not opened; only they can take it.`);
      this.say({ ev: "file", tab, id: p.guid, name, size: 0, state: "coming" });
    });
    l.on("Browser.downloadProgress", (p) => {
      const f = this.files.get(p.guid);
      if (!f) return;
      if (p.state === "inProgress") return void (Math.max(p.receivedBytes, p.totalBytes) > this.c.fileMax && this.line.send("Browser.cancelDownload", { guid: p.guid }).catch(() => {}));
      this.files.delete(p.guid);
      this.say({ ev: "file", tab: f.tab, id: p.guid, name: f.name, size: p.receivedBytes, state: p.state === "completed" ? "here" : "stopped" });
    });
  }
  private to = (s: Sheet | { session: string }, method: string, params: Record<string, unknown> = {}) => this.line.send(method, params, s.session).catch(() => ({}) as Record<string, any>);
  private why(err: string, s: Sheet): string {
    let host = "";
    try { host = new URL(s.going).hostname.replace(/^\[|\]$/g, ""); } catch { /* none yet */ }
    const said = this.refusals.get(host);
    this.refusals.delete(host);
    return said ? { "private network": "that address is on a private network", "this app itself": "that is this app itself", "no site by that name": "there is no site by that name", "took too long": "the site took too long", "not a public web page": "that address is not a public web page" }[said] ?? "the site did not answer"
      : /CERT|SSL/.test(err) ? "its certificate is not right, so it may not be the real site" : /BLOCKED_BY_CLIENT/.test(err) ? "it was not allowed" : /TIMED_OUT/.test(err) ? "the site took too long" : "the site did not answer";
  }

  private async attached(session: string, info: Record<string, any>, over: string): Promise<void> {
    if (/worker/.test(info.type)) return this.help(session, { target: info.targetId, type: info.type, url: info.url, of: this.bySession.get(over) ?? this.helpers.get(over)?.of ?? null });
    const parent = this.bySession.get(over);
    if (parent) {
      // A frame from another site, in a process of its own.
      this.bySession.set(session, parent);
      parent.frames.set(info.targetId, session);
      return this.dress(session, parent, false).catch(() => {
        if (!this.bySession.has(session)) return;
        parent.tab.notes.push(UNWATCHED("A part of the page"));
        this.left(session); // nothing is asked of it any more
        void this.numb(session);
      });
    }
    const mine = this.coming.get(info.targetId), opener = [...this.tabs.values()].find((t) => t.sheets.some((s) => s.target === info.openerId));
    if (mine) return mine(session);
    // A window a page opened: it lies on top of that page, a few deep at most, and only right after someone pressed something.
    if (!opener) return void this.early.set(info.targetId, session); // `hello` is about to ask for it
    if (opener.sheets.length > 3 || Date.now() - opener.touchedAt > 5000) return this.shut(info.targetId, session);
    await this.lay(opener, info.targetId, session, info.url).catch(() => {
      opener.notes.push(UNWATCHED("A window the page opened"));
      return this.shut(info.targetId, session);
    });
  }
  /** What is not wanted still has to be let go on, or the page that made it stands still with it. So it goes on without scripts and without a network; where not even that can be had, it stays as it is. */
  private async numb(session: string): Promise<void> {
    await Promise.all([this.line.send("Emulation.setScriptExecutionDisabled", { value: true }, session), this.line.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, session)]).then(() => this.to({ session }, "Runtime.runIfWaitingForDebugger"), () => {});
  }
  private async shut(targetId: string, session: string): Promise<void> {
    await Promise.race([this.numb(session), wait(1500)]); // no answer: it has no process yet, so nothing of it runs and nobody waits for it
    await this.line.send("Target.closeTarget", { targetId }).catch(() => {});
  }
  private async lay(tab: Tab, target: string, session: string, url: string): Promise<Sheet> {
    const s: Sheet = { target, session, tab, frames: new Map(), url, going: url, title: "", loading: true, readAt: 0, status: 0, fail: null, busy: new Map(), acks: [], asked: 0, bare: !tab.sheets.length }, under = tab.sheets.at(-1);
    this.bySession.set(session, s);
    tab.sheets.push(s);
    if (under) void this.stream(tab, under, false);
    await this.dress(session, s, true);
    if (tab.seen) await this.stream(tab, s, true);
    this.stateSoon(s);
    return s;
  }
  /** The browser holds every helper until it is told to go on. Never told, a page waits for its own workers for ever. */
  private async help(session: string, h: Helper): Promise<void> {
    this.helpers.set(session, h);
    const must = (m: string, p = {}) => this.line.send(m, p, session);
    await Promise.all([
      must("Target.setAutoAttach", held("worker")), must("Network.enable", NOTHING_KEPT),
      // What a page's own worker sends is seen at the page. The others are looked at from their birth: with one of them it cannot be begun later.
      ...(h.of ? [] : [must("Fetch.enable", ALL)]),
      ...(h.of ? h.of.tab.watched : this.watching()) ? [this.sockets.hold(session)] : [],
    ]);
    await this.to({ session }, "Runtime.runIfWaitingForDebugger");
  }
  /** Whose page a part or a helper works for. One that serves a whole site counts for the page an agent has. */
  private whose(session: string): Tab | undefined {
    const h = this.helpers.get(session);
    return this.bySession.get(session)?.tab ?? h?.of?.tab ?? (h && [...this.tabs.values()].filter((t) => t.driving).sort((a, b) => b.until - a.until)[0]);
  }
  private watching = () => [...this.tabs.values()].some((t) => t.watched);
  private async endShared(session: string): Promise<void> {
    const h = this.helpers.get(session);
    if (h?.type === "shared_worker" && this.sockets.any(session)) await this.line.send("Target.closeTarget", { targetId: h.target });
  }
  /** What every page and frame gets before a line of its own runs. Safety hangs on these, so where one of them fails there is no such page. */
  private async dress(session: string, s: Sheet, page: boolean): Promise<void> {
    const { tab } = s, must = (m: string, p = {}) => this.line.send(m, p, session);
    // Answered by the page's own process. A window for another site has none before it is let go, so these wait in line for it and are the first thing it hears.
    const own = Promise.all([
      must("Page.enable"), must("Network.enable", NOTHING_KEPT),
      must("Page.addScriptToEvaluateOnNewDocument", { source: this.sight, worldName: WORLD, runImmediately: true }),
      ...(page ? [must("Page.setInterceptFileChooserDialog", { enabled: true }), this.to({ session }, "Inspector.enable"), this.fit(session, tab.size)] : []),
      ...(tab.watched ? [this.alone(session, true)] : []),
    ]);
    own.catch(() => {}); // it is waited for below
    this.tell(s, session);
    // Answered by the browser itself: what leaves is looked at before anything runs that could send.
    await Promise.all([must("Target.setAutoAttach", held("iframe", "worker")), ...(tab.watched ? [this.guard(session)] : [])]);
    await Promise.all([this.to({ session }, "Runtime.runIfWaitingForDebugger"), own]);
  }
  private async fit(session: string, z: Size): Promise<void> {
    const v = this.agent.version, brands = [{ brand: "Chromium", version: v }, { brand: "Not)A;Brand", version: "24" }];
    await Promise.all([
      this.to({ session }, "Emulation.setDeviceMetricsOverride", { width: z.w, height: z.h, deviceScaleFactor: z.scale, mobile: z.touch, screenWidth: z.w, screenHeight: z.h }),
      this.to({ session }, "Emulation.setTouchEmulationEnabled", { enabled: z.touch, maxTouchPoints: 5 }),
      this.to({ session }, "Emulation.setFocusEmulationEnabled", { enabled: true }),
      this.to({ session }, "Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: z.dark ? "dark" : "light" }] }),
      this.to({ session }, "Emulation.setUserAgentOverride", { userAgent: z.touch ? this.agent.phone : this.agent.desk, userAgentMetadata: { brands, platform: z.touch ? "Android" : "Linux", platformVersion: z.touch ? "10.0.0" : "", architecture: z.touch ? "" : "x86", model: z.touch ? "K" : "", mobile: z.touch } }),
    ]);
  }
  private left(session: string): void {
    this.helpers.delete(session);
    this.sockets.gone(session);
    const s = this.bySession.get(session);
    this.bySession.delete(session);
    if (!s) return;
    if (s.session !== session) return void s.frames.forEach((v, k) => v === session && s.frames.delete(k));
    const t = s.tab, top = t.sheets.at(-1) === s;
    for (const x of s.frames.values()) this.bySession.delete(x);
    t.sheets = t.sheets.filter((x) => x !== s);
    const next = t.sheets.at(-1);
    if (top && next && t.seen) void this.stream(t, next, true);
    if (next) this.stateSoon(next);
    else if (this.tabs.get(t.id) === t) (this.tabs.delete(t.id), this.say({ ev: "gone", tab: t.id, why: "The page closed itself." }));
  }

  /* ── State and picture ── */
  private readonly soon = new Map<Sheet, NodeJS.Timeout>();
  private stateSoon(s: Sheet): void {
    if (this.soon.has(s)) return;
    this.soon.set(s, setTimeout(async () => {
      this.soon.delete(s);
      const h = (await this.to(s, "Page.getNavigationHistory")) as { currentIndex?: number; entries?: Array<{ url: string; title: string }> }, t = s.tab, i = h.currentIndex ?? 0;
      if (h.entries?.[i]) s.title = h.entries[i].title;
      if (t.sheets.at(-1) !== s) return;
      this.say({ ev: "page", tab: t.id, s: { url: this.blind ? s.url.replace(/^(\w+:\/\/[^/?#]*)[^]*/, "$1/").slice(0, URL_MOST) : this.unmarkUrl(s.url), title: this.blind ? "" : this.unmark(s.title.slice(0, 200)), loading: s.loading, back: this.before(h.entries, i) || t.sheets.length > 1, fwd: i < (h.entries?.length ?? 1) - 1, fail: s.fail, status: s.status } });
    }, 60));
  }
  /** The empty page a tab begins on is not a page to go back to. */
  private before = (entries: Array<{ url: string }> | undefined, i: number) => !!entries?.[i - 1] && !(i === 1 && entries[0].url === "about:blank");
  private async stream(t: Tab, s: Sheet, on: boolean): Promise<void> {
    s.acks = [];
    if (!on) return ((s.due = void clearTimeout(s.due)), void (await this.to(s, "Page.stopScreencast")));
    await this.to(s, "Page.startScreencast", { format: "jpeg", quality: 74, maxWidth: Math.round(t.size.w * t.size.scale), maxHeight: Math.round(t.size.h * t.size.scale) });
    this.sure(s);
  }
  /** A start that falls together with a new page can be lost without a word. Where no picture comes, it is started again. */
  private sure(s: Sheet, ms = 350): void {
    clearTimeout(s.due);
    s.due = setTimeout(async () => {
      const t = s.tab, there = () => this.up && t.seen && t.sheets.at(-1) === s && this.bySession.get(s.session) === s;
      if (!there()) return;
      await this.stream(t, s, false);
      if (there()) (await this.stream(t, s, true), ms < 6000 && this.sure(s, ms * 2));
    }, ms);
  }
  /** The moving picture has one dot for each point of the page. For a sharper screen a still one is taken once it stands, or a few a second where something keeps moving. */
  private fine(t: Tab, ms = 40): void {
    if (t.fine === "out") return void (t.again = true);
    if (t.fine === "soon") return;
    t.fine = "soon";
    setTimeout(async () => {
      const s = t.sheets.at(-1);
      if (!s || !t.seen || s.bare) return void (t.fine = "no");
      if (Date.now() - t.movedAt < 240) return ((t.fine = "no"), this.fine(t, 260));
      Object.assign(t, { fine: "out", again: false });
      const p = await this.to(s, "Page.captureScreenshot", { format: "jpeg", quality: 80, optimizeForSpeed: true });
      if (!p.data || !t.seen || t.sheets.at(-1) !== s) return void (t.fine = "no");
      this.say({ ev: "frame", tab: t.id, jpg: Buffer.from(p.data, "base64"), w: t.size.w, h: t.size.h, fine: true });
      setTimeout(() => t.fine === "out" && this.drew(t), 3000); // his app never said it was drawn
    }, ms);
  }
  private drew(t: Tab): void {
    t.fine = "no";
    if (t.again) this.fine(t, 160);
  }
  private fieldsAt = new Map<string, NodeJS.Timeout>();
  private fieldsSoon(t: Tab): void {
    if (this.fieldsAt.has(t.id)) return;
    this.fieldsAt.set(t.id, setTimeout(async () => {
      this.fieldsAt.delete(t.id);
      const list: number[][] = [];
      for (const f of await this.framesOf(t).catch(() => [])) for (const [x, y, w, h, s] of ((await this.ask(f, "sight.fields()").catch(() => [])) as number[][])) list.push([x + f.dx, y + f.dy, w, h, s]);
      this.say({ ev: "fields", tab: t.id, list });
    }, 350));
  }
  private told(s: Sheet, raw: string): void {
    let m: Record<string, any>;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === "mark") {
      if (this.blind) return; // one more changes nothing, and they would never end
      const l = (Array.isArray(m.m) ? m.m : []).filter((x: unknown): x is [string, number] => Array.isArray(x) && typeof x[0] === "string" && Number.isInteger(x[1]) && x[1] > 2 && x[1] <= 64);
      if (m.f) this.writing.set(String(m.f), l);
      else for (const [h, n] of l) this.marks.set(h, n);
      if (!l.length || this.marks.size > 400 || this.writing.size > 100) this.blind = true;
      return;
    }
    if (m.t === "title") return this.stateSoon(s);
    if (!s.tab.driving || m.t === "pick") this.say({ ev: "tell", tab: s.tab.id, m });
  }
  private asks(s: Sheet, session: string, p: Record<string, any>): void {
    const t = s.tab, answer = (accept: boolean, promptText?: string) => ((t.dialog = null), void this.line.send("Page.handleJavaScriptDialog", { accept, ...(promptText !== undefined ? { promptText } : {}) }, session).catch(() => {}));
    // It is about to be left with something on it that is not saved. That is his to say, never an agent's.
    if (p.type === "beforeunload") {
      if (!t.driving && t.seen) return (t.dialog = answer), this.say({ ev: "dialog", tab: t.id, type: p.type, text: "", fill: "" });
      Object.assign(t, { unsaved: true });
      if (t.driving) this.say({ ev: "tell", tab: t.id, m: { t: "unsaved" } });
      return answer(false);
    }
    if (++s.asked > 8) return answer(false); // one that asks without end is not heard any more
    if (!t.driving) return (t.dialog = answer), this.say({ ev: "dialog", tab: t.id, type: p.type, text: String(p.message).slice(0, 1000), fill: String(p.defaultPrompt ?? "").slice(0, 500) });
    const words = String(p.message).slice(0, 1000), note = (then: string) => t.notes.push(`The page ${p.type === "alert" ? "said" : "asked"}: “${words.slice(0, 300)}”. ${then}`), his = "They can answer it themselves if they take the page.";
    if (p.type === "alert") return note(""), answer(true);
    // What would go back is the page's own proposal, and he does not see it: so an agent gives none.
    if (p.type === "prompt") return note(`It wants something written back, so it was answered Cancel. ${his}`), answer(false);
    // Whatever he said yes to before, he has not read this: he is asked with its words.
    const go = (yes: boolean) => (note(`It was answered ${yes ? "OK" : `Cancel. ${his}`}`), answer(yes));
    if (Date.now() > t.until || t.no) return go(false);
    t.held.push({ go, risk: questionRisk(words), url: s.url, words });
    this.askOnce(t);
  }

  /* ── What leaves the page while an agent acts ── */
  private async guard(session: string): Promise<void> {
    await Promise.all([this.line.send("Fetch.enable", ALL, session), this.sockets.hold(session)]);
  }
  /** The site's helper in the background would answer for the page. */
  private alone = (session: string, on: boolean) => this.line.send("Network.setBypassServiceWorker", { bypass: on }, session);
  /** Still there. What went away meanwhile needs no watching. */
  private there = (session: string) => this.bySession.has(session) || this.helpers.has(session);
  private unguard(session: string): void {
    this.sockets.free(session);
    void this.to({ session }, "Fetch.disable");
    void this.alone(session, false).catch(() => {});
  }
  /** Another page is there: what it loads for itself is what every visit loads, and what the one before still wanted to send went with it. */
  private fresh(t: Tab): void {
    if (t.held.length) t.notes.push("The page moved on before they answered, so what it wanted to send was not sent.");
    this.drop(t);
    // The way there is done: the same address once more is a step of its own.
    Object.assign(t, { loads: Date.now() + 10_000, wrote: [], his: false, ...(t.led === null || t.sheets[0]?.bare ? {} : { led: "" }) });
  }
  private leaves(t: Tab, session: string, p: Record<string, any>, page: string, home: string | undefined, top: boolean): void {
    const go = (yes: boolean) => this.out({ session, request: p.requestId, top }, yes);
    // An agent's own way there: it is led on to the same place under another name, or to where only looking is done. In a step that has its own question he is asked instead, as about all it sends.
    if (top && t.led !== null && Date.now() > t.until - 1 && /^(GET|HEAD)$/.test(p.request.method)) {
      const no = ledOn(t.led, p.request.url), s = t.sheets.at(-1)!;
      if (!no) return go(true);
      return go(false), void (s.bare ? ((s.fail = no), this.stateSoon(s)) : t.notes.push(`It did not open: ${no}. They can go there themselves.`));
    }
    if (!t.driving) return go(true);
    let risk: Risk | null;
    try { risk = leavingRisk({ method: p.request.method, url: p.request.url, type: p.resourceType, top, ...(p.request.postData !== undefined || !p.request.hasPostData ? { body: String(p.request.postData ?? "") } : {}), page, home, wrote: t.wrote, his: t.his, cookie: p.request.headers?.Cookie }); } catch { risk = { kind: "change", why: "It could not be read." }; }
    if (!risk || (risk.mild && Date.now() < t.loads)) return go(true);
    const { method, url, postData, hasPostData } = p.request, known = postData !== undefined || !hasPostData, body = String(postData ?? "");
    this.weigh(t, { go, risk, url, ...(known ? { key: createHash("sha256").update(JSON.stringify([method, url, body])).digest("base64") } : {}), small: known && body.length <= SMALL && p.resourceType !== "Document", sent: { method, url, ...(known ? { body } : {}) } });
  }
  /** In a step he is asked. By itself a page sends nothing as long as an agent has it, however long it waits for its moment. */
  private weigh(t: Tab, h: Held): void {
    if (Date.now() <= t.until && t.leave.lets(h)) return h.go(true);
    if (Date.now() > t.until) return h.go(false), this.refused(t, h.url);
    if (t.no) return h.go(false); // he said no to this step, and that is that
    t.held.push(h);
    this.askOnce(t);
  }
  private refused(t: Tab, url: string): void {
    const host = new URL(url).host;
    if (t.refused.has(host) || t.refused.size > 5) return;
    t.refused.add(host);
    t.notes.push(`By itself the page wanted to send something to ${host}. That is not let out while you have the page; they can take it back if it is needed.`);
  }
  /** A page that may not go somewhere stays where it is. */
  private out(h: { session: string; request: string; top: boolean }, go: boolean): void {
    void this.line.send(go ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId: h.request, ...(go ? {} : { errorReason: h.top ? "Aborted" : "BlockedByClient" }) }, h.session).catch(() => {});
  }
  /**
   * One press can set off a dozen requests: a moment is waited, and he is asked once, about each of them, the gravest
   * first. The same one sent twice is one line; so are a few small ones without a name that go to one place, each with
   * what is in it. Where two would read the same and are not, there is no question: none of them goes. A question of
   * the page's own stops the page, so it comes alone and before the rest.
   */
  private askOnce(t: Tab): void {
    if (t.asking || t.askSoon) return;
    t.askSoon = setTimeout(() => {
      delete t.askSoon;
      const each = new Map<unknown, Held[]>(), own = t.held.find((h) => h.words !== undefined);
      for (const h of own ? [own] : [...t.held].sort((a, b) => weight(b.risk.kind) - weight(a.risk.kind))) each.set(h.key ?? h, [...(each.get(h.key ?? h) ?? []), h]);
      // `lines`: what each line of the question stands for, and in it each request with the times it came.
      const lines: Held[][][] = [], last = new Map<string, Held[][]>();
      for (const same of each.values()) {
        const [h] = same, k = smallTalk(h) ? `${h.risk.kind} ${hostOf(h.url)}` : null, open = k ? last.get(k) : undefined;
        if (open && open.length < TOGETHER) open.push(same);
        else if (lines.length === LISTED) break;
        else { const l = [same]; lines.push(l); if (k) last.set(k, l); }
      }
      if (!lines.length) return;
      const all = lines.flat(), safe = (s: string) => this.unmark(s), told = own ? [""] : apart(all.map(([h]) => h.sent!), safe, all.length > lines.length ? 100 : 700);
      if (!told) return Object.assign(t, { alike: true, no: true }), t.until !== Number.POSITIVE_INFINITY && t.notes.push(ALIKE), this.drop(t);
      t.asking = { id: randomBytes(8).toString("hex"), of: all.flat() };
      const path = (h: Held) => this.unmarkUrl(new URL(h.url).pathname).slice(0, 80), does = new Map(all.map((x, i) => [x, told[i]]));
      this.say({ ev: "leaving", tab: t.id, ask: t.asking.id, list: lines.map((l) => {
        const [[{ risk, url, words, sent }]] = l, times = l.flat().length, what = l.length === 1 ? does.get(l[0])! : l.map((x) => `${x.length > 1 ? `${x.length} times: ` : ""}${x[0].sent!.method} ${path(x[0])}${does.get(x) ? ` ${does.get(x)}` : ""}`).join("; ");
        return { kind: risk.kind, why: risk.why, url: this.unmarkUrl(url), ...(l.length === 1 && sent ? { how: sent.method.slice(0, 20) } : {}), ...(words !== undefined ? { words: this.unmark(words).slice(0, 4000) } : {}), ...(what ? { does: what.slice(0, 1200) } : {}), ...(times > 1 ? { times } : {}) };
      }) });
    }, 250);
  }
  private answer(t: Tab, ask: string, yes: boolean): void {
    if (t.asking?.id !== ask) return;
    if (!yes || !t.driving) return (Object.assign(t, { no: true, leave: new Leave() }), this.drop(t));
    const { of } = t.asking;
    t.asking = null;
    t.said = true;
    for (const h of of) if (h.words === undefined) t.leave.give(h);
    for (const h of t.held.splice(0)) of.includes(h) || (h.words === undefined && t.leave.lets(h)) ? h.go(true) : t.held.push(h);
    if (t.held.length) this.askOnce(t);
  }
  /** Nothing of it goes out, and nobody needs to answer any more. */
  private drop(t: Tab): void {
    clearTimeout(t.askSoon);
    delete t.askSoon;
    for (const h of t.held.splice(0)) h.go(false);
    if (t.asking) (this.say({ ev: "moot", tab: t.id }), (t.asking = null));
  }

  /* ── Frames ── */
  /**
   * The helper in a frame, in a world of its own and with its line to here, by the browser's name for that very object.
   * The number of a world is not enough: each process counts its own, so with a page of another site on its way the
   * same number is another world there, the page's own too. The line is given to each world by itself: a page can
   * notice it when it is asked for everywhere at once.
   */
  private async helper(session: string, frame: string): Promise<string> {
    const world = async () => (await this.line.send("Page.createIsolatedWorld", { frameId: frame, worldName: WORLD }, session)).executionContextId as number, contextId = await world();
    const [, made, still] = await Promise.all([this.line.send("Runtime.addBinding", { name: "ahiTell", executionContextId: contextId }, session), this.line.send("Runtime.evaluate", { expression: `${this.sight}; sight.hear(); sight`, contextId }, session, 8000), world()]);
    if (still !== contextId || !made.result.objectId) throw new Error(NOT_DONE); // another page came in between
    return made.result.objectId;
  }
  /**
   * The frames there are to read, and where on the screen each stands: eight at most, those he sees first, for a news
   * page holds sixty. The browser measures a frame from the corner of the outermost one in its process (`px`, `py`),
   * not from the one it lies in.
   */
  private async framesOf(t: Tab): Promise<Frame[]> {
    const s = t.sheets.at(-1);
    if (!s) throw new Error("That page is closed.");
    const out: Frame[] = [];
    const go = async (session: string, node: { frame: { id: string }; childFrames?: any[] }, px: number, py: number, dx = px, dy = py) => {
      out.push({ session, frame: node.frame.id, sight: await this.helper(session, node.frame.id), dx, dy });
      const others = [...s.frames].filter(([, x]) => x !== session).map(([id]) => ({ frame: { id } }));
      const spots = await Promise.all([...(node.childFrames ?? []), ...others].slice(0, 100).map(async (c) => {
        try {
          const { backendNodeId } = await this.line.send("DOM.getFrameOwner", { frameId: c.frame.id }, session), { model } = await this.line.send("DOM.getBoxModel", { backendNodeId }, session), [x, y, x2, , , y2] = model.content as number[];
          return x2 - x < 60 || y2 - y < 30 || py + y > t.size.h * 1.75 || py + y2 < 0 ? [] : [{ c, x, y, seen: py + y < t.size.h }];
        } catch { return []; /* not a frame of this one, or gone */ }
      }));
      for (const { c, x, y } of spots.flat().sort((a, b) => Number(b.seen) - Number(a.seen))) {
        if (out.length > 7 || out.some((f) => f.frame === c.frame.id)) continue;
        try {
          const own = s.frames.get(c.frame.id);
          if (own) await go(own, (await this.line.send("Page.getFrameTree", {}, own)).frameTree, px + x, py + y);
          else await go(session, c, px, py, px + x, py + y);
        } catch { /* gone */ }
      }
    };
    await go(s.session, (await this.line.send("Page.getFrameTree", {}, s.session)).frameTree, 0, 0);
    return out;
  }
  private async ask(f: Frame, expression: string): Promise<any> {
    const r = await this.line.send("Runtime.callFunctionOn", { functionDeclaration: `() => ${expression}`, objectId: f.sight, returnByValue: true, awaitPromise: true }, f.session, 8000);
    if (r.exceptionDetails) {
      if (this.blind) throw new Error(BLIND); // it can hold the page's words
      const said = String(r.exceptionDetails.exception?.description ?? "").slice(0, 4000), [, code, theirs] = /^Error: (\w+)(?:\u0001(.*))?$/m.exec(said.split("\n")[0]) ?? [], ours = SAYS.get(code), rest = this.unmark(ours ? theirs ?? "" : said).slice(0, 1000);
      throw new Error((ours ?? NOT_THERE) + (rest && THEIRS + rest));
    }
    return r.result.value;
  }
  private frameFor(t: Tab, n: number): Frame {
    const f = [...t.spots].reverse().find((x) => n >= x.from)?.frame;
    if (!f) throw new Error("There is nothing with that number. Look again.");
    return f;
  }
  /** Where the frame's own corner is on the screen now. */
  private async corner(t: Tab, f: Frame): Promise<Frame> {
    return f.dx || f.dy ? ((await this.framesOf(t)).find((x) => x.frame === f.frame) ?? f) : f;
  }

  /* ── An agent's steps ── */
  private readonly live = (t: Tab, turn: number) => { if (t.turn !== turn || !t.driving) throw new Error(TAKEN); };
  async look(t: Tab): Promise<View> {
    if (this.blind) throw new Error(BLIND);
    const s = t.sheets.at(-1)!;
    let first = 1, main: Omit<View, "look" | "url" | "notes"> | null = null;
    const look = (t.look = ++this.looks);
    t.spots = [];
    for (const f of await this.framesOf(t)) {
      const v = (await this.ask(f, `sight.look(${first})`).catch((e) => { if (!main) throw e; return null; })) as Omit<View, "look" | "url" | "notes"> | null;
      if (!v) continue;
      t.spots.push({ from: first, frame: f });
      first += v.controls.length;
      if (!main) main = v;
      else if (v.text) Object.assign(main, { text: `${main.text}\n\nIn a frame on the page:\n${v.text}`, controls: [...main.controls, ...v.controls] });
    }
    if (this.blind) throw new Error(BLIND); // it can have come to that while the page was read
    const notes = t.notes.splice(0);
    t.refused.clear();
    return fit({ ...main!, look, url: this.unmarkUrl(s.url), title: this.unmark(main!.title), text: this.unmark(main!.text), controls: main!.controls.map((c) => ({ ...c, ...(c.to ? { to: this.unmarkUrl(c.to) } : {}), label: this.unmark(c.label), near: this.unmark(c.near), ...(c.choices ? { choices: c.choices.map((x) => this.unmark(x)) } : {}), ...(c.form ? { form: { ...c.form, to: this.unmarkUrl(c.form.to) } } : {}), ...(c.value ? { value: this.unmark(c.value) } : {}) })), notes: notes.map((n) => this.unmark(n)) });
  }
  /** What he once typed into a secret field, wherever a page says it back. */
  private unmark(text: string): string {
    const marks = this.writing.size ? new Map([...this.marks, ...[...this.writing.values()].flat()]) : this.marks;
    if (!marks.size || !text) return text;
    const M = (1n << 61n) - 1n, src = [...text], cs = [...src], v = src.map((c) => BigInt(c.codePointAt(0)!));
    // A code of three or four digits is one where it stands by itself; “$737.00” and “room 7370” are other numbers.
    const other = (i: number, j: number) => j - i < 4 && src.slice(i, j + 1).every((c) => /\d/.test(c)) && (/[\p{L}\d$€£₪]$|\d[.,]$/u.test(src.slice(Math.max(0, i - 2), i).join("")) || /^(?:[\p{L}\d%]|[.,]\d)/u.test(src.slice(j + 1, j + 3).join("")));
    for (const n of new Set(marks.values())) {
      if (n > cs.length) continue;
      let top = 1n, a = 0n;
      for (let i = 1; i < n; i++) top = (top * this.base) % M;
      for (let i = 0; i < cs.length; i++) {
        if (i >= n) a = (a + (M - v[i - n]) * top) % M;
        a = (a * this.base + v[i]) % M;
        if (i >= n - 1 && marks.get(a.toString(36)) === n && !other(i - n + 1, i)) for (let j = i - n + 1; j <= i; j++) cs[j] = j === i ? "(filled in by them)" : "";
      }
    }
    return cs.join("");
  }
  /** Some sites carry what a form holds in the address. */
  private unmarkUrl(url: string): string {
    let plain = url;
    try { plain = decodeURIComponent(url.replace(/\+/g, " ")); } catch { /* as it is */ }
    const safe = this.unmark(plain);
    return (safe === plain ? url : safe).slice(0, URL_MOST);
  }
  private async aim(t: Tab, n: number, say: string, turn: number, near?: string): Promise<{ f: Frame; x: number; y: number }> {
    const p = await this.where(t, n, turn);
    this.say({ ev: "ptr", tab: t.id, x: p.x, y: p.y, say });
    await wait(750); // he sees where it is going, and can still say no
    if (near !== undefined) await this.ask(p.f, `sight.counts(${n},${JSON.stringify(near)})`);
    this.live(t, turn);
    return this.where(t, n, turn);
  }
  private async where(t: Tab, n: number, turn: number): Promise<{ f: Frame; x: number; y: number }> {
    const f = this.frameFor(t, n), p = await this.ask(f, `sight.point(${n})`), c = await this.corner(t, f);
    this.live(t, turn);
    return { f, x: p.x + c.dx, y: p.y + c.dy };
  }
  /** The pointer goes there, and only then is it looked at once more: some controls become another under it (“Following”, “Unfollow”). */
  private async mouse(t: Tab, turn: number, f: Frame, x: number, y: number, arm: string): Promise<boolean> {
    const s = t.sheets.at(-1)!;
    await this.to(s, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await wait(60);
    return this.still(s, "shield", () => this.ask(f, arm), async () => {
      this.live(t, turn);
      const b = { x, y, button: "left", clickCount: 1 };
      await Promise.all([this.to(s, "Input.dispatchMouseEvent", { type: "mousePressed", ...b }), this.to(s, "Input.dispatchMouseEvent", { type: "mouseReleased", ...b })]);
      return (await this.ask(f, "sight.disarm()").catch(() => ({ hit: true }))).hit as boolean; // the page it was on is gone: it led somewhere
    });
  }
  /**
   * For the time of `act` a press or a letter that is not for a part of the page is for nobody there. Every process of
   * the page is told, and told again when another document comes into it. `last` (what is aimed at) is said after
   * that, and only when nothing came meanwhile is `act` done; where a part cannot be told, it is not done at all.
   */
  private async still<T>(s: Sheet, on: Told["on"], last: () => Promise<unknown>, act: () => Promise<T>): Promise<T> {
    const told: Told = (s.told = { on, ids: new Map(), all: Promise.resolve() });
    try {
      for (const x of [s.session, ...s.frames.values()]) this.tell(s, x);
      for (let all, end = Date.now() + 4000; all !== told.all; ) {
        if (Date.now() > end) throw new Error(RESTLESS);
        await (all = told.all);
        await last();
      }
      return await act();
    } finally {
      s.told = undefined;
      await Promise.all([...told.ids].map(([x, id]) => this.untell(told, x, id)));
    }
  }
  /** In every document of that process there is, and in one that comes, as soon as a script runs in it. */
  private always = async (session: string, what: string) => (await this.line.send("Page.addScriptToEvaluateOnNewDocument", { source: `${this.sight}; sight.${what}()`, worldName: WORLD, runImmediately: true }, session, 4000)).identifier as string;
  private never = (session: string, identifier: string) => this.to({ session }, "Page.removeScriptToEvaluateOnNewDocument", { identifier });
  private tell(s: Sheet, session: string): void {
    const told = s.told;
    if (!told) return;
    const one = this.always(session, told.on).then((id) => {
      const was = told.ids.get(session);
      if (s.told !== told) return this.untell(told, session, id); // it took so long that it is over
      told.ids.set(session, id);
      if (was) void this.never(session, was);
    }, () => { if (this.there(session)) throw new Error(RESTLESS); });
    told.all = Promise.all([told.all, one]).then(() => {});
    told.all.catch(() => {}); // it is waited for in `still`
  }
  private async untell(told: Told, session: string, id: string): Promise<void> {
    await this.never(session, id);
    await this.always(session, ENDS[told.on]).then((x) => this.never(session, x), () => {});
  }
  /**
   * What an agent does on a page, a look too, happens one after the other. It belongs to the hand-over it came in
   * under: taken back while it waits its turn, it does not happen, also when he has handed the page over again by then.
   */
  private async inTurn<T>(t: Tab, f: (turn: number) => Promise<T>): Promise<T> {
    const turn = t.turn, before = t.last;
    this.live(t, turn);
    let done!: () => void;
    t.last = new Promise((ok) => (done = ok));
    try {
      await before;
      this.live(t, turn);
      return await f(turn);
    } finally { done(); }
  }
  /**
   * One step of an agent's. `look`: the look its number is from; after another one it does not begin, and while it
   * goes on there is none. `guard`: he is asked about what leaves the page because of it; moving about sets nothing
   * off. With its end, a bad one too, ends what he said yes to for it; what the page still wants to send then is asked about anew.
   */
  private step = <T>(t: Tab, o: { look?: number; yes?: Yes | null }, guard: boolean, f: (turn: number) => Promise<T>): Promise<T> => this.inTurn(t, async (turn) => {
    if ("look" in o && o.look !== t.look) throw new Error(ANEW);
    this.begin(t, o.yes ?? null, guard);
    try {
      const v = await f(turn);
      await this.quiet(t);
      if (t.unsaved) throw new Error(UNSAVED);
      if (t.alike) throw new Error(ALIKE);
      return v;
    } finally {
      if (t.turn === turn) {
        t.leave = new Leave(null, true);
        if (t.until) t.until = Date.now() + (o.yes || t.said ? LATE : AFTER);
      }
    }
  });
  private begin(t: Tab, yes: Yes | null, guard: boolean): void {
    if (this.blind) throw new Error(BLIND);
    this.drop(t);
    Object.assign(t, { leave: new Leave(yes), said: false, unsaved: false, no: false, alike: false, until: guard ? Number.POSITIVE_INFINITY : 0, /* With his first step on it the page has opened. */ loads: 0, touchedAt: Date.now() });
  }
  /** The page has done what the step set off, or it takes too long to wait for. A question about what leaves holds it. */
  private async quiet(t: Tab): Promise<void> {
    await wait(300);
    // Some pages are never quiet: one that stands is given a few seconds, one still on its way a few more.
    for (let quiet = 0, from = Date.now(); quiet < 3; ) {
      const s = t.sheets.at(-1), now = Date.now(), there = !!s && this.stands(s);
      if (!t.held.length && now - from > (there ? 3500 : 8000)) break;
      quiet = !t.held.length && there && ![...s.busy.values()].some((at) => now - at < 3000) ? quiet + 1 : 0;
      await wait(100);
    }
  }
  /** A page is there to work on when it says so, or a moment after its own words are; the rest of it can take forever. */
  private stands = (s: Sheet) => !s.loading || (s.readAt > 0 && Date.now() - s.readAt > 1200);
  private async press(t: Tab, turn: number, { n, near, say }: Extract<Order, { do: "press" }>): Promise<void> {
    let { f, x, y } = await this.aim(t, n, say, turn, near);
    for (let i = 0; ; i++) {
      if (await this.mouse(t, turn, f, x, y, `sight.arm(${n},${JSON.stringify(near)})`)) break;
      // What is still loading pushes the rest about. Nothing was pressed (the helper let nothing else have it), so it is aimed at again.
      if (i === 3) throw new Error("It keeps moving away under the press, so nothing was pressed. Look again.");
      await wait(250);
      this.live(t, turn);
      ({ f, x, y } = await this.where(t, n, turn));
    }
  }
  /** Gone to by its address, so nothing the page has on it hears of it. */
  private async follow(t: Tab, turn: number, { n, to, say }: Extract<Order, { do: "follow" }>): Promise<void> {
    const { f } = await this.aim(t, n, say, turn);
    await this.ask(f, `sight.follow(${n},${JSON.stringify(to)})`);
    this.live(t, turn);
    t.led = to;
    await this.go(t, t.sheets.at(-1)!, to);
  }
  private async type(t: Tab, turn: number, { n, near, say, text, enter }: Extract<Order, { do: "type" }>): Promise<void> {
    const { f, x, y } = await this.aim(t, n, say, turn, near), s = t.sheets.at(-1)!, to = (m: string, p: Record<string, unknown>) => this.to(s, m, p);
    // Before each letter: it would land in the field it is for, and by the time the page has said so he has not taken it back.
    const on = async () => { this.live(t, turn); await this.ask(f, "sight.on()"); this.live(t, turn); };
    const key = async (k: Record<string, unknown>) => { await on(); await Promise.all([to("Input.dispatchKeyEvent", { type: "keyDown", ...k }), to("Input.dispatchKeyEvent", { type: "keyUp", ...k, text: undefined, unmodifiedText: undefined })]); };
    t.wrote = [...t.wrote, text].slice(-30);
    try {
      const { set } = await this.ask(f, `sight.ready(${n})`);
      if (set) (this.live(t, turn), await this.ask(f, `sight.set(${n},${JSON.stringify(text)},${JSON.stringify(near)})`));
      else await this.mouse(t, turn, f, x, y, `sight.arm(${n},${JSON.stringify(near)})`);
      if (!set || enter) await this.still(s, "elsewhere", () => this.ask(f, `sight.${set ? "enter" : "ready"}(${n})`), async () => {
        if (!set) {
          if (!text) await key({ key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 });
          const cs = [...text], one = cs.slice(0, 120);
          for (const [i, c] of one.entries())
            if (c === "\n") (await on(), await to("Input.insertText", { text: c }));
            else (await key({ key: c, text: c, unmodifiedText: c }), await wait(i > 40 ? 6 : 26));
          // The rest of a long text comes in small pieces.
          for (let i = one.length; i < cs.length; i += 10) (await on(), await to("Input.insertText", { text: cs.slice(i, i + 10).join("") }));
          await this.ask(f, "sight.kept()");
        }
        if (!enter) return;
        await wait(250);
        if (near !== undefined) (await this.ask(f, `sight.counts(${n},${JSON.stringify(near)})`), await this.ask(f, `sight.last(${n},${JSON.stringify(near)})`));
        await key({ key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
        await this.ask(f, "sight.kept()").catch((e: Error) => { if ([SAYS.get("moved"), SAYS.get("late")].includes(e.message)) throw e; }); // with Enter the page may be gone
      });
    } finally { await this.ask(f, "sight.letGo()").catch(() => {}); }
  }
  private async scroll(t: Tab, turn: number, by: number): Promise<void> {
    const s = t.sheets.at(-1)!;
    for (let i = 0; i < 10; i++) {
      this.live(t, turn);
      t.movedAt = Date.now();
      await this.to(s, "Input.dispatchMouseEvent", { type: "mouseWheel", x: t.size.w / 2, y: t.size.h / 2, deltaX: 0, deltaY: Math.sign(by) * t.size.h * 0.08 });
      await wait(24);
    }
  }
  /** One step back: a window on top closes, or the page before comes back. False when there is nothing before it. `turn`: an agent goes, not he. */
  async nav(t: Tab, by: -1 | 0 | 1, turn?: number): Promise<boolean> {
    const s = t.sheets.at(-1)!;
    s.asked = 0;
    if (!by) return await this.to(s, "Page.reload"), true;
    const h = await this.line.send("Page.getNavigationHistory", {}, s.session), to = h.entries[h.currentIndex + by];
    if (turn !== undefined) this.live(t, turn);
    if (to && (by > 0 || this.before(h.entries, h.currentIndex))) return await this.to(s, "Page.navigateToHistoryEntry", { entryId: to.id }), true;
    if (by > 0 || t.sheets.length < 2) return false;
    await this.line.send("Target.closeTarget", { targetId: s.target });
    return true;
  }

  /* ── His own hand ── */
  private feed(t: Tab, e: Hand): void {
    const s = t.sheets.at(-1);
    if (!s || t.driving) return;
    if (t.led !== null) void this.lead(t, null); // he goes on by himself
    if (e.k === "key" || e.k === "text" || e.k === "pick") t.his = true;
    if (e.k === "wheel" || (e.k === "touch" && e.t !== "start")) t.movedAt = Date.now();
    if (e.k !== "mouse" || e.t !== "move") (t.touchedAt = Date.now()), (s.asked = 0);
    const to = (m: string, p: Record<string, unknown>) => void this.to(s, m, p);
    if (e.k === "mouse") to("Input.dispatchMouseEvent", { type: { down: "mousePressed", up: "mouseReleased", move: "mouseMoved" }[e.t], x: e.x, y: e.y, button: e.n || e.t !== "move" ? (["left", "middle", "right"] as const)[e.b] : "none", ...(e.t === "move" && e.n ? { buttons: 1 } : {}), clickCount: e.t === "move" ? 0 : e.n, modifiers: e.mod });
    else if (e.k === "wheel") to("Input.dispatchMouseEvent", { type: "mouseWheel", x: e.x, y: e.y, deltaX: e.dx, deltaY: e.dy, modifiers: e.mod });
    else if (e.k === "touch") to("Input.dispatchTouchEvent", { type: { start: "touchStart", move: "touchMove", end: "touchEnd", cancel: "touchCancel" }[e.t], touchPoints: e.p.map(([x, y, id]) => ({ x, y, id })) });
    else if (e.k === "key") to("Input.dispatchKeyEvent", { type: e.t === "up" ? "keyUp" : e.text ? "keyDown" : "rawKeyDown", key: e.key, code: e.code, windowsVirtualKeyCode: e.vk, modifiers: e.mod, ...(e.text ? { text: e.text } : {}), ...(e.mod & 6 && EDITS[e.key.toLowerCase()] ? { commands: [EDITS[e.key.toLowerCase()]] } : {}) });
    else if (e.k === "text") to("Input.insertText", { text: e.s });
    else void this.framesOf(t).then((fs) => Promise.all(fs.map((f) => this.ask(f, `sight.picked(${e.i})`)))).catch(() => {});
  }

  /* ── Orders ── */
  private tab(id: string): Tab {
    const t = this.tabs.get(id);
    if (!t?.sheets.length) throw new Error("That page is closed.");
    return t;
  }
  private async show(o: Extract<Order, { do: "show" }>): Promise<void> {
    let t = this.tabs.get(o.tab);
    if (t && o.fresh) (await this.close(t), (t = undefined));
    if (!t) {
      while (this.tabs.size >= this.c.pages) {
        const old = [...this.tabs.values()].filter((x) => !x.seen && !x.driving).sort((a, b) => a.touchedAt - b.touchedAt)[0];
        if (!old) throw new Error(`${this.c.pages} pages are open already. Close one first.`);
        await this.close(old);
        this.say({ ev: "gone", tab: old.id, why: "" });
      }
      t = { id: o.tab, sheets: [], size: o.size, seen: o.seen, driving: false, watched: o.agent === true, turn: 0, until: 0, leave: new Leave(), said: false, no: false, alike: false, unsaved: false, loads: 0, refused: new Set(), led: o.agent ? o.url : null, mute: false, held: [], asking: null, wrote: [], his: false, movedAt: 0, fine: "no", again: false, look: 0, spots: [], notes: [], dialog: null, touchedAt: Date.now() };
      this.tabs.set(o.tab, t);
      const { targetId } = await this.line.send("Target.createTarget", { url: "about:blank" }), session = await this.hello(targetId);
      await this.walled();
      return this.go(t, await this.lay(t, targetId, session, o.url), o.url);
    }
    const was = t.size, turned = JSON.stringify(was) !== JSON.stringify(o.size);
    Object.assign(t, { size: o.size, seen: o.seen });
    if (turned) await Promise.all(t.sheets.map((x) => this.fit(x.session, o.size)));
    await this.see(t, o.seen);
  }
  /** On his screen, or not: then no picture is made, and a page nobody drives stands still. */
  private async see(t: Tab, on: boolean): Promise<void> {
    const s = t.sheets.at(-1)!;
    t.seen = on;
    await this.stream(t, s, false);
    await this.to(s, "Page.setWebLifecycleState", { state: on || t.driving ? "active" : "frozen" });
    if (on) (await this.stream(t, s, true), (t.fine = "no"), t.size.scale > 1.05 && this.fine(t));
    this.stateSoon(s);
  }
  private async go(t: Tab, s: Sheet, url: string): Promise<void> {
    Object.assign(s, { going: url, fail: null, asked: 0 });
    t.touchedAt = Date.now();
    const r = await this.to(s, "Page.navigate", { url });
    if (r.errorText && !s.fail && r.errorText !== "net::ERR_ABORTED") s.fail = this.why(r.errorText, s);
    this.stateSoon(s);
  }
  /** The line to a page that was just made. */
  private hello(target: string): Promise<string> {
    const had = this.early.get(target);
    if (had) return this.early.delete(target), Promise.resolve(had);
    return new Promise((ok, no) => {
      const timer = setTimeout(() => (this.coming.delete(target), no(new Error("The page did not open."))), 8000);
      this.coming.set(target, (session) => (clearTimeout(timer), this.coming.delete(target), ok(session)));
    });
  }
  private readonly early = new Map<string, string>();
  private async close(t: Tab): Promise<void> {
    this.tabs.delete(t.id);
    this.drop(t);
    await Promise.all(t.sheets.map((s) => this.line.send("Target.closeTarget", { targetId: s.target }).catch(() => {})));
  }
  private readonly parts = (t: Tab) => t.sheets.flatMap((s) => [s.session, ...s.frames.values()]);
  /** Its own workers, and the ones that serve whole sites as long as no other page needs them held. */
  private readonly helping = (t: Tab, all: boolean) => [...this.helpers].filter(([, h]) => (h.of ? h.of.tab === t : all)).map(([x]) => x);
  /** An agent goes to `url` before he has the page (null: he goes himself): from then on it is looked at where it is led. */
  private async lead(t: Tab, url: string | null): Promise<void> {
    if (t.driving || (url === null && t.led === null)) return;
    t.led = url;
    t.watched = url !== null;
    if (url === null) this.parts(t).forEach((x) => this.unguard(x));
    // Not through a helper the site keeps either: what that one asks for is seen nowhere.
    else await Promise.all(this.parts(t).map((x) => Promise.all([this.guard(x), this.alone(x, true)])));
  }
  /** An agent has the page once every part of it is watched, and not before; where one cannot be, he does not get it. */
  private async drive(t: Tab, on: boolean): Promise<void> {
    const turn = ++t.turn;
    Object.assign(t, { driving: false, watched: on, until: 0, leave: new Leave(), mute: false });
    this.drop(t);
    if (!on) t.led = null;
    if (!on) return void (this.parts(t).forEach((x) => this.unguard(x)), this.helping(t, !this.watching()).forEach((x) => this.sockets.free(x)));
    for (const s of t.sheets) void this.to(s, "Page.setWebLifecycleState", { state: "active" });
    try {
      const lost = (x: string) => (e: Error) => { if (this.there(x)) throw e; };
      await Promise.all([...this.parts(t).map((x) => Promise.all([this.guard(x), this.alone(x, true)]).catch(lost(x))), ...this.helping(t, true).map((x) => Promise.all([this.sockets.hold(x), this.endShared(x)]).catch(lost(x)))]);
    } catch {
      if (t.turn === turn) void this.drive(t, false);
      throw new Error("What this page sends could not be watched, so it was not handed over. Reload it and try again.");
    }
    if (t.turn !== turn) throw new Error(TAKEN);
    t.driving = true;
  }
  async order(o: Order): Promise<unknown> {
    if (o.do === "start") return this.start(o.c);
    if (o.do === "names") return void (this.c.names = o.names);
    if (o.do === "show") return this.show(o);
    if (o.do === "close") { const t = this.tabs.get(o.tab); return t && this.close(t); }
    const t = this.tab(o.tab);
    switch (o.do) {
      case "in": return this.feed(t, o.e);
      case "ack": if (o.fine) return this.drew(t); else { const s = t.sheets.at(-1)!, a = s.acks.shift(); return a === undefined ? undefined : void this.to(s, "Page.screencastFrameAck", { sessionId: a }); }
      case "let": return this.answer(t, o.ask, o.yes);
      case "nav": return (await this.lead(t, null)), this.nav(t, o.by);
      case "seen": return this.see(t, o.seen);
      case "go": return (await this.lead(t, o.agent ? o.url : null)), this.go(t, t.sheets.at(-1)!, o.url);
      case "words": { for (const f of await this.framesOf(t)) { const w = await this.ask(f, "sight.words()").catch(() => ""); if (w) return w; } return ""; }
      case "dialog": return t.dialog?.(o.ok, o.text);
      case "drive": return this.drive(t, o.on);
      case "wrote": return t.his;
      case "look": return this.inTurn(t, async (turn) => { await this.ready(t); this.live(t, turn); const v = await this.look(t); this.live(t, turn); return v; });
      case "back": return this.step(t, {}, false, (turn) => this.nav(t, -1, turn));
      case "scroll": return this.step(t, {}, false, (turn) => this.scroll(t, turn, o.by));
      case "follow": return this.step(t, o, false, (turn) => this.follow(t, turn, o));
      case "press": return this.step(t, o, true, (turn) => this.press(t, turn, o));
      case "type": return this.step(t, o, true, (turn) => this.type(t, turn, o));
    }
  }
  /** Something is on it to look at. */
  private async ready(t: Tab): Promise<void> {
    for (let i = 0; i < 120 && t.sheets.length && !this.stands(t.sheets.at(-1)!); i++) await wait(100);
  }
}
const EDITS: Record<string, string> = { a: "selectAll", z: "undo", y: "redo" };

if (process.send && process.argv[1]?.endsWith("host.js")) {
  // With the gateway gone there is nobody to tell, and the browser still has to be closed well.
  const tell = (m: Said) => void (process.connected && process.send!(m, undefined, undefined, () => {}));
  const h = new Host(tell), end = () => void h.leave().finally(() => process.exit(0));
  process.once("exit", () => h.tidy());
  process.on("disconnect", end);
  process.on("SIGTERM", end);
  process.on("message", (o: Order) => {
    void h.order(o).then((v) => o.id && tell({ re: o.id, ok: true, v }), (e: Error) => o.id && tell({ re: o.id, ok: false, why: whyOf(e) }));
  });
}
