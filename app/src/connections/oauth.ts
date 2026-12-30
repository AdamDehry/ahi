/** Signing in to one of those apps: find its sign-in page, introduce ourselves, and turn his approval into a key. */
import { createHash, randomBytes } from "node:crypto";

export interface Door {
  /** What the key is for. */
  resource: string;
  issuer: string;
  authorize: string;
  token: string;
  register?: string;
  revoke?: string;
  auth: string[];
  scope?: string;
}
export interface Client { id: string; secret?: string }
export interface Keys { access: string; refresh?: string; until?: number }

/** `message` is for him. `ended`: the approval itself is over, so only signing in again helps. */
export class SignInError extends Error {
  constructor(message: string, readonly ended = false) {
    super(message);
  }
}

const WAIT = 15_000, MAX = 512 * 1024;
/** Which app, and what is fixed about its sign-in beforehand (catalog.ts). */
export interface Known { url: string; issuer: string; doors: string[] }
const bare = (u: string) => u.replace(/\/$/, "");
/**
 * Only addresses fixed beforehand are spoken to, over https, and none may send us on to another: what an app's
 * own server claims about where the sign-in is can never move his approval elsewhere. (A test gateway's
 * stand-in is on this machine and speaks http.)
 */
const safe = (app: Pick<Known, "doors">, u: string): string => {
  const url = new URL(u), test = process.env.APP_CONNECT_BASE;
  if ((url.protocol !== "https:" && !(test && url.origin === new URL(test).origin)) || url.username || !app.doors.includes(url.host)) throw new SignInError("Its sign-in moved to an address this server does not know, so nothing was opened.");
  return url.href;
};
export async function readJson(r: Response): Promise<any> {
  const text = await r.text();
  if (text.length > MAX) throw new SignInError("It answered with too much at once.");
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
const look = async (u: string) => {
  const r = await fetch(u, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(WAIT) }).catch(() => null);
  return r?.ok ? readJson(r) : null;
};

export async function findDoor(app: Known): Promise<Door> {
  const url = new URL(app.url), path = bare(url.pathname), its = { doors: [url.host, ...app.doors] };
  const knock = await fetch(app.url, { method: "POST", redirect: "error", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "AHI", version: "1" } } }), signal: AbortSignal.timeout(WAIT) }).catch(() => null);
  if (!knock) throw new SignInError("It does not answer right now. Try again in a few minutes.");
  const says = knock.headers.get("www-authenticate") ?? "", at = /resource_metadata="?([^",\s]+)/.exec(says)?.[1];
  void knock.body?.cancel();
  const about = (at && (await look(safe(its, at)))) || (await look(`${url.origin}/.well-known/oauth-protected-resource${path}`)) || (await look(`${url.origin}/.well-known/oauth-protected-resource`));
  const moved = new SignInError("Its sign-in is not the one this server knows, so nothing was opened.");
  if (about?.authorization_servers && !about.authorization_servers.map((x: unknown) => bare(String(x))).includes(bare(app.issuer))) throw moved;
  // The key must be for this app and nothing else.
  const resource = String(about?.resource ?? app.url), is = (u: string) => bare(u) === bare(resource);
  if (!is(app.url) && !is(url.origin)) throw moved;
  const i = new URL(app.issuer), ip = bare(i.pathname);
  const m = (await look(`${i.origin}/.well-known/oauth-authorization-server${ip}`)) || (await look(`${i.origin}${ip}/.well-known/oauth-authorization-server`)) || (await look(`${i.origin}${ip}/.well-known/openid-configuration`));
  if (!m?.authorization_endpoint || !m.token_endpoint) throw new SignInError("Its sign-in page could not be found. Try again later.");
  if (bare(String(m.issuer)) !== bare(app.issuer)) throw moved;
  if (m.code_challenge_methods_supported && !m.code_challenge_methods_supported.includes("S256")) throw new SignInError("Its sign-in is not one this server trusts.");
  const scope = /scope="([^"]+)"/.exec(says)?.[1] ?? (about?.scopes_supported as string[] | undefined)?.join(" ");
  return {
    resource, issuer: String(m.issuer), authorize: safe(app, m.authorization_endpoint), token: safe(app, m.token_endpoint),
    ...(m.registration_endpoint ? { register: safe(app, m.registration_endpoint) } : {}), ...(m.revocation_endpoint ? { revoke: safe(app, m.revocation_endpoint) } : {}),
    auth: m.token_endpoint_auth_methods_supported ?? ["client_secret_basic"], ...(scope ? { scope } : {}),
  };
}

/** Say who we are, once for each address the approval comes back to. */
export async function introduce(door: Door, back: string): Promise<Client> {
  if (!door.register) throw new SignInError("It only lets in apps its makers registered beforehand.");
  const open = door.auth.includes("none");
  const r = await fetch(door.register, { method: "POST", redirect: "error", headers: { "content-type": "application/json", accept: "application/json" }, signal: AbortSignal.timeout(WAIT), body: JSON.stringify({ client_name: "AHI", application_type: "web", redirect_uris: [back], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: open ? "none" : door.auth.includes("client_secret_post") ? "client_secret_post" : "client_secret_basic" }) }).catch(() => null);
  const j = r && (await readJson(r));
  if (!r?.ok || typeof j?.client_id !== "string") throw new SignInError("It did not let this server introduce itself, so it cannot be connected this way.");
  return { id: j.client_id, ...(typeof j.client_secret === "string" ? { secret: j.client_secret } : {}) };
}

export const newVerifier = () => randomBytes(48).toString("base64url");
export function approvalPage(door: Door, client: Client, o: { back: string; state: string; verifier: string; scope?: string; params?: Record<string, string> }): string {
  const u = new URL(door.authorize), scope = o.scope ?? door.scope;
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.id, redirect_uri: o.back, state: o.state, code_challenge: createHash("sha256").update(o.verifier).digest("base64url"), code_challenge_method: "S256", resource: door.resource, ...(scope ? { scope } : {}), ...o.params })) u.searchParams.set(k, v);
  return u.href;
}

async function keys(door: Door, client: Client, form: Record<string, string>): Promise<Keys> {
  const body = new URLSearchParams({ ...form, resource: door.resource }), headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (client.secret && !door.auth.includes("client_secret_post")) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`).toString("base64")}`;
  else {
    body.set("client_id", client.id);
    if (client.secret) body.set("client_secret", client.secret);
  }
  const r = await fetch(door.token, { method: "POST", redirect: "error", headers, body, signal: AbortSignal.timeout(WAIT) }).catch(() => null);
  if (!r) throw new SignInError("It does not answer right now.");
  const j = await readJson(r);
  if (!r.ok || typeof j?.access_token !== "string") throw new SignInError("It did not accept the approval. Connect it again.", r.status === 400 || r.status === 401);
  return { access: j.access_token, ...(typeof j.refresh_token === "string" ? { refresh: j.refresh_token } : {}), ...(Number(j.expires_in) > 0 ? { until: Date.now() + Number(j.expires_in) * 1000 } : {}) };
}
export const exchange = (door: Door, client: Client, code: string, verifier: string, back: string) => keys(door, client, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: back });
/** Some hand out a new long-lived key each time, some keep the one they gave. */
export const renew = async (door: Door, client: Client, k: Keys): Promise<Keys> => {
  if (!k.refresh) throw new SignInError("Its approval ran out.", true);
  return { refresh: k.refresh, ...(await keys(door, client, { grant_type: "refresh_token", refresh_token: k.refresh })) };
};
export async function takeBack(door: Door, client: Client, k: Keys): Promise<boolean> {
  if (!door.revoke) return false;
  const r = await fetch(door.revoke, { method: "POST", redirect: "error", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: k.refresh ?? k.access, client_id: client.id, ...(client.secret ? { client_secret: client.secret } : {}) }), signal: AbortSignal.timeout(WAIT) }).catch(() => null);
  return !!r?.ok;
}
