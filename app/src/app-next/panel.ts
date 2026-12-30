/**
 * The panel beside the conversation: web pages, builds' previews, and an agent driving either while he watches.
 * Where the live browser is there (browser/live.ts) a page is the real one; else it is read, as words and pictures.
 *
 *   GET  /app/web/page?url=            a page as words, links and pictures; scripts never come along
 *   GET  /app/web/img?u=&k=            a picture on such a page (only addresses this gateway signed itself)
 *   GET  /app/previews                 builds with a page to show
 *   POST /app/previews/open {id}       a ticket for it (browser/preview.ts)
 *   POST /app/panel/drive {tab,…,bot}  he hands a page to an agent, or takes it back (bot null)
 *   POST /app/panel/take {id}          one of his open apps takes an agent's step, shows it, and says how it went:
 *   POST /app/panel/did {id,…}
 *   POST /api/app/panel                an agent's tools, with its turn's key
 *
 * An agent acts only on a page it was handed or opened itself, and only inside his open app, so every step is
 * one he can see. Buttons that buy, send or publish ask him first in every mode; passwords and card numbers
 * are never typed by an agent.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import type { Control, Seen } from "../browser/hand.js";
import { linksOf, readPage, textOf, type Page } from "../browser/page.js";
import { answers, ticketFor, type PreviewNote } from "../browser/preview.js";
import { errorFor, fenced, goRisk, hostOf, ledOn, quoted, RECORD, THEIRS } from "../browser/risk.js";
import { getPicture, getPublic, wordsOf } from "../browser/road.js";
import { FetchRefused } from "../search/fetch-public.js";
import { mine, tagOf } from "../private-cache.js";
import type { UserConfig } from "../users.js";
import type { Live } from "../browser/live.js";
import type { AskGate, AskKind } from "./gate.js";
import { AppError, oneOf, str, type Route } from "./kit.js";
import { LIVE_TOOLS, LOOK_ONLY, openRisk, PanelLive } from "./panel-live.js";
import type { Perm, PreviewView } from "./shapes.js";

/** `who` is empty where the build does not say who makes it. */
export interface BuildPage { id: string; title: string; who: string; build: string; live: boolean; note: PreviewNote }
export interface PanelDeps {
  gate: AskGate;
  /** Builds of his that wrote down a page to show, newest first. */
  previews(user: UserConfig): BuildPage[];
  user(userId: string): UserConfig | null;
  may(user: UserConfig): boolean;
  /** Tell his open apps that a step waits for one of them. */
  step(userId: string, id: string): void;
  live?: Live | null;
  /** Tests answer for the web. */
  get?: typeof getPublic;
}
interface Turn { userId: string; bot: string; perm: Perm }
/** A page an agent may use: its tab in his app, and what is on it. */
interface Held { userId: string; tab: string; bot: string; url: string; build: string | null; title: string; at: number; /** It is the real page, not the words of it. */ live: boolean; /** The turn that acts on it now. */ turn?: Turn }
interface Step { userId: string; do: Record<string, unknown>; taken: boolean; done(r: { ok: boolean; v?: unknown; why?: string }): void }

const KEEP_MS = 10 * 60_000, STEP_MS = 12_000, HELD_MS = 2 * 3_600_000;
const MONEY = /\b(pay|buy|purchase|order|check ?out|subscribe|donate|book|reserve|bid|transfer|withdraw|deposit|refund|upgrade|charge)\b/i, PUBLISH = /\b(publish|deploy|release|go live|ship|merge)\b/i, SEND = /\b(send|submit|post|reply|comment|message|email|invite|share|request|apply|contact|call|text)\b/i;
/** What pressing this would do out in the world, by its own words; null = nothing that has to be asked every time. */
export function pressing(c: Pick<Control, "label" | "sends">): AskKind | null {
  return MONEY.test(c.label) ? "money" : PUBLISH.test(c.label) ? "publish" : c.sends || SEND.test(c.label) ? "message" : null;
}
/** A run of digits that is a card number. */
export function cardNumber(s: string): boolean {
  return (s.match(/\d(?:[ -]?\d){12,18}/g) ?? []).some((r) => [...r.replace(/\D/g, "")].reverse().reduce((n, d, i) => n + (i % 2 ? (Number(d) * 2 > 9 ? Number(d) * 2 - 9 : Number(d) * 2) : Number(d)), 0) % 10 === 0);
}
/** No http or https before it: which of the two was left to us. */
const bare = (raw: string): boolean => !/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) || /^[\w.-]+:\d+(\/|$)/.test(raw.trim());
/** What he typed or tapped, as an address. */
export function addressOf(raw: string): string {
  const s = raw.trim(), u = bare(s) ? `https://${s}` : s;
  try {
    const url = new URL(u);
    if (!/^https?:$/.test(url.protocol)) throw new Error("scheme");
    url.hash = "";
    return url.href;
  } catch {
    throw new AppError(400, "That is not a web address.");
  }
}

const TOOLS = [
  { name: "look", description: "See the page open beside the conversation that was handed to you: its words, and everything that can be pressed or filled, each with a number.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "open", description: "Open a web page beside the conversation, where they see it. Pages are shown to read: words, links and pictures. For a build's own page give its build id as `build` instead.", inputSchema: { type: "object", properties: { url: { type: "string" }, build: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "click", description: "Press the thing with this number from the last look. They see your pointer go there.", inputSchema: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] } },
  { name: "type", description: "Fill the field with this number. `enter` presses Enter after it. Never a password or a card number: those are typed by hand.", inputSchema: { type: "object", properties: { n: { type: "integer" }, text: { type: "string" }, enter: { type: "boolean" } }, required: ["n", "text"] } },
  { name: "scroll", description: "Move the page down (1) or up (-1) by a screen, so they see the part you mean.", inputSchema: { type: "object", properties: { by: { type: "integer" } }, required: ["by"] }, annotations: { readOnlyHint: true } },
];
const PANEL = "ahiapp_panel";
/** What is in a password or card field, or looks like a card number anywhere, stays on his screen. */
const kept = (c: Control): Control => {
  const hide = (s: unknown) => (cardNumber(String(s ?? "")) ? "(hidden)" : String(s ?? "").slice(0, 100)), { value, ...rest } = c;
  return { ...rest, label: c.secret ? "password field" : hide(c.label), ...(value === undefined || c.secret ? {} : { value: hide(value) }) };
};

export class Panel {
  private readonly pages = new Map<string, { at: number; page: Page }>();
  private readonly held = new Map<string, Held>();
  private readonly steps = new Map<string, Step>();
  private readonly key = randomBytes(32);
  private readonly real: PanelLive | null;
  constructor(private readonly d: PanelDeps) {
    this.real = d.live ? new PanelLive(d.live, d.gate) : null;
  }
  private liveFor = (user: UserConfig) => (this.d.live?.has(user) ? this.real : null);

  /** For a turn: what a tool call goes to. The key stays in the turn's environment. */
  forTurn(userId: string, base: string): { config: Record<string, unknown>; tool: string } | null {
    const user = this.d.user(userId);
    if (!user || !this.d.may(user)) return null;
    return { config: { [PANEL]: { type: "http", url: `${base}/api/app/panel`, headers: { Authorization: "Bearer ${AHI_GATE_TOKEN}" } } }, tool: `mcp__${PANEL}` };
  }
  has(userId: string): boolean {
    return [...this.held.values()].some((h) => h.userId === userId && Date.now() - h.at < HELD_MS);
  }

  /* ── Pages to read ── */
  /** `open`: he wrote no https before it, so where nobody answers to that the old way is tried. After an https address it never is: somebody on the way could have had it refused. `agent`: it is an agent that goes there, so where it is led on to a deed it is not followed. */
  async read(url: string, open = false, agent = false): Promise<Page> {
    const now = Date.now(), key = open ? `open ${url}` : url, had = this.pages.get(key) ?? this.pages.get(url);
    if (had && now - had.at < KEEP_MS) return had.page;
    const get = this.d.get ?? getPublic;
    let page: Page;
    try {
      const want = "text/html,application/xhtml+xml,text/plain;q=0.9,image/*;q=0.8,*/*;q=0.5";
      const may = agent ? (to: string) => { const no = ledOn(url, to); if (no) throw new FetchRefused(no); } : undefined;
      const got = await get(url, want, undefined, may).catch((e) => { if (open && (e as NodeJS.ErrnoException).code === "ECONNREFUSED") return get(url.replace(/^https:/, "http:"), want, undefined, may); throw e; }), name = decodeURIComponent(new URL(got.url).pathname.split("/").pop() || new URL(got.url).hostname), site = new URL(got.url).hostname.replace(/^www\./, "");
      page = /^image\/(?!svg)/.test(got.mime) ? { url: got.url, title: name, site, blocks: [{ t: "img", src: got.url, alt: name }], thin: false, cut: false }
        : /^(text\/(plain|csv|markdown)|application\/json)/.test(got.mime) ? { url: got.url, title: name, site, blocks: [{ t: "pre", x: wordsOf(got).slice(0, 100_000) }], thin: false, cut: got.bytes.length > 100_000 }
        : /html|xml/.test(got.mime) || !got.mime ? readPage(wordsOf(got), got.url)
        : { url: got.url, title: name, site, blocks: [], thin: true, cut: false };
    } catch (e) {
      const why = e instanceof FetchRefused ? ({ "private address": "that address is on a private network", "refused: private address": "that address is on a private network", "local host name": "that address is on a private network", "non-standard port": "that address is not a public web page" }[e.message] ?? e.message) : (e as NodeJS.ErrnoException).code === "EREFUSED" ? "that address is on a private network" : (e as NodeJS.ErrnoException).code === "ENOTFOUND" ? "there is no site by that name" : (e as Error).name === "TimeoutError" ? "the site took too long" : "the site did not answer";
      throw new AppError(502, `The page did not open: ${why}.`);
    }
    for (const [k, p] of this.pages) if (now - p.at > KEEP_MS || this.pages.size > 40) this.pages.delete(k);
    this.pages.set(key, { at: now, page });
    if (page.url !== url) this.pages.set(page.url, { at: now, page });
    return page;
  }
  /** What an agent has open. A yes to going there was for once: where the page is not kept any more and going there does something, it does not go again by itself. */
  private async again(url: string): Promise<Page> {
    const had = this.pages.get(url) ?? this.pages.get(`open ${url}`);
    if (had && Date.now() - had.at >= KEEP_MS && goRisk(url)) throw new Error("What was on that page is not kept any more, and going there does something, so it was not opened again. Open it anew if it is still needed: they are asked.");
    return this.read(url, false, true);
  }
  private sign = (userId: string, url: string) => createHmac("sha256", this.key).update(`${userId}\n${url}`).digest("base64url");

  /* ── A step shown in his app ── */
  private show(userId: string, what: Record<string, unknown>): Promise<{ ok: boolean; v?: unknown; why?: string }> {
    const id = randomBytes(12).toString("hex");
    return new Promise((done) => {
      const end = (r: { ok: boolean; v?: unknown; why?: string }) => (clearTimeout(timer), this.steps.delete(id), done(r)), timer = setTimeout(() => end({ ok: false, why: this.steps.get(id)?.taken ? "The page did not answer in time." : "The app is not open with this page in it, so nobody would see it. It did not happen." }), STEP_MS);
      this.steps.set(id, { userId, do: what, taken: false, done: end });
      this.d.step(userId, id);
    });
  }
  private mine(t: Turn): Held | null {
    const all = [...this.held.values()].filter((h) => h.userId === t.userId && h.bot === t.bot && Date.now() - h.at < HELD_MS).sort((a, b) => b.at - a.at);
    return all[0] ?? null;
  }

  async use(t: Turn, name: string, a: Record<string, unknown>): Promise<string> {
    const user = this.d.user(t.userId);
    if (!user || !this.d.may(user)) throw new Error("It is not offered here.");
    if (name === "open") {
      const build = typeof a.build === "string" && a.build ? this.d.previews(user).find((p) => p.build === a.build || p.id === a.build) : null;
      if (a.build && !build) throw new Error("That build has no page to show right now.");
      let url = build ? "" : addressOf(String(a.url ?? ""));
      const h = this.mine(t), real = build ? null : this.liveFor(user);
      const now = h?.live ? this.d.live!.on(t.userId, h.tab) : null;
      if (real) await real.mayOpen(t, url, h?.live ? { tab: h.tab, url: now?.url ?? h.url, view: now?.view ?? null } : null);
      else if (!build) await this.mayRead(t, url, h && !h.build ? h.url : null);
      const page = build || real ? null : await this.read(url, bare(String(a.url)), true);
      if (page && new URL(page.url).protocol === "http:") url = page.url;
      if (real) this.d.live!.expect(t.userId, url);
      const r = await this.show(t.userId, { do: "open", bot: t.bot, ...(build ? { build: build.id, title: build.title } : { url, title: page?.title ?? new URL(url).hostname.replace(/^www\./, ""), live: !!real }), ...(h ? { tab: h.tab } : {}) });
      if (!r.ok) throw new Error(r.why);
      return page ? this.told(page) : this.look(t);
    }
    const h = this.mine(t);
    if (!h) throw new Error("No page was handed to you. Ask them to tap “Let me drive” on it, or open one yourself.");
    h.at = Date.now();
    if (h.live) return ((h.turn = t), this.real!.use(t, h.tab, name, a));
    if (name === "back") throw new Error("This page has no page before it. Open the one you mean.");
    if (name === "look") return this.look(t);
    if (name === "scroll") {
      const r = await this.show(t.userId, { do: "scroll", tab: h.tab, by: Number(a.by) < 0 ? -1 : 1 });
      if (!r.ok) throw new Error(r.why);
      return "Done. They see that part now.";
    }
    const n = Number(a.n);
    if (!h.build) {
      if (name !== "click") throw new Error("This page is shown to read, so nothing on it can be filled in. They can open it in their own browser with the button beside the address.");
      const link = linksOf(await this.again(h.url))[n - 1];
      if (!link) throw new Error("There is no link with that number. Look again.");
      const does = goRisk(link.url, link.label);
      if (does) {
        if (t.perm === "look") throw new Error(`Opening it may do something there, and this conversation is set to Only look. They can open it themselves.${THEIRS}${link.label}`);
        const yes = await this.d.gate.askFor(t, { tool: `Page: ${link.label}`, title: `On “${h.title}”: open “${link.label}”`, input: { why: does.why, page: h.url, open: link.url }, kind: does.kind, to: [] });
        if (!yes.allow) throw new Error(yes.message ?? "It was not allowed.");
        if (!this.held.has(`${t.userId}/${h.tab}`)) throw new Error("They took the page back. It did not happen.");
      }
      const next = await this.read(addressOf(link.url), false, true), r = await this.show(t.userId, { do: "click", tab: h.tab, link: link.url, title: next.title, say: `Opening “${link.label}”` });
      if (!r.ok) throw new Error(r.why);
      h.url = link.url;
      return this.told(next);
    }
    const seen = await this.see(t.userId, h), c = seen.controls.find((x) => x.n === n);
    if (!c) throw new Error("There is nothing with that number. Look again.");
    if (c.off) throw new Error(`It is switched off on the page right now.${THEIRS}${c.label}`);
    const typing = name === "type", text = String(a.text ?? "").slice(0, 4000), enter = typing && a.enter === true;
    if (typing && (c.secret || cardNumber(text))) throw new Error("Passwords and card numbers are typed by them only.");
    const out = typing ? (enter ? (c.label && pressing({ label: c.label }) === "money" ? "money" : /search|find|filter/i.test(c.label) ? null : "message") : null) : c.link ? (goRisk(c.to || "/", c.label)?.kind ?? null) : pressing(c);
    // A plain link to another page of this preview only goes there, and none of the page's own code runs on the way.
    const follow = !typing && !!c.link && !out;
    if (t.perm === "look" && !follow) throw new Error("This conversation is set to Only look, so you can follow plain links here and press nothing else.");
    if (out || (t.perm === "ask" && !follow && (!typing || enter))) {
      const r = await this.d.gate.askFor(t, { tool: `Preview: ${typing ? "Enter" : c.label}`, title: `On “${h.title}”: ${typing ? `type “${text.slice(0, 60)}” and press Enter` : `press “${c.label}”`}`, hand: typing ? text.length > 60 : c.to !== undefined || c.label.length > 99, input: { page: h.title, press: c.label, ...(c.to !== undefined ? { to: c.to } : {}), ...(typing ? { text } : {}) }, kind: out ?? "change", to: [] });
      if (!r.allow) throw new Error(r.message ?? "It was not allowed.");
      if (!this.held.has(`${t.userId}/${h.tab}`)) throw new Error("They took the page back. It did not happen.");
    }
    const did = await this.show(t.userId, { do: typing ? "type" : follow ? "follow" : "click", tab: h.tab, n, label: c.label, ...(typing ? {} : { to: c.link ? (c.to ?? "") : null, sends: !!c.sends }), ...(typing ? { text, enter } : {}), say: typing ? `Typing in “${c.label}”` : `Pressing “${c.label}”` });
    if (!did.ok) throw new Error(did.why);
    return this.mine(t) ? this.look(t) : "Done. They have taken the page back since, so what it shows now is theirs to see.";
  }
  /** The same rules as for the real page, before this server calls on the address: a one-tap address does its deed when it is only read. Where the page before cannot be read again its links excuse nothing, and stop nothing. */
  private async mayRead(t: Turn, url: string, from: string | null): Promise<void> {
    const r = openRisk(url, from ? { url: from, links: await this.again(from).then((p) => linksOf(p).map((l) => l.url), () => []) } : null);
    if (!r) return;
    if (t.perm === "look") throw new Error(`${r.why} ${LOOK_ONLY}`);
    const yes = await this.d.gate.askFor(t, { tool: `Page: ${hostOf(url)}`, title: `On ${hostOf(url)}: open ${quoted(url, 120)}`, input: { why: r.why, open: url }, kind: r.kind, to: [] });
    if (!yes.allow) throw new Error(yes.message ?? "It was not allowed.");
  }
  private told = (p: Page) => `They see it now. ${p.thin ? "There is nothing to read on it: the page draws itself in a browser, or wants a sign-in. They can open it in their own browser. " : ""}${RECORD} [n] marks a link you can click.\n\n${fenced(`Title: ${p.title}\nAddress: ${p.url}${p.thin ? "" : `\n\n${textOf(p)}`}`)}`;
  private async see(userId: string, h: Held): Promise<Seen> {
    const r = await this.show(userId, { do: "look", tab: h.tab });
    if (!r.ok) throw new Error(r.why);
    const v = r.v as Partial<Seen> | undefined;
    return { title: String(v?.title ?? "").slice(0, 200), at: String(v?.at ?? "").slice(0, 300), text: String(v?.text ?? "").slice(0, 12_000).replace(/\d(?:[ -]?\d){12,18}/g, (r) => (cardNumber(r) ? "(hidden)" : r)), controls: Array.isArray(v?.controls) ? v.controls.slice(0, 150).map(kept) : [] };
  }
  private async look(t: Turn): Promise<string> {
    const h = this.mine(t);
    if (!h) throw new Error("They took the page back. It did not happen.");
    if (h.live) return ((h.turn = t), this.real!.look(t.userId, h.tab));
    if (!h.build) return this.told(await this.again(h.url));
    const s = await this.see(t.userId, h);
    return `The preview of the build ${h.build}. ${RECORD}\n\n${fenced(`Title: ${h.title}\nAddress: ${s.at || "/"}\n\n${s.text}\n\nWhat can be pressed or filled:\n${s.controls.map((c) => `[${c.n}] ${c.what}: ${c.label || "(no name)"}${c.value ? ` = ${c.value}` : ""}${c.off ? " (off)" : ""}`).join("\n") || "nothing"}`)}`;
  }

  /** What a message about this page carries. */
  async describe(user: UserConfig, id: string, bot: string): Promise<string | null> {
    if (!this.d.may(user)) return null;
    const h = [...this.held.values()].find((x) => x.userId === user.userId && x.bot === bot && !x.build && (x.url === id || (x.live && this.d.live!.on(user.userId, x.tab)?.url === id)));
    if (h?.live) return `A real page is open beside this conversation. It was handed to you: use the panel tools (look, click, type, scroll, back, open) and they watch. Look first. ${RECORD}\n\n${fenced(`Title: ${h.title}\nAddress: ${h.url}`)}`;
    const page = await this.read(addressOf(id));
    return `${h ? "A page is open beside this conversation. It was handed to you: use the panel tools (look, click, scroll, open) and they watch." : "This page is meant."} ${page.thin ? "There is nothing to read on it from here. " : ""}${RECORD}\n\n${fenced(`Title: ${page.title}\nAddress: ${page.url}${page.thin ? "" : `\n\n${textOf(page, 5000)}`}`)}`;
  }
  describePreview(user: UserConfig, id: string, bot: string, work: string | null): string | null {
    const p = this.d.may(user) ? this.d.previews(user).find((x) => x.id === id) : null;
    if (!p) return null;
    const h = [...this.held.values()].find((x) => x.userId === user.userId && x.bot === bot && x.build === p.build);
    return [`The preview “${p.title}” of the build ${p.build}${p.who && `, made by ${p.who}`}. Its page runs at ${p.note.url}.`, h && "It was handed to you: use the panel tools (look, click, type, scroll) and they watch.", work].filter(Boolean).join("\n");
  }

  routes(app: Hono<any>, on: Route): void {
    const may = (user: UserConfig) => { if (!this.d.may(user)) throw new AppError(404, "Not found"); };
    on("get", "/app/web/page", "user", async ({ c, user }) => {
      may(user);
      // Only what the app itself asks for. A picture or a link in something written that names this address would make this server call on any site by itself.
      if ((c.req.header("sec-fetch-dest") ?? "empty") !== "empty") throw new AppError(404, "Not found");
      const p = await this.read(addressOf(str(c.req.query("url"), "The address", 4000)), c.req.query("bare") === "1");
      return { ...p, blocks: p.blocks.map((b) => (b.t === "img" ? { ...b, src: `/app/web/img?u=${encodeURIComponent(b.src)}&k=${this.sign(user.userId, b.src)}` } : b)) };
    });
    on("get", "/app/web/img", "user", async ({ c, user }) => {
      const u = c.req.query("u") ?? "", k = Buffer.from(c.req.query("k") ?? ""), want = Buffer.from(this.sign(user.userId, u));
      if (k.length !== want.length || !timingSafeEqual(k, want)) throw new AppError(404, "That picture is not on a page you opened.");
      const as = mine(c, tagOf(u));
      if (as.have) return as.have;
      try {
        const own = await getPicture(u);
        return new Response(new Uint8Array(own.bytes), { headers: { "Content-Type": own.mime, ...as.headers, "X-Content-Type-Options": "nosniff" } });
      } catch {
        throw new AppError(502, "That picture did not load.");
      }
    });
    on("get", "/app/previews", "user", async ({ user }): Promise<{ previews: PreviewView[] }> => {
      may(user);
      return { previews: await Promise.all(this.d.previews(user).slice(0, 12).map(async (p) => ({ id: p.id, title: p.title, who: p.who, live: p.live, up: await answers(p.note), at: p.note.at }))) };
    });
    on("post", "/app/previews/open", "user", ({ user, body }) => {
      may(user);
      const id = str(body.id, "The build"), p = this.d.previews(user).find((x) => x.id === id);
      if (!p) throw new AppError(404, "This build has no page to show right now.");
      return { id: p.id, title: p.title, who: p.who, src: ticketFor(user.userId, p.build, p.note) };
    });
    on("post", "/app/panel/drive", "user", async ({ user, body }) => {
      may(user);
      const tab = str(body.tab, "The page", 80), k = `${user.userId}/${tab}`;
      if (body.bot === null) return (this.d.live?.take(user.userId, tab), void this.held.delete(k));
      const bot = oneOf(body.bot, user.agents, "Who drives"), id = typeof body.build === "string" ? body.build : null, p = id ? this.d.previews(user).find((x) => x.id === id) : null;
      if (id && !p) throw new AppError(404, "This build has no page to show right now.");
      const h: Held = { userId: user.userId, tab, bot, url: p ? "" : addressOf(str(body.url, "The address", 4000)), build: p?.build ?? null, title: p?.title ?? String(body.title ?? "").slice(0, 200), at: Date.now(), live: !p && body.live === true && !!this.liveFor(user) };
      this.held.set(k, h);
      if (h.live) try {
        await this.d.live!.drive(user.userId, tab, bot, {
          leaves: (...a) => (h.turn ? this.real!.leaves(h.turn, tab, ...a) : Promise.resolve(false)),
          taken: () => { this.real!.taken(user.userId, tab); if (this.held.get(k) === h) this.held.delete(k); },
        });
      } catch (e) {
        this.held.delete(k);
        throw new AppError(409, (e as Error).message);
      }
    });
    on("post", "/app/panel/take", "user", ({ user, body }) => {
      const s = this.steps.get(str(body.id, "The step", 40)), tabs = Array.isArray(body.tabs) ? body.tabs : [];
      if (!s || s.userId !== user.userId || s.taken || (s.do.tab ? !tabs.includes(s.do.tab) && s.do.do !== "open" : false)) return { do: null };
      s.taken = true;
      return { do: s.do };
    });
    on("post", "/app/panel/did", "user", ({ user, body }) => {
      const s = this.steps.get(str(body.id, "The step", 40));
      if (s?.userId === user.userId && s.taken) s.done({ ok: body.ok === true, v: body.v, why: typeof body.why === "string" ? body.why.slice(0, 400) : "It did not work on the page." });
    });
    app.post("/api/app/panel", async (c) => {
      const turn = this.d.gate.turnFor(c.req.header("authorization"));
      if (!turn) return c.json({ error: "This turn is over." }, 401);
      const m = (await c.req.json().catch(() => null)) as { id?: unknown; method?: unknown; params?: any } | null;
      if (!m || typeof m.method !== "string") return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not understood." } }, 400);
      if (m.id === undefined) return c.body(null, 202);
      const say = (result: unknown) => c.json({ jsonrpc: "2.0", id: m.id, result }), text = (t: string, isError = false) => say({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });
      if (m.method === "initialize") return say({ protocolVersion: String(m.params?.protocolVersion ?? "2025-06-18"), capabilities: { tools: {} }, serverInfo: { name: "The panel beside the conversation", version: "1" } });
      if (m.method === "ping") return say({});
      const who = this.d.user(turn.userId), tools = who && this.liveFor(who) ? LIVE_TOOLS : TOOLS;
      if (m.method === "tools/list") return say({ tools });
      if (m.method !== "tools/call" || !tools.some((t) => t.name === m.params?.name)) return c.json({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Not offered here." } });
      try {
        return text(await this.use(turn, m.params.name, m.params.arguments ?? {}));
      } catch (e) {
        return text(errorFor((e as Error).message), true);
      }
    });
    app.on(["GET", "DELETE"], "/api/app/panel", (c) => c.body(null, 405));
  }
}
