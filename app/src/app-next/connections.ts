/**
 * Connections: everything this server is connected to for him, on one page and from one place, and what the
 * team may do in each. A switch is only offered where the gateway itself stands between: his mail as this app
 * reads it, and the apps he connected (src/connections/). Where the answer is fixed, the page says so.
 */
import type { Context, Hono } from "hono";
import { Apps, looksListed, type AppsDeps } from "../connections/index.js";
import { SignInError } from "../connections/oauth.js";
import type { UserConfig } from "../users.js";
import type { AskGate } from "./gate.js";
import type { InboxDeps } from "./inbox.js";
import { AppError, StateFile, isOwner, str, type Route } from "./kit.js";
import type { Allowed, ConnectionView, ConnectionsView } from "./shapes.js";

type MailMay = { read: boolean; draft: boolean };
const mail = new StateFile<Record<string, Record<string, MailMay>>>("mail-may.json", () => ({}));
/** What the team may do with one of his mailboxes as this app opens it. */
export const mailMay = (userId: string, account: string): MailMay => mail.read()[userId]?.[account] ?? { read: true, draft: true };

export interface ConnectionsDeps {
  gate: AskGate;
  signedIn(c: Context): UserConfig | null;
  gmail: InboxDeps["gmail"];
  can(user: UserConfig, what: "vault" | "banks" | "mail"): boolean;
  banks(user: UserConfig): Array<{ id: string; name: string; ok: boolean; checked: string | null }> | "locked";
  lost: AppsDeps["lost"];
  changed(userId: string): void;
}
const FIXED = { yes: "always", no: "never" } as const;
const OLD_MS = 10 * 60_000;

/** The page Google, Notion and the others send him back to. */
const page = (o: { ok: boolean; message: string }) => {
  const safe = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AHI</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:17px/1.5 system-ui,sans-serif;background:#faf7f1;color:#0f1c26}main{max-width:26rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0 0 1.25rem;color:#56616a}a{display:inline-block;padding:.7rem 1.2rem;border-radius:10px;background:#0f1c26;color:#fff;text-decoration:none}@media(prefers-color-scheme:dark){body{background:#0d151c;color:#f3efe7}p{color:#a7b0b7}a{background:#f3efe7;color:#0f1c26}}</style><main><h1>${o.ok ? "Done" : "Not connected"}</h1><p>${safe(o.message)} You can close this window.</p><a href="/#connections">Open AHI</a></main></html>`;
};

export function connectionRoutes(app: Hono<any>, on: Route, d: ConnectionsDeps): Apps {
  const apps = new Apps({ ask: (turn, a) => d.gate.askFor(turn, a), changed: d.changed, lost: d.lost });
  /** What came of a sign-in, said once in the app he started from. */
  const outcomes = new Map<string, { at: number; ok: boolean; message: string; asks?: boolean }>();
  const origin = (c: Context) => `${c.req.header("x-forwarded-proto") ?? new URL(c.req.url).protocol.replace(":", "")}://${c.req.header("x-forwarded-host") ?? c.req.header("host") ?? new URL(c.req.url).host}`;

  const view = async (user: UserConfig): Promise<ConnectionsView> => {
    const mine: ConnectionView[] = [];
    if (d.gmail && d.can(user, "mail")) for (const a of d.gmail.accounts(user.userId)) {
      const may = mailMay(user.userId, a.id);
      mine.push({ id: `mail-${a.id}`, kind: "mail", look: "gmail", name: "Gmail", who: a.email, ok: !a.bad, why: a.bad ? "The team cannot read or send from it until you do." : null, checked: null, may: { ...may, send: FIXED.no }, says: { read: "One line on each letter, and the letter itself when you ask about it", draft: "Write a draft when you tap Draft it for me", send: "Only you send. The app has no way to send without your tap" }, open: { place: "inbox", sub: { src: "gmail" } }, off: true });
    }
    for (const x of apps.list(user.userId)) mine.push({ id: `app-${x.app.id}`, kind: "app", look: x.app.id, name: x.app.name, who: null, ok: !x.bad, why: x.bad, checked: x.checked, may: x.may, says: { read: (await looksListed(x.app.id)) ? "Look, and tell you what matters" : "AHI has no tested list of what only looks here, so every step asks you first. Turn on Prepare to use it", draft: "Get a change ready. It waits for your yes", send: "Make changes without asking. Money, publishing, and a message to someone you have not emailed yourself still ask" }, deeds: true, off: true });
    if (d.can(user, "vault")) {
      const banks = d.banks(user), none = { may: { read: FIXED.yes, draft: FIXED.no, send: FIXED.no } as Allowed, says: { read: "Balances and transactions", draft: "Nothing to prepare", send: "It can never move money" }, open: { place: "money" } };
      if (banks === "locked") mine.push({ id: "banks", kind: "bank", look: "money", name: "Banks", who: null, ok: true, why: null, checked: null, locked: true, ...none, off: false });
      else for (const b of banks) mine.push({ id: `bank-${b.id}`, kind: "bank", look: "money", name: b.name, who: null, ok: b.ok, why: b.ok ? null : "Its balance stays as it was until you sign in again.", checked: b.checked, ...none, off: false });
    }
    const have = new Set(mine.map((x) => x.id)), owner = isOwner(user), hasMail = mine.some((x) => x.kind === "mail"), google = "Google shows this page in your own browser, then brings you back.";
    return {
      mine, other: owner,
      add: [
        // Only what can be connected here now is offered; anything else is asked for ("Connect something else").
        ...(owner ? apps.catalog().filter((a) => !have.has(`app-${a.id}`)).map((a) => ({ id: a.id, kind: "app" as const, look: a.id, name: a.name, sub: a.sub, host: a.host, asks: a.asks, ...(a.host === "accounts.google.com" ? { note: google } : {}) })) : []),
        ...(d.gmail && d.can(user, "mail") ? [{ id: "gmail", kind: "mail" as const, look: "gmail", name: hasMail ? "Another Gmail" : "Gmail", sub: hasMail ? "One more mailbox" : "Your mail", host: "accounts.google.com", asks: ["Read your mail, archive it and mark it read", "Write drafts, and send what you tap Send on"], note: google }] : []),
        ...(d.can(user, "banks") ? [{ id: "bank", kind: "bank" as const, look: "money", name: "A bank", sub: "Balances and bills, read only", host: "your bank", asks: ["See balances and transactions", "It can never move money"] }] : []),
      ],
    };
  };

  on("get", "/app/connections", "user", async ({ user }) => {
    for (const x of apps.list(user.userId)) if (!x.bad && Date.now() - Date.parse(x.checked) > OLD_MS) void apps.check(user.userId, x.app.id);
    return view(user);
  });
  const id = (body: Record<string, unknown>) => str(body.id, "The connection", 80);
  const plain = async <T>(run: () => Promise<T> | T): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof SignInError) throw new AppError(409, e.message);
      throw e;
    }
  };
  // Opened as a window of its own, so its answer is always a page: the app's sign-in, or why it cannot open.
  on("get", "/app/connections/start", "owner", async ({ c, user }) => {
    try {
      return c.redirect(await apps.start(user.userId, String(c.req.query("id") ?? ""), origin(c)), 302);
    } catch (e) {
      const message = e instanceof SignInError ? e.message : "It does not answer right now. Try again in a few minutes.";
      console.warn(`[connections] not started: ${message}`);
      outcomes.set(user.userId, { at: Date.now(), ok: false, message });
      return c.html(page({ ok: false, message }), 502);
    }
  });
  on("post", "/app/connections/may", "user", ({ user, body }) => plain(async () => {
    const which = id(body), b = (k: string) => { if (typeof body[k] !== "boolean") throw new AppError(400, "That switch is missing."); return body[k] as boolean; };
    if (which.startsWith("app-")) apps.allow(user.userId, which.slice(4), { read: b("read"), draft: b("draft"), send: b("send") });
    else {
      const a = which.startsWith("mail-") && d.can(user, "mail") ? d.gmail?.accounts(user.userId).find((x) => `mail-${x.id}` === which) : null;
      if (!a) throw new AppError(404, "That connection has no switches.");
      mail.change((s) => void ((s[user.userId] ??= {})[a.id] = { read: b("read"), draft: b("draft") }));
      d.changed(user.userId);
    }
    return view(user);
  }));
  on("post", "/app/connections/off", "owner", async ({ user, body }) => ({ ...(await apps.disconnect(user.userId, id(body).replace(/^app-/, ""))), view: await view(user) }));
  on("get", "/app/connections/deeds", "owner", ({ c, user }) => ({ deeds: apps.deeds(user.userId, String(c.req.query("id") ?? "").replace(/^app-/, "")) }));
  on("get", "/app/connections/outcome", "user", ({ user }) => {
    const o = outcomes.get(user.userId);
    outcomes.delete(user.userId);
    return { outcome: o && Date.now() - o.at < 10 * 60_000 ? { ok: o.ok, message: o.message, asks: o.asks } : null };
  });
  // His phone may finish this in a browser where AHI is not signed in: the one-time state says who started it.
  app.get("/app/connections/back", async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const q = (k: string) => c.req.query(k)?.slice(0, 4096), o = await apps.back({ state: q("state"), code: q("code"), error: q("error"), iss: q("iss") }, d.signedIn(c)?.userId ?? null);
    console.log(`[connections] ${o.app ?? "a sign-in"}: ${o.ok ? "connected" : "not connected"}`);
    if (o.userId) {
      outcomes.set(o.userId, { at: Date.now(), ok: o.ok, message: o.message, asks: !!o.app && !(await looksListed(o.app)) });
      d.changed(o.userId);
    }
    return c.html(page(o));
  });
  // From an agent's turn on this machine, with that turn's key.
  app.post("/api/app/apps/:id", async (c) => {
    const turn = d.gate.turnFor(c.req.header("authorization"));
    if (!turn) return c.json({ error: "This turn is over." }, 401);
    const m = await c.req.json().catch(() => null);
    if (!m || typeof m !== "object" || Array.isArray(m)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not understood." } }, 400);
    const r = await apps.rpc(turn, c.req.param("id"), m);
    return r ? c.json(r) : c.body(null, 202);
  });
  app.on(["GET", "DELETE"], "/api/app/apps/:id", (c) => c.body(null, 405));
  return apps;
}
