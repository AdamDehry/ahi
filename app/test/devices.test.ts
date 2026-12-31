// A device's own key opens the app until it is signed out; a code works once and not for long.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "devices-"));
process.env.AHI_GATEWAY_STATE_DIR = root;
process.env.AHI_USERS_FILE = join(root, "users.json");
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([{ token: "a".repeat(24), name: "Omer", telegramChatId: null, agents: [], admin: true }, { token: "b".repeat(24), name: "Dina", telegramChatId: null, agents: [] }]));
const d = await import("../src/devices.js"), { lookupByToken } = await import("../src/users.js");
const UA = "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36";

describe("devices", () => {
  after(() => rmSync(root, { recursive: true, force: true }));
  it("a device let in has a key of its own, kept only as a hash, that ends when it is signed out", () => {
    const { device, key } = d.letIn("omer", UA, "code", true);
    assert.equal(lookupByToken(key)?.userId, "omer");
    assert.equal(device.name, "Android phone, Chrome");
    assert.ok(!readFileSync(join(root, "app", "devices.json"), "utf8").includes(key!));
    assert.equal(d.signOut("dina", device.id), null, "not hers to sign out");
    assert.ok(d.signOut("omer", device.id));
    assert.equal(lookupByToken(key), null);
    assert.equal(d.isOut(device.id), true);
    assert.equal(d.devicesOf("omer").length, 0);
  });
  it("a device that holds the access token is refused by its id, and another person's cookie is not taken for his", () => {
    const { device, key } = d.letIn("omer", UA, "token", false);
    assert.equal(key, null);
    assert.equal(d.seen(device.id, "dina", UA), null);
    assert.equal(d.seen(device.id, "omer", UA)?.id, device.id);
    assert.equal(lookupByToken("a".repeat(24))?.userId, "omer", "the token itself still works");
    d.signOut("omer", device.id);
    assert.equal(d.isOut(device.id), true);
    assert.equal(d.isOut(undefined), false);
  });
  it("what a device is called goes by the key it holds, not by what it says it is", () => {
    const talks = "AHI-Talk/0.3.0 (Mac OS X)", name = (id: string) => d.devicesOf("omer").find((x) => x.id === id)?.name;
    /** The same device, not seen for so long that its name is written again. */
    const later = (id: string, ua: string) => {
      const real = Date.now;
      Date.now = () => real() + 3_600_000;
      try {
        d.seen(id, "omer", ua);
      } finally {
        Date.now = real;
      }
      return name(id);
    };
    const mac = d.letIn("omer", talks, "code", true, "talk").device.id, pc = d.letIn("omer", "AHI-Talk/0.3.0 (Windows)", "code", true, "talk").device.id, full = d.letIn("omer", talks, "code", true).device.id;
    assert.deepEqual([name(mac), name(pc), name(full)], ["Mac, hold to talk", "Windows PC, hold to talk", "Mac"]);
    assert.deepEqual([later(mac, UA), later(full, UA)], ["Computer, hold to talk", "Android phone, Chrome"], "a talk key never passes for a browser");
    for (const id of [mac, pc, full]) d.signOut("omer", id);
  });
  it("a code works once, for ten minutes, and a new one replaces the old", () => {
    const now = Date.now(), one = d.newCode("omer", now), two = d.newCode("omer", now);
    assert.equal(d.useCode(one.code, now), null);
    assert.equal(d.useCode(two.code.toLowerCase().replace("-", " "), now), "omer");
    assert.equal(d.useCode(two.code, now), null);
    const late = d.newCode("omer", now);
    assert.equal(d.useCode(late.code, now + 11 * 60_000), null);
    assert.equal(d.useCode("AAAA-AAAA"), null);
    // The one Setup opens the browser with: a minute, once, and the phone's code stays good beside it.
    const phone = d.newCode("omer", now), first = d.newCode("omer", now, true), here = d.newCode("omer", now, true);
    assert.equal(Date.parse(here.until) - now, 60_000);
    assert.deepEqual([d.useCode(first.code, now), d.useCode(here.code, now + 59_000), d.useCode(here.code, now)], [null, "omer", null]);
    assert.equal(d.useCode(d.newCode("omer", now, true).code, now + 61_000), null);
    assert.equal(d.useCode(phone.code, now + 9 * 60_000), "omer");
  });
  it("with keys on: the access token is traded once; a device's own key stays with its device, whatever happened to the other cookie", async () => {
    const { Hono } = await import("hono"), { noteDevice } = await import("../src/app-next/devices.js");
    process.env.APP_DEVICE_TOKENS = "on";
    const app = new Hono(), jar = (r: Response) => Object.fromEntries(r.headers.getSetCookie().map((x) => x.split(";")[0].split("=") as [string, string]));
    app.get("/", (c) => (noteDevice(c, lookupByToken(/ahi_token=([^;]+)/.exec(c.req.header("cookie")!)![1])!), c.text("")));
    const open = async (cookie: string) => jar(await app.request("/", { headers: { cookie, "user-agent": UA } })), n = d.devicesOf("omer").length;
    const first = await open(`ahi_token=${"a".repeat(24)}`);
    assert.match(first.ahi_token, /^ahd_/);
    assert.equal(d.devicesOf("omer").length, n + 1);
    const again = await open(`ahi_token=${first.ahi_token}`);
    assert.equal(again.ahi_token, first.ahi_token, "no new key");
    assert.equal(again.ahi_device, first.ahi_device, "told again which device it is");
    const other = d.letIn("omer", UA, "code", true);
    assert.equal((await open(`ahi_token=${first.ahi_token}; ahi_device=${other.device.id}`)).ahi_device, first.ahi_device, "the key decides, not the cookie");
    assert.equal(d.devicesOf("omer").length, n + 2);
    d.signOut("omer", first.ahi_device);
    assert.equal(lookupByToken(first.ahi_token), null, "signing it out ends the only key it has");
    delete process.env.APP_DEVICE_TOKENS;
  });
  it("the recovery key and a code for another device take a fresh passkey check: a signed-in device alone gets neither, and an owner without a passkey is told where it is", async () => {
    const { Hono } = await import("hono"), { createHash, generateKeyPairSync, sign } = await import("node:crypto");
    const { deviceRoutes } = await import("../src/app-next/devices.js"), { router } = await import("../src/app-next/kit.js"), { PasskeyService } = await import("../src/review/passkeys.js");
    const RP = "ahi.example.com", origin = `https://${RP}`, svc = new PasskeyService(root, { rpID: RP, rpName: "AHI", origins: [origin] }), app = new Hono();
    deviceRoutes(app, router(app, (c) => lookupByToken(c.req.header("x-token"))), svc, () => {});
    const KEY = "a".repeat(24), { key } = d.letIn("omer", UA, "code", true), said: string[] = [];
    const ask = async (path: string, body: object = {}, as = key!, what = "key") => {
      const r = await app.request(`/app/devices/${what}${path}`, { method: "POST", headers: { "x-token": as, "x-ahi-review": "1", "content-type": "application/json" }, body: JSON.stringify(body) }), text = await r.text();
      said.push(text);
      return { status: r.status, ...(JSON.parse(text) as { code?: string; key?: string; options?: { challenge: string } }) };
    };
    // No passkey: no key, whatever is sent.
    assert.deepEqual([(await ask("/challenge")).status, (await ask("/challenge")).code], [409, "no-passkey"]);
    for (const body of [{}, { webauthn: true }, { webauthn: { ok: true } }]) assert.deepEqual([(await ask("", body)).status, (await ask("", body)).code], [403, "no-passkey"]);
    // A code for another device works as it always did, and it is one that opens.
    assert.deepEqual(await ask("/challenge", {}, key!, "code"), { status: 200, options: null }, "nothing to ask for");
    const free = (await ask("", {}, key!, "code")) as { status: number; code?: string };
    assert.equal(free.status, 200);
    assert.equal(d.useCode(free.code!), "omer");
    // Omer adds one. The check here is the real one, over a real signature.
    const b64 = (x: Buffer | string) => Buffer.from(x).toString("base64url"), sha = (x: Buffer | string) => createHash("sha256").update(x).digest();
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), jwk = publicKey.export({ format: "jwk" }), id = b64("omers-phone");
    const cose = Buffer.concat([Buffer.from("a5010203262001215820", "hex"), Buffer.from(jwk.x!, "base64url"), Buffer.from("225820", "hex"), Buffer.from(jwk.y!, "base64url")]);
    mkdirSync(join(root, "passkeys"), { recursive: true });
    writeFileSync(join(root, "passkeys", "omer.json"), JSON.stringify({ webauthn_user_id: b64("omer"), credentials: [{ id, public_key: b64(cose), counter: 0, transports: ["internal"], device_type: "singleDevice", backed_up: false, label: "Phone", created: new Date().toISOString(), last_used: null }] }));
    let n = 0;
    const finger = (challenge: string, from = origin) => {
      const client = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: from })), data = Buffer.concat([sha(RP), Buffer.from([5]), Buffer.from([0, 0, 0, ++n])]);
      return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(sign("sha256", Buffer.concat([data, sha(client)]), privateKey)) } };
    };
    const challenge = async () => (await ask("/challenge")).options!.challenge;
    assert.deepEqual([(await ask("")).status, (await ask("")).code], [403, "fingerprint"], "signed in, and that is not enough");
    assert.equal((await ask("", { webauthn: finger("bWFkZS11cA") })).status, 403, "never asked for");
    await challenge();
    assert.equal((await ask("", { webauthn: finger("bWFkZS11cA") })).status, 403, "over another challenge");
    assert.equal((await ask("", { webauthn: finger(await challenge(), "https://elsewhere.example") })).status, 403, "from another site");
    const other = (await svc.authOptions("omer", "something-else")).challenge;
    assert.equal((await ask("", { webauthn: finger(other) })).status, 403, "given for something else");
    assert.ok(!said.some((t) => t.includes(KEY)), "not one refusal carries it");
    const proof = finger(await challenge());
    assert.equal((await ask("", { webauthn: proof }, "b".repeat(24))).status, 403, "another person's");
    assert.deepEqual(await ask("", { webauthn: proof }), { status: 200, key: KEY });
    assert.equal((await ask("", { webauthn: proof })).status, 403, "the same check does not open it twice");
    // From now on a code for another device takes one too, asked for by its own name.
    const forCode = async () => (await ask("/challenge", {}, key!, "code")).options!.challenge, code = async (body: object, as = key!) => (await ask("", body, as, "code")) as { status: number; code?: string; until?: string };
    for (const body of [{}, { webauthn: true }, { webauthn: proof }, { webauthn: finger(await challenge()) }]) assert.deepEqual([(await code(body)).status, (await code(body)).code, (await code(body)).until], [403, "fingerprint", undefined]);
    assert.equal((await ask("", { webauthn: finger(await forCode()) })).status, 403, "and one given for a code does not show the key");
    const mine = finger(await forCode());
    assert.equal(d.useCode((await code({ webauthn: mine })).code!), "omer");
    assert.equal((await code({ webauthn: mine })).status, 403, "one check, one code");
  });
  it("a made-up key opens nothing", () => {
    assert.equal(lookupByToken("ahd_nope"), null);
    assert.equal(lookupByToken(""), null);
  });
});
