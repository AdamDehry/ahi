/**
 * Which app opens: the new one, or for two weeks after an update the one before it ("classic").
 *
 * A home that starts on this version only ever has the new app. A home that was in use before opens on the new
 * app too, and each person there can go back to the old screens until `until`; both read the same messages and
 * files, so nothing is lost either way. The first time each of them opens the new app it says what is new.
 *
 *   GET  /app/edition   {edition, classicUntil: when the old screens go, or null, whatsNew: say it now}
 *   POST /app/edition   {edition} or {seen: true}
 */
import { existsSync } from "node:fs";
import { AppError, StateFile, oneOf, type Route } from "./kit.js";
import { everTalked } from "../message-store.js";
import { cameFromEarlier } from "../update-gate.js";
import { loadUsers, type UserConfig } from "../users.js";

export type Edition = "classic" | "new";
export const CLASSIC_DAYS = 14;
interface EditionState {
  /** When the old screens stop being offered here. Null: this home never had them. */
  until: string | null;
  /** What each person picked. */
  users: Record<string, Edition>;
  /** Who used the old app and has not been told what is new yet. */
  tell: string[];
}

const file = new StateFile<EditionState>("edition.json", () => ({ until: null, users: {}, tell: [] }));

/**
 * Once, at the first start on this version, before anything is written: was this home in use before it? Setup's records
 * of the update say so; a server run without Setup has none, and there it is what was said here or what an earlier server left. Who talked before is
 * told what is new; where nobody did, whoever runs the place is.
 */
export function beginEdition(now = new Date(), users: UserConfig[] = loadUsers()): void {
  if (existsSync(file.path())) return;
  const talked = users.filter((u) => { try { return everTalked(u.userId); } catch { return true; } }), used = talked.length > 0 || cameFromEarlier();
  const before = (talked.length || !used ? talked : users.filter((u) => u.admin)).map((u) => u.userId);
  file.change((s) => Object.assign(s, { until: used ? new Date(now.getTime() + CLASSIC_DAYS * 86_400_000).toISOString() : null, tell: before }));
}

function read(): EditionState {
  try {
    return file.read();
  } catch (err) {
    console.error("[app] edition file unreadable, opening the new app:", (err as Error).message);
    return { until: null, users: {}, tell: [] };
  }
}
const classicUntil = (s: EditionState): string | null => (s.until && Date.parse(s.until) > Date.now() ? s.until : null);

export function editionFor(user: UserConfig, s: EditionState = read()): Edition {
  return classicUntil(s) && s.users[user.userId] === "classic" ? "classic" : "new";
}
const answer = (user: UserConfig, s: EditionState) => ({ edition: editionFor(user, s), classicUntil: classicUntil(s), whatsNew: s.tell.includes(user.userId) });

export function editionRoutes(on: Route): void {
  on("get", "/app/edition", "user", ({ user }) => answer(user, read()));
  on("post", "/app/edition", "user", ({ user, body }) => {
    if (body.seen === true) return file.change((s) => (s.tell = s.tell.filter((id) => id !== user.userId), answer(user, s)));
    const edition = oneOf(body.edition, ["classic", "new"] as const, "The app");
    return file.change((s) => {
      if (edition === "classic" && !classicUntil(s)) throw new AppError(409, "The old screens are no longer here. Everything in them is in the new app.");
      s.users[user.userId] = edition;
      return answer(user, s);
    });
  });
}
