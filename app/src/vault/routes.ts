/**
 * HTTP surface of the vault. Two audiences, the review desk's two schemes:
 *
 *   /app/vault/*   the owner in the PWA — the gateway's EXISTING user auth
 *                  (resolveUser: X-AHI-Token / cookie). The vault belongs to
 *                  the users in VAULT_OWNERS (default: owner) and ONLY to
 *                  them: any other session, admin or not, gets 404 on every
 *                  route, so for a family member/Miriam the vault does not exist at
 *                  the route level. Writes need `X-AHI-Vault: 1` (CSRF, the
 *                  session cookie is SameSite=None) and a JSON body, except
 *                  the multipart upload which needs the header.
 *
 *   /api/vault/*   Michael's chat session via scripts/vault.mjs. Bearer
 *                  VAULT_SERVICE_TOKEN; unset = 503, closed. Read the masked
 *                  picture, refresh feeds, and record a figure the owner dictated.
 *                  Nothing on this side can connect, disconnect, reveal,
 *                  upload or delete.
 *
 * RED actions (passkey, server-verified through the review desk's
 * PasskeyService, never a second gate): connecting an account, storing and
 * revealing a full account number. The challenge is bound to the user and a
 * purpose string, single use, five minutes.
 */
import { ownerUserId } from "../users.js";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import type { PasskeyService } from "../review/passkeys.js";
import { tokenEquals, VaultLocked } from "./crypto.js";
import { checkDrift, raiseFlag, snapshotAll } from "./drift.js";
import { applyCreditReportText, bureauFromName, describeDoc, MAX_DOC_BYTES, textOf, type DocInput } from "./docs.js";
import { aDay, covered, end, gave, notSame, sameAs, settle, takeIn } from "./link.js";
import { cleanLast4, redact, safeDigest, scanForSecrets } from "./mask.js";
import { derivePicture, derivePlanInput, likeOf, pictureSummaryLines } from "./picture.js";
import { ProviderError, type ProviderAccount, type VaultProvider } from "./providers/types.js";
import { importSeed, parseAmount } from "./seed.js";
import { VaultStore } from "./store.js";
import { isOwner, OWNER_LABELS, type Account, type Connection, type Flag, type Item, type Ledger, type Owner } from "./types.js";
import { vaultOwners, vaultServiceOwner } from "./hint.js";
import { appLocked, lockApp, openApp } from "./lock.js";
import { goalView, quietUntilNextMonth, suggestions } from "./goal.js";
import { readBills } from "../bills.js";

export interface VaultUser {
  userId: string;
  name: string;
  admin: boolean;
}

export interface VaultRouteDeps {
  resolveUser(c: Context): VaultUser | null;
  /** null = no passkey gate available → every RED action refuses. */
  passkeys: PasskeyService | null;
  provider: VaultProvider;
  stores: (userId: string) => VaultStore;
  serviceToken?: () => string | undefined;
  now?: () => Date;
  /** Posts a flag on the Feed/Reviews path; returns the row's id. */
  postNeedsYou?: (userId: string, flag: Flag) => Promise<string | null>;
  /** What such a row was about is over by itself. */
  needsOver?: (userId: string, flagIds: string[]) => void;
  /** The starting sheet of this person, or null: a sheet belongs to one of them. */
  seedPath?: (userId: string) => string | null;
  pdfToText?: (bytes: Buffer) => Promise<string>;
  owners?: () => string[];
}

type Json = Record<string, unknown>;

async function jsonBody(c: Context): Promise<Json | null> {
  try {
    const b = await c.req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Json) : null;
  } catch {
    return null;
  }
}

function str(v: unknown, max = 200): string | null {
  if (v === null || v === undefined) return null;
  const s = redact(String(v)).trim();
  return s ? s.slice(0, max) : null;
}

function dateOrNull(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : undefined;
}

/** His own day, for what is due. */
const dayHere = (at: Date) => at.toLocaleDateString("en-CA", { timeZone: process.env.APP_ZONE || "America/New_York" });
const billSuggestions = (l: Ledger, userId: string, at: Date) => {
  const { bills, settings } = readBills(userId);
  return suggestions(l, bills, at, dayHere(at), settings.currency);
};

/** A new figure for an account, with the one before it kept: progress is measured on what an account stood at. */
function setFigure(l: Ledger, a: Account, next: Account["figure"], at: Date): void {
  if (!l.snapshots.some((s) => s.account_id === a.id) && a.figure.amount !== null) l.snapshots.push({ at: a.figure.entered_at < at.toISOString() ? a.figure.entered_at : a.created_at, account_id: a.id, amount: a.figure.amount, as_of: a.figure.as_of, source: a.figure.source });
  a.figure = next;
  snapshotAll(l, at, new Set([a.id]));
}

const ITEM_KINDS = new Set(["real_estate", "vehicle", "entity_share", "crypto_holding", "contingent", "receivable", "other"]);

export function registerVaultRoutes(app: Hono<any>, deps: VaultRouteDeps): void {
  const now = deps.now ?? (() => new Date());
  const serviceToken = deps.serviceToken ?? (() => process.env.VAULT_SERVICE_TOKEN);
  const owners = deps.owners ?? (() => vaultOwners());
  const connectSessions = new Map<string, { userId: string; owner: Owner; expires: number; credential_id: string; relink?: string; had?: string[] }>();

  // ── auth ───────────────────────────────────────────────────────────

  /** 404 for anyone who is not a vault owner: the route does not exist for them. */
  function user(c: Context): VaultUser | Response {
    const u = deps.resolveUser(c);
    if (!u || !u.admin || !owners().includes(u.userId)) return c.json({ error: "Not found" }, 404);
    // Locked in the app (Lock button): every app route waits for the passkey, except the way back in.
    if (locked(u.userId) && !UNLOCK_PATHS.has(c.req.path))
      return c.json({ error: "Your Vault is locked. Confirm with your passkey to open it.", code: "app-locked", passkeys: deps.passkeys?.count(u.userId) ?? 0 }, 423);
    return u;
  }

  // ── app lock: see lock.ts.
  const UNLOCK_PATHS = new Set(["/app/vault/unlock", "/app/vault/passkey/challenge"]);
  const locked = (userId: string) => appLocked(deps.stores(userId).root, now());

  async function userWrite(c: Context, multipart = false): Promise<{ u: VaultUser; body: Json } | Response> {
    const u = user(c);
    if (u instanceof Response) return u;
    if (c.req.header("x-ahi-vault") !== "1") return c.json({ error: "missing X-AHI-Vault header" }, 403);
    if (multipart) return { u, body: {} };
    if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json")) return c.json({ error: "JSON body required" }, 415);
    const body = await jsonBody(c);
    if (!body) return c.json({ error: "JSON object body required" }, 400);
    return { u, body };
  }

  function service(c: Context): Response | null {
    const expected = serviceToken();
    if (!expected) return c.json({ error: "Vault service API disabled (no VAULT_SERVICE_TOKEN)" }, 503);
    const h = c.req.header("authorization");
    if (!h?.startsWith("Bearer ") || !tokenEquals(h.slice(7), expected)) return c.json({ error: "Unauthorized" }, 401);
    if (owners().length > 1) return c.json({ error: "More than one person has a vault here, and this road cannot tell who is asking. Each sees their own in the app, under Money." }, 403);
    return null;
  }

  /** The service side acts for the one vault owner there is. It never names a user. */
  function serviceUser(): string {
    return vaultServiceOwner(owners()) ?? ownerUserId();
  }

  /** VaultLocked → 503, never an empty picture. */
  async function guarded(c: Context, fn: () => Promise<Response> | Response): Promise<Response> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof VaultLocked) return c.json({ error: "Vault locked — the encryption key is missing or wrong", code: "vault-locked", locked: true }, 503);
      if (err instanceof ProviderError) return c.json({ error: err.message, code: err.code }, err.code === "not-configured" ? 503 : 502);
      throw err;
    }
  }

  /** Every JSON leaving the vault passes the masking rail. A hit is a bug; refuse rather than leak. */
  function masked(c: Context, value: unknown, status = 200): Response {
    const text = JSON.stringify(value);
    const hits = scanForSecrets(text);
    if (hits.length) {
      console.error(`[vault] REFUSED a response: ${hits.length} secret-shaped value(s) (${hits.map((h) => h.pattern).join(", ")})`);
      return c.json({ error: "Response withheld: it contained a number shape the vault never shows", code: "masking-rail" }, 500);
    }
    return c.body(text, status as 200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  }

  // ── reads  ───────────────────────────────────────────────────

  app.get("/app/vault", (c) =>
    guarded(c, () => {
      const u = user(c);
      if (u instanceof Response) return u;
      const store = deps.stores(u.userId);
      const ledger = store.read();
      const pic = derivePicture(ledger, now());
      // Ended here, and the bank's side has not confirmed: tried again while he is here, and he is told.
      const ending = ledger.connections.filter((x) => notEnded(store, x));
      if (ending.length) void letGo(store, ending.map((x) => x.id), 60 * 60_000);
      return masked(c, { ...pic, provider: { id: deps.provider.id, name: deps.provider.name, configured: deps.provider.configured(), scopes: deps.provider.scopes() }, passkeys: deps.passkeys?.count(u.userId) ?? 0, documents: ledger.documents, initialized: store.exists, starting_sheet: !!deps.seedPath?.(u.userId),
        goal: goalView(ledger, now()), suggestions: billSuggestions(ledger, u.userId, now()), ending: ending.map((x) => ({ id: x.id, institution: x.institution, ...(lost(store, x.id) ? { lost: true } : {}) })), secrets: ledger.secrets ?? [], owner_labels: OWNER_LABELS });
    }),
  );

  app.get("/app/vault/plan", (c) =>
    guarded(c, () => {
      const u = user(c);
      if (u instanceof Response) return u;
      return masked(c, derivePlanInput(deps.stores(u.userId).read(), now()));
    }),
  );

  app.get("/app/vault/audit", (c) =>
    guarded(c, () => {
      const u = user(c);
      if (u instanceof Response) return u;
      return masked(c, { audit: deps.stores(u.userId).readAudit(100) });
    }),
  );

  // ── seed ───────────────────────────────────────────────────────────

  app.post("/app/vault/seed", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const path = deps.seedPath?.(w.u.userId);
      if (!path) return c.json({ error: "No starting sheet is set up for you on this server." }, 503);
      const { readFileSync, existsSync } = await import("node:fs");
      if (!existsSync(path)) return c.json({ error: "Seed file not found" }, 404);
      const csv = readFileSync(path, "utf8");
      const store = deps.stores(w.u.userId);
      const r = await store.mutate((ledger) => {
        const sha = safeDigest(csv);
        if (ledger.seed?.sha256 === sha && w.body.force !== true) return { ok: false as const, error: "This seed was already imported" };
        const res = importSeed(ledger, csv, path, now());
        snapshotAll(ledger, now());
        return { ok: true as const, ...res };
      });
      if (!r.ok) return c.json({ error: r.error }, 409);
      store.audit({ who: `${w.u.userId} (app)`, action: "seed-import", detail: `${r.accounts} accounts, ${r.items} items from the starting sheet` });
      return masked(c, r);
    }),
  );

  // ── manual entries ─────────────────────────────────────────────────

  type ItemInput = Partial<Item> & { amount?: number | null; as_of?: string | null };
  function readItemInput(body: Json, full: boolean): { ok: true; value: ItemInput } | { ok: false; error: string } {
    const out: ItemInput = {};
    if ("owner" in body || full) {
      if (!isOwner(body.owner)) return { ok: false, error: "owner must be one of the owner tags" };
      out.owner = body.owner;
    }
    if ("name" in body || full) {
      const n = str(body.name, 120);
      if (!n) return { ok: false, error: "name is required" };
      out.name = n;
    }
    if ("kind" in body || full) {
      const k = String(body.kind ?? "other");
      if (!ITEM_KINDS.has(k)) return { ok: false, error: "kind is not one of the item kinds" };
      out.kind = k as Item["kind"];
    }
    if ("side" in body || full) {
      const s = String(body.side ?? (out.kind === "contingent" ? "contingent" : "asset"));
      if (!["asset", "liability", "contingent"].includes(s)) return { ok: false, error: "side must be asset, liability or contingent" };
      out.side = s as Item["side"];
    }
    if ("amount" in body) {
      const a = body.amount === null || body.amount === "" ? null : parseAmount(String(body.amount));
      if (a === null && body.amount !== null && body.amount !== "") return { ok: false, error: "amount must be a number" };
      out.amount = a;
    }
    if ("as_of" in body) {
      const d = dateOrNull(body.as_of);
      if (d === undefined) return { ok: false, error: "as_of must be YYYY-MM-DD" };
      out.as_of = d;
    }
    if ("note" in body) out.note = str(body.note, 2000);
    if ("shared_with" in body) {
      const sw = Array.isArray(body.shared_with) ? body.shared_with.filter(isOwner) : [];
      out.shared_with = sw;
    }
    if ("split" in body) {
      const sp = body.split;
      if (sp === null) out.split = null;
      else if (sp && typeof sp === "object") {
        const clean: Partial<Record<Owner, number>> = {};
        for (const [k, v] of Object.entries(sp as Json)) if (isOwner(k) && typeof v === "number" && v >= 0 && v <= 100) clean[k] = v;
        out.split = clean;
      }
    }
    return { ok: true, value: out };
  }

  let seq = 0;
  const newId = (p: string) => `${p}-${now().getTime().toString(36)}${(seq = (seq + 1) % 100000).toString(36)}`;

  function addItem(ledger: Ledger, v: ItemInput, by: string): Item {
    const at = now().toISOString();
    const item: Item = {
      id: newId("itm"),
      owner: v.owner!,
      owner_label: by,
      shared_with: v.shared_with ?? [],
      split: v.split ?? null,
      kind: v.kind ?? "other",
      side: v.side ?? "asset",
      name: v.name!,
      figure: { amount: v.amount ?? null, as_of: v.as_of ?? at.slice(0, 10), source: "manual", confidence: "medium", entered_by: by, entered_at: at },
      note: v.note ?? null,
      created_at: at,
      updated_at: at,
    };
    ledger.items.push(item);
    return item;
  }

  app.post("/app/vault/items", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const v = readItemInput(w.body, true);
      if (!v.ok) return c.json({ error: v.error }, 400);
      const store = deps.stores(w.u.userId);
      const item = await store.mutate((l) => addItem(l, v.value, `${w.u.userId} (app)`));
      store.audit({ who: `${w.u.userId} (app)`, action: "item-add", detail: `${item.name} [${item.owner}]`, ref: item.id });
      return masked(c, { ok: true, item }, 201);
    }),
  );

  app.put("/app/vault/items/:id", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const v = readItemInput(w.body, false);
      if (!v.ok) return c.json({ error: v.error }, 400);
      const store = deps.stores(w.u.userId);
      const r = await store.mutate((l) => {
        const item = l.items.find((i) => i.id === c.req.param("id"));
        if (!item) return null;
        const at = now().toISOString();
        const { amount, as_of, ...rest } = v.value;
        Object.assign(item, rest, { updated_at: at });
        if (amount !== undefined || as_of !== undefined) {
          item.figure = { amount: amount !== undefined ? amount : item.figure.amount, as_of: as_of !== undefined ? as_of : item.figure.as_of, source: "manual", confidence: "medium", entered_by: `${w.u.userId} (app)`, entered_at: at };
        }
        return item;
      });
      if (!r) return c.json({ error: "Not found" }, 404);
      store.audit({ who: `${w.u.userId} (app)`, action: "item-edit", detail: r.name, ref: r.id });
      return masked(c, { ok: true, item: r });
    }),
  );

  app.delete("/app/vault/items/:id", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const store = deps.stores(w.u.userId);
      const ok = await store.mutate((l) => {
        const i = l.items.findIndex((x) => x.id === c.req.param("id"));
        if (i < 0) return false;
        l.items.splice(i, 1);
        return true;
      });
      if (!ok) return c.json({ error: "Not found" }, 404);
      store.audit({ who: `${w.u.userId} (app)`, action: "item-delete", detail: "", ref: c.req.param("id") });
      return c.json({ ok: true });
    }),
  );

  /** Manual account edits: owner re-tag, a figure read off a statement, rate/minimum, active. Fed figures are the feed's. */
  app.put("/app/vault/accounts/:id", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const store = deps.stores(w.u.userId);
      const r = await store.mutate((l): { ok: true; account: Account } | { ok: false; status: 400 | 404; error: string } => {
        const a = l.accounts.find((x) => x.id === c.req.param("id"));
        if (!a) return { ok: false, status: 404, error: "Not found" };
        // One wrong field refuses the whole of it: a refused change is not written (store.ts, mutate).
        const at = now().toISOString(), sum = (v: unknown) => v === undefined || v === null || parseAmount(String(v)) !== null;
        const b = w.body;
        if ("owner" in b) {
          if (!isOwner(b.owner)) return { ok: false, status: 400, error: "owner must be one of the owner tags" };
          a.owner = b.owner;
          a.owner_label = `${b.owner} (re-tagged by ${w.u.userId})`;
        }
        if ("shared_with" in b) a.shared_with = Array.isArray(b.shared_with) ? b.shared_with.filter(isOwner) : [];
        if ("apr_pct" in b) {
          const n = b.apr_pct === null ? null : Number(b.apr_pct);
          if (n !== null && !(Number.isFinite(n) && n >= 0 && n < 100)) return { ok: false, status: 400, error: "apr_pct must be 0–100" };
          a.apr_pct = n;
        }
        if ("min_payment" in b) {
          if (!sum(b.min_payment)) return { ok: false, status: 400, error: "min_payment must be a number" };
          a.min_payment = b.min_payment === null ? null : parseAmount(String(b.min_payment));
        }
        if ("note" in b) a.note = str(b.note, 2000);
        if ("institution" in b && !a.connection_id) a.institution = str(b.institution, 120) ?? a.institution;
        if ("last4" in b) a.last4 = cleanLast4(str(b.last4, 20));
        if ("active" in b) a.active = b.active !== false;
        if ("amount" in b || "as_of" in b) {
          if (a.connection_id) return { ok: false, status: 400, error: "A fed account's balance comes from the feed" };
          if (!sum(b.amount)) return { ok: false, status: 400, error: "amount must be a number" };
          const amount = "amount" in b ? (b.amount === null ? null : parseAmount(String(b.amount))) : a.figure.amount;
          const as_of = "as_of" in b ? dateOrNull(b.as_of) : a.figure.as_of;
          if (as_of === undefined) return { ok: false, status: 400, error: "as_of must be YYYY-MM-DD" };
          setFigure(l, a, { amount, as_of, source: "manual", confidence: "medium", entered_by: `${w.u.userId} (app)`, entered_at: at }, now());
        }
        a.updated_at = at;
        return { ok: true, account: a };
      });
      if (!r.ok) return c.json({ error: r.error }, r.status);
      store.audit({ who: `${w.u.userId} (app)`, action: "account-edit", detail: r.account.institution, ref: r.account.id });
      return masked(c, { ok: true, account: r.account });
    }),
  );

  app.post("/app/vault/accounts", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const b = w.body;
      if (!isOwner(b.owner)) return c.json({ error: "owner must be one of the owner tags" }, 400);
      const institution = str(b.institution, 120);
      if (!institution) return c.json({ error: "institution is required" }, 400);
      const kind = b.kind === "liability" ? "liability" : b.kind === "asset" ? "asset" : null;
      if (!kind) return c.json({ error: "kind must be asset or liability" }, 400);
      const as_of = dateOrNull(b.as_of);
      if (as_of === undefined) return c.json({ error: "as_of must be YYYY-MM-DD" }, 400);
      const at = now().toISOString();
      const account: Account = {
        id: newId("acc"),
        owner: b.owner,
        owner_label: `${b.owner} (entered by ${w.u.userId})`,
        shared_with: Array.isArray(b.shared_with) ? b.shared_with.filter(isOwner) : [],
        split: null,
        kind,
        subtype: str(b.subtype, 40) ?? (kind === "asset" ? "cash" : "loan"),
        institution,
        last4: cleanLast4(str(b.last4, 20)),
        figure: { amount: b.amount === undefined || b.amount === null ? null : parseAmount(String(b.amount)), as_of: as_of ?? at.slice(0, 10), source: "manual", confidence: "medium", entered_by: `${w.u.userId} (app)`, entered_at: at },
        apr_pct: b.apr_pct === undefined || b.apr_pct === null ? null : Number(b.apr_pct),
        apr_text: null,
        min_payment: b.min_payment === undefined || b.min_payment === null ? null : parseAmount(String(b.min_payment)),
        secured_by: str(b.secured_by, 200),
        source_path: null,
        note: str(b.note, 2000),
        connection_id: null,
        provider_account_id: null,
        active: true,
        created_at: at,
        updated_at: at,
        has_secret_number: false,
      };
      const store = deps.stores(w.u.userId);
      await store.mutate((l) => (l.accounts.push(account), snapshotAll(l, now(), new Set([account.id]))));
      store.audit({ who: `${w.u.userId} (app)`, action: "account-add", detail: `${institution} [${account.owner}]`, ref: account.id });
      return masked(c, { ok: true, account }, 201);
    }),
  );

  app.delete("/app/vault/accounts/:id", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const store = deps.stores(w.u.userId);
      const r = await store.mutate((l) => {
        const i = l.accounts.findIndex((x) => x.id === c.req.param("id"));
        if (i < 0) return "missing";
        // A live feed would only bring it back. One left behind by a disconnected bank can go.
        const feed = l.accounts[i].connection_id;
        if (feed && !l.accounts[i].left_at && !l.accounts[i].omitted_at && l.connections.some((x) => x.id === feed && x.status !== "disconnected")) return "fed";
        l.accounts.splice(i, 1);
        l.snapshots = l.snapshots.filter((s) => s.account_id !== c.req.param("id"));
        l.flags = l.flags.filter((f) => f.account_id !== c.req.param("id"));
        return "ok";
      });
      if (r === "missing") return c.json({ error: "Not found" }, 404);
      if (r === "fed") return c.json({ error: "Disconnect the feed instead of deleting a fed account" }, 409);
      store.deleteSecret(c.req.param("id"));
      store.audit({ who: `${w.u.userId} (app)`, action: "account-delete", detail: "", ref: c.req.param("id") });
      return c.json({ ok: true });
    }),
  );

  /** Whose each of these is, said in one go: all of them, or none. */
  app.post("/app/vault/accounts/place", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const said = Object.entries((w.body.owners ?? {}) as Json);
      if (!said.length || said.length > 100 || !said.every(([, o]) => isOwner(o))) return c.json({ error: "Say whose each account is" }, 400);
      const store = deps.stores(w.u.userId);
      const ok = await store.mutate((l) => {
        const rows = said.map(([id, o]) => [l.accounts.find((x) => x.id === id), o as Owner] as const);
        if (rows.some(([a]) => !a)) return false;
        for (const [a, o] of rows) if (a!.owner !== o) Object.assign(a!, { owner: o, owner_label: `${o} (said by ${w.u.userId})`, updated_at: now().toISOString() });
        return true;
      });
      if (!ok) return c.json({ error: "One of these accounts is not here any more. Close this and open it again." }, 409);
      store.audit({ who: `${w.u.userId} (app)`, action: "accounts-place", detail: `${said.length} accounts` });
      return c.json({ ok: true });
    }),
  );

  /** Two records become one: the one that was here (link.ts, sameAs), and what belonged to the other comes with it. */
  async function join(userId: string, id: string, into: string, may: (a: Account) => boolean): Promise<Account | null> {
    const store = deps.stores(userId), at = now().toISOString();
    const r = await store.mutate((l) => {
      const a = l.accounts.find((x) => x.id === id), secret = !!a?.has_secret_number, kept = a && may(a) ? sameAs(l, id, into, at) : null;
      if (!kept) return null;
      const move = secret && !kept.has_secret_number;
      if (move) kept.has_secret_number = true;
      // Nothing is on that sign-in any more, and the bank only wants him to sign in for it.
      const over = l.connections.filter((x) => x.status === "needs_relink" && !l.accounts.some((y) => y.connection_id === x.id));
      for (const x of over) end(l, x, at);
      return { kept, move, over: over.map((x) => x.id), settled: settle(l, at) };
    });
    if (!r) return null;
    const number = r.move ? store.getSecret(id) : null;
    if (number !== null) store.putSecret(r.kept.id, number);
    store.deleteSecret(id);
    await letGo(store, r.over);
    if (r.settled.length) deps.needsOver?.(userId, r.settled);
    store.audit({ who: `${userId} (app)`, action: "account-merge", detail: `into ${r.kept.institution}`, ref: r.kept.id });
    return r.kept;
  }

  /** He says whether this account is the one it looks the same as. */
  app.post("/app/vault/accounts/:id/same", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const id = c.req.param("id"), { as, same } = w.body;
      if (typeof as !== "string" || typeof same !== "boolean") return c.json({ error: "Say which account, and whether it is the same" }, 400);
      // It may be asked about another one by now, or answered already.
      const asked = (a: Account) => a.like === as, store = deps.stores(w.u.userId);
      const kept = same ? await join(w.u.userId, id, as, asked) : await store.mutate((l) => { const a = l.accounts.find((x) => x.id === id); return a && asked(a) ? (notSame(l, a), a) : null; });
      if (!kept) return c.json({ error: "This has changed since. Close it and open it again." }, 409);
      if (!same) store.audit({ who: `${w.u.userId} (app)`, action: "account-apart", detail: kept.institution, ref: kept.id });
      return masked(c, { ok: true, account: kept, like: likeOf(store.read(), kept) });
    }),
  );

  /** A row that came off a report or was typed in, put into the account he picks for it. */
  app.post("/app/vault/accounts/:id/merge-into/:target", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const kept = await join(w.u.userId, c.req.param("id"), c.req.param("target"), (a) => !a.connection_id);
      if (!kept) return c.json({ error: "Not found, or a fed account" }, 404);
      return masked(c, { ok: true, account: kept });
    }),
  );

  // ── passkey challenges (connect / secret / reveal) ─────────────────

  function purposeOf(body: Json): string | null {
    const p = body.purpose;
    if (p === "connect") return "vault:connect";
    if (p === "unlock") return "vault:unlock";
    if ((p === "reveal" || p === "secret") && typeof body.id === "string" && /^[a-z0-9-]{3,60}$/.test(body.id)) return `vault:${p}:${body.id}`;
    return null;
  }

  app.post("/app/vault/passkey/challenge", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      if (!deps.passkeys) return c.json({ error: "No passkey gate available on this gateway", code: "no-gate" }, 503);
      const purpose = purposeOf(w.body);
      if (!purpose) return c.json({ error: "purpose must be connect, secret (+id) or reveal (+id)" }, 400);
      const r = await deps.passkeys.authOptions(w.u.userId, purpose);
      if ("ok" in r && r.ok === false) return c.json({ error: r.reason, code: r.code }, 409);
      return c.json({ options: r });
    }),
  );

  async function assert(c: Context, userId: string, purpose: string, response: unknown): Promise<{ ok: true; credential_id: string } | Response> {
    if (!deps.passkeys) return c.json({ error: "No passkey gate available on this gateway", code: "no-gate" }, 503);
    const r = await deps.passkeys.verifyAssertion(userId, purpose, response);
    if (!r.ok) return c.json({ error: r.reason, code: r.code }, 403);
    return { ok: true, credential_id: r.evidence.credential_id };
  }

  app.post("/app/vault/lock", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      if (!deps.passkeys || deps.passkeys.count(w.u.userId) === 0)
        return c.json({ error: "Add a passkey in Settings first, so you can unlock it again.", code: "no-passkey" }, 409);
      lockApp(deps.stores(w.u.userId).root, now());
      deps.stores(w.u.userId).audit({ who: `${w.u.userId} (app)`, action: "app-lock", detail: "Vault locked in the app" });
      return c.json({ ok: true, locked: true });
    }),
  );

  app.post("/app/vault/unlock", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const a = await assert(c, w.u.userId, "vault:unlock", w.body.webauthn);
      if (a instanceof Response) return a;
      openApp(deps.stores(w.u.userId).root, now(), w.body.lease === true);
      deps.stores(w.u.userId).audit({ who: `${w.u.userId} (app, fingerprint)`, action: "app-unlock", detail: "Vault unlocked in the app" });
      return c.json({ ok: true, locked: false });
    }),
  );

  // ── the goal, what was put away, and things kept under a name ──────

  app.put("/app/vault/goal", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const b = w.body, name = str(b.name, 60), counts = b.counts === "cash" ? "cash" : "debts", num = (v: unknown) => (v === undefined || v === null || v === "" ? null : parseAmount(String(v)));
      const target = num(b.target) ?? (counts === "debts" ? 0 : null), by = dateOrNull(b.by), start = num(b.start);
      if (!name) return c.json({ error: "Give the goal a name" }, 400);
      if (target === null) return c.json({ error: "Say how much you want to reach" }, 400);
      if (by === undefined && b.by !== undefined) return c.json({ error: "The date must be YYYY-MM-DD" }, 400);
      const store = deps.stores(w.u.userId);
      const goal = await store.mutate((l) => {
        const was = l.goal?.counts === counts ? l.goal : null, skip = Array.isArray(b.skip) ? b.skip.filter((x): x is string => l.accounts.some((a) => a.id === x)) : (l.goal?.skip ?? []);
        l.goal = { name, counts, target, by: by ?? null, start: 0, since: was?.since ?? now().toISOString(), skip };
        l.goal.start = start ?? was?.start ?? goalView(l, now())!.now;
        return goalView(l, now());
      });
      store.audit({ who: `${w.u.userId} (app)`, action: "goal", detail: name });
      return masked(c, { ok: true, goal });
    }),
  );

  app.delete("/app/vault/goal", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      await deps.stores(w.u.userId).mutate((l) => void (l.goal = null));
      return c.json({ ok: true });
    }),
  );

  app.post("/app/vault/suggestions/quiet", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const id = str(w.body.id, 120), store = deps.stores(w.u.userId);
      if (!id) return c.json({ error: "id is required" }, 400);
      await store.mutate((l) => {
        if (w.body.undo === true) delete l.quiet?.[id];
        else quietUntilNextMonth(l, id, now());
      });
      return c.json({ ok: true });
    }),
  );

  app.post("/app/vault/secrets", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const a = await assert(c, w.u.userId, "vault:secret:new", w.body.webauthn);
      if (a instanceof Response) return a;
      const name = str(w.body.name, 80), value = typeof w.body.value === "string" ? w.body.value.trim() : "";
      if (!name) return c.json({ error: "Give it a name" }, 400);
      if (!value || value.length > 2000) return c.json({ error: "It needs some words, up to 2,000 letters" }, 400);
      const store = deps.stores(w.u.userId), secret = { id: newId("sec"), name, at: now().toISOString() };
      store.putSecret(secret.id, value);
      await store.mutate((l) => void (l.secrets = [...(l.secrets ?? []), secret]));
      store.audit({ who: `${w.u.userId} (app, fingerprint)`, action: "secret-store", detail: name, ref: secret.id });
      return masked(c, { ok: true, secret }, 201);
    }),
  );

  app.post("/app/vault/secrets/:id/reveal", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const id = c.req.param("id"), a = await assert(c, w.u.userId, `vault:reveal:${id}`, w.body.webauthn);
      if (a instanceof Response) return a;
      const store = deps.stores(w.u.userId), named = store.read().secrets?.find((x) => x.id === id), value = named ? store.getSecret(id) : null;
      if (value === null) return c.json({ error: "Not found" }, 404);
      store.audit({ who: `${w.u.userId} (app, fingerprint)`, action: "secret-reveal", detail: `${named!.name} shown`, ref: id });
      // Like an account number below: the value goes past `masked` on purpose, and is never cached or logged.
      return c.body(JSON.stringify({ ok: true, value }), 200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    }),
  );

  app.delete("/app/vault/secrets/:id", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const id = c.req.param("id"), store = deps.stores(w.u.userId);
      const had = await store.mutate((l) => {
        const n = l.secrets?.length ?? 0;
        l.secrets = (l.secrets ?? []).filter((x) => x.id !== id);
        return l.secrets.length < n;
      });
      if (!had) return c.json({ error: "Not found" }, 404);
      store.deleteSecret(id);
      store.audit({ who: `${w.u.userId} (app)`, action: "secret-delete", detail: "", ref: id });
      return c.json({ ok: true });
    }),
  );

  // ── connect / disconnect / refresh ─────────────────────────────────

  /** A bank that is connected and has not said its name yet. */
  const UNNAMED = "Your bank";

  app.post("/app/vault/connect/start", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      // Signing in again at a bank he already connected: the same connection, its owner as it was.
      const again = typeof w.body.connection === "string" ? deps.stores(w.u.userId).read().connections.find((x) => x.id === w.body.connection && x.status !== "disconnected") : undefined;
      if (typeof w.body.connection === "string" && !again) return c.json({ error: "Not found" }, 404);
      // The app of before asks one owner for the whole bank. The new one asks for each account, once it is in.
      const owner = again?.owner ?? w.body.owner ?? "unknown";
      if (!isOwner(owner)) return c.json({ error: "Pick the owner this account belongs to" }, 400);
      const a = await assert(c, w.u.userId, "vault:connect", w.body.webauthn);
      if (a instanceof Response) return a;
      if (!deps.provider.configured()) return c.json({ error: `${deps.provider.name} is not configured on this gateway`, code: "not-configured" }, 503);
      const token = again ? deps.stores(w.u.userId).getToken(again.id) : null;
      if (again && !token) return c.json({ error: "Its key is gone. Disconnect it and connect it again." }, 409);
      const start = await deps.provider.beginLink({ user_id: w.u.userId, owner, ...(token ? { access_token: token } : {}), redirect_uri: typeof w.body.redirect_uri === "string" ? w.body.redirect_uri : undefined });
      const session = randomBytes(16).toString("base64url");
      connectSessions.set(session, { userId: w.u.userId, owner, expires: now().getTime() + 10 * 60_000, credential_id: a.credential_id, ...(again ? { relink: again.id, had: deps.stores(w.u.userId).read().accounts.filter((x) => x.connection_id === again.id).map((x) => x.id) } : {}) });
      deps.stores(w.u.userId).audit({ who: `${w.u.userId} (app, fingerprint)`, action: "connect-start", detail: `${deps.provider.name} for owner ${owner}${again ? `, ${again.institution} ${w.body.add === true ? "more accounts" : "again"}` : ""}` });
      return c.json({ ok: true, session, mode: start.mode, url: start.url ?? null, link_token: start.link_token ?? null, instructions: start.instructions, scopes: deps.provider.scopes() });
    }),
  );

  app.post("/app/vault/connect/complete", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const s = typeof w.body.session === "string" ? connectSessions.get(w.body.session) : undefined;
      if (!s || s.userId !== w.u.userId || s.expires < now().getTime()) return c.json({ error: "No live connect session — start again with your fingerprint", code: "no-session" }, 409);
      connectSessions.delete(String(w.body.session));
      if (s.relink) {
        // The bank kept the same key; it only wanted him to sign in. The balances say whether it worked.
        const r = await refreshAll(w.u.userId, `${w.u.userId} (app, fingerprint)`), conn = deps.stores(w.u.userId).read().connections.find((x) => x.id === s.relink);
        if (!conn || conn.status !== "active") return c.json({ error: "The bank still asks you to sign in." }, 409);
        if (conn.last_refresh_ok === false) return c.json({ error: "The bank did not answer with your accounts. Tap Check in a minute." }, 502);
        return masked(c, { ok: true, connection_id: conn.id, institution: conn.institution, accounts: r.refreshed, ...cameBack(deps.stores(w.u.userId).read(), conn.id, new Set(s.had)) });
      }
      if (typeof w.body.payload !== "string" || !w.body.payload) return c.json({ error: "payload required" }, 400);
      const store = deps.stores(w.u.userId), connId = newId("con"), at = now().toISOString();
      const conn: Connection = {
        id: connId, provider: deps.provider.id, institution: UNNAMED, owner: s.owner, scopes: deps.provider.scopes(), connected_at: at, connected_how: `fingerprint:${s.credential_id}`,
        last_refresh_at: null, last_refresh_ok: null, last_error: null, provider_item_id: null, status: "linking",
      };
      // A key the bank gave and nobody has a record of could never be ended. So the record is first, then the key, then the first question with it.
      await store.mutate((l) => void l.connections.push(conn));
      const drop = () => store.mutate((l) => void (l.connections = l.connections.filter((x) => x.id !== connId)));
      let token: string, itemId: string | null = null;
      try {
        const link = await deps.provider.completeLink({ user_id: w.u.userId, payload: w.body.payload });
        token = link.access_token;
        try {
          store.putToken(connId, token); // encrypted the moment it exists; never returned
        } catch (err) {
          // The only one there is. Not ended at the bank, it stays known here, and that it is not ended stays on record.
          const ended = await deps.provider.revoke(token).then(() => true, () => false);
          if (ended) throw err;
          unkept.set(connId, token);
          await store.mutate((l) => { const x = l.connections.find((y) => y.id === connId)!; end(l, x, at); x.unended = true; }).catch(() => {});
          store.audit({ who: `${w.u.userId} (app, fingerprint)`, action: "connect", detail: "its key could not be kept here and the bank has not confirmed that it is ended; tried again", ref: connId });
          return c.json({ error: "The bank let AHI in, but its key could not be kept here, and the bank has not confirmed that it is ended. That is tried again by itself; it stands under Banks until it is." }, 502);
        }
        itemId = link.provider_item_id;
      } catch (err) {
        await drop().catch(() => {}); // or with the next check
        throw err;
      }
      let first: Awaited<ReturnType<VaultProvider["refresh"]>>;
      try {
        first = await deps.provider.refresh(token);
      } catch (err) {
        await store.mutate((l) => void Object.assign(l.connections.find((x) => x.id === connId)!, { status: "active", provider_item_id: itemId, last_refresh_at: at, last_refresh_ok: false, last_error: redact((err as Error).message).slice(0, 200) }));
        store.audit({ who: `${w.u.userId} (app, fingerprint)`, action: "connect", detail: "connected; the bank has not given its accounts yet", ref: connId });
        return c.json({ ok: true, connection_id: connId, institution: conn.institution, waiting: true, accounts: 0, came: [], cards: true });
      }
      const accounts = first.accounts, bank = redact(first.institution ?? "Unknown institution").slice(0, 120);
      // The same bank already linked: whether that link still works now decides who carries an account both have.
      const rivals = store.read().connections.filter((x) => x.id !== connId && x.status !== "disconnected" && x.status !== "linking" && x.provider === deps.provider.id && x.institution === bank), answers = new Map<string, ProviderAccount[] | "signin" | "silent">();
      for (const x of rivals) {
        const token = store.getToken(x.id);
        try {
          answers.set(x.id, token ? (await deps.provider.refresh(token)).accounts : "signin");
        } catch (err) {
          answers.set(x.id, (err as ProviderError).code === "needs-relink" ? "signin" : "silent");
        }
      }
      const r = await store.mutate((l) => {
        const conn = l.connections.find((x) => x.id === connId)!;
        Object.assign(conn, { institution: bank, provider_item_id: itemId, last_refresh_at: at, last_refresh_ok: true, status: "active" });
        // Another link keeps an account when it gives it right now; one that did not answer this minute keeps what it had.
        const gives = (id: string | null, a: Account) => { const got = answers.get(id ?? ""); return Array.isArray(got) ? got.some((p) => p.provider_account_id === a.provider_account_id) : got !== "signin" && l.connections.some((x) => x.id === id && x.status === "active"); };
        const given = (id: string | null) => { const got = answers.get(id ?? ""); return Array.isArray(got) ? got : null; };
        const { came, elsewhere } = takeIn(l, conn, accounts, { at, owner: s.owner, newId, stays: (a) => gives(a.connection_id, a) });
        const over: string[] = [];
        for (const x of l.connections) {
          const said = answers.get(x.id);
          if (Array.isArray(said)) gave(l, x, said);
          if (said !== "signin") continue;
          // The bank ends the older of two links to one login. It goes only when everything it carried came over; with anything left on it, it stays and asks.
          if (covered(l, x, (id) => (id === connId ? accounts : null))) (end(l, x, at), over.push(x.id));
          else x.status = "needs_relink";
        }
        // Every account of it is on one link he has, which gave each of them just now: that one stays, and this one goes.
        const whole = !came.length && elsewhere.length > 0 && elsewhere.every((a) => a.connection_id === elsewhere[0].connection_id) && Array.isArray(answers.get(elsewhere[0].connection_id ?? "")) && covered(l, conn, given);
        if (whole) (end(l, conn, at), over.push(connId));
        snapshotAll(l, now(), new Set(came.map((x) => x.account.id)));
        return { ids: [...came.map((x) => x.account.id), ...elsewhere.map((x) => x.id)], fresh: new Set(came.filter((x) => x.isNew).map((x) => x.account.id)), over, settled: settle(l, at), left: whole ? (elsewhere[0].connection_id ?? connId) : connId };
      });
      await letGo(store, r.over);
      if (r.settled.length) deps.needsOver?.(w.u.userId, r.settled);
      store.audit({ who: `${w.u.userId} (app, fingerprint)`, action: "connect", detail: `${bank}: ${r.ids.length} accounts${s.owner === "unknown" ? "" : ` under ${s.owner}`}, ${r.fresh.size} new${r.over.length ? `; ${r.over.length} link${r.over.length > 1 ? "s" : ""} to the same login ended` : ""}`, ref: connId });
      const l = store.read();
      return masked(c, { ok: true, connection_id: r.left, institution: bank, accounts: r.ids.length, ...listed(l, l.accounts.filter((a) => r.ids.includes(a.id)), (id) => r.fresh.has(id)) });
    }),
  );

  /** What came in, by name, for him to say whose each is and if it is one he has already; and whether any of it is a card. */
  const listed = (l: Ledger, rows: Account[], isNew: (id: string) => boolean) => ({
    came: rows.map((a) => ({ id: a.id, name: a.institution, last4: a.last4, kind: a.kind, subtype: a.subtype, owner: a.owner, is_new: isNew(a.id), like: likeOf(l, a) })),
    cards: rows.some((a) => a.kind === "liability" && a.subtype === "credit_card"),
  });
  const cameBack = (l: Ledger, connId: string, had: Set<string>) => listed(l, l.accounts.filter((a) => a.connection_id === connId && a.active && !a.omitted_at), (id) => !had.has(id));

  /** When each ended link was last tried at the bank. */
  const triedAt = new Map<string, number>();
  /** Keys that could not be written down and are not ended yet. */
  const unkept = new Map<string, string>();
  const notEnded = (store: VaultStore, x: Connection): boolean => x.status === "disconnected" && (x.unended === true || store.hasToken(x.id));
  const owes = (store: VaultStore, id: string): boolean => store.read().connections.some((x) => x.id === id && x.unended);
  /** Not ended, and its key was only kept in mind before a restart: this server cannot end it any more. */
  const lost = (store: VaultStore, id: string): boolean => !unkept.has(id) && !store.hasToken(id) && owes(store, id);
  /** Ends links at the bank's side too, and lets their keys go. A key that could not be ended there is kept for the next try: without it nobody could. */
  async function letGo(store: VaultStore, ids: string[], every = 0): Promise<void> {
    for (const id of ids) {
      if (every && now().getTime() - (triedAt.get(id) ?? 0) < every) continue;
      triedAt.set(id, now().getTime());
      try {
        const only = unkept.get(id), owed = owes(store, id), token = only ?? store.getToken(id);
        if (only) try { store.putToken(id, only); } catch { /* still nowhere to keep it */ }
        if (token) await deps.provider.revoke(token);
        else if (owed) throw new Error("its key is not here");
        if (owed) await store.mutate((l) => { const x = l.connections.find((y) => y.id === id); if (x) delete x.unended; });
        store.deleteToken(id);
        unkept.delete(id);
        triedAt.delete(id);
      } catch (err) {
        console.warn(`[vault] a link that ended is not off at the provider yet, tried again later: ${redact((err as Error).message)}`);
      }
    }
  }

  /** Ends here at once: nothing asks that bank for anything again. The bank's own side is ended after, and the key stays until it confirms. Said again, it tries that again. */
  app.post("/app/vault/connections/:id/disconnect", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const store = deps.stores(w.u.userId), id = c.req.param("id");
      const r = await store.mutate((l) => {
        const conn = l.connections.find((x) => x.id === id);
        if (!conn) return null;
        if (conn.status !== "disconnected") end(l, conn, now().toISOString());
        return { name: conn.institution, settled: settle(l, now().toISOString()) };
      });
      if (!r && !store.hasToken(id)) return c.json({ error: "Not found" }, 404);
      if (r?.settled.length) deps.needsOver?.(w.u.userId, r.settled);
      await letGo(store, [id]);
      const ended = !store.hasToken(id) && !owes(store, id), gone = lost(store, id);
      store.audit({ who: `${w.u.userId} (app)`, action: "disconnect", detail: `${r?.name ?? id}; ${ended ? "ended at the bank, key deleted" : gone ? "the bank has not confirmed and the key is gone: only the bank's own site can end it" : "the bank has not confirmed, key kept to try again"}`, ref: id });
      return c.json({ ok: true, token_deleted: ended, provider_revoked: ended, ...(gone ? { lost: true } : {}) });
    }),
  );

  async function refreshAll(userId: string, by: string): Promise<{ refreshed: number; failed: number; flags: Flag[]; needs_relink: string[] }> {
    const store = deps.stores(userId);
    const ledger = store.read();
    await letGo(store, ledger.connections.filter((x) => notEnded(store, x)).map((x) => x.id));
    const refreshed = new Set<string>();
    const missing = new Set<string>(), left = new Set<string>();
    const results = new Map<string, { ok: true; accounts: Awaited<ReturnType<VaultProvider["refresh"]>>["accounts"]; institution: string | null } | { ok: false; code: string; message: string }>();
    // A connection that was cut off half way (a restart, a full disk): its key is here and it is finished, or there is none and it never was.
    const half = (x: Connection) => x.status === "linking" && now().getTime() - Date.parse(x.connected_at) < 15 * 60_000;
    for (const conn of ledger.connections.filter((x) => x.status !== "disconnected" && !half(x))) {
      const token = store.getToken(conn.id);
      if (!token) {
        results.set(conn.id, { ok: false, code: "no-token", message: "token file missing" });
        continue;
      }
      try {
        results.set(conn.id, { ok: true, ...(await deps.provider.refresh(token)) });
      } catch (err) {
        const e = err as ProviderError;
        results.set(conn.id, { ok: false, code: e.code ?? "refresh-failed", message: e.message });
      }
    }
    const t = now();
    const out = await store.mutate((l) => {
      let okCount = 0;
      let failCount = 0;
      const needs_relink: string[] = [];
      const raised: Flag[] = [], at = t.toISOString(), ended: string[] = [];
      l.connections = l.connections.filter((x) => x.status !== "linking" || half(x) || store.hasToken(x.id));
      const works = (id: string) => results.get(id)?.ok === true;
      const carries = (a: Account) => { const r = results.get(a.connection_id ?? ""); return !!r?.ok && r.accounts.some((p) => p.provider_account_id === a.provider_account_id); };
      const answer = (id: string) => { const r = results.get(id); return r?.ok ? r.accounts : null; };
      // One that did not answer this time keeps what it has: it may well answer the next.
      const silent = (a: Account) => { const r = results.get(a.connection_id ?? ""); return r ? !r.ok && r.code !== "needs-relink" : l.connections.some((x) => x.id === a.connection_id && x.status === "active"); };
      // The links that answered first: what they carry is then known when one that did not is judged.
      for (const conn of [...l.connections].sort((x, y) => Number(works(y.id)) - Number(works(x.id)))) {
        const r = results.get(conn.id);
        if (!r || conn.status === "disconnected") continue;
        conn.last_refresh_at = at;
        if (conn.status === "linking") conn.status = "active";
        if (r.ok && r.institution && conn.institution === UNNAMED) conn.institution = redact(r.institution).slice(0, 120);
        if (!r.ok) {
          // A newer link carries every account of this one: there is nothing to sign in for.
          if (r.code === "needs-relink" && l.connections.some((x) => works(x.id) && x.institution === conn.institution) && covered(l, conn, answer)) {
            end(l, conn, at);
            ended.push(conn.id);
            continue;
          }
          failCount++;
          conn.last_refresh_ok = false;
          conn.last_error = redact(r.message).slice(0, 200);
          if (r.code === "needs-relink") {
            conn.status = "needs_relink";
            needs_relink.push(conn.id);
            const f = raiseFlag(l, t, { kind: "needs_relink", account_id: null, owner: conn.owner, key: `relink:${conn.id}`, title: `${conn.institution} needs you to sign in again`, detail: "The bank dropped the connection. Its balances stay as they were until you sign in there again." });
            if (f) raised.push(f);
          } else {
            const f = raiseFlag(l, t, { kind: "refresh_failed", account_id: null, owner: conn.owner, key: `refresh-failed:${conn.id}`, title: `${conn.institution} did not refresh`, detail: redact(r.message).slice(0, 200) });
            if (f) raised.push(f);
          }
          continue;
        }
        okCount++;
        conn.last_refresh_ok = true;
        conn.last_error = null;
        conn.status = "active";
        // An account that turns up later has no owner until he says; whose link it is, the link or all that is on it says.
        const whose = new Set(l.accounts.filter((a) => a.connection_id === conn.id && !a.left_at && a.owner !== "unknown").map((a) => a.owner));
        const { came, elsewhere } = takeIn(l, conn, r.accounts, { at, owner: "unknown", hands: conn.owner !== "unknown" ? conn.owner : whose.size === 1 ? [...whose][0] : "unknown", newId, stays: (a) => carries(a) || silent(a) }), seen = new Set(came.map((x) => x.account.id));
        for (const id of seen) refreshed.add(id);
        if (!came.length && covered(l, conn, answer)) {
          // Another working link carries all of it.
          end(l, conn, at);
          ended.push(conn.id);
          continue;
        }
        for (const a of l.accounts) if (a.connection_id === conn.id && !seen.has(a.id) && !a.left_at) {
          // One answer without it may be the bank's slip: it counts on, and he is told, once.
          if (!a.omitted_at) (a.omitted_at = at, missing.add(a.id));
          else if (aDay(a.omitted_at, at)) {
            a.left_at = at;
            a.active = false;
            delete a.omitted_at;
            left.add(a.id);
          }
        }
      }
      // Only what is still so now that every link was read: another one may have given it since.
      const still = (ids: Set<string>, k: "omitted_at" | "left_at") => new Set(l.accounts.filter((a) => ids.has(a.id) && a[k]).map((a) => a.id));
      const flags = [...raised, ...checkDrift({ ledger: l, now: t, refreshed, missing: still(missing, "omitted_at"), left: still(left, "left_at") })];
      snapshotAll(l, t, refreshed);
      return { refreshed: okCount, failed: failCount, flags, needs_relink, ended, settled: settle(l, at) };
    });
    await letGo(store, out.ended);
    if (out.settled.length) deps.needsOver?.(userId, out.settled);
    store.audit({ who: by, action: "refresh", detail: `${out.refreshed} connections refreshed, ${out.failed} failed, ${out.flags.length} new flags${out.ended.length ? `, ${out.ended.length} replaced by a newer link` : ""}` });
    if (deps.postNeedsYou && out.flags.length) {
      const openFlags = store.read().flags;
      for (const f of out.flags) {
        try {
          const ref = await deps.postNeedsYou(userId, f);
          if (ref) {
            const open = openFlags.find((x) => x.id === f.id);
            if (open) open.posted_ref = ref;
          }
        } catch (err) {
          console.warn(`[vault] could not post a flag to the review path: ${(err as Error).message}`);
        }
      }
      await store.mutate((l) => {
        for (const f of l.flags) {
          const posted = openFlags.find((x) => x.id === f.id)?.posted_ref;
          if (posted) f.posted_ref = posted;
        }
      });
    }
    return { refreshed: out.refreshed, failed: out.failed, flags: out.flags, needs_relink: out.needs_relink };
  }

  app.post("/app/vault/refresh", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      return masked(c, { ok: true, ...(await refreshAll(w.u.userId, `${w.u.userId} (app)`)) });
    }),
  );

  app.post("/app/vault/flags/:id/ack", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const store = deps.stores(w.u.userId);
      const ok = await store.mutate((l) => {
        const f = l.flags.find((x) => x.id === c.req.param("id"));
        if (!f) return false;
        f.acked_at = now().toISOString();
        return true;
      });
      if (!ok) return c.json({ error: "Not found" }, 404);
      return c.json({ ok: true });
    }),
  );

  // ── full account number: store and reveal, each behind a fresh fingerprint ──

  app.post("/app/vault/accounts/:id/secret", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const id = c.req.param("id");
      const a = await assert(c, w.u.userId, `vault:secret:${id}`, w.body.webauthn);
      if (a instanceof Response) return a;
      const value = typeof w.body.value === "string" ? w.body.value.replace(/\s/g, "") : "";
      if (!/^[0-9A-Za-z-]{4,34}$/.test(value)) return c.json({ error: "value must be 4–34 letters, digits or dashes" }, 400);
      const store = deps.stores(w.u.userId);
      const ok = await store.mutate((l) => {
        const acc = l.accounts.find((x) => x.id === id);
        if (!acc) return false;
        acc.has_secret_number = true;
        acc.last4 = cleanLast4(value) ?? acc.last4;
        acc.updated_at = now().toISOString();
        return true;
      });
      if (!ok) return c.json({ error: "Not found" }, 404);
      store.putSecret(id, value);
      store.audit({ who: `${w.u.userId} (app, fingerprint)`, action: "secret-store", detail: "full account number stored (encrypted)", ref: id });
      return c.json({ ok: true });
    }),
  );

  app.post("/app/vault/accounts/:id/reveal", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const id = c.req.param("id");
      const a = await assert(c, w.u.userId, `vault:reveal:${id}`, w.body.webauthn);
      if (a instanceof Response) return a;
      const store = deps.stores(w.u.userId);
      const value = store.getSecret(id);
      if (value === null) return c.json({ error: "No full number stored for this account" }, 404);
      store.audit({ who: `${w.u.userId} (app, fingerprint)`, action: "secret-reveal", detail: "full account number shown once", ref: id });
      // The ONE response that carries a number shape, by design: it bypasses `masked` and is never cached or logged.
      return c.body(JSON.stringify({ ok: true, value, shown_at: now().toISOString() }), 200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    }),
  );

  app.delete("/app/vault/accounts/:id/secret", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const id = c.req.param("id");
      const store = deps.stores(w.u.userId);
      const deleted = store.deleteSecret(id);
      await store.mutate((l) => {
        const acc = l.accounts.find((x) => x.id === id);
        if (acc) acc.has_secret_number = false;
      });
      store.audit({ who: `${w.u.userId} (app)`, action: "secret-delete", detail: "", ref: id });
      return c.json({ ok: true, deleted });
    }),
  );

  // ── documents ──────────────────────────────────────────────────────

  app.post("/app/vault/docs", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c, true);
      if (w instanceof Response) return w;
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        return c.json({ error: "multipart form required" }, 415);
      }
      const file = form.get("file");
      if (!(file instanceof File)) return c.json({ error: "file is required" }, 400);
      if (file.size > MAX_DOC_BYTES) return c.json({ error: "file too large" }, 413);
      const kindRaw = String(form.get("kind") ?? "statement");
      const kind: DocInput["kind"] = kindRaw === "credit-report" ? "credit-report" : kindRaw === "other" ? "other" : "statement";
      const ownerRaw = String(form.get("owner") ?? "owner");
      if (!isOwner(ownerRaw)) return c.json({ error: "owner must be one of the owner tags" }, 400);
      const bytes = Buffer.from(await file.arrayBuffer());
      const input: DocInput = { filename: file.name, mime: file.type || "application/octet-stream", bytes, kind, owner: ownerRaw, uploaded_by: `${w.u.userId} (app)`, institution: str(form.get("institution"), 80), as_of: dateOrNull(form.get("as_of") || null) ?? null };
      const store = deps.stores(w.u.userId);
      const doc = describeDoc(input, now());
      const twin = kind === "credit-report" ? store.read().documents.find((d) => d.sha256 === doc.sha256 && d.parsed) : undefined;
      if (twin) return masked(c, { ok: true, already: true, document: twin, parse_error: null });
      store.putDoc(doc.id, bytes);
      let outcome: { parser: string; summary: string } | null = null;
      let parseError: string | null = null;
      if (kind === "credit-report") {
        try {
          const text = await textOf(input, deps.pdfToText);
          if (text) {
            const bureau = str(form.get("bureau"), 20) ?? bureauFromName(file.name);
            outcome = await store.mutate((l) => {
              const o = applyCreditReportText(l, text, bureau, now()), done = { parser: o.parser, summary: o.summary };
              snapshotAll(l, now(), new Set([...o.applied!.updated, ...o.applied!.created]));
              l.documents.push({ ...doc, parsed: { ...done, at: now().toISOString() } });
              return done;
            });
          }
        } catch (err) {
          parseError = redact((err as Error).message).slice(0, 200);
        }
      }
      if (!outcome) await store.mutate((l) => void l.documents.push({ ...doc, parsed: null }));
      store.audit({ who: `${w.u.userId} (app)`, action: "doc-upload", detail: `${kind} ${doc.filename}${outcome ? ` — ${outcome.summary}` : ""}${parseError ? ` — parse failed: ${parseError}` : ""}`, ref: doc.id });
      return masked(c, { ok: true, document: { ...doc, parsed: outcome }, parse_error: parseError }, 201);
    }),
  );

  app.get("/app/vault/docs/:id", (c) =>
    guarded(c, () => {
      const u = user(c);
      if (u instanceof Response) return u;
      const store = deps.stores(u.userId), doc = store.read().documents.find((d) => d.id === c.req.param("id")), bytes = doc ? store.getDoc(doc.id) : null;
      if (!doc || !bytes) return c.json({ error: "Not found" }, 404);
      store.audit({ who: `${u.userId} (app)`, action: "doc-open", detail: doc.filename, ref: doc.id });
      // Only what a browser draws by itself opens in place; anything else is a download, so a page cannot run here.
      const inline = /^(application\/pdf|image\/(png|jpeg|webp|gif|heic))$/.test(doc.mime), name = encodeURIComponent(doc.filename);
      return c.body(new Uint8Array(bytes), 200, { "content-type": inline ? doc.mime : "application/octet-stream", "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`, "cache-control": "no-store", "x-content-type-options": "nosniff" });
    }),
  );

  app.delete("/app/vault/docs/:id", (c) =>
    guarded(c, async () => {
      const w = await userWrite(c);
      if (w instanceof Response) return w;
      const store = deps.stores(w.u.userId);
      const deleted = store.deleteDoc(c.req.param("id"));
      await store.mutate((l) => {
        l.documents = l.documents.filter((d) => d.id !== c.req.param("id"));
      });
      store.audit({ who: `${w.u.userId} (app)`, action: "doc-delete", detail: "", ref: c.req.param("id") });
      return c.json({ ok: true, deleted });
    }),
  );

  // ── Michael (service token) ────────────────────────────────────────

  app.get("/api/vault/picture", (c) =>
    guarded(c, () => {
      const denied = service(c);
      if (denied) return denied;
      return masked(c, derivePicture(deps.stores(serviceUser()).read(), now()));
    }),
  );

  app.get("/api/vault/summary", (c) =>
    guarded(c, () => {
      const denied = service(c);
      if (denied) return denied;
      return masked(c, { lines: pictureSummaryLines(derivePicture(deps.stores(serviceUser()).read(), now())) });
    }),
  );

  app.get("/api/vault/plan", (c) =>
    guarded(c, () => {
      const denied = service(c);
      if (denied) return denied;
      return masked(c, derivePlanInput(deps.stores(serviceUser()).read(), now()));
    }),
  );

  app.get("/api/vault/flags", (c) =>
    guarded(c, () => {
      const denied = service(c);
      if (denied) return denied;
      return masked(c, { flags: derivePicture(deps.stores(serviceUser()).read(), now()).flags });
    }),
  );

  app.get("/api/vault/goal", (c) =>
    guarded(c, () => {
      const denied = service(c);
      if (denied) return denied;
      const l = deps.stores(serviceUser()).read();
      return masked(c, { goal: goalView(l, now()), suggestions: billSuggestions(l, serviceUser(), now()) });
    }),
  );

  /** Something Michael thinks is worth doing with the money this week. It shows for ten days; he can put it away. */
  app.post("/api/vault/suggest", (c) =>
    guarded(c, async () => {
      const denied = service(c);
      if (denied) return denied;
      const b = await jsonBody(c), text = str(b?.text, 200), why = str(b?.why, 200);
      if (!text || !why) return c.json({ error: "text and why are required" }, 400);
      const store = deps.stores(serviceUser()), a = { id: newId("adv"), text, why, at: now().toISOString() };
      await store.mutate((l) => void (l.advice = [a, ...(l.advice ?? [])].slice(0, 3)));
      store.audit({ who: "michael (service)", action: "suggest", detail: text, ref: a.id });
      return masked(c, { ok: true, suggestion: a }, 201);
    }),
  );

  app.post("/api/vault/refresh", (c) =>
    guarded(c, async () => {
      const denied = service(c);
      if (denied) return denied;
      return masked(c, { ok: true, ...(await refreshAll(serviceUser(), "michael (service)")) });
    }),
  );

  /** A figure the owner dictated in chat. Recorded as "the owner said, via Michael, <date>". */
  app.post("/api/vault/say", (c) =>
    guarded(c, async () => {
      const denied = service(c);
      if (denied) return denied;
      const b = await jsonBody(c);
      if (!b) return c.json({ error: "JSON object body required" }, 400);
      const userId = serviceUser();
      const by = `the owner said, via Michael, ${now().toISOString().slice(0, 10)}`;
      const store = deps.stores(userId);
      const amount = b.amount === undefined || b.amount === null ? null : parseAmount(String(b.amount));
      if (amount === null) return c.json({ error: "amount is required" }, 400);
      const as_of = dateOrNull(b.as_of ?? now().toISOString().slice(0, 10));
      if (as_of === undefined || as_of === null) return c.json({ error: "as_of must be YYYY-MM-DD" }, 400);
      const note = str(b.note, 2000);
      if (typeof b.account === "string") {
        const r = await store.mutate((l) => {
          const a = l.accounts.find((x) => x.id === b.account);
          if (!a) return null;
          if (a.connection_id) return "fed";
          setFigure(l, a, { amount, as_of, source: "manual", confidence: "medium", entered_by: by, entered_at: now().toISOString() }, now());
          if (note) a.note = [a.note, note].filter(Boolean).join(" · ");
          a.updated_at = now().toISOString();
          return a;
        });
        if (r === null) return c.json({ error: "No such account" }, 404);
        if (r === "fed") return c.json({ error: "A fed account's balance comes from the feed" }, 409);
        store.audit({ who: by, action: "say-account", detail: r.institution, ref: r.id });
        return masked(c, { ok: true, account: r });
      }
      const v = readItemInput({ ...b, side: b.side ?? (b.kind === "contingent" ? "contingent" : "asset"), kind: b.kind ?? "other" }, true);
      if (!v.ok) return c.json({ error: v.error }, 400);
      const item = await store.mutate((l) => addItem(l, { ...v.value, amount, as_of }, by));
      store.audit({ who: by, action: "say-item", detail: `${item.name} [${item.owner}]`, ref: item.id });
      return masked(c, { ok: true, item }, 201);
    }),
  );
}
