/**
 * A build's own page, shown inside the app. The builder says where it runs (scripts/build-preview.mjs); the
 * gateway carries it to his screen under a ticket of its own, so it opens from anywhere and never as part of
 * the app: it cannot read the app's sign-in, and nothing of his sign-in is sent to it.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Context, Next } from "hono";
import { HAND } from "./hand.js";
import { home, rehome } from "./home.js";

const PATH = "/app/preview/", TTL = 6 * 3_600_000, MAX_IN = 5 * 1024 * 1024;
interface Ticket { userId: string; build: string; to: URL; home: string[]; until: number; cookies: Map<string, string> }
const tickets = new Map<string, Ticket>();

/** `home`: the build's own folders. Only what was started in there is its page. */
export interface PreviewNote { url: string; title: string; at: string; home: string[] }
const { onThisMachine, runsIn } = (await import(pathToFileURL(resolve(import.meta.dirname, "../../scripts/port-owner.mjs")).href)) as { onThisMachine(host: string): boolean; runsIn(port: number, folders: string[]): boolean };
const portOf = (u: URL) => Number(u.port || (u.protocol === "https:" ? 443 : 80)), looked = new Map<string, { at: number; ok: boolean }>();
/**
 * Whatever a build writes down, only a program it started itself is shown: not the gateway, not another
 * service of this machine, not an address on the network. Looked up again for each page load.
 */
function itsOwn(u: URL, home: string[]): boolean {
  if (!onThisMachine(u.hostname)) return false;
  const k = `${portOf(u)} ${home.join()}`, had = looked.get(k), now = Date.now();
  if (had && now - had.at < 2000) return had.ok;
  const ok = runsIn(portOf(u), home);
  looked.set(k, { at: now, ok });
  if (looked.size > 100) looked.delete(looked.keys().next().value!);
  return ok;
}
const real = (p: unknown): string[] => { try { return typeof p === "string" && p ? [realpathSync(p)] : []; } catch { return []; } };
/** What the builder wrote down, or null. */
export function previewOf(buildsDir: string, build: string): PreviewNote | null {
  const f = join(buildsDir, build, "preview.json");
  if (!/^[\w.-]+$/.test(build) || !existsSync(f)) return null;
  try {
    const v = JSON.parse(readFileSync(f, "utf8")) as Partial<PreviewNote>, u = new URL(String(v.url));
    if (!/^https?:$/.test(u.protocol) || u.username || !onThisMachine(u.hostname)) return null;
    const meta = join(buildsDir, build, "meta.json"), work = existsSync(meta) ? (JSON.parse(readFileSync(meta, "utf8")) as { workdir?: unknown }).workdir : null;
    return { url: u.href, title: String(v.title ?? "").slice(0, 120), at: String(v.at ?? ""), home: [...real(join(buildsDir, build)), ...real(work)] };
  } catch {
    return null;
  }
}
export async function answers(note: PreviewNote): Promise<boolean> {
  if (!itsOwn(new URL(note.url), note.home)) return false;
  try {
    const r = await fetch(note.url, { redirect: "manual", signal: AbortSignal.timeout(2500) });
    await r.body?.cancel();
    return r.status < 500;
  } catch {
    return false;
  }
}
export function ticketFor(userId: string, build: string, note: PreviewNote): string {
  const now = Date.now(), to = new URL(note.url);
  for (const [k, t] of tickets) if (t.until < now) tickets.delete(k);
  for (const [k, t] of tickets) if (t.userId === userId && t.build === build && t.to.href === to.href) return (t.until = now + TTL), `${PATH}${k}${to.pathname}${to.search}`;
  const key = randomBytes(24).toString("base64url");
  tickets.set(key, { userId, build, to, home: note.home, until: now + TTL, cookies: new Map() });
  return `${PATH}${key}${to.pathname}${to.search}`;
}

const FENCE = { "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" };
const sorry = (say: string, status = 502) => new Response(`<!doctype html><meta charset="utf-8"><body style="font:16px/1.5 system-ui;padding:2rem;color:#3f474d">${say}`, { status, headers: { ...FENCE, "Content-Type": "text/html; charset=utf-8" } });
const keyIn = (path: string) => /^\/app\/preview\/([\w-]{32})(\/.*)?$/.exec(path);

/** Stands in front of every route. `port` is this gateway's own: a preview is never a way back into it. */
export const previewRoad = (port: number) => async (c: Context, next: Next): Promise<Response | void> => {
  const u = new URL(c.req.url), mine = keyIn(u.pathname);
  if (!mine) return next();
  if (c.req.method === "OPTIONS") return new Response(null, { status: 204, headers: FENCE });
  const t = tickets.get(mine[1]);
  if (!t || t.until < Date.now()) return sorry("This preview was opened a while ago. Reload it from the app.", 410);
  const to = new URL((mine[2] ?? "/") + u.search, t.to);
  if (to.origin !== t.to.origin || portOf(to) === port) return sorry("This address is not a preview.", 403);
  if (!itsOwn(to, t.home)) return sorry("The preview is not running right now. It comes back when its builder starts it again.");
  const headers: Record<string, string> = { "accept-encoding": "identity" };
  for (const k of ["accept", "content-type", "accept-language", "range", "x-requested-with", "next-action", "rsc", "next-router-state-tree"]) if (c.req.header(k)) headers[k] = c.req.header(k)!;
  if (t.cookies.size) headers.cookie = [...t.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  const body = c.req.method === "GET" || c.req.method === "HEAD" ? undefined : await c.req.arrayBuffer();
  if (body && body.byteLength > MAX_IN) return sorry("That is too much at once.", 413);
  let r: Response;
  try {
    r = await fetch(to, { method: c.req.method, headers: { ...headers, origin: to.origin }, body, redirect: "manual", signal: AbortSignal.timeout(30_000) });
  } catch {
    return sorry("The preview is not running right now. It comes back when its builder starts it again.");
  }
  for (const s of r.headers.getSetCookie()) {
    const m = /^([^=;\s]+)=([^;]*)/.exec(s);
    if (m) /max-age=0\b|expires=thu, 01 jan 1970/i.test(s) ? t.cookies.delete(m[1]) : t.cookies.set(m[1], m[2]);
  }
  const out: Record<string, string> = { ...FENCE, "Content-Type": r.headers.get("content-type") ?? "application/octet-stream" };
  const go = r.headers.get("location");
  if (go) {
    const at = new URL(go, to);
    if (at.origin !== t.to.origin) return sorry("This page leads outside the preview. Open it in your own browser.", 200);
    return new Response(null, { status: r.status, headers: { ...out, Location: `${PATH}${mine[1]}${at.pathname}${at.search}${at.hash}` } });
  }
  for (const k of ["content-range", "accept-ranges", "content-disposition"]) if (r.headers.get(k)) out[k] = r.headers.get(k)!;
  const mime = out["Content-Type"], base = PATH + mine[1];
  if (!/^text\/(html|css)|javascript/i.test(mime)) return new Response(r.body, { status: r.status, headers: out });
  const text = rehome(await r.text(), mime, base);
  if (!/^text\/html/i.test(mime)) return new Response(text, { status: r.status, headers: out });
  const at = /<head[^>]*>/i.exec(text), cut = at ? at.index + at[0].length : 0;
  return new Response(`${text.slice(0, cut)}<script>${home(base)}${HAND}</script>${text.slice(cut)}`, { status: r.status, headers: { ...out, "Content-Type": "text/html; charset=utf-8" } });
};
