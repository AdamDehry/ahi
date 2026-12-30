#!/usr/bin/env node
/**
 * A builder tells the app where its build can be looked at. It then opens in the panel beside the chat.
 *
 *   node scripts/build-preview.mjs <build-id> http://127.0.0.1:5471/ "The deal desk screen"
 *   node scripts/build-preview.mjs <build-id> --gone
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { onThisMachine, runsIn } from "./port-owner.mjs";
const [build, url, ...title] = process.argv.slice(2), root = process.env.REVIEW_FOREMAN_BUILDS_DIR || process.env.AHI_FOREMAN_BUILDS_DIR || join(homedir(), "AHI/AHI_OS/foreman/builds"), dir = join(root, build ?? "");
const no = (why) => { console.error(why); process.exit(1); };
// A folder of its own right inside the builds folder, by its real place: not "..", and no link to somewhere else.
if (!build || !/^[a-zA-Z0-9][\w.-]*$/.test(build) || !existsSync(dir) || dirname(realpathSync(dir)) !== realpathSync(root)) no("Name a build that exists: build-preview.mjs <build-id> <address> \"<title>\"");
// Written under a name nobody can have put a link at, and only if nothing is there; then put in place whole.
const file = join(dir, "preview.json"), put = (v) => {
  const next = join(dir, `.preview-${randomUUID()}.json`);
  try { writeFileSync(next, JSON.stringify(v), { flag: "wx" }); renameSync(next, file); } catch (e) { rmSync(next, { force: true }); throw e; }
};
if (url === "--gone") { put({ gone: true, at: new Date().toISOString() }); console.log("It is no longer offered."); process.exit(0); }
let u; try { u = new URL(url); } catch { no("That is not an address."); }
if (!/^https?:$/.test(u.protocol)) no("Only http and https addresses can be shown.");
// The gateway checks the same again each time it is opened: only this build's own page is ever shown.
if (!onThisMachine(u.hostname)) no("Give the address on this machine, like http://127.0.0.1:5471/.");
const work = (() => { try { return realpathSync(JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")).workdir); } catch { return null; } })();
if (!runsIn(Number(u.port || (u.protocol === "https:" ? 443 : 80)), [realpathSync(dir), ...(work ? [work] : [])])) no(`What answers at ${u.href} was not started in this build's own folder${work ? ` (${work})` : ""}. Start the page from there.`);
const r = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(4000) }).catch(() => null);
if (!r || r.status >= 500) no(`Nothing answers at ${u.href} yet. Start it first.`);
put({ url: u.href, title: title.join(" ").trim(), at: new Date().toISOString() });
console.log("It opens in the app now: Panel, Preview.");
