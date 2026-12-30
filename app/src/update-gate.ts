/**
 * The first start after an update. AHI Setup starts this server with AHI_UPDATE_PENDING=<that update's own id>, sees that
 * it answers, writes down that the update is done, and only then lets it go ("ahi:go"). Until that moment nothing comes in
 * from the owner: /health answers, everything else is refused, and no chat is read. So if the update cannot be recorded (a full disk), or
 * this version does not come up, putting the home back as it was costs nobody anything they said or did since
 * (onboarding/src/home-update.cjs). If Setup is gone before it lets us go, so are we.
 *
 * That holds only if no other server works on a home whose update is still open. So every server looks at the two records
 * Setup keeps of it, right after taking the lock and before opening anything, and leaves such a home to the AHI app. The
 * same version may be tried twice on one home: only the server of the very attempt that is open now may go on.
 */
import { readFileSync } from "fs";
import type { MiddlewareHandler } from "hono";
import { resolve } from "path";
import { renamedBefore } from "./agent-rename.js";
import { compareVersions } from "./claude-bin.js";
import { readLifeRecord } from "./lifecycle.js";
import { gatewayStateRoot } from "./multi-user-paths.js";

/** The release this server is (package.json, which AHI Setup compares; a review build's release.json names a branch). */
export const APP_VERSION: string | null = (() => {
  try {
    return JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
})();

const attempt = process.env.AHI_UPDATE_PENDING;
let waiting = !!attempt && !!process.send;
let open: () => void = () => {};
const opened = waiting ? new Promise<void>((resolve) => { open = resolve; }) : Promise.resolve();

if (waiting) {
  process.on("message", (m) => {
    if ((m as unknown) !== "ahi:go") return;
    waiting = false;
    open();
  });
  process.on("disconnect", () => {
    if (waiting) process.emit("SIGINT");
  });
}

/** One of Setup's records in this home's state folder; null = there is none. One that cannot be read is an error. */
function record(name: string): { version?: string; to?: string; phase?: string; attempt?: string } | null {
  let text: string;
  try {
    text = readFileSync(resolve(gatewayStateRoot(), name), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const value = JSON.parse(text);
  if (!value || typeof value !== "object") throw new Error(`${name} is damaged`);
  return value;
}

/**
 * Did a server run on this home before this one? Two records only a server writes say so: how the last one lived, by every
 * release at every start (lifecycle.ts), and the marker of the agent's new name, since 0.2.3. This server writes both too,
 * so it looks before that, once, as it starts (refuseHomeNotReadyOrExit).
 */
let ranBefore = false;
/** Was this home in use on an earlier version? Setup's records say so; one that cannot be read counts as yes, for a new home has none. A home run without Setup has no records: there it is what an earlier server left. */
export function cameFromEarlier(): boolean {
  try {
    const have = record("home-version.json"), update = record("update.json");
    if (!have && !update) return ranBefore;
    return (!!update && update.to === APP_VERSION && ["starting", "done"].includes(update.phase ?? "")) || (!!have?.version && !!APP_VERSION && compareVersions(have.version.split("-")[0], APP_VERSION.split("-")[0]) < 0);
  } catch {
    return true;
  }
}

/** Why this server may not open its home, or null. "Open" is what home-update.cjs stage() calls "recover". */
function notReady(): string | null {
  try {
    const have = record("home-version.json");
    const update = record("update.json");
    const open = !!update && have?.version !== update.to && ["migrating", "starting", "rolling-back"].includes(update.phase ?? "");
    if (waiting && open && update.phase === "starting" && update.to === APP_VERSION && update.attempt === attempt) return null; // the one it was started for
    if (open || waiting) return "an update of it is not finished";
    if (have?.version && APP_VERSION && compareVersions(have.version.split("-")[0], APP_VERSION.split("-")[0]) > 0) return `a newer AHI has used it (${have.version}, this is ${APP_VERSION})`;
    return null;
  } catch (err) {
    return `its update records cannot be read (${(err as Error).message})`;
  }
}

/** Call with the lock held, before any store is opened. AHI Setup knows this line (ahi-runtime.cjs exitReason). */
export function refuseHomeNotReadyOrExit(): void {
  const why = notReady();
  ranBefore = readLifeRecord() !== null || renamedBefore(gatewayStateRoot());
  if (!why) return;
  console.error(`[update] THIS HOME IS NOT READY: ${why}. Nothing was changed. Open the AHI app (the newest one): it puts this right and starts the server.`);
  process.exit(1);
}

export const updateWaiting = (): boolean => waiting;
/** Resolves when this server may take the owner's work: at once, except on the first start after an update. */
export const updateOpened = (): Promise<void> => opened;

export const updateGate: MiddlewareHandler = async (c, next) => {
  if (waiting && c.req.path !== "/health") return c.text("AHI is finishing an update. Try again in a moment.", 503);
  await next();
};
