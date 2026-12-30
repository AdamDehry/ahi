/** Switches that follow the person, not the device: GET /app/prefs, POST /app/prefs {key: value}. What is not in here is refused. */
import { AppError, StateFile, type Route } from "./kit.js";
import { elevenEngineConfigured } from "../voice/eleven/config.js";
import type { Prefs } from "./shapes.js";

export const PREFS: Prefs = { routineq: true, lockLeave: true, maskShare: true, wake: "", ring: true, selfclear: true, engine: "standard" };
const engines = ["standard", "second"];
const file = new StateFile<Record<string, Partial<Prefs>>>("prefs.json", () => ({}));
export const prefsOf = (userId: string): Prefs => ({ ...PREFS, ...file.read()[userId] });

export function prefRoutes(on: Route, changed: (userId: string) => void): void {
  on("get", "/app/prefs", "user", ({ user }) => prefsOf(user.userId));
  on("post", "/app/prefs", "user", ({ user, body }) => {
    for (const [k, v] of Object.entries(body)) if (!Object.hasOwn(PREFS, k) || typeof v !== typeof PREFS[k as keyof Prefs]) throw new AppError(400, "That setting isn't here.");
    if (body.wake !== undefined && !/^(?:\p{L}{3,20})?$/u.test(body.wake as string)) throw new AppError(400, "One word, letters only, at least three of them.");
    if (body.engine !== undefined && (!engines.includes(body.engine as string) || (body.engine === "second" && !elevenEngineConfigured()))) throw new AppError(409, "The second engine is not set up here.");
    file.change((s) => void (s[user.userId] = { ...s[user.userId], ...(body as Partial<Prefs>) }));
    changed(user.userId);
    return prefsOf(user.userId);
  });
}
