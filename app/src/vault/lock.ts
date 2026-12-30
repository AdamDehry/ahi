/**
 * The app's lock on the vault: a marker beside the ledger, so it survives a restart. It locks the app only;
 * Michael's own reads are not touched. The new app opens it with a lease: left alone for that long it locks by
 * itself, so a phone that died with Money open does not leave it open.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const marker = (root: string) => join(root, "app-locked"), lease = (root: string) => join(root, "app-lease");
const LEASE_MS = 15 * 60_000;

export function lockApp(root: string, at: Date): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(marker(root), `${at.toISOString()}\n`, { mode: 0o600 });
  rmSync(lease(root), { force: true });
}
export function openApp(root: string, at: Date, leased: boolean): void {
  if (leased) writeFileSync(lease(root), String(at.getTime()), { mode: 0o600 });
  else rmSync(lease(root), { force: true });
  rmSync(marker(root), { force: true });
}
/** Asking renews the lease, unless `look` only wants to know. */
export function appLocked(root: string, at: Date, look = false): boolean {
  if (existsSync(marker(root))) return true;
  if (!existsSync(lease(root))) return false;
  const used = Number(readFileSync(lease(root), "utf8")) || 0;
  if (at.getTime() - used > LEASE_MS) {
    lockApp(root, at);
    return true;
  }
  if (!look && at.getTime() - used > 5000) writeFileSync(lease(root), String(at.getTime()), { mode: 0o600 });
  return false;
}
