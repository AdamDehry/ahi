/** What this server says and does for somebody who is not signed in, and for whoever is. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { registerVaultRoutes } from "../src/vault/routes.js";
import { vaultAgentHint } from "../src/vault/hint.js";
import { fromHere, healthFor, voiceUpload } from "../src/open-doors.js";

const full = { ok: false, status: "degraded", version: "0.3.0", home: "abc", calls: 1, degraded: [{ reason: "x", detail: "/home/someone" }], bots: [{ name: "michael" }], uptime: 5 };
const user = (o: object = {}) => ({ userId: "omer", name: "Omer", admin: true, agents: ["michael"], telegramChatId: 7, ...o }) as any;
const ask = async (who: any, from: string, headers: Record<string, string> = {}) => {
  const app = new Hono();
  app.get("/", (c) => c.json({ here: fromHere(c), h: healthFor(c, who, () => full, () => "proof") }));
  return (await (await app.request("/", { headers: { host: "127.0.0.1:18789", ...headers } }, { incoming: { socket: { remoteAddress: from } } })).json()) as any;
};

test("health: a stranger hears that it runs and which release; Setup on this computer what it checks; an admin all of it", async () => {
  const little = { ok: false, status: "degraded", version: "0.3.0" };
  assert.deepEqual((await ask(null, "203.0.113.5")).h, little);
  assert.deepEqual((await ask(user({ admin: false }), "203.0.113.5")).h, little);
  assert.deepEqual((await ask(null, "127.0.0.1")).h, { ...little, home: "abc", calls: 1, proof: "proof" });
  for (const h of [{ "x-forwarded-for": "203.0.113.5" }, { "cf-connecting-ip": "203.0.113.5" }, { via: "1.1 Caddy" }, { forwarded: "for=x" }, { "x-real-ip": "1.2.3.4" }, { host: "ahi.example.com" }]) assert.deepEqual((await ask(null, "127.0.0.1", h as any)).h, little, JSON.stringify(h));
  assert.equal((await ask(null, "::1", { host: "localhost:18789" })).here, true);
  assert.equal((await ask(user(), "203.0.113.5")).h.degraded.length, 1);
});

test("a voice recording goes only to the chat of whoever is signed in, through an agent that is theirs", async () => {
  const sent: any[] = [], was = globalThis.fetch;
  globalThis.fetch = (async (url: string, o: any) => (sent.push([url, o.body.get("chat_id")]), Response.json({ ok: true, result: { message_id: 1 } }))) as any;
  const post = async (who: any, q: string, headers = {}) => {
    const app = new Hono();
    app.post("/voice-upload", (c) => voiceUpload(c, who, [{ config: { name: "michael", token: "T" } }, { config: { name: "zali", token: "Z" } }] as any));
    return (await app.request(`/voice-upload?${q}`, { method: "POST", body: "QUFB".repeat(40), headers })).status;
  };
  assert.equal(await post(null, "bot=michael&chat_id=7"), 401);
  assert.equal(await post(user(), "bot=michael&chat_id=8"), 403);
  assert.equal(await post(user({ telegramChatId: null }), "bot=michael"), 403);
  assert.equal(await post(user(), "bot=zali"), 404);
  assert.equal(await post(user(), "bot=michael", { "sec-fetch-site": "cross-site" }), 403);
  assert.deepEqual(sent, []);
  assert.equal(await post(user(), "bot=michael&chat_id=7"), 200);
  assert.equal(await post(user(), "bot=michael"), 200);
  assert.deepEqual(sent.map((x) => x[1]), ["7", "7"]);
  globalThis.fetch = was;
});

test("the vault's service road: with one owner as ever, with two it is closed and no agent hears of the tool", async () => {
  const read: string[] = [];
  const road = async (owners: string[], path: string, method = "GET") => {
    const app = new Hono();
    registerVaultRoutes(app, { owners: () => owners, serviceToken: () => "S", stores: (u: string) => (read.push(u), { read: () => { throw new Error("read"); } }) } as any);
    return (await app.request(path, { method, headers: { authorization: "Bearer S", "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) })).status;
  };
  for (const [p, m] of [["picture"], ["summary"], ["plan"], ["flags"], ["goal"], ["suggest", "POST"], ["refresh", "POST"], ["say", "POST"]]) assert.equal(await road(["omer", "dina"], `/api/vault/${p}`, m), 403, p);
  assert.deepEqual(read, []);
  await road(["omer"], "/api/vault/picture");
  assert.deepEqual(read, ["omer"]);
  const hint = (owners: string, who: string) => vaultAgentHint("michael", who, "Omer", { VAULT_OWNERS: owners, VAULT_SERVICE_TOKEN: "S" } as any);
  assert.match(hint("omer", "omer"), /VAULT/);
  assert.deepEqual([hint("omer,dina", "omer"), hint("omer,dina", "dina")], ["", ""]);
});
