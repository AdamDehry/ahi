/**
 * Vault — production wiring. installVault() never throws: a bad env or a
 * missing key leaves the gateway booting without the vault (its routes
 * answer 503 "locked" or 404), never down.
 */
import { sendPushToUser } from "../push.js";
import type { Context, Hono } from "hono";
import { resolve } from "node:path";
import type { ReviewDesk } from "../review/desk.js";
import { registerVaultRoutes, type VaultUser } from "./routes.js";
import { VaultStore, vaultRoot } from "./store.js";
import { VaultCipher, defaultKeyPath } from "./crypto.js";
import { providerFromEnv } from "./providers/index.js";
import type { Flag } from "./types.js";
import { vaultOwners } from "./hint.js";

/**
 * A starting sheet, only where one is set up: VAULT_SEED_PATH, for the one person in VAULT_SEED_OWNER. That name may
 * be left out where a single person has a vault.
 */
export function seedPathFor(userId: string, env: NodeJS.ProcessEnv = process.env, owners: string[] = vaultOwners()): string | null {
  const path = env.VAULT_SEED_PATH?.trim(), whose = env.VAULT_SEED_OWNER?.trim() || (owners.length === 1 ? owners[0] : null);
  return path && whose === userId ? resolve(path) : null;
}

export function installVault(app: Hono<any>, resolveUser: (c: Context) => VaultUser | null, reviewDesk: ReviewDesk | null): boolean {
  try {
    const cipher = new VaultCipher(defaultKeyPath());
    const stores = new Map<string, VaultStore>();
    const provider = providerFromEnv();
    registerVaultRoutes(app, {
      resolveUser,
      passkeys: reviewDesk?.passkeys ?? null,
      provider,
      stores: (userId) => stores.get(userId) ?? stores.set(userId, new VaultStore(userId, vaultRoot(userId), cipher)).get(userId)!,
      seedPath: (userId) => seedPathFor(userId),
      postNeedsYou: reviewDesk
        ? async (userId: string, flag: Flag) => {
            if (flag.kind === "needs_relink") void sendPushToUser(userId, { title: flag.title, body: "Its figures stay as they were until you do.", url: "/#money", tag: `bank-${flag.id}`, source: "vault", event: "connection" });
            const r = await reviewDesk.create(
              { lane: "YELLOW", desk: "Finance", title: flag.title, brief: `## What\n${flag.detail}\n\n## Why\nThe check of your accounts raised it.\n\n## Risk\nNone from acknowledging${flag.key.startsWith("left:") ? "." : "; the figure stands until a feed or a statement replaces it."}`, owner: userId, ref: `vault:${flag.id}` },
              "vault",
            );
            return r.ok ? r.item.id : null;
          }
        : undefined,
      needsOver: (userId, flagIds) => reviewDesk?.over(userId, flagIds.map((id) => `vault:${id}`), "settled by itself"),
    });
    console.log(`[vault] installed: provider=${provider.id}${provider.configured() ? "" : " (not configured)"} key=${cipher.locked ? "MISSING (vault locked)" : "ok"} passkeys=${reviewDesk ? "review-desk" : "none (connect/reveal refuse)"}`);
    return true;
  } catch (err) {
    console.error(`[vault] NOT installed: ${(err as Error).message}`);
    return false;
  }
}
