/**
 * What only the person who is signed in may see: the browser may keep it, but asks each time before it shows it. So the
 * sign-in is checked at every showing, and a picture he has already is still not sent twice.
 */
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import type { Context } from "hono";

export const PRIVATE = "private, no-cache";
export const tagOf = (...what: unknown[]): string => `"${createHash("sha256").update(what.join("\n")).digest("base64url").slice(0, 27)}"`;
/** A file is the same one while nobody wrote to it. */
export const tagOfFile = (s: Stats): string => tagOf(s.ino, s.size, s.mtimeMs);
/** The headers for it, and `have`: the short answer for a browser that has exactly this one. */
export function mine(c: Context, tag: string): { headers: { "Cache-Control": string; ETag: string }; have: Response | null; range: string | undefined } {
  const headers = { "Cache-Control": PRIVATE, ETag: tag };
  // The rest of a file it has the start of, unless that start is of another one by now.
  const from = c.req.header("if-range"), range = from && from !== tag ? undefined : c.req.header("range");
  const asked = (c.req.header("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
  return { headers, have: asked.includes(tag) ? new Response(null, { status: 304, headers }) : null, range };
}
