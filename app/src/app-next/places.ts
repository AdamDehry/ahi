/**
 * Where work can run besides this computer: the owner's Mac, when AHI_MAC_ENV names a file with the way to
 * it over SSH (MAC_SSH_HOST, MAC_SSH_USER, MAC_SSH_KEY). Without that file the choice is not shown. The turn
 * itself always runs here; choosing the Mac tells the agent to do the file and command work there.
 */
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import type { UserConfig } from "../users.js";
import { isOwner } from "./kit.js";
import type { Place } from "./shapes.js";

const file = () => process.env.AHI_MAC_ENV ?? "";
const CHECK_MS = 30_000, ASLEEP_CHECK_MS = 1_000; // one that is asleep is asked again at the next look

function macHost(): { host: string; port: number } | null {
  try {
    const v = Object.fromEntries(readFileSync(file(), "utf8").split("\n").flatMap((l) => { const m = /^\s*(?:export\s+)?(MAC_SSH_\w+)=["']?([^"'\n]*)/.exec(l); return m ? [[m[1], m[2].trim()]] : []; }));
    return v.MAC_SSH_HOST && v.MAC_SSH_USER && v.MAC_SSH_KEY ? { host: v.MAC_SSH_HOST, port: Number(v.MAC_SSH_PORT) || 22 } : null;
  } catch {
    return null;
  }
}
let last: { at: number; up: boolean } = { at: 0, up: false };
let asking = false;
/** Whether the Mac answers. The menu shows the last answer at once and a fresh one follows it. */
function awake(to: { host: string; port: number }, then: () => void): boolean {
  if (Date.now() - last.at > (last.up ? CHECK_MS : ASLEEP_CHECK_MS) && !asking) {
    asking = true;
    const was = last.up, s = connect({ ...to, timeout: 2500 });
    const done = (up: boolean) => {
      if (!asking) return;
      asking = false;
      last = { at: Date.now(), up };
      s.destroy();
      if (up !== was) then();
    };
    s.once("connect", () => done(true)).once("error", () => done(false)).once("timeout", () => done(false));
  }
  return last.up;
}
export function placesFor(user: UserConfig, changed: () => void = () => {}): Place[] {
  const to = isOwner(user) ? macHost() : null;
  if (!to) return [];
  const up = awake(to, changed);
  return [{ id: "mac", label: "Your Mac", sub: up ? "Files and commands on the Mac, reached from the server. It has to stay awake." : "Asleep or away. It can be chosen once it answers.", ready: up }];
}
/** What the agent is told when the work belongs on the Mac. */
export const onMac = () => `Where it runs: their Mac. Do the file and command work of this request there over SSH, not on this computer. The way in is in ${file()} (MAC_SSH_HOST, MAC_SSH_USER, MAC_SSH_KEY). If the Mac does not answer, say so in one line and stop; do not do it here instead.`;
