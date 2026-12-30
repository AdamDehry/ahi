#!/usr/bin/env node
/**
 * passkey-window.mjs <file>: for the next 15 minutes the owner's first fingerprint (passkey) may be added in the app.
 *
 * The app cannot open this for itself: a session somebody else got hold of could then add a finger of its own. Being
 * able to write on this computer is the proof asked for (src/review/passkeys.ts). An agent runs it when the owner asks
 * from Settings, Approvals; the message says which file.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";

const file = process.argv[2] ?? "";
if (!isAbsolute(file) || !/^window-[\w.-]+\.json$/.test(basename(file))) {
  console.error("usage: passkey-window.mjs <the file named in the message>");
  process.exit(2);
}
const until = new Date(Date.now() + 15 * 60_000).toISOString();
mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
writeFileSync(`${file}.tmp`, JSON.stringify({ until }) + "\n", { mode: 0o600 });
renameSync(`${file}.tmp`, file);
console.log(`Open until ${until}. In Settings, Approvals: "Add this device".`);
