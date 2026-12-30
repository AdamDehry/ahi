/**
 * Which app opens on this device: the new one, or for a while after an update the one before it. The gateway decides (GET /app/edition) and the last
 * answer is kept, so the next start does not wait for it. No answer ever = the new one.
 */
import { reloadWhenNoCall, stays, type Stays } from "./releaseCheck";
import { within } from "./within";

export type Edition = "classic" | "new";
export const EDITION_KEY = "ahi-edition";
export interface EditionAnswer {
  edition: Edition;
  /** When the old screens go; null where there are none. */
  classicUntil: string | null;
  /** This person has not been told yet what is new. */
  whatsNew: boolean;
}

export function keptEdition(): Edition | null {
  try {
    const v = localStorage.getItem(EDITION_KEY);
    return v === "new" || v === "classic" ? v : null;
  } catch {
    return null;
  }
}
export function keepEdition(e: Edition): void {
  try {
    localStorage.setItem(EDITION_KEY, e);
  } catch {
    /* asked again next time */
  }
}
/** The gateway's answer, or null when it could not be reached or nobody is signed in. */
export async function askEdition(ms = 4000): Promise<EditionAnswer | null> {
  try {
    return await within(ms, async (signal) => {
      const r = await fetch("/app/edition", { cache: "no-store", signal });
      return r.ok ? ((await r.json()) as EditionAnswer) : null;
    });
  } catch {
    return null;
  }
}
/** Changes which app opens for this person, everywhere they are signed in, and opens it here. Null when it is on its way, else why not. */
export async function openEdition(edition: Edition, says: (why: Stays) => string): Promise<string | null> {
  const why = stays();
  if (why) return says(why);
  try {
    const r = await fetch("/app/edition", { method: "POST", headers: { "Content-Type": "application/json", "X-AHI-Review": "1" }, body: JSON.stringify({ edition }) });
    if (!r.ok) return ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "That did not work. Try again.";
  } catch {
    return "The server did not answer. Try again in a moment.";
  }
  keepEdition(edition);
  reloadWhenNoCall(() => location.reload()); // he may have started to talk while the server answered
  return null;
}
