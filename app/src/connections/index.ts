/**
 * The apps he connected. His approval is kept sealed with the vault's key and never leaves this process: an
 * agent's turn is given an address on this machine and a key that is good for that turn only, and every use of
 * an app goes through `rpc` below, which holds what he allows (look, prepare, act), what the conversation is
 * set to, and the things that always ask. What was done is written down as it happens.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { StateFile } from "../app-next/kit.js";
import type { AskKind } from "../app-next/gate.js";
import type { Perm } from "../app-next/shapes.js";
import { VaultCipher, type Envelope } from "../vault/crypto.js";
import { CATALOG, registered, type CatalogApp } from "./catalog.js";
import { SignInError, approvalPage, exchange, findDoor, introduce, newVerifier, renew, takeBack, type Client, type Door, type Keys } from "./oauth.js";
import { Wire, type Tool } from "./wire.js";

export interface May { read: boolean; draft: boolean; send: boolean }
interface Sealed { door: Door; client: Client; keys: Keys }
/** `id`: this one approval; signing in again makes another. */
interface Kept { id: string; since: string; checked: string; bad?: string; may: May; tools: number; sealed: Envelope }
export interface Deed { at: string; bot: string; what: string; detail: string; how: "ran" | "refused" | "failed" | "waits" }
interface State { users: Record<string, Record<string, Kept>>; clients: Record<string, Envelope>; deeds: Record<string, Array<Deed & { app: string }>> }
export interface Turn { userId: string; bot: string; perm: Perm }
export interface AppsDeps {
  ask(turn: Turn, a: { tool: string; title: string; input: unknown; kind: AskKind; to: string[]; tie: string; maySend: boolean; hand?: boolean }): Promise<{ allow: boolean; message?: string }>;
  changed(userId: string): void;
  /** An app stopped accepting his approval. */
  lost(userId: string, app: CatalogApp): void;
}

const PENDING_MS = 10 * 60_000, KEEP = 500;
/** What an agent sees the app as; the hook in front of its tools leaves these to `rpc` (scripts/ask-gate.mjs). */
export const PREFIX = "ahiapp_";
type Rules = { alwaysAsk(tool: string, input: unknown): { kind: AskKind; to: string[]; hand?: boolean } | null; isRead(tool: string, input: unknown): boolean; APP_READS: Record<string, unknown> };
let rules: Promise<Rules> | null = null;
const rulesOf = () => (rules ??= import(pathToFileURL(resolve(import.meta.dirname, "../../scripts/ask-gate.mjs")).href) as Promise<Rules>);
/** Whether we ship a tested list of what only looks in this app. Without one everything in it asks (scripts/ask-apps.mjs). */
export const looksListed = async (id: string): Promise<boolean> => Object.hasOwn((await rulesOf()).APP_READS, id);
const words = (t: Tool | undefined, name: string) => t?.title || t?.annotations?.title || name.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());
/** One short line about what it was used on. `whole`: that line is all it was given, so whoever hears it has heard everything: a field left empty on purpose can clear something, so it counts too. */
const about = (args: unknown): { detail: string; whole: boolean } => {
  const a = (args ?? {}) as Record<string, unknown>, given = Object.values(a).filter((v) => v !== undefined).length;
  for (const k of ["title", "name", "query", "content", "text", "subject", "url", "id"]) if (typeof a[k] === "string" && a[k]) {
    const s = (a[k] as string).replace(/\s+/g, " ");
    return { detail: s.slice(0, MOST_SAID), whole: given === 1 && s.length <= MOST_SAID };
  }
  return { detail: "", whole: !given };
};
const MOST_SAID = 100;

/** What he allowed changed before it was asked of the app. */
class Stopped extends Error {}

export class Apps {
  private readonly file = new StateFile<State>("connections.json", () => ({ users: {}, clients: {}, deeds: {} }));
  private readonly pending = new Map<string, { userId: string; app: string; door: Door; client: Client; verifier: string; back: string; /** The approval it is to take the place of. */ was: string | null; until: number }>();
  /** All three by the approval they belong to: what an earlier one still has under way never touches the one after it. */
  private readonly wires = new Map<string, Wire>();
  private readonly tools = new Map<string, { at: number; list: Tool[] }>();
  private readonly renewing = new Map<string, Promise<string>>();
  constructor(private readonly d: AppsDeps, private readonly cipher = new VaultCipher()) {}

  /** Every app there is a road to. `ready` = its plus works now; otherwise something has to be set up here once. */
  offered(): Array<CatalogApp & { ready: boolean }> {
    return CATALOG.map((a) => ({ ...a, ready: !this.cipher.locked && (!a.client || !!registered(a.client)) }));
  }
  /** What can be connected here now. */
  catalog(): CatalogApp[] {
    const base = process.env.APP_CONNECT_BASE;
    return this.offered().filter((a) => a.ready).map(({ ready: _r, ...a }) => a).map((a) => (base ? { ...a, url: `${base}/${a.id}/mcp`, issuer: `${base}/${a.id}`, doors: [new URL(base).host] } : a));
  }
  private app(id: string): CatalogApp {
    const a = this.catalog().find((x) => x.id === id);
    if (!a) throw new SignInError("That app is not offered here.");
    return a;
  }
  private kept(userId: string, id: string): Kept | null {
    const mine = this.file.read().users[userId];
    return mine && Object.hasOwn(mine, id) ? mine[id] : null;
  }
  /** Written only while it is still that approval; false when it is gone or another took its place. */
  private set(userId: string, id: string, only: string, patch: Partial<Kept>): boolean {
    const done = this.file.change((s) => {
      const k = s.users[userId]?.[id];
      if (k?.id !== only) return false;
      Object.assign(k, patch);
      if (patch.bad === undefined && "bad" in patch) delete k.bad;
      return true;
    });
    if (done) this.d.changed(userId);
    return done;
  }
  list(userId: string): Array<{ app: CatalogApp; since: string; checked: string; bad: string | null; may: May; tools: number }> {
    const mine = this.file.read().users[userId] ?? {};
    return this.catalog().filter((a) => Object.hasOwn(mine, a.id)).map((app) => ({ app, since: mine[app.id].since, checked: mine[app.id].checked, bad: mine[app.id].bad ?? null, may: mine[app.id].may, tools: mine[app.id].tools }));
  }
  deeds(userId: string, id: string): Deed[] {
    return (this.file.read().deeds[userId] ?? []).filter((x) => x.app === id).map(({ app: _a, ...x }) => x).reverse();
  }
  private note(t: Turn, app: string, x: Pick<Deed, "what" | "detail" | "how">): void {
    this.file.change((s) => {
      const l = (s.deeds[t.userId] ??= []);
      l.push({ at: new Date().toISOString(), bot: t.bot, app, ...x });
      if (l.length > KEEP) l.splice(0, l.length - KEEP);
    });
  }

  /* ── His approval ── */
  async start(userId: string, id: string, origin: string): Promise<string> {
    const app = this.app(id), back = `${process.env.APP_CONNECT_ORIGIN || origin}/app/connections/back`;
    const door = await findDoor(app), key = `${app.id}|${door.issuer}|${back}`;
    let client: Client;
    if (app.client) client = registered(app.client)!;
    else {
      const had = this.file.read().clients[key];
      client = had ? this.cipher.decryptJson<Client>("app", had) : await introduce(door, back);
      if (!had) this.file.change((s) => void (s.clients[key] = this.cipher.encryptJson("app", client)));
    }
    const now = Date.now(), state = randomBytes(32).toString("base64url"), verifier = newVerifier();
    for (const [k, p] of this.pending) if (p.until < now) this.pending.delete(k);
    this.pending.set(state, { userId, app: id, door, client, verifier, back, was: this.kept(userId, id)?.id ?? null, until: now + PENDING_MS });
    return approvalPage(door, client, { back, state, verifier, scope: app.scope, params: app.params });
  }
  /** He is back from its page. `who`: the person signed in on that browser, when there is one. */
  async back(q: { state?: string; code?: string; error?: string; iss?: string }, who: string | null): Promise<{ userId: string | null; ok: boolean; message: string; app?: string }> {
    const p = this.pending.get(q.state ?? "");
    this.pending.delete(q.state ?? "");
    if (!p || p.until < Date.now()) return { userId: null, ok: false, message: "That took too long, or did not start here. Tap the plus again." };
    const app = this.app(p.app), no = (message: string) => ({ userId: p.userId, ok: false, message, app: app.id });
    if (who && who !== p.userId) return no("Someone else started this. Nothing was connected.");
    if (q.iss && q.iss.replace(/\/$/, "") !== p.door.issuer.replace(/\/$/, "")) return no("The answer did not come from the page you opened. Nothing was connected.");
    if (q.error || !q.code) return no(q.error === "access_denied" ? `You did not allow it, so ${app.name} is not connected.` : `${app.name} stopped the sign-in. Nothing was connected.`);
    try {
      const keys = await exchange(p.door, p.client, q.code, p.verifier, p.back), at = new Date().toISOString();
      // It counts as connected once it has answered; until then whatever was connected before stays as it was.
      const tools = await new Wire(app.url, () => Promise.resolve(keys.access)).tools(() => {}).catch(async () => {
        await takeBack(p.door, p.client, keys).catch(() => false);
        throw new SignInError(`${app.name} approved it but does not answer, so nothing was connected. Try again in a few minutes.`);
      });
      const sealed = this.cipher.encryptJson("app", { door: p.door, client: p.client, keys } satisfies Sealed);
      // What he allows is read here and not before: he may have turned something off, or disconnected it, meanwhile.
      const done = this.file.change((s) => {
        const mine = (s.users[p.userId] ??= {}), was = Object.hasOwn(mine, app.id) ? mine[app.id] : null;
        if ((was?.id ?? null) !== p.was) return false;
        mine[app.id] = { id: randomUUID(), since: was?.since ?? at, checked: at, may: was?.may ?? { read: true, draft: false, send: false }, tools: tools.length, sealed };
        return true;
      });
      if (!done) {
        await takeBack(p.door, p.client, keys).catch(() => false);
        throw new SignInError(`${app.name} was disconnected or signed in again while this was open, so nothing was changed. Tap the plus again if you still want it.`);
      }
      if (p.was) this.drop(p.was);
      this.d.changed(p.userId);
      return { userId: p.userId, ok: true, message: `${app.name} is connected.`, app: app.id };
    } catch (e) {
      return no(e instanceof SignInError ? e.message : `${app.name} did not finish the sign-in, so nothing was connected.`);
    }
  }
  async disconnect(userId: string, id: string): Promise<{ taken: boolean }> {
    const k = this.kept(userId, id);
    if (!k) return { taken: false };
    let taken = false;
    try {
      const s = this.cipher.decryptJson<Sealed>("app", k.sealed);
      taken = await takeBack(s.door, s.client, s.keys);
    } catch {
      // Ours is deleted either way; he is told when theirs may still stand.
    }
    this.file.change((s) => void (s.users[userId]?.[id]?.id === k.id && delete s.users[userId][id]));
    this.drop(k.id);
    this.d.changed(userId);
    return { taken };
  }
  allow(userId: string, id: string, may: May): void {
    const k = this.kept(userId, id);
    if (!k || !this.set(userId, id, k.id, { may })) throw new SignInError("That app is not connected.");
  }
  /** Is it still there? Asked when he looks at the page and the last answer is old. */
  async check(userId: string, id: string): Promise<void> {
    const k = this.kept(userId, id);
    if (!k) return;
    try {
      this.set(userId, id, k.id, { tools: (await this.toolsOf(userId, id, k.id, true)).length, checked: new Date().toISOString(), bad: undefined });
    } catch (e) {
      if (!(e instanceof SignInError && e.ended)) console.warn(`[connections] ${id} did not answer: ${(e as Error).message.slice(0, 200)}`);
    }
  }

  /* ── Keys ── */
  private drop(only: string): void {
    this.wires.delete(only);
    this.tools.delete(only);
  }
  /** The key of that one approval. Asked for before every single request, so one that was replaced sends nothing more. */
  private async key(userId: string, id: string, only: string, fresh: boolean): Promise<string> {
    const k = this.kept(userId, id);
    if (k?.id !== only) throw new SignInError("It was disconnected or signed in again since.");
    const busy = this.renewing.get(only);
    if (busy) return busy;
    const s = this.cipher.decryptJson<Sealed>("app", k.sealed);
    if (!fresh && (!s.keys.until || s.keys.until > Date.now() + 60_000)) return s.keys.access;
    // One at a time: a key that changes on every use is lost if two ask at once.
    const run = renew(s.door, s.client, s.keys).then(
      (keys) => {
        if (!this.set(userId, id, only, { sealed: this.cipher.encryptJson("app", { ...s, keys } satisfies Sealed), bad: undefined })) throw new SignInError("It was disconnected or signed in again since.");
        return keys.access;
      },
      (e) => {
        if (e instanceof SignInError && e.ended) this.lost(userId, id, only);
        throw e;
      },
    ).finally(() => this.renewing.delete(only));
    this.renewing.set(only, run);
    return run;
  }
  private lost(userId: string, id: string, only: string): void {
    const k = this.kept(userId, id), app = this.app(id);
    if (k?.id !== only || k.bad) return;
    if (this.set(userId, id, only, { bad: `${app.name} ended the approval. The team cannot reach it until you sign in again.` })) this.d.lost(userId, app);
  }
  private wire(userId: string, id: string, only: string): Wire {
    if (!this.wires.has(only)) this.wires.set(only, new Wire(this.app(id).url, (fresh) => this.key(userId, id, only, fresh)));
    return this.wires.get(only)!;
  }
  private async toolsOf(userId: string, id: string, only: string, fresh = false): Promise<Tool[]> {
    const had = this.tools.get(only);
    if (had && !fresh && Date.now() - had.at < 10 * 60_000) return had.list;
    try {
      const list = await this.wire(userId, id, only).tools(() => {
        const may = this.kept(userId, id)?.may;
        if (!may?.read && !may?.draft && !may?.send) throw new Error("Everything is switched off for it.");
      });
      if (this.kept(userId, id)?.id === only) this.tools.set(only, { at: Date.now(), list });
      return list;
    } catch (e) {
      if (e instanceof SignInError && e.ended) this.lost(userId, id, only);
      throw e;
    }
  }

  /* ── An agent's turn ── */
  /** What a turn is given: the address of each app that works, and the names of its tools. Null = none. */
  forTurn(userId: string, base: string): { config: Record<string, unknown>; tools: string[] } | null {
    const on = this.list(userId).filter((x) => !x.bad && (x.may.read || x.may.draft || x.may.send)).map((x) => x.app.id);
    if (!on.length) return null;
    // The key itself stays in the turn's environment, never on its command line.
    return { config: Object.fromEntries(on.map((id) => [PREFIX + id, { type: "http", url: `${base}/api/app/apps/${id}`, headers: { Authorization: "Bearer ${AHI_GATE_TOKEN}" } }])), tools: on.map((id) => `mcp__${PREFIX}${id}`) };
  }
  /** One question from an agent's turn. Null = nothing to answer (a note). */
  async rpc(turn: Turn, id: string, m: { id?: unknown; method?: unknown; params?: any }): Promise<object | null> {
    const say = (result: unknown) => ({ jsonrpc: "2.0", id: m.id ?? null, result }), fail = (message: string, code = -32000) => ({ jsonrpc: "2.0", id: m.id ?? null, error: { code, message } });
    if (typeof m.method !== "string") return fail("Not understood.", -32600);
    if (m.id === undefined) return null;
    const k = this.kept(turn.userId, id);
    if (!k || k.bad) return fail("This app is not connected any more.");
    const app = this.app(id);
    if (m.method === "initialize") return say({ protocolVersion: String(m.params?.protocolVersion ?? "2025-06-18"), capabilities: { tools: {} }, serverInfo: { name: app.name, version: "1" } });
    if (m.method === "ping") return say({});
    const { alwaysAsk, isRead } = await rulesOf(), full = (name: string) => `mcp__${PREFIX}${id}__${name}`;
    const big = (name: string, args: unknown) => alwaysAsk(full(name), args);
    // What the app says about its own tools ("readOnlyHint") counts for nothing.
    const reads = (t: Tool, args: unknown = {}) => !big(t.name, args) && isRead(full(t.name), args);
    const changes = (k.may.draft || k.may.send) && turn.perm !== "look";
    if (m.method === "tools/list") {
      const tools = await this.toolsOf(turn.userId, id, k.id).catch(() => null);
      return tools ? say({ tools: tools.filter((t) => (reads(t) ? k.may.read : changes)) }) : fail(`${app.name} does not answer right now.`);
    }
    if (m.method !== "tools/call") return fail("Not offered here.", -32601);

    const name = String(m.params?.name ?? ""), args = m.params?.arguments ?? {};
    const offered = await this.toolsOf(turn.userId, id, k.id).catch((e: Error) => e);
    if (offered instanceof Error) return fail(offered instanceof SignInError ? `${app.name}: ${offered.message}` : `${app.name} does not answer right now.`);
    const tool = offered.find((t) => t.name === name);
    if (!tool) return fail(`${app.name} has no such tool.`);
    const what = words(tool, name), { detail, whole } = about(args), told = (text: string) => say({ content: [{ type: "text", text }], isError: true });
    const read = reads(tool, args), always = big(name, args);
    if (read ? !k.may.read : !changes) {
      this.note(turn, id, { what, detail, how: "refused" });
      return told(turn.perm === "look" && !read ? "This conversation is set to Only look, so nothing was changed." : `The owner does not allow that in ${app.name}. It did not run. Say so; it is changed in Connections.`);
    }
    const alone = k.may.send;
    const asked = { tool: `${app.name}: ${what}`, input: args, tie: k.id };
    if (!read && (always || !k.may.send || turn.perm !== "act")) {
      const r = await this.d.ask(turn, { ...asked, maySend: k.may.send, title: `${app.name}: ${what}${detail ? `, “${detail}”` : ""}`, hand: !whole, kind: always?.kind ?? "change", to: always?.to ?? [] });
      if (!r.allow) {
        this.note(turn, id, { what, detail, how: /^No answer yet/.test(r.message ?? "") ? "waits" : "refused" });
        return told(r.message ?? "It was not allowed.");
      }
    }
    // He may have disconnected it, signed in as somebody else, or moved a switch while it waited for him or for a new
    // key. With only Prepare on it had his own yes; one that began while it could send alone may not have had it.
    const still = () => {
      const now = this.kept(turn.userId, id);
      if (now?.id !== k.id || now.bad) throw new Stopped(`${app.name} was disconnected or signed in again since. It did not run.`);
      if (read ? !now.may.read : !(now.may.send || (now.may.draft && !alone))) throw new Stopped(`The owner no longer allows that in ${app.name}. It did not run.`);
    };
    try {
      const r = await this.wire(turn.userId, id, k.id).use(name, args, still);
      this.note(turn, id, { what, detail, how: (r as { isError?: boolean })?.isError ? "failed" : "ran" });
      this.file.change((s) => { const x = s.users[turn.userId]?.[id]; if (x?.id === k.id) x.checked = new Date().toISOString(); });
      return say(r);
    } catch (e) {
      if (e instanceof Stopped) return this.note(turn, id, { what, detail, how: "refused" }), told(e.message);
      this.note(turn, id, { what, detail, how: "failed" });
      if (e instanceof SignInError && e.ended) this.lost(turn.userId, id, k.id);
      return told(`${app.name}: ${(e as Error).message}`);
    }
  }
}
