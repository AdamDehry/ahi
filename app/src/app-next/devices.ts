/** Signed-in devices, a code for a new one, and signing in with a fingerprint. The keeping of it is ../devices.ts. */
import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { deviceOfKey, devicesOf, giveKey, letIn, newCode, seen, signOut, useCode, type Device } from "../devices.js";
import { dropDeviceSubscriptions, sendPushToUser } from "../push.js";
import type { PasskeyService } from "../review/passkeys.js";
import { loadUsers, lookupByToken, lookupByUserId, toPublic, type UserConfig } from "../users.js";
import { closeDevice } from "../websocket.js";
import { AppError, str, type Route } from "./kit.js";
import type { DeviceView } from "./shapes.js";

const COOKIE = { path: "/", httpOnly: true, secure: true, sameSite: "None" } as const, YEAR = 60 * 60 * 24 * 365;
const ua = (c: Context) => c.req.header("user-agent") ?? "";
const signIn = (c: Context, key: string) => setCookie(c, "ahi_token", key, { ...COOKIE, maxAge: 60 * 60 * 24 * 30 });
const mark = (c: Context, id: string) => setCookie(c, "ahi_device", id, { ...COOKIE, maxAge: YEAR });

/** The app opened on this browser (GET /ui/session): it gets its line in the list of devices. */
export function noteDevice(c: Context, user: UserConfig): void {
  const token = getCookie(c, "ahi_token");
  // Signed in by a header or a link: a program, not one of his browsers.
  if (!token || lookupByToken(token)?.userId !== user.userId) return;
  try {
    // A device's own key says which device it is, whatever became of the other cookie. Only the person's own
    // token is ever traded for a key.
    const own = deviceOfKey(token), cookie = getCookie(c, "ahi_device");
    let d = seen(own?.id ?? cookie, user.userId, ua(c));
    if (!d) d = letIn(user.userId, ua(c), "token", false).device;
    if (d.id !== cookie) mark(c, d.id);
    if (own) signIn(c, token); // a device in use stays signed in
    else if (process.env.APP_DEVICE_TOKENS === "on") signIn(c, giveKey(d.id));
  } catch (err) {
    console.error("[devices] not noted:", (err as Error).message);
  }
}
/** Signed in with the access token (POST /ui/login): a fresh device, like every other sign-in. One this browser had before may have been signed out from another one, and its mark would refuse the new sign-in too. */
export function tokenDevice(c: Context, user: UserConfig, token: string): void {
  const { device, key } = letIn(user.userId, ua(c), "token", process.env.APP_DEVICE_TOKENS === "on");
  signIn(c, key ?? token);
  mark(c, device.id);
}
/** It is out from here on: what it has open ends first. Its alerts are only cleaned up after that, and if they cannot be now, sending skips it and cleans up then. */
function endDevice(user: UserConfig, id: string): void {
  closeDevice(id, user.userId);
  dropDeviceSubscriptions(user.userId, id).catch((err) => console.error("[devices] alerts of a signed-out device not cleaned up yet:", (err as Error).message));
}
/** This browser signs out (POST /ui/logout). */
export function forgetDevice(c: Context, user: UserConfig | null): void {
  // Its own key says which device it is, whatever became of the other cookie.
  const id = deviceOfKey(getCookie(c, "ahi_token") ?? "")?.id ?? getCookie(c, "ahi_device");
  if (user && id && signOut(user.userId, id)) endDevice(user, id);
  setCookie(c, "ahi_device", "", { ...COOKIE, maxAge: 0 });
}
export const deviceOf = (c: Context): string | undefined => getCookie(c, "ahi_device");

/** The doors nobody is signed in at yet: a few tries each ten minutes from one address. */
const TRIES = 20, tries = new Map<string, { n: number; until: number }>();
function door(c: Context): void {
  if (c.req.header("x-ahi-review") !== "1") throw new AppError(403, "Missing header");
  const now = Date.now(), from = c.req.header("cf-connecting-ip") ?? "here";
  for (const [k, v] of tries) if (v.until < now) tries.delete(k);
  const t = tries.get(from) ?? { n: 0, until: now + 10 * 60_000 };
  tries.set(from, t);
  if (++t.n > TRIES) throw new AppError(429, "Too many tries. Wait ten minutes, or use your access token.");
}

export function deviceRoutes(app: Hono<any>, on: Route, passkeys: PasskeyService | null, changed: (userId: string) => void): void {
  const view = (c: Context, user: UserConfig): { devices: DeviceView[] } => ({
    devices: devicesOf(user.userId).map((d) => ({ id: d.id, name: d.name, kind: d.kind, made: d.made, seen: d.seen, here: d.id === getCookie(c, "ahi_device") })),
  });
  on("get", "/app/devices", "user", ({ c, user }) => view(c, user));
  on("post", "/app/devices/out", "user", async ({ c, user, body }) => {
    const d = signOut(user.userId, str(body.id, "The device", 60));
    if (!d) throw new AppError(404, "That device is already signed out.");
    endDevice(user, d.id);
    changed(user.userId);
    return view(c, user);
  });
  // Two things here outlive the device they were asked from: a code that lets another device in, and the key that lets
  // its owner back in when no device is left. Being signed in is not enough for either: it takes a fresh passkey check,
  // each asked for by its own name.
  const NO_PASSKEY = "It is shown here only after a passkey check, and you have no passkey yet.";
  const checked = async (user: UserConfig, purpose: string, webauthn: unknown): Promise<void> => {
    if (!passkeys?.count(user.userId)) throw new AppError(403, NO_PASSKEY, { code: "no-passkey" });
    const proof = await passkeys.verifyAssertion(user.userId, purpose, webauthn);
    if (!proof.ok) throw new AppError(403, proof.reason, { code: "fingerprint" });
  };
  const KEY_CHECK = "recovery-key", CODE_CHECK = "device-code";
  on("post", "/app/devices/code/challenge", "user", async ({ c, user }) => {
    c.header("Cache-Control", "no-store");
    return { options: passkeys?.count(user.userId) ? await passkeys.authOptions(user.userId, CODE_CHECK) : null };
  });
  on("post", "/app/devices/code", "user", async ({ c, user, body }) => {
    c.header("Cache-Control", "no-store");
    // Without a passkey there is nothing to check with. Either way every device is told when one is let in (welcome, below).
    if (passkeys?.count(user.userId)) await checked(user, CODE_CHECK, body.webauthn);
    return newCode(user.userId);
  });
  // Without a passkey the key is only in the owner's own folder.
  on("post", "/app/devices/key/challenge", "user", async ({ c, user }) => {
    c.header("Cache-Control", "no-store");
    if (!passkeys?.count(user.userId)) throw new AppError(409, NO_PASSKEY, { code: "no-passkey" });
    return { options: await passkeys.authOptions(user.userId, KEY_CHECK) };
  });
  on("post", "/app/devices/key", "user", async ({ c, user, body }) => {
    c.header("Cache-Control", "no-store");
    await checked(user, KEY_CHECK, body.webauthn);
    void sendPushToUser(user.userId, { title: "Your recovery key was shown", body: "Someone opened it with a passkey. If this was not you, signing that device out is not enough: change the key. Settings, Devices, Your recovery key says how.", url: "/#settings/set/devices", tag: "recovery-key", source: "connections", event: "attention", timeSensitive: true });
    return { key: user.token };
  });

  on("post", "/app/alerts/test", "user", async ({ user }) => {
    const r = await sendPushToUser(user.userId, { title: "This is what an alert looks like", body: "Tap it and the app opens on what it is about.", url: "/#settings/set/notifications", tag: "sample", onCall: "send" });
    if (r === "sent") return { sent: true };
    throw new AppError(409, r === "no-devices" ? "Turn on alerts on this device first." : r === "unconfigured" ? "Alerts are not set up on this server yet." : r === "quiet-hours" || r === "sacred" ? "It is quiet time now, so it is held and comes with the rest when that ends." : r === "disabled" ? "Alerts are switched off for all your devices." : "It could not be delivered. Turn alerts off and on again on this device.");
  });

  const open = (path: string, fn: (c: Context, body: Record<string, unknown>) => Promise<unknown>) =>
    app.post(path, async (c: Context) => {
      c.header("Cache-Control", "no-store");
      try {
        door(c);
        const text = await c.req.text();
        if (text.length > 16_384) throw new AppError(413, "That is too much at once.");
        const body = JSON.parse(text || "{}");
        return c.json((await fn(c, body && typeof body === "object" ? body : {})) as object);
      } catch (err) {
        if (err instanceof AppError) return c.json({ error: err.message }, err.status);
        if (!(err instanceof SyntaxError)) console.error(`[devices] ${path} failed:`, err);
        return c.json({ error: "That did not work. Use your access token this time." }, 400);
      }
    });
  const welcome = (c: Context, user: UserConfig, via: Device["via"], only?: "talk") => {
    const { device, key } = letIn(user.userId, ua(c), via, true, only);
    if (!only) {
      signIn(c, key!);
      mark(c, device.id);
    }
    changed(user.userId);
    void sendPushToUser(user.userId, { title: "A new device is signed in", body: `${device.name}. If this was not you, sign it out in Settings, under Devices.`, url: "/#settings/set/devices", tag: `device-${device.id}`, source: "connections", event: "attention", timeSensitive: true, onCall: "still" });
    return only ? { key, device: device.id, user: { name: user.name, userId: user.userId } } : { user: toPublic(user) };
  };
  open("/app/session/code", async (c, body) => {
    const user = lookupByUserId(useCode(str(body.code, "The code", 40)));
    if (!user) throw new AppError(403, "That code is used or too old. Make a new one on the other device.");
    return welcome(c, user, "code", body.for === "talk" ? "talk" : undefined);
  });
  if (!passkeys) return;
  open("/app/session/passkey/options", async () => {
    const ref = randomBytes(18).toString("base64url");
    return { ref, options: await passkeys.signInOptions(ref) };
  });
  open("/app/session/passkey", async (c, body) => {
    const r = await passkeys.verifySignIn(str(body.ref, "The request", 60), body.webauthn, loadUsers().map((u) => u.userId)), user = r.ok ? lookupByUserId(r.userId) : null;
    if (!user) throw new AppError(403, "That passkey is not known here. Use your access token this time.");
    return welcome(c, user, "fingerprint");
  });
}
