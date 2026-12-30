/**
 * The name under this home's icon. It is "AHI" until the owner writes another, which tells two homes apart on one
 * phone, also where the phone paints every icon in one colour. It is only a name: which app it is does not change.
 *
 *   GET /app/install-name   {name}     POST {name}, by who runs the place; an empty one is "AHI" again
 */
import { AppError, StateFile, type Route } from "./kit.js";

const AHI = "AHI", LONGEST = 24;
const file = new StateFile<{ name: string }>("install-name.json", () => ({ name: "" }));
const name = (): string => file.read().name || AHI;

export function installNameRoutes(on: Route): void {
  on("get", "/app/install-name", "user", () => ({ name: name() }));
  on("post", "/app/install-name", "owner", ({ body }) => {
    const to = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : null;
    if (to === null || to.length > LONGEST || /[\p{C}<>]/u.test(to)) throw new AppError(400, "A short name, up to 24 letters.");
    file.change((s) => void (s.name = to));
    return { name: name() };
  });
}

/** The app's description as a browser reads it, with the owner's name in it. One that cannot be read is served as it is. */
export function named(manifest: string): string {
  try {
    const n = name();
    return n === AHI ? manifest : JSON.stringify({ ...(JSON.parse(manifest) as object), name: n, short_name: n });
  } catch (err) {
    console.error("[app] install name not used:", (err as Error).message);
    return manifest;
  }
}
