/**
 * The choices a conversation keeps: how hard it thinks, how fast it answers and what the agent may do. (The model is the brain
 * chip's, runtimes/prefs.ts.) Kept per person and agent, so the app, a voice note and a resumed turn agree.
 *
 * Nothing chosen = exactly today's turn.
 */
import { liveTurnsFor } from "../dashboard-turns.js";
import { CLAUDE_EFFORT_LEVELS, normalizeEffort } from "../claude-effort.js";
import { OWNERS_LEVELS, forOthers, ownSpeed } from "../runtimes/effort.js";
import { hookHolds } from "../runtimes/hooked.js";
import { chatKey, resolveBrain } from "../runtimes/prefs.js";
import type { RuntimeId } from "../runtimes/types.js";
import { AppError, StateFile, isOwner, oneOf, str, type Route } from "./kit.js";
import { placesFor } from "./places.js";
import type { ChatChoices, Speed } from "./shapes.js";
import { lookupByUserId, userCanAccessAgent, type UserConfig } from "../users.js";

const EFFORTS = ["standard", ...CLAUDE_EFFORT_LEVELS] as const;
export const SPEEDS = ["standard", "fast"] as const;
const PERMS = ["look", "ask", "act"] as const;

/** `speed` is older than `effort`: "fast" there always meant low effort. It is still written, so the version before this one reads it. `lane` is the real speed. */
type Kept = Partial<ChatChoices> & { lane?: Speed; /** When he last started fresh: what came before stays in the conversation, not in the agent's head. */ fresh?: string };
const file = new StateFile<Record<string, Kept>>("chat-choices.json", () => ({}));

/** What he picked for how it thinks and answers, as a turn is given it; nothing picked = nothing in it. */
export function picksOf(bot: string, userId: string): { effort?: string; speed?: Speed } {
  const c = file.read()[chatKey(bot, userId, 0)] ?? {}, effort = c.effort === undefined ? (c.speed === "fast" ? "low" : null) : normalizeEffort(c.effort);
  const picks = { ...(effort ? { effort } : {}), ...(c.lane === "fast" || c.lane === "standard" ? { speed: c.lane } : {}) }, user = lookupByUserId(userId);
  return user && isOwner(user) ? picks : forOthers(picks);
}

export function choicesFor(bot: string, userId: string): ChatChoices {
  const c = file.read()[chatKey(bot, userId, 0)] ?? {};
  // A value this gateway does not know (a later version's) falls to the careful side, never to more freedom.
  const perm = c.perm === undefined ? "act" : PERMS.includes(c.perm) ? c.perm : "look";
  const { effort = "standard", speed = ownSpeed() } = picksOf(bot, userId);
  return { effort, speed, perm, where: c.where ?? "server" };
}

/** Does every step on this brain pass the ask list first? Claude's own hook always; the others once tried here. */
export const checked = (runtime: RuntimeId): boolean => runtime === "claude" || hookHolds(runtime);
/**
 * What the agent may do right now, worked out in this one place: the menus show it, the sandbox and the check go
 * by it, and so does Claude when it steps in for the brain that was picked. A brain whose check in front of each
 * step was not proven on this server asks first, whatever was once chosen for it.
 */
export function inForce(bot: string, userId: string): { perm: ChatChoices["perm"]; runtime: RuntimeId } {
  const { perm } = choicesFor(bot, userId), { runtime } = resolveBrain(bot, chatKey(bot, userId, 0)).brain;
  return { perm: perm === "act" && !checked(runtime) ? "ask" : perm, runtime };
}

export const freshFrom = (bot: string, userId: string): string => file.read()[chatKey(bot, userId, 0)]?.fresh ?? "";

export function sessionRoutes(on: Route, changed: (user: UserConfig, bot: string) => void, clear: (user: UserConfig, bot: string) => void, bots: () => string[]): void {
  const bot = (user: UserConfig, v: unknown): string => {
    if (typeof v !== "string" || !userCanAccessAgent(user, v)) throw new AppError(404, "Not found");
    return v;
  };
  const now = (b: string, userId: string): ChatChoices => ({ ...choicesFor(b, userId), perm: inForce(b, userId).perm });
  on("get", "/app/session", "user", ({ c, user }) => now(bot(user, c.req.query("bot")), user.userId));
  on("post", "/app/session", "user", ({ user, body }) => {
    const b = bot(user, body.bot);
    const patch: Kept = {};
    if (!isOwner(user) && (OWNERS_LEVELS.includes(String(body.effort)) || body.speed === "fast")) throw new AppError(403, "That one is only for the owner of this system.");
    if (body.effort !== undefined) {
      patch.effort = oneOf(body.effort, EFFORTS, "The effort");
      patch.speed = patch.effort === "low" ? "fast" : "standard";
    }
    if (body.speed !== undefined) patch.lane = oneOf(body.speed, SPEEDS, "The speed");
    if (body.perm !== undefined) patch.perm = oneOf(body.perm, PERMS, "What they may do");
    if (body.where !== undefined) {
      const at = str(body.where, "Where it runs", 40), place = placesFor(user).find((p) => p.id === at);
      if (at !== "server" && !place) throw new AppError(400, "Where it runs isn't one of the choices.");
      if (place && !place.ready) throw new AppError(409, `${place.label} does not answer right now. Wake it and try again.`);
      patch.where = at;
    }
    file.change((s) => void (s[chatKey(b, user.userId, 0)] = { ...s[chatKey(b, user.userId, 0)], ...patch }));
    changed(user, b);
    return now(b, user.userId);
  });
  // An answer being written ends by keeping its own session, so it is never cut from under it.
  on("post", "/app/session/fresh", "user", ({ user, body }) => {
    const list = body.bot === "all" ? bots().filter((b) => userCanAccessAgent(user, b)) : [bot(user, body.bot)], busy = new Set(liveTurnsFor(user.userId).map((t) => t.bot)), free = list.filter((b) => !busy.has(b));
    if (!free.length) throw new AppError(409, "An answer is being written right now. Try again when it is done.");
    const at = new Date().toISOString();
    for (const b of free) clear(user, b);
    file.change((s) => free.forEach((b) => void (s[chatKey(b, user.userId, 0)] = { ...s[chatKey(b, user.userId, 0)], fresh: at })));
    return { done: free, busy: list.filter((b) => busy.has(b)) };
  });
}
