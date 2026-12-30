/**
 * Shared by every route of the new app (src/app-next/): who may call it, what a write must carry, plain
 * error answers, and small per-gateway state files.
 */
import { NOT_NOW, readState, shaped, StateUnreadable } from "../state-read.js";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { atomicWriteJson, gatewayStateRoot } from "../multi-user-paths.js";
import { loadUsers, type UserConfig } from "../users.js";

/** An answer the person can read. Anything else thrown is logged and becomes "That didn't work." */
export class AppError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 413 | 423 | 429 | 502 | 503, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/** user = anyone signed in · admin = as today's admin pages · owner = the one person this system belongs to. */
export type Level = "user" | "admin" | "owner";

/** The owner is the operator set by hand in users.json; where nobody is, the first admin. */
export function isOwner(user: UserConfig, users: UserConfig[] = loadUsers()): boolean {
  const operator = users.find((u) => u.operator);
  return operator ? operator.userId === user.userId : users.find((u) => u.admin)?.userId === user.userId;
}
/** The agent this person talks to first, whatever it is called: the first that runs here and is theirs. The app opens on it (setup/index.ts). */
export const leadOf = (bots: Array<{ config: { name: string } }>, user: Pick<UserConfig, "agents">): string | null => bots.find((b) => user.agents.includes(b.config.name))?.config.name ?? null;

export interface Ask {
  c: Context;
  user: UserConfig;
  /** The parsed body of a write ({} when there was none). */
  body: Record<string, unknown>;
}

export type Route = (method: "get" | "post" | "put" | "delete", path: string, level: Level, fn: (a: Ask) => unknown) => void;

export const MAX_BODY = 256 * 1024;

/**
 * One way to add a route. Not signed in = 401; not allowed = 404 (the page does not exist for them); a
 * write without the app's own header = 403, so another site's form can never reach it.
 */
export function router(app: Hono<any>, resolveUser: (c: Context) => UserConfig | null): Route {
  return (method, path, level, fn) => {
    app.on(method.toUpperCase(), path, async (c: Context) => {
      const user = resolveUser(c);
      if (!user) return c.json({ error: "Unauthorized" }, 401);
      if ((level === "owner" && !isOwner(user)) || (level === "admin" && !user.admin)) return c.json({ error: "Not found" }, 404);
      let body: Record<string, unknown> = {};
      if (method !== "get") {
        if (c.req.header("x-ahi-review") !== "1") return c.json({ error: "Missing header" }, 403);
        if (Number(c.req.header("content-length") ?? 0) > MAX_BODY) return c.json({ error: "That is too much at once." }, 413);
        const text = await c.req.text();
        if (text.length > MAX_BODY) return c.json({ error: "That is too much at once." }, 413);
        if (text) {
          try {
            const raw = JSON.parse(text);
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object");
            body = raw as Record<string, unknown>;
          } catch {
            return c.json({ error: "Bad request" }, 400);
          }
        }
      }
      c.header("Cache-Control", "no-store");
      try {
        const out = await fn({ c, user, body });
        return out instanceof Response ? out : c.json((out ?? { ok: true }) as object);
      } catch (err) {
        if (err instanceof AppError) return c.json({ error: err.message, ...err.extra }, err.status);
        console.error(`[app] ${method} ${path} failed:`, err);
        if (err instanceof StateUnreadable) return c.json({ error: NOT_NOW }, 503);
        return c.json({ error: "That didn't work. Nothing was changed." }, 500);
      }
    });
  };
}

/** A trimmed string from a body, or an error naming what is missing. */
export function str(v: unknown, what: string, max = 400): string {
  if (typeof v !== "string" || !v.trim()) throw new AppError(400, `${what} is missing.`);
  if (v.length > max) throw new AppError(400, `${what} is too long.`);
  return v.trim();
}

/** Shortened to `n` letters, with the mark that says so. */
export const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v)) throw new AppError(400, `${what} isn't one of the choices.`);
  return v as T;
}

/** What he deleted can be brought back for 30 days, everywhere; then it is gone here too, whether or not anything else is deleted. */
export const pastKeeping = (at: string, now = Date.now()): boolean => now - Date.parse(at) >= 30 * 86_400_000;

/**
 * One JSON file in the gateway's state folder. Read when it is needed and written whole, so a second file is
 * never touched by a change to this one. A file that cannot be read is an error, not an empty start: writing
 * over it would lose what it held.
 */
export class StateFile<T extends object> {
  constructor(private readonly name: string, private readonly empty: () => T) {}
  path(): string {
    return join(gatewayStateRoot(), "app", this.name);
  }
  read(): T {
    const empty = this.empty();
    return readState(this.path(), (v) => (shaped(v, empty) ? (v as T) : undefined)) ?? empty;
  }
  change<R>(fn: (v: T) => R): R {
    const v = this.read();
    const out = fn(v);
    atomicWriteJson(this.path(), v);
    return out;
  }
}
