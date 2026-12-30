/**
 * Michael puts something on the owner's screen: a file or a list he just wrote opens beside the conversation while
 * the call goes on, and leaves a small card in the chat, to find it later. A web page never opens by itself: he gets
 * a card with its whole address, and it opens when he taps.
 *
 *   POST /api/app/show       from the agent's turn on this machine, with that turn's key: the one tool, `show`
 *   POST /app/show/take {id} his app, signed in as him, takes the step (the first one that does has it)
 *   POST /app/show/did {id, how}   and says what really happened: beside | behind | card | busy
 *
 * What holds it in:
 *   - the turn's key says who is asking, and the server wrote down with it where the turn came from: only the lead
 *     agent, only for the owner, never a turn nobody sits with, and on a call only while that very call is on in the
 *     app. The door asks this again before it opens anything, whoever holds the key.
 *   - the step goes to the owner's own signed-in apps and carries nothing but its id; what to open is answered
 *     to his session only.
 *   - a file is looked up the way All files does it (library.ts): what he cannot open there is not here.
 *   - nothing is read, run, sent or changed by it. An address can carry words out to a site, so nothing of a page is
 *     asked for before his tap, not even its icon, and no answer from a device makes it count as open.
 */
import { randomBytes } from "node:crypto";
import type { Hono } from "hono";
import { cleanFileName, sendAgentFiles, type ChatFilesDeps } from "../chat-files/service.js";
import type { UserConfig } from "../users.js";
import type { AskGate, TurnFrom } from "./gate.js";
import { isOwner, oneOf, str, type Route } from "./kit.js";
import { addressOf } from "./panel.js";

const SERVER = "ahiapp_show";
/** Long enough for a phone, which lets a bigger screen go first (web/src/next/show.ts). */
const TAKE_MS = 3500;
const DID_MS = 3000;
/** The same file again within this time opens again and leaves no second card. */
const CARD_MS = 12 * 3_600_000;
const PER_MINUTE = 12;
const TEXT_MAX = 200_000;
/** He reads all of an address before he taps, so it has to be one that can be read. */
const ADDRESS_MAX = 1000;

export type Shown = { path: string; name: string; size: number; modified: string };
type How = "beside" | "behind" | "card" | "busy";
type Item = { title: string; doc?: string; media?: string; page?: string };
/** `took`: his app took it and never said what became of it. */
type Went = How | "took" | null;
type Turn = { userId: string; bot: string; from?: TurnFrom };
interface Step { userId: string; bot: string; item: Item; taken: boolean; took(): void; done(how: Went): void }

export interface ShowDeps extends Pick<ChatFilesDeps, "broadcast"> {
  gate: Pick<AskGate, "turnFor">;
  user(userId: string): UserConfig | null;
  /** Who may: the agent this person talks to first (app-next/kit.ts, `leadOf`). */
  lead(user: UserConfig): string | null;
  /** The call that is on in his app, if there is one. */
  call(userId: string): { bot: string; voiceStreamId: string } | null;
  file(user: UserConfig, said: string): Shown | null;
  /** Tells his apps there is a step. */
  step(userId: string, id: string): void;
  takeMs?: number;
}

const TOOL = {
  name: "show",
  description: "Put something on their screen, beside the conversation; on a call the call stays where it is. Give one of: `path` (a file on this server), `text` with a `title` (a list or a page you just wrote, in Markdown), or `url` (a web page). A file or a list opens and also leaves a small card in the chat. A web page does not open by itself: they get a card with its full address and open it with a tap. The answer says what their app did with it, not whether they have seen it.",
  inputSchema: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, text: { type: "string" }, url: { type: "string" } } },
  annotations: { readOnlyHint: true },
};
const HINT = "[THEIR SCREEN] When they ask to see something, or an answer is a list or longer than a few lines on a call, put it on their screen with the `show` tool (mcp__ahiapp_show__show) instead of pasting it into the chat. Then say in one short line what it is. Never say something is on their screen unless the tool just told you so.";

export class Show {
  private readonly steps = new Map<string, Step>();
  private readonly cards = new Map<string, number>();
  private readonly lately = new Map<string, Array<{ at: number }>>();
  constructor(private readonly d: ShowDeps) {}

  private may(userId: string, bot: string): UserConfig | null {
    const user = this.d.user(userId);
    return user && isOwner(user) && user.agents.includes(bot) && bot === this.d.lead(user) ? user : null;
  }
  /** May this turn, now? */
  private open({ userId, bot, from }: Turn): UserConfig | null {
    if (from?.how !== "typed") {
      const on = from?.how === "aside" && from.call ? this.d.call(userId) : null;
      if (!on || on.bot !== bot || on.voiceStreamId !== (from as { call: string }).call) return null;
    }
    return this.may(userId, bot);
  }
  forTurn(userId: string, bot: string, from: TurnFrom, base: string): { config: Record<string, unknown>; tool: string; hint: string } | null {
    if (!this.open({ userId, bot, from })) return null;
    return { config: { [SERVER]: { type: "http", url: `${base}/api/app/show`, headers: { Authorization: "Bearer ${AHI_GATE_TOKEN}" } } }, tool: `mcp__${SERVER}`, hint: HINT };
  }

  private ask(user: UserConfig, bot: string, item: Item): Promise<Went> {
    const id = randomBytes(12).toString("hex");
    return new Promise((done) => {
      const end = (how: Went) => (clearTimeout(timer), this.steps.delete(id), done(how));
      let timer = setTimeout(end, this.d.takeMs ?? TAKE_MS, null);
      this.steps.set(id, { userId: user.userId, bot, item, taken: false, took: () => (clearTimeout(timer), (timer = setTimeout(end, DID_MS, "took"))), done: end });
      this.d.step(user.userId, id);
    });
  }

  async use(turn: Turn, a: Record<string, unknown>): Promise<string> {
    const user = this.open(turn);
    if (!user) throw new Error("It is not offered here.");
    const given = (["path", "text", "url"] as const).filter((k) => typeof a[k] === "string" && (a[k] as string).trim());
    if (given.length !== 1) throw new Error("Give one of: path, text (with a title), or url.");
    // His place among the twelve is taken before anything is waited for, and given back when nothing reached him.
    const now = Date.now(), lately = (this.lately.get(user.userId) ?? []).filter((t) => now - t.at < 60_000), place = { at: now };
    if (lately.length >= PER_MINUTE) throw new Error("That is a lot of things on their screen in one minute. Nothing was opened. Wait until they have seen these.");
    this.lately.set(user.userId, [...lately, place]);
    let reached = false;
    try {
      const { item, card } = await this.made(user, turn.bot, given[0], a, now);
      // Saving a list takes a moment, and a call can end in it.
      if (!this.open(turn)) throw new Error("The call is over, so nothing was opened.");
      const how = await this.ask(user, turn.bot, item);
      let carded = !!card;
      try {
        // Seen already, or he is in the app: no alert for it.
        card?.(how !== null && how !== "took");
      } catch (e) {
        // What is on his screen is there all the same.
        console.error(`[show] the card was not saved: ${(e as Error).message}`);
        carded = false;
      }
      reached = how !== null || carded;
      return item.page ? this.offered(how, carded) : this.told(item.title, how, card && !carded ? "The chat could not be saved just now, so there is no card for it." : "A card for it is in the chat.");
    } finally {
      if (!reached) this.lately.set(user.userId, (this.lately.get(user.userId) ?? []).filter((t) => t !== place));
    }
  }

  /** What was asked for, ready to be shown, and the card it leaves. Throws where he may not have it. */
  private async made(user: UserConfig, bot: string, kind: "path" | "text" | "url", a: Record<string, unknown>, now: number): Promise<{ item: Item; card: ((quiet: boolean) => void) | null }> {
    const say = (text: string, meta: object) => (quiet: boolean) => this.d.broadcast({ type: "message", bot, direction: "out", contentType: "text", text, timestamp: new Date().toISOString(), chatId: user.telegramChatId ?? 0, userId: user.userId, senderName: user.name, source: "app", meta: { ...meta, ...(quiet ? { quiet } : {}) } });
    if (kind === "path") {
      const f = this.d.file(user, (a.path as string).trim());
      if (!f) throw new Error("That is not a file they can open in the app, so nothing was opened. Check the full address of the file.");
      // The file itself, never a copy: the card opens what is there when he taps it.
      // One card for one version of it: what was changed since is a new thing to look at.
      const { modified, ...shown } = f, key = `${user.userId}/${bot}/${f.path}@${modified}`, card = say(f.name, { shown });
      return { item: { title: f.name, doc: f.path }, card: now - (this.cards.get(key) ?? 0) > CARD_MS ? (quiet) => (card(quiet), void this.cards.set(key, now)) : null };
    }
    if (kind === "text") {
      const text = a.text as string, title = String(a.title ?? "").trim().slice(0, 120);
      if (!title) throw new Error("Give it a title: that is the name they find it by.");
      if (text.length > TEXT_MAX) throw new Error("That is too long for one page. Save it as a file and show that.");
      let event: Parameters<ChatFilesDeps["broadcast"]>[0] | null = null;
      const made = await sendAgentFiles({ user: () => user, bots: () => [bot], broadcast: (e) => void (event = e) }, { to: user.userId, bot, files: [{ name: `${cleanFileName(title.replace(/[/\\]/g, "-")).replace(/\.md$/i, "")}.md`, data: new TextEncoder().encode(text) }] });
      if (!made.ok) throw new Error(`${made.error}. Nothing was opened.`);
      return { item: { title, media: made.media[0].id }, card: (quiet) => this.d.broadcast({ ...event!, meta: { ...event!.meta, ...(quiet ? { quiet } : {}) } }) };
    }
    const url = addressOf(a.url as string), at = new URL(url);
    if (at.username || at.password) throw new Error("That address has a name or a password before the site, which can make it look like another site. It was not offered. Give the plain address.");
    if (url.length > ADDRESS_MAX) throw new Error("That address is too long for them to read before they open it, so it was not offered. Find a shorter one for the same page.");
    return { item: { title: at.hostname, page: url }, card: say(url, { page: { url } }) };
  }
  private told(title: string, how: Went, kept: string): string {
    const then = "Say in one short line what it is. Do not read it out and do not paste it.";
    if (how === "beside") return `Their app opened “${title}” in a window beside the conversation. Whether they have looked at it is not known. ${kept} ${then} Do not say that they see it.`;
    if (how === "behind") return `Their app opened “${title}” in a window beside the conversation, but the app is not in front right now: they find it when they go back to it. ${kept} ${then}`;
    if (how === "busy") return `They are in the middle of typing there, so it was NOT opened. They were told it is ready, with a button to open it. ${kept}`;
    if (how === "card") return `They are on a small screen, where nothing opens by itself: it is NOT open. ${kept} Say that.`;
    if (how === "took") return `Their app took it and did not say what became of it: it may be open, but that is not confirmed. ${kept} Do not say that they see it; ask them if it matters.`;
    return `Their app did not answer, so it is NOT on their screen. ${kept}`;
  }
  /** A page: whatever his app said, it is not open. */
  private offered(how: Went, carded: boolean): string {
    if (!carded) return "The page is NOT open, and the chat could not be saved just now, so they have no card for it either. Try again in a moment.";
    const where = how === null || how === "took" ? "Their app did not confirm that they see it." : how === "behind" ? "Their app is not in front right now: they find it when they go back to it." : "Their app is in front; whether they have looked at the card is not known.";
    return `The page is NOT open. A card with its full address is in the chat, and it opens only when they tap it; nothing was asked of that site yet. ${where} Say in one short line what the page is and that it waits for their tap. Do not say that it is open, and do not wait for it in this turn.`;
  }

  routes(app: Hono<any>, on: Route): void {
    const mine = (user: UserConfig, id: unknown): Step | null => {
      const s = this.steps.get(str(id, "The step", 40));
      return s?.userId === user.userId ? s : null;
    };
    on("post", "/app/show/take", "owner", ({ user, body }) => {
      const s = mine(user, body.id);
      if (!s || s.taken) return { item: null };
      s.taken = true;
      s.took();
      return { item: s.item, bot: s.bot };
    });
    on("post", "/app/show/did", "owner", ({ user, body }) => {
      const how = oneOf(body.how, ["beside", "behind", "card", "busy"] as const, "What happened"), s = mine(user, body.id);
      if (s?.taken) s.done(how);
    });
    app.post("/api/app/show", async (c) => {
      const key = c.req.header("authorization"), over = () => c.json({ error: "This turn is over." }, 401);
      if (!this.d.gate.turnFor(key)) return over();
      const m = (await c.req.json().catch(() => null)) as { id?: unknown; method?: unknown; params?: any } | null;
      // Reading takes as long as the sender likes: who asks is settled after it.
      const turn = this.d.gate.turnFor(key);
      if (!turn) return over();
      if (!m || typeof m.method !== "string") return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not understood." } }, 400);
      if (m.id === undefined) return c.body(null, 202);
      const say = (result: unknown) => c.json({ jsonrpc: "2.0", id: m.id, result });
      if (m.method === "initialize") return say({ protocolVersion: String(m.params?.protocolVersion ?? "2025-06-18"), capabilities: { tools: {} }, serverInfo: { name: "Their screen", version: "1" } });
      if (m.method === "ping") return say({});
      if (m.method === "tools/list") return say({ tools: this.open(turn) ? [TOOL] : [] });
      if (m.method !== "tools/call" || m.params?.name !== TOOL.name) return c.json({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Not offered here." } });
      try {
        return say({ content: [{ type: "text", text: await this.use(turn, m.params.arguments ?? {}) }] });
      } catch (e) {
        return say({ content: [{ type: "text", text: (e as Error).message }], isError: true });
      }
    });
    app.on(["GET", "DELETE"], "/api/app/show", (c) => c.body(null, 405));
  }
}
