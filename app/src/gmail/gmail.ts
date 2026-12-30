/**
 * Gmail in the app: every connected Gmail account in one
 * place — folders, the list, the reader, search across all accounts / this account / this folder —
 * and "Connect another account" through Google's own sign-in (OAuth 2.0 with PKCE, in the browser).
 *
 * Real, over the Gmail API:
 *   - read (gmail.readonly), drafts and sending (gmail.compose, which Google defines as "manage drafts and
 *     send"). The earlier view only saves drafts; the new one sends, through src/app-next/mail.ts, which asks
 *     first when it is a first message to someone.
 *   - archive and mark read need gmail.modify: an account connected before 0.3.0 has to go through Google once
 *     more for those two (`may.change` says which).
 *   - refresh tokens are encrypted at rest with the vault cipher (AES-256-GCM, kind "token"); access
 *     tokens live in memory only; no token, mail body or address is ever logged.
 * Rails: owner only; every response no-store; the OAuth state is single-use, 10 minutes, bound to the
 * user who started it, with a PKCE verifier; a Google error or a missing client says so plainly.
 *
 * Coming back from Google: the state IS the binding. An installed app can finish Google's consent in another
 * browser (no AHI cookie there), so the callback does not need the session, but a session that IS present must
 * be the user who started. Every outcome, good or bad, is kept for that user and shown by the Gmail page on its
 * next status read (no query string to lose on the way in), and logged one line each, without a token or an
 * address. A server with no vault key refuses to start the sign-in at all, before Google, instead of throwing
 * the consent away at the end.
 *
 * Configuration (names only; values are the owner's to set): GOOGLE_OAUTH_CLIENT_ID,
 * GOOGLE_OAUTH_CLIENT_SECRET (or the pair Drive and Calendar used, connections/catalog.ts), optional GMAIL_REDIRECT_URL (else this origin + /app/gmail/oauth/callback).
 * GOOGLE_AUTH_URL / GOOGLE_TOKEN_URL / GOOGLE_USERINFO_URL / GMAIL_API_BASE exist for the isolated
 * preview's Google stand-in (redesign/preview/stand-in-google.mjs) and tests.
 */
import { isRecords, readState, showState } from "../state-read.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { GOOGLE, registered } from "../connections/catalog.js";
import { VaultCipher, VaultLocked, type Envelope } from "../vault/crypto.js";
import { ADDRESS, addressesIn } from "./addresses.js";
import { personName } from "../person-names.js";

export interface GmailUser {
  userId: string;
  admin?: boolean;
}

interface StoredAccount {
  id: string;
  email: string;
  name: string;
  color: string;
  added: string;
  token: Envelope;
  /** What Google granted, as it said it (absent on accounts connected before it was kept). */
  scope?: string;
  /** Google refused the kept sign-in: he has to sign in again. */
  bad?: true;
}
export interface PublicAccount {
  id: string;
  email: string;
  name: string;
  color: string;
  /** Google wants a new sign-in for this one. */
  bad: boolean;
  /** Archive and mark read are allowed. */
  change: boolean;
}

export type Folder = "inbox" | "starred" | "sent" | "drafts" | "archive" | "all" | "spam" | "trash";
export const FOLDERS: Folder[] = ["inbox", "starred", "sent", "drafts", "archive", "all", "spam", "trash"];
const FOLDER_Q: Record<Folder, string> = {
  inbox: "in:inbox",
  starred: "is:starred",
  sent: "in:sent",
  drafts: "in:draft",
  archive: "-in:inbox -in:sent -in:draft -in:spam -in:trash",
  all: "",
  spam: "in:spam",
  trash: "in:trash",
};
const FOLDER_LABEL: Partial<Record<Folder, string>> = { inbox: "INBOX", starred: "STARRED", sent: "SENT", drafts: "DRAFT", spam: "SPAM", trash: "TRASH" };
const COLORS = ["#d4b780", "#88cbae", "#9bbcf2", "#b9b5ed", "#e7a38f", "#c7dfd0"];
const MODIFY = "https://www.googleapis.com/auth/gmail.modify";
const SCOPES = ["openid", "email", "profile", "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose", MODIFY];

export interface GmailConfig {
  clientId: string;
  clientSecret: string;
  redirectUrl: string | null;
  authUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  apiBase: string;
}
export function gmailConfig(env: NodeJS.ProcessEnv = process.env): GmailConfig {
  const client = registered(GOOGLE, env);
  return {
    clientId: client?.id ?? "",
    clientSecret: client?.secret ?? "",
    redirectUrl: env.GMAIL_REDIRECT_URL?.trim() || null,
    authUrl: env.GOOGLE_AUTH_URL?.trim() || "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: env.GOOGLE_TOKEN_URL?.trim() || "https://oauth2.googleapis.com/token",
    userinfoUrl: env.GOOGLE_USERINFO_URL?.trim() || "https://openidconnect.googleapis.com/v1/userinfo",
    apiBase: (env.GMAIL_API_BASE?.trim() || "https://gmail.googleapis.com/gmail/v1").replace(/\/$/, ""),
  };
}

const b64url = (b: Buffer) => b.toString("base64url");
const fromB64url = (s: string) => Buffer.from(s, "base64url");

/** The account list on disk (0600 in a 0700 dir); the refresh token inside each is a vault envelope. */
class AccountStore {
  constructor(private readonly dir: string) {}
  private file(userId: string) {
    return join(this.dir, `${personName(userId, "mail")}.json`);
  }
  list(userId: string): StoredAccount[] {
    return showState<StoredAccount[]>(this.file(userId), isRecords) ?? [];
  }
  /** To add, change or drop one: throws when the list is there and cannot be read. */
  toChange(userId: string): StoredAccount[] {
    return readState<StoredAccount[]>(this.file(userId), isRecords) ?? [];
  }
  save(userId: string, accounts: StoredAccount[]): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const f = this.file(userId);
    const tmp = `${f}.tmp`;
    writeFileSync(tmp, JSON.stringify(accounts, null, 2), { mode: 0o600 });
    renameSync(tmp, f);
    chmodSync(f, 0o600);
  }
}

export class GmailError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

/** A sign-in on its way through Google: who started it, and the PKCE verifier and redirect it used. */
export interface Pending {
  userId: string;
  verifier: string;
  redirect: string;
  /** Opened from the new app: the page he lands on tells him to go back, and opens nothing. */
  page?: boolean;
}

/** The last connect attempt's result, kept for the user who started it until the Gmail tab reads it. */
export interface ConnectOutcome {
  ok: boolean;
  message: string;
  account?: string;
}
const NO_VAULT_KEY = "This server has no vault key yet, so a Gmail sign-in can't be kept safely. Whoever runs it can make one: see VAULT_KEY_FILE in .env.example.";
const PENDING_MS = 10 * 60_000;
// Kept until the Gmail tab reads it (he may come back to the app much later); a day bounds a stale banner.
const OUTCOME_MS = 24 * 3600_000;

export interface ThreadRow {
  account: string;
  id: string;
  from: string;
  fromEmail: string;
  subject: string;
  snippet: string;
  at: string;
  unread: boolean;
  starred: boolean;
  count: number;
  attachments: boolean;
  label: string | null;
}
export interface Letter {
  id: string;
  from: string;
  fromEmail: string;
  to: string;
  cc: string;
  at: string;
  body: string;
  /** `part`: which one it is in its letter; two can have the same name, and Gmail's own id changes on every read. */
  attachments: Array<{ name: string; size: number; id: string; mime: string; part: string }>;
  /** For an answer that lands in the same conversation everywhere. */
  messageId: string;
  references: string;
}
/** What goes out. `reply` continues a conversation, `forward` carries that conversation's last files along. */
export interface Outgoing {
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  reply?: string;
  forward?: string;
  /** The one letter of `forward` that goes along, and its files: what he saw is what is sent. */
  carries?: { letter: string; files: string[] };
}
/**
 * How far a letter got, written down before each step, so one that broke off is looked up and never sent twice.
 * `mid`: the name it carries from before its draft exists, no other letter's.
 */
export interface Trail { at: string; mid: string; draft?: string; thread?: string }

type GPart = { partId?: string; mimeType?: string; filename?: string; body?: { data?: string; size?: number; attachmentId?: string }; parts?: GPart[]; headers?: Array<{ name: string; value: string }> };
type GMessage = { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: GPart };

const header = (m: GMessage, name: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
function parseFrom(v: string): { name: string; email: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(v);
  return m ? { name: m[1].trim() || m[2], email: m[2] } : { name: v.trim(), email: v.trim() };
}
function walk(p: GPart | undefined, out: GPart[] = []): GPart[] {
  if (!p) return out;
  out.push(p);
  for (const c of p.parts ?? []) walk(c, out);
  return out;
}
/** Plain text of a message: text/plain if there is one, else the HTML with tags stripped (never rendered as HTML). */
export function bodyText(m: GMessage): string {
  const parts = walk(m.payload);
  const plain = parts.find((p) => p.mimeType === "text/plain" && p.body?.data);
  if (plain) return fromB64url(plain.body!.data!).toString("utf8");
  const html = parts.find((p) => p.mimeType === "text/html" && p.body?.data);
  if (html)
    return fromB64url(html.body!.data!)
      .toString("utf8")
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  return m.snippet ?? "";
}
const attachmentsOf = (m: GMessage) => walk(m.payload).filter((p) => p.filename && p.body?.attachmentId).map((p, i) => ({ part: p.partId || `n${i}`, name: p.filename!, size: p.body?.size ?? 0, id: p.body!.attachmentId!, mime: p.mimeType ?? "application/octet-stream" }));
/** A header that is not plain ASCII travels encoded (RFC 2047), in pieces of whole characters. */
const word = (s: string) => {
  const t = s.replace(/[\r\n]+/g, " ").trim();
  return /^[\x20-\x7e]*$/.test(t) ? t : (t.match(/.{1,14}/gu) ?? []).map((c) => `=?UTF-8?B?${Buffer.from(c, "utf8").toString("base64")}?=`).join(" ");
};
/** Our own line in a letter with its name, and every place that name can be found in one that went. */
const OURS = "X-AHI-Letter", NAMED = ["Message-ID", "X-Google-Original-Message-ID", OURS];
const wrap = (b: Buffer) => b.toString("base64").replace(/.{76}/g, "$&\r\n");
const MAX_FILES = 18 * 1024 * 1024;

export class GmailService {
  private readonly store: AccountStore;
  private readonly pending = new Map<string, { p: Pending; at: number }>();
  private readonly outcomes = new Map<string, { o: ConnectOutcome; at: number }>();
  private readonly access = new Map<string, { token: string; until: number }>();
  private readonly refreshing = new Map<string, Promise<string>>();
  constructor(
    stateDir: string,
    private readonly cfg: GmailConfig = gmailConfig(),
    private readonly cipher: VaultCipher = new VaultCipher(),
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.store = new AccountStore(join(stateDir, "gmail"));
  }

  /** The isolated preview's Google stand-in (loopback), so the page can say the mail is sample mail. */
  standIn(): boolean {
    return /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(this.cfg.apiBase);
  }
  configured(): boolean {
    return !!(this.cfg.clientId && this.cfg.clientSecret);
  }
  /** Why "Continue with Google" can't work on this server right now (null = it can). */
  problem(): string | null {
    if (!this.configured()) return "Gmail needs a one-time setup here before a mailbox can be added.";
    return this.cipher.locked ? NO_VAULT_KEY : null;
  }
  note(userId: string, o: ConnectOutcome): void {
    this.outcomes.set(userId, { o, at: Date.now() });
  }
  /** One read: the Gmail tab shows it once. */
  takeOutcome(userId: string): ConnectOutcome | null {
    const kept = this.outcomes.get(userId);
    this.outcomes.delete(userId);
    return kept && Date.now() - kept.at < OUTCOME_MS ? kept.o : null;
  }
  accounts(userId: string): PublicAccount[] {
    return this.store.list(userId).map(open);
  }

  /** The Google sign-in URL for "Continue with Google": single-use state + PKCE, bound to this user. */
  start(userId: string, origin: string, o: { account?: string; page?: boolean } = {}): string {
    const problem = this.problem();
    if (problem) throw new GmailError(503, problem);
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.at > PENDING_MS) this.pending.delete(k);
    const state = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    const redirect = this.cfg.redirectUrl ?? `${origin}/app/gmail/oauth/callback`;
    this.pending.set(state, { p: { userId, verifier, redirect, ...(o.page ? { page: true } : {}) }, at: now });
    const u = new URL(this.cfg.authUrl), again = o.account && this.store.list(userId).find((a) => a.id === o.account)?.email;
    u.search = new URLSearchParams({
      ...(again ? { login_hint: again } : {}),
      client_id: this.cfg.clientId,
      redirect_uri: redirect,
      response_type: "code",
      scope: SCOPES.join(" "),
      access_type: "offline",
      prompt: again ? "consent" : "consent select_account",
      include_granted_scopes: "true",
      state,
      code_challenge: b64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
    }).toString();
    return u.toString();
  }

  /** The sign-in this state names (null = unknown or expired); single-use, so it is gone either way. */
  claim(state: string): Pending | null {
    const kept = this.pending.get(state);
    this.pending.delete(state);
    return kept && Date.now() - kept.at <= PENDING_MS ? kept.p : null;
  }

  /** Google sent him back: exchange the code, learn which account it is, keep the refresh token encrypted. */
  async finish(p: Pending, code: string): Promise<PublicAccount> {
    const userId = p.userId;
    const tok = await this.tokenRequest({ grant_type: "authorization_code", code, redirect_uri: p.redirect, code_verifier: p.verifier });
    if (!tok.refresh_token) throw new GmailError(502, "Google didn't return lasting access — remove AHI in your Google account's third-party access, then connect again.");
    const who = await this.json(this.cfg.userinfoUrl, tok.access_token);
    const email = String(who.email ?? "").toLowerCase();
    if (!email) throw new GmailError(502, "Google didn't say which account this is.");
    const id = createHash("sha256").update(`${userId}:${email}`).digest("hex").slice(0, 12);
    const all = this.store.toChange(userId), was = all.findIndex((a) => a.id === id);
    const acct: StoredAccount = { id, email, name: String(who.name ?? email.split("@")[0]), color: all[was]?.color ?? COLORS[all.length % COLORS.length], added: new Date().toISOString(), token: this.seal(tok.refresh_token), ...(tok.scope ? { scope: tok.scope } : {}) };
    // Signing in again keeps its place in the list.
    this.store.save(userId, was < 0 ? [...all, acct] : all.map((a, i) => (i === was ? acct : a)));
    this.remember(id, tok);
    return open(acct);
  }

  private seal(refresh: string): Envelope {
    try {
      return this.cipher.encrypt("token", refresh);
    } catch (e) {
      throw e instanceof VaultLocked ? new GmailError(503, NO_VAULT_KEY) : e;
    }
  }

  disconnect(userId: string, id: string): boolean {
    const list = this.store.toChange(userId);
    if (!list.some((a) => a.id === id)) return false;
    this.store.save(userId, list.filter((a) => a.id !== id));
    this.access.delete(id);
    return true;
  }

  private async tokenRequest(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in?: number; scope?: string }> {
    const r = await this.fetchImpl(this.cfg.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...body, client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret }).toString(),
    });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok || typeof j.access_token !== "string") throw Object.assign(new GmailError(502, `Google refused the sign-in (${typeof j.error === "string" ? j.error : r.status}).`), { code: j.error });
    return j as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
  }
  private remember(id: string, tok: { access_token: string; expires_in?: number }): void {
    this.access.set(id, { token: tok.access_token, until: Date.now() + Math.max(60, Number(tok.expires_in ?? 3600) - 60) * 1000 });
  }
  /** Parallel callers (the six folder counts, the bell, the list) share one refresh per account. */
  private async token(userId: string, id: string): Promise<string> {
    const hit = this.access.get(id);
    if (hit && hit.until > Date.now()) return hit.token;
    const key = `${userId}\0${id}`;
    const running = this.refreshing.get(key);
    if (running) return running;
    const p = this.refreshToken(userId, id).finally(() => this.refreshing.delete(key));
    this.refreshing.set(key, p);
    return p;
  }
  private async refreshToken(userId: string, id: string): Promise<string> {
    const acct = this.store.list(userId).find((a) => a.id === id);
    if (!acct) throw new GmailError(404, "That account isn't connected.");
    let refresh: string;
    try {
      refresh = this.cipher.decrypt("token", acct.token).toString("utf8");
    } catch (e) {
      throw e instanceof VaultLocked ? new GmailError(503, "The vault key isn't available, so the Gmail sign-in can't be read.") : e;
    }
    let tok: Awaited<ReturnType<GmailService["tokenRequest"]>>;
    try {
      tok = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
    } catch (e) {
      // Google ended this sign-in for good (it was revoked, or it expired): only he can start a new one.
      if ((e as { code?: unknown }).code !== "invalid_grant") throw e;
      this.mark(userId, id, true);
      throw new GmailError(502, `Google wants you to sign in to ${acct.email} again.`);
    }
    if (acct.bad) this.mark(userId, id, false);
    this.remember(id, tok);
    return tok.access_token;
  }
  private mark(userId: string, id: string, bad: boolean): void {
    this.store.save(userId, this.store.toChange(userId).map((a) => {
      if (a.id !== id) return a;
      const { bad: _was, ...rest } = a;
      return bad ? { ...rest, bad: true } : rest;
    }));
  }
  private async json(url: string, bearer: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    const r = await this.fetchImpl(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${bearer}` } });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (r.status === 401) throw Object.assign(new GmailError(502, "Google signed this account out. Connect it again."), { signedOut: true });
    if (!r.ok) throw new GmailError(r.status === 403 || r.status >= 500 ? 502 : r.status, `Gmail answered ${r.status}.`);
    return j;
  }
  private api = async (userId: string, account: string, path: string, init?: RequestInit): Promise<Record<string, unknown>> => {
    const url = `${this.cfg.apiBase}/users/me/${path}`;
    try {
      return await this.json(url, await this.token(userId, account), init);
    } catch (e) {
      // Refused while the hour was not over: he took the access away, or Google ended it. Asking for a new one
      // tells which; nothing was done yet, so the call is safe to make once more.
      if (!(e as { signedOut?: true }).signedOut) throw e;
      this.access.delete(account);
      return this.json(url, await this.token(userId, account), init);
    }
  };

  /** Unread / total per folder for one account (the folder column's counts). */
  async counts(userId: string, account: string): Promise<Partial<Record<Folder, number>>> {
    const out: Partial<Record<Folder, number>> = {};
    await Promise.all(
      (Object.entries(FOLDER_LABEL) as Array<[Folder, string]>).map(async ([f, label]) => {
        const l = await this.api(userId, account, `labels/${label}`).catch(() => null);
        if (l) out[f] = Number((f === "inbox" || f === "spam" ? l.threadsUnread : l.threadsTotal) ?? 0);
      }),
    );
    return out;
  }

  /** Threads for one folder (or all mail), filtered by a Gmail search; newest first; one page. */
  /** Newest first across the accounts; `limit` (1–25, default 25) is per account, so a short list costs fewer detail reads. */
  async threads(userId: string, accounts: string[], folder: Folder, q: string, unread: boolean, limit = 25): Promise<ThreadRow[]> {
    const query = [FOLDER_Q[folder], unread ? "is:unread" : "", q.trim()].filter(Boolean).join(" ");
    const per = await Promise.all(
      accounts.map(async (account) => {
        const list = await this.api(userId, account, `threads?maxResults=${limit}${folder === "spam" || folder === "trash" ? "&includeSpamTrash=true" : ""}&q=${encodeURIComponent(query)}`);
        const ids = ((list.threads as Array<{ id: string }> | undefined) ?? []).map((t) => t.id);
        const rows = await Promise.all(ids.map((id) => this.api(userId, account, `threads/${id}?format=full&fields=${encodeURIComponent("id,messages(id,labelIds,snippet,internalDate,payload(headers,filename,body/attachmentId,parts(filename,mimeType,body/attachmentId,body/size,parts(filename,mimeType,body/attachmentId,body/size))))")}`).catch(() => null)));
        return rows.filter(Boolean).map((t) => {
          const msgs = ((t!.messages as GMessage[] | undefined) ?? []).filter(Boolean);
          const last = msgs[msgs.length - 1];
          const from = parseFrom(header(last, "From"));
          const labels = new Set(msgs.flatMap((m) => m.labelIds ?? []));
          const user = [...labels].find((l) => l.startsWith("Label_") || /^CATEGORY_(PERSONAL|SOCIAL|PROMOTIONS|UPDATES|FORUMS)$/.test(l)) ?? null;
          return {
            account,
            id: String(t!.id),
            from: last.labelIds?.includes("SENT") ? "You" : from.name,
            fromEmail: from.email,
            subject: header(msgs[0], "Subject") || "(no subject)",
            snippet: (last.snippet ?? "").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"),
            at: new Date(Number(last.internalDate ?? Date.now())).toISOString(),
            unread: labels.has("UNREAD"),
            starred: labels.has("STARRED"),
            count: msgs.length,
            attachments: msgs.some((m) => attachmentsOf(m).length > 0),
            label: user ? user.replace(/^CATEGORY_/, "").replace(/^Label_\d+$/, "Label").toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : null,
          } satisfies ThreadRow;
        });
      }),
    );
    return per.flat().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }

  async thread(userId: string, account: string, id: string): Promise<{ account: string; id: string; subject: string; letters: Letter[] }> {
    if (!/^[0-9a-zA-Z_-]{6,64}$/.test(id)) throw new GmailError(404, "Not found");
    const t = await this.api(userId, account, `threads/${id}?format=full`);
    const msgs = (t.messages as GMessage[] | undefined) ?? [];
    return {
      account,
      id,
      subject: (msgs[0] && header(msgs[0], "Subject")) || "(no subject)",
      letters: msgs.map((m) => {
        const f = parseFrom(header(m, "From"));
        return { id: m.id, from: f.name, fromEmail: f.email, to: header(m, "To"), cc: header(m, "Cc"), at: new Date(Number(m.internalDate ?? Date.now())).toISOString(), body: bodyText(m), attachments: attachmentsOf(m), messageId: header(m, "Message-ID"), references: header(m, "References") };
      }),
    };
  }

  /** "Save draft": the draft goes into that account's Gmail Drafts. Nothing is sent. */
  async draft(userId: string, account: string, d: { to: string; cc?: string; subject: string; body: string; threadId?: string }): Promise<{ id: string }> {
    const acct = this.store.list(userId).find((a) => a.id === account);
    if (!acct) throw new GmailError(404, "That account isn't connected.");
    const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
    const mime = [`From: ${acct.email}`, d.to.trim() ? `To: ${clean(d.to)}` : "", d.cc?.trim() ? `Cc: ${clean(d.cc)}` : "", `Subject: ${clean(d.subject)}`, "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "", d.body]
      .filter((l, i, a) => l !== "" || i === a.length - 2)
      .join("\r\n");
    const r = await this.api(userId, account, "drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: { raw: b64url(Buffer.from(mime, "utf8")), ...(d.threadId ? { threadId: d.threadId } : {}) } }),
    });
    return { id: String(r.id ?? "") };
  }

  /**
   * Did he ever write to this exact address, from any of his accounts? A letter that came in from it is no
   * answer to that. Gmail's search is loose about names, so each hit's own To, Cc and Bcc decide.
   */
  async wrote(userId: string, address: string): Promise<boolean> {
    const to = address.toLowerCase();
    if (!ADDRESS.test(to)) return false;
    const seen = await Promise.all(this.accounts(userId).filter((a) => !a.bad).map(async (a) => {
      const r = await this.api(userId, a.id, `messages?maxResults=10&q=${encodeURIComponent(`in:sent {to:"${to}" cc:"${to}" bcc:"${to}"}`)}`);
      const hits = await Promise.all(((r.messages as Array<{ id: string }> | undefined) ?? []).map((m) => this.api(userId, a.id, `messages/${m.id}?format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Bcc`) as unknown as Promise<GMessage>));
      return hits.some((m) => m.labelIds?.includes("SENT") && ["To", "Cc", "Bcc"].some((h) => addressesIn(header(m, h)).list.includes(to)));
    }));
    return seen.some(Boolean);
  }
  /** The letter that Forward would carry, by its id where he saw one, with its files. */
  async carried(userId: string, account: string, thread: string, letter?: string): Promise<{ letter: string; files: string[] }> {
    const letters = (await this.thread(userId, account, thread)).letters, l = letter ? letters.find((x) => x.id === letter) : forwardable(letters, this.account(userId, account).email);
    if (!l) throw new GmailError(409, "The letter you are forwarding is not there any more. Open it again.");
    return { letter: l.id, files: filesIn(l) };
  }

  private async raw(userId: string, account: StoredAccount, d: Outgoing, mid?: string): Promise<{ raw: string; threadId?: string }> {
    const head = [`From: ${account.name ? `${/[^\x20-\x7e]/.test(account.name) ? word(account.name) : `"${account.name.replace(/["\\\r\n]/g, "")}"`} ` : ""}<${account.email}>`, ...(d.to.length ? [`To: ${d.to.join(", ")}`] : []), ...(d.cc?.length ? [`Cc: ${d.cc.join(", ")}`] : []), `Subject: ${word(d.subject)}`, ...(mid ? [`Message-ID: ${mid}`, `${OURS}: ${mid}`] : []), "MIME-Version: 1.0"];
    let body = d.body, threadId: string | undefined;
    const files: Array<{ name: string; mime: string; data: Buffer }> = [];
    if (d.reply) {
      const last = (await this.thread(userId, account.id, d.reply)).letters.at(-1);
      threadId = d.reply;
      if (last?.messageId) head.push(`In-Reply-To: ${last.messageId.replace(/[\r\n]/g, "")}`, `References: ${`${last.references} ${last.messageId}`.replace(/\s+/g, " ").trim()}`);
    }
    if (d.forward) {
      const letters = (await this.thread(userId, account.id, d.forward)).letters, last = d.carries ? letters.find((l) => l.id === d.carries!.letter) : forwardable(letters, account.email);
      if (d.carries && !last) throw new GmailError(409, "The letter you are forwarding is not there any more. Open it again.");
      if (last) {
        body = `${body}\n\n---------- Forwarded message ----------\nFrom: ${last.from} <${last.fromEmail}>\nDate: ${new Date(last.at).toUTCString()}\nTo: ${last.to}\n\n${last.body}`;
        if (last.attachments.reduce((n, a) => n + a.size, 0) > MAX_FILES) throw new GmailError(400, "The files in that one are too big to forward from here. Gmail itself can do it.");
        if (d.carries && filesIn(last).join() !== d.carries.files.join()) throw new GmailError(409, "The files in that letter are not the ones you saw. Open it again.");
        for (const a of last.attachments) files.push({ name: a.name, mime: a.mime, data: (await this.file(userId, account.id, d.forward, last.id, a.part)).data });
      }
    }
    const text = ['Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(body.replace(/\r?\n/g, "\r\n"), "utf8"))].join("\r\n");
    if (!files.length) return { raw: b64url(Buffer.from([...head, text].join("\r\n"), "utf8")), threadId };
    const b = `ahi-${randomBytes(12).toString("hex")}`, safe = (s: string) => word(s.replace(/["\\\r\n]/g, "_"));
    const parts = [text, ...files.map((f) => [`Content-Type: ${/^[\w.+-]+\/[\w.+-]+$/.test(f.mime) ? f.mime : "application/octet-stream"}; name="${safe(f.name)}"`, `Content-Disposition: attachment; filename="${safe(f.name)}"`, "Content-Transfer-Encoding: base64", "", wrap(f.data)].join("\r\n"))];
    return { raw: b64url(Buffer.from([...head, `Content-Type: multipart/mixed; boundary="${b}"`, "", ...parts.flatMap((x) => [`--${b}`, x]), `--${b}--`, ""].join("\r\n"), "utf8")), threadId };
  }
  private account(userId: string, id: string): StoredAccount {
    const a = this.store.list(userId).find((x) => x.id === id);
    if (!a) throw new GmailError(404, "That account isn't connected.");
    return a;
  }
  private post = (userId: string, account: string, path: string, body: object) => this.api(userId, account, path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  /** Leave it in that account's Drafts. */
  async save(userId: string, account: string, d: Outgoing): Promise<{ id: string; threadId: string }> {
    const r = await this.post(userId, account, "drafts", { message: await this.raw(userId, this.account(userId, account), d) });
    return { id: String(r.id ?? ""), threadId: String((r.message as { threadId?: string } | undefined)?.threadId ?? "") };
  }
  /** A name for one letter, so it is found again among all others. */
  name = (userId: string, account: string): string => `<${randomUUID()}@${this.account(userId, account).email.split("@")[1]}>`;
  /** That very letter among what was sent. Google may give it a name of its own, so ours is looked for where it then keeps it, and in a line of ours. */
  private async went(userId: string, account: string, t: Trail): Promise<{ id: string; threadId: string } | null> {
    const seen = new Set<string>(), look = async (ids: string[]) => {
      const fresh = ids.filter((id) => !seen.has(id));
      fresh.forEach((id) => seen.add(id));
      const all = await Promise.all(fresh.map((id) => this.api(userId, account, `messages/${id}?format=metadata&${NAMED.map((h) => `metadataHeaders=${h}`).join("&")}`).then((m) => m as unknown as GMessage, (e) => { if (e instanceof GmailError && e.status === 404) return null; throw e; })));
      return all.find((m) => m?.labelIds?.includes("SENT") && NAMED.some((h) => header(m, h).trim() === t.mid)) ?? null;
    };
    const find = async (q: string, most: number) => (((await this.api(userId, account, `messages?maxResults=${most}&q=${encodeURIComponent(q)}`)).messages as Array<{ id: string }> | undefined) ?? []).map((m) => m.id);
    const hit = (await look(await find(`rfc822msgid:${t.mid.slice(1, -1)}`, 5))) ?? (await look(await find(`in:sent after:${Math.floor(Date.parse(t.at) / 1000) - 60}`, 50)));
    return hit ? { id: hit.id, threadId: hit.threadId } : null;
  }
  /**
   * What became of a letter that broke off: it went, its draft still waits, or it never got that far. `lost`: the
   * draft is gone and the letter is not found among what was sent, so nobody can say.
   */
  async became(userId: string, account: string, t: Trail): Promise<{ id: string; threadId: string } | "waits" | "never" | "lost"> {
    if (!t.draft) return "never";
    const went = await this.went(userId, account, t);
    if (went) return went;
    return this.api(userId, account, `drafts/${t.draft}?format=minimal`).then(() => "waits" as const, (e) => { if (e instanceof GmailError && e.status === 404) return "lost" as const; throw e; });
  }
  /**
   * Send it, once. A draft can be sent only once, so there is always one first; but what goes out is the letter he
   * said yes to, handed over again here, and never what the draft was changed into since. `keep` writes the trail
   * down before the step that needs it.
   */
  async send(userId: string, account: string, d: Outgoing, trail: Trail, keep: (t: Partial<Trail>) => void): Promise<{ id: string; threadId: string }> {
    const message = await this.raw(userId, this.account(userId, account), d, trail.mid);
    let draft = trail.draft;
    if (!draft) {
      const r = await this.post(userId, account, "drafts", { message });
      draft = String(r.id ?? "");
      if (!draft) throw new GmailError(502, "Gmail didn't answer. Nothing was sent. Try again in a moment.");
      keep({ draft, thread: String((r.message as { threadId?: string } | undefined)?.threadId ?? "") });
    }
    const r = await this.post(userId, account, "drafts/send", { id: draft, message });
    return { id: String(r.id ?? ""), threadId: String(r.threadId ?? trail.thread ?? "") };
  }
  async dropDraft(userId: string, account: string, draft: string): Promise<void> {
    await this.api(userId, account, `drafts/${draft}`, { method: "DELETE" });
  }
  /** Take a conversation out of the inbox or put it back; mark it read. */
  async label(userId: string, account: string, id: string, add: string[], remove: string[]): Promise<void> {
    if (!/^[0-9a-zA-Z_-]{6,64}$/.test(id)) throw new GmailError(404, "Not found");
    await this.api(userId, account, `threads/${id}/modify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }) });
  }
  /** One file in a letter, found again by its letter and its place in it (Gmail's own file ids change on every read). */
  async file(userId: string, account: string, thread: string, letter: string, part: string): Promise<{ name: string; mime: string; data: Buffer }> {
    const l = (await this.thread(userId, account, thread)).letters.find((x) => x.id === letter), a = l?.attachments.find((x) => x.part === part);
    if (!l || !a) throw new GmailError(404, "That file isn't there any more.");
    const r = await this.api(userId, account, `messages/${l.id}/attachments/${encodeURIComponent(a.id)}`);
    return { name: a.name, mime: a.mime, data: fromB64url(String(r.data ?? "")) };
  }
}
/** The files of a letter, by what stays the same about them on every read. */
const filesIn = (l: Letter) => l.attachments.map((a) => `${a.part}|${a.name}|${a.size}`);
/** What Forward sends on: the newest letter someone else wrote, or his own where there is no other. */
const forwardable = (letters: Letter[], mine: string) => letters.filter((l) => l.fromEmail.toLowerCase() !== mine).at(-1) ?? letters.at(-1);
/** What the app may know about an account. */
const open = (a: StoredAccount): PublicAccount => ({ id: a.id, email: a.email, name: a.name, color: a.color, bad: !!a.bad, change: !!a.scope?.split(" ").includes(MODIFY) });

const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
/** The page Google's return lands on when this browser isn't signed in to AHI (an installed app's consent). */
function callbackPage(o: ConnectOutcome): string {
  const title = o.ok ? "Gmail is connected" : "Gmail wasn't connected";
  const next = o.ok ? "Go back to the AHI app. Your mail is there." : "Go back to the AHI app and try Connect again.";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui,sans-serif;max-width:440px;margin:15vh auto;padding:0 20px;color:#222;line-height:1.5"><h1 style="font-weight:500;font-size:1.4rem">${title}</h1><p role="${o.ok ? "status" : "alert"}">${esc(o.message)}</p><p>${next}</p><p><a href="/#/gmail">Open AHI</a></p></body></html>`;
}

export function registerGmailRoutes(app: Hono<any>, deps: { resolveUser: (c: Context) => GmailUser | null; stateDir: string; service?: GmailService; changed?: (userId: string) => void }): GmailService {
  const svc = deps.service ?? new GmailService(deps.stateDir);
  app.use("/app/gmail/*", async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "no-store");
  });
  const owner = (c: Context): GmailUser | Response => {
    const u = deps.resolveUser(c);
    if (!u) return c.json({ error: "Unauthorized" }, 401);
    if (!u.admin) return c.json({ error: "Forbidden" }, 403);
    return u;
  };
  const fail = (c: Context, err: unknown) => {
    if (err instanceof GmailError) return c.json({ error: err.message }, err.status as 400);
    console.error("[gmail] request failed:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Gmail didn't answer — try again in a moment." }, 502);
  };
  const accountsFor = (u: GmailUser, which: string | undefined): string[] => {
    const all = svc.accounts(u.userId).map((a) => a.id);
    if (!which || which === "all") return all;
    if (!all.includes(which)) throw new GmailError(404, "That account isn't connected.");
    return [which];
  };
  const folderOf = (v: string | undefined): Folder => (FOLDERS as string[]).includes(v ?? "") ? (v as Folder) : "inbox";

  app.get("/app/gmail/status", (c) => {
    const u = owner(c);
    if (u instanceof Response) return u;
    return c.json({ configured: svc.configured(), standIn: svc.standIn(), problem: svc.problem(), outcome: c.req.query("outcome") === "take" ? svc.takeOutcome(u.userId) : null, accounts: svc.accounts(u.userId) });
  });
  // Back to the Gmail tab, which reads the outcome from /status. No query string: the app's deep-link
  // handling cleans the URL before the tab mounts, which is how the old ?gmail_error= went missing.
  const BACK = "/#/gmail";
  app.get("/app/gmail/oauth/start", (c) => {
    const u = owner(c);
    if (u instanceof Response) return u;
    try {
      const proto = c.req.header("x-forwarded-proto") ?? new URL(c.req.url).protocol.replace(":", "");
      const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? new URL(c.req.url).host;
      const url = svc.start(u.userId, `${proto}://${host}`, { account: c.req.query("account"), page: c.req.query("page") === "1" });
      console.log("[gmail] connect: sent to Google");
      return c.redirect(url, 302);
    } catch (err) {
      const message = err instanceof GmailError ? err.message : "Couldn't start the Google sign-in.";
      console.warn(`[gmail] connect: not started — ${message}`);
      svc.note(u.userId, { ok: false, message });
      return c.redirect(BACK, 302);
    }
  });
  app.get("/app/gmail/oauth/callback", async (c) => {
    const session = deps.resolveUser(c);
    const p = svc.claim(c.req.query("state") ?? "");
    // Whose Gmail tab hears how it went: the user who started, else (stale state) whoever is signed in here.
    const who = p?.userId ?? (session?.admin ? session.userId : null);
    // Google's error codes are snake_case words; anything else (unauthenticated input) is never echoed or logged.
    const raw = c.req.query("error");
    const googleErr = raw === undefined ? undefined : /^[a-z_]{1,40}$/.test(raw) ? raw : "unknown_error";
    let outcome: ConnectOutcome;
    try {
      if (googleErr) throw new GmailError(400, googleErr === "access_denied" ? "You cancelled the Google sign-in — nothing was connected." : `Google stopped the sign-in (${googleErr}) — nothing was connected.`);
      if (!p) throw new GmailError(400, "That sign-in expired or didn't start here (a server restart also ends it) — connect again.");
      if (session && session.userId !== p.userId) throw new GmailError(403, "That sign-in was started by a different AHI user — connect again from your own sign-in.");
      const a = await svc.finish(p, c.req.query("code") ?? "");
      outcome = { ok: true, message: `Connected ${a.email}. Your mail is here.`, account: a.id };
      console.log(`[gmail] connect: connected account ${a.id}${session ? "" : " (finished in another browser)"}`);
    } catch (e) {
      const known = e instanceof GmailError;
      outcome = { ok: false, message: known ? e.message : "The Google sign-in didn't finish — try again." };
      console.warn(`[gmail] connect: failed${session ? "" : " (no AHI session in this browser)"} — ${known ? e.message : e instanceof Error ? e.name : "unknown"}`);
    }
    if (who) svc.note(who, outcome);
    if (who) deps.changed?.(who);
    if (session && session.userId === who && !p?.page) return c.redirect(BACK, 302);
    // Not signed in to AHI in this browser (or not as that user): say it here, and point back to the app.
    return c.html(callbackPage(outcome));
  });
  app.get("/app/gmail/counts", async (c) => {
    const u = owner(c);
    if (u instanceof Response) return u;
    try {
      const [account] = accountsFor(u, c.req.query("account"));
      return c.json({ counts: account ? await svc.counts(u.userId, account) : {} });
    } catch (e) {
      return fail(c, e);
    }
  });
  app.get("/app/gmail/threads", async (c) => {
    const u = owner(c);
    if (u instanceof Response) return u;
    try {
      const accounts = accountsFor(u, c.req.query("account"));
      const q = (c.req.query("q") ?? "").slice(0, 300);
      const limit = Math.min(25, Math.max(1, Math.trunc(Number(c.req.query("limit") ?? 25)) || 25));
      return c.json({ threads: await svc.threads(u.userId, accounts, folderOf(c.req.query("folder")), q, c.req.query("unread") === "1", limit) });
    } catch (e) {
      return fail(c, e);
    }
  });
  app.get("/app/gmail/thread", async (c) => {
    const u = owner(c);
    if (u instanceof Response) return u;
    try {
      const [account] = accountsFor(u, c.req.query("account") ?? "");
      return c.json(await svc.thread(u.userId, account, c.req.query("id") ?? ""));
    } catch (e) {
      return fail(c, e);
    }
  });
  app.post("/app/gmail/drafts", async (c) => {
    const u = owner(c);
    if (u instanceof Response) return u;
    if (c.req.header("x-ahi-review") !== "1") return c.json({ error: "missing X-AHI-Review header" }, 403);
    try {
      const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const s = (k: string, max: number) => (typeof b[k] === "string" ? (b[k] as string).slice(0, max) : "");
      const [account] = accountsFor(u, s("account", 40));
      if (!s("subject", 300).trim() && !s("body", 50_000).trim()) throw new GmailError(400, "Write something first.");
      return c.json({ ok: true, ...(await svc.draft(u.userId, account, { to: s("to", 2000), cc: s("cc", 2000), subject: s("subject", 300), body: s("body", 50_000), threadId: s("threadId", 64) || undefined })) });
    } catch (e) {
      return fail(c, e);
    }
  });
  app.post("/app/gmail/accounts/:id/disconnect", (c) => {
    const u = owner(c);
    if (u instanceof Response) return u;
    if (c.req.header("x-ahi-review") !== "1") return c.json({ error: "missing X-AHI-Review header" }, 403);
    return svc.disconnect(u.userId, c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });
  return svc;
}

