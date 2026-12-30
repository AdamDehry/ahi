/** A money page to test against: its own folder, a fresh key, a stand-in bank and a passkey made in software. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ReviewDesk } from "../../src/review/desk.js";
import { createKeyFile, VaultCipher } from "../../src/vault/crypto.js";
import { MockProvider } from "../../src/vault/providers/mock.js";
import { registerVaultRoutes, type VaultUser } from "../../src/vault/routes.js";
import { VaultStore } from "../../src/vault/store.js";
import type { Flag } from "../../src/vault/types.js";
import { SoftAuthenticator } from "./soft-authenticator.js";

const ORIGIN = "https://app.example.com", OWNER = "tok-owner-00000000000", SERVICE = "svc-vault-test-token-not-a-secret";
const USERS: Record<string, VaultUser> = { [OWNER]: { userId: "omer", name: "Omer", admin: true }, "tok-dana-0000000000": { userId: "dana", name: "Dana", admin: false } };

export type Fixture = Awaited<ReturnType<typeof makeVault>>;
export async function makeVault(name: string) {
  const root = mkdtempSync(join(tmpdir(), `vault-${name}-`)), cipher = new VaultCipher(createKeyFile(join(root, "key", "vault.key")));
  let now = new Date("2026-10-15T14:00:00Z");
  const clock = () => new Date(now), stores = new Map<string, VaultStore>();
  const storeFor = (id: string) => stores.get(id) ?? stores.set(id, new VaultStore(id, join(root, "business", id, "vault"), cipher, clock)).get(id)!;
  const provider = new MockProvider(), phone = new SoftAuthenticator(), posted: Flag[] = [];
  const desk = new ReviewDesk({
    root: join(root, "review"), now: clock, passkeys: { rpID: "example.com", rpName: "AHI", origins: [ORIGIN] }, foremanBuildsDir: null,
    deps: { postAsAgent: () => {}, announce: async () => true, saidAt: () => null, push: async () => "sent", notifyClients: () => {}, lastAgentTurnId: () => null, telegram: async () => {} },
  });
  desk.openEnrollment("omer", 15, "test");
  const o = await desk.passkeys.registrationOptions("omer", "Omer");
  if (!o.ok || !(await desk.passkeys.verifyRegistration("omer", phone.register(o.options, ORIGIN), "Phone")).ok) throw new Error("no passkey");
  let app = new Hono();
  /** What the server keeps in mind is gone, what is written down stays. */
  const restart = () => registerVaultRoutes((app = new Hono()), {
    resolveUser: (c) => USERS[c.req.header("x-ahi-token") ?? ""] ?? null, passkeys: desk.passkeys, provider, stores: storeFor, serviceToken: () => SERVICE, now: clock, owners: () => ["omer"],
    postNeedsYou: async (_u, f) => (posted.push(f), `rv-${posted.length}`), pdfToText: async () => "",
  });
  restart();
  const as = (token: string, extra: Record<string, string> = {}) => ({ "x-ahi-token": token, ...extra });
  const write = (path: string, body: unknown, token = OWNER, method = "POST", csrf = true) =>
    Promise.resolve(app.request(path, { method, headers: as(token, { "content-type": "application/json", ...(csrf ? { "x-ahi-vault": "1" } : {}) }), body: JSON.stringify(body) }));
  return {
    root, cipher, store: storeFor("omer"), provider, phone, posted, write, restart,
    get app() { return app; },
    get now() { return clock(); },
    setNow(d: Date) { now = new Date(d); },
    get: (path: string, token = OWNER) => Promise.resolve(app.request(path, { headers: as(token) })),
    svc: (path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => Promise.resolve(app.request(path, { method, headers: { authorization: `Bearer ${SERVICE}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })),
    async assertion(purpose: string, id?: string): Promise<unknown> {
      const r = await write("/app/vault/passkey/challenge", { purpose, id });
      if (r.status !== 200) throw new Error(`challenge ${r.status}: ${await r.text()}`);
      return phone.assert(((await r.json()) as { options: { challenge: string; rpId?: string } }).options, ORIGIN);
    },
    cleanup() { rmSync(root, { recursive: true, force: true }); },
  };
}
