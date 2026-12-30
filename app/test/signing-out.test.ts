/** One sign-out: everything open on that device ends with it, in every tab, and it is only called done when the server said so. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { WebSocket } from "ws";

const root = mkdtempSync(join(tmpdir(), "out-")), A = "a".repeat(24);
Object.assign(process.env, { AHI_GATEWAY_STATE_DIR: root, AHI_GATEWAY_BUSINESS_DIR: join(root, "business"), AHI_USERS_FILE: join(root, "users.json") });
writeFileSync(join(root, "users.json"), JSON.stringify([{ token: A, name: "Omer", telegramChatId: null, agents: ["michael"], admin: true }]));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

const kept = new Map<string, string>(), heard = new Map<string, Array<(e: unknown) => void>>();
const on = (name: string, fn: (e: unknown) => void) => void heard.set(name, [...(heard.get(name) ?? []), fn]);
const tell = (name: string, e: unknown = {}) => heard.get(name)?.forEach((fn) => fn(e));
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; } },
  window: { addEventListener: on, removeEventListener() {}, matchMedia: () => ({ matches: false }) }, addEventListener: on, document: { addEventListener: on, visibilityState: "visible" },
});
globalThis.navigator ??= {} as Navigator;

const { Hono } = await import("hono"), push = await import("../src/push.js"), { deviceRoutes } = await import("../src/app-next/devices.js"), { router } = await import("../src/app-next/kit.js"), { lookupByUserId } = await import("../src/users.js");
const { devicesOf, letIn, signOut } = await import("../src/devices.js"), { handleUpgrade, joinDevice, signedInOn } = await import("../src/websocket.js"), { Live } = await import("../src/browser/live.js"), { createDashboard } = await import("../src/dashboard.js"), { registerMedia } = await import("../src/media-store.js");

describe("signing out at the server", () => {
  const dash = createDashboard([{ config: { name: "michael", label: "Michael" } } as never], { userIdentityMap: {} } as never), server = createServer(), open: WebSocket[] = [];
  const live = new Live({ may: () => true, user: () => null, who: signedInOn, join: joinDevice, names: [] });
  let at = "";
  server.on("upgrade", (q, s, head) => (q.url!.startsWith("/app/live") ? void live.upgrade(q, s as Socket, head) : handleUpgrade(q, s as Socket, head)));
  before(async () => { await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok)); at = `127.0.0.1:${(server.address() as AddressInfo).port}`; });
  after(() => { for (const w of open) w.terminate(); server.close(); });
  const dial = (path: string, Cookie: string) => new Promise<WebSocket>((ok, no) => { const ws = new WebSocket(`ws://${at}${path}`, { headers: { Cookie, Origin: `http://${at}` } }); open.push(ws); ws.on("open", () => ok(ws)); ws.on("error", no); });
  const gone = (ws: WebSocket) => new Promise<number>((ok) => (ws.readyState === 3 ? ok(-1) : (ws.once("close", (c) => ok(c)), setTimeout(() => ok(0), 1500).unref())));

  it("every line this device has open ends with it, another device's stay, and what the browser kept is cleared", async () => {
    const mine = letIn("omer", "Chrome/141.0", "code", true), other = letIn("omer", "Firefox/140.0", "code", true), cookie = `ahi_token=${mine.key}`;
    const [tab, second, page, elsewhere, unnamed] = await Promise.all([dial("/ui/ws", cookie), dial("/ui/ws", `${cookie}; ahi_device=${mine.device.id}`), dial("/app/live?tab=x", cookie), dial("/ui/ws", `ahi_token=${other.key}`), dial("/ui/ws", `ahi_token=${A}`)]);
    const ends = Promise.all([tab, second, page, unnamed].map(gone));
    // The other cookie names another device of theirs: the key decides which one goes.
    const r = await dash.request("/ui/logout", { method: "POST", headers: { cookie: `${cookie}; ahi_device=${other.device.id}` } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("clear-site-data"), '"cache"');
    assert.deepEqual(await ends, [4401, 4401, 4401, 4401], "one that was open before it had its line in the list asks again too");
    assert.equal(elsewhere.readyState, 1);
    assert.equal((await dash.request("/ui/session", { headers: { cookie } })).status, 401);
  });
});

describe("signing another device out", () => {
  const dash = createDashboard([{ config: { name: "michael", label: "Michael" } } as never], { userIdentityMap: {} } as never);
  const pushFile = join(root, "push", "omer.json"), sub = (n: string) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: "x", auth: "y" } });
  it("its lines end also when its alerts cannot be cleaned up, and it gets none from then on", async () => {
    const server = createServer(), app = new Hono();
    server.on("upgrade", (q, s, head) => handleUpgrade(q, s as Socket, head));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    deviceRoutes(app, router(app, () => lookupByUserId("omer")), null, () => {});
    server.unref();
    const far = letIn("omer", "Chrome/141.0", "code", true), here = letIn("omer", "Firefox/140.0", "code", true);
    await push.addSubscription("omer", sub("far"), "", far.device.id);
    await push.addSubscription("omer", sub("here"), "", here.device.id);
    const good = readFileSync(pushFile, "utf8"), ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ui/ws`, { headers: { Cookie: `ahi_token=${far.key}` } });
    await new Promise((ok) => ws.once("open", ok));
    writeFileSync(pushFile, "{ half");
    const closed = new Promise<number>((ok) => (ws.once("close", ok), setTimeout(() => ok(0), 1500)));
    const r = await app.request("/app/devices/out", { method: "POST", headers: { "x-ahi-review": "1", "content-type": "application/json" }, body: JSON.stringify({ id: far.device.id }) });
    assert.equal(r.status, 200);
    assert.equal(await closed, 4401);
    writeFileSync(pushFile, good);
    assert.equal(push.getPushSettings("omer").deviceCount, 1, "readable again: it is still none of theirs");
    server.close();
  });
  it("signed out from elsewhere and back with the access token: a fresh device, and it works", async () => {
    const jar = (r: Response) => r.headers.getSetCookie().map((x) => x.split(";")[0]).join("; "), first = letIn("omer", "Chrome/141.0", "token", false);
    signOut("omer", first.device.id);
    const r = await dash.request("/ui/login", { method: "POST", headers: { "content-type": "application/json", cookie: `ahi_token=${A}; ahi_device=${first.device.id}` }, body: JSON.stringify({ token: A }) });
    const cookie = jar(r), id = /ahi_device=([^;]+)/.exec(cookie)![1];
    assert.notEqual(id, first.device.id);
    assert.equal((await dash.request("/ui/session", { headers: { cookie } })).status, 200);
    assert.ok(devicesOf("omer").some((d) => d.id === id), "the browser room knows it at once, without a reload");
    assert.equal(devicesOf("omer").filter((d) => d.via === "token").length, 1, "and it is one device, not two");
  });
});

describe("private media in the browser", () => {
  const dash = createDashboard([{ config: { name: "michael", label: "Michael" } } as never], { userIdentityMap: {} } as never);
  it("may be kept, and is asked for each time it is shown: the same one is not sent twice, and nobody signed out gets it", async () => {
    const dir = join(root, "business", "omer", "media"), file = join(dir, "talk.mp3");
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, "0123456789");
    const { id } = await registerMedia({ userId: "omer", bot: "michael", source: "ui-upload", type: "audio", filePath: file, mime: "audio/mpeg" });
    const get = (h: Record<string, string> = {}) => dash.request(`/ui/media/${id}`, { headers: { cookie: `ahi_token=${A}`, ...h } });
    const first = await get(), tag = first.headers.get("etag")!;
    assert.deepEqual([first.status, await first.text(), first.headers.get("cache-control")], [200, "0123456789", "private, no-cache"]);
    assert.equal((await get({ "if-none-match": `W/${tag}` })).status, 304);
    assert.equal((await dash.request(`/ui/media/${id}`, { headers: { "if-none-match": tag } })).status, 401);
    assert.equal(await (await get({ range: "bytes=5-", "if-range": tag })).text(), "56789");
    writeFileSync(file, "abcdefghijk");
    assert.equal(await (await get({ range: "bytes=5-", "if-range": tag })).text(), "abcdefghijk", "never the start of one file and the end of another");
    assert.equal((await get({ "if-none-match": tag })).status, 200);
  });
});

describe("signing out in the app", async () => {
  const store = await import("../web/src/store.js"), s = await import("../web/src/lib/session.js"), o = await import("../web/src/lib/signed-out.js"), { saveSnapshot, loadSnapshot } = await import("../web/src/lib/cache.js");
  const OMER = { userId: "omer", name: "Omer", agents: ["michael"] } as never, SNAP = "ahi-web-snapshot-v1", wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
  let up = true, signedIn = true;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    if (!up) throw new TypeError("no line");
    if (url === "/ui/logout") signedIn = false;
    if (url === "/ui/session") return signedIn ? Response.json({ user: OMER }) : new Response(null, { status: 401 });
    return Response.json({ ok: true });
  }) as typeof fetch;
  s.hearSignOut();
  const who = () => store.getState().user?.userId ?? null;
  beforeEach(() => { up = signedIn = true; asked.length = 0; store.actions.loggedIn(OMER); });

  it("the server did not answer: the device is locked, a new start does not bring them back, and the sign-out comes first once there is a line", async () => {
    up = false;
    s.signOut();
    assert.equal(who(), null, "locked at once");
    await wait();
    assert.equal(o.outWaits(), true, "and not called done");
    await s.checkSession();
    assert.equal(who(), null);
    kept.set(SNAP, JSON.stringify({ user: OMER, threads: {} }));
    assert.equal(loadSnapshot(), null, "what a tab still wrote opens for nobody");
    up = true;
    asked.length = 0;
    await s.checkSession();
    assert.deepEqual(asked, ["/ui/logout", "/ui/session"], "first the sign-out, then who is here");
    assert.deepEqual([who(), o.outWaits(), signedIn], [null, false, false]);
  });
  it("the server says no: that is not done either", async () => {
    const was = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 500 })) as typeof fetch;
    s.signOut();
    await wait();
    globalThis.fetch = was;
    assert.equal(o.outWaits(), true);
    await s.finishSignOut();
    assert.equal(o.outWaits(), false);
  });
  it("signed out on another tab: this one lets go and writes nothing of theirs back", async () => {
    kept.delete(SNAP);
    saveSnapshot({ ...store.getState(), drafts: { michael: "what they were writing" } });
    kept.set(o.OUT_KEY, JSON.stringify({ at: Date.now() + 5, done: true })); // before this tab has heard of it
    await wait(600);
    assert.equal(kept.has(SNAP), false);
    tell("storage", { key: o.OUT_KEY });
    assert.equal(who(), null);
    signedIn = true; // and in again, there
    await s.checkSession();
    assert.equal(who(), "omer");
    tell("focus");
    assert.equal(who(), "omer", "that sign-out is over");
  });
  it("nothing can be stored: the server is asked all the same, the other tabs hear it, and it is written down once there is room", async () => {
    s.signOut();
    await wait();
    store.actions.loggedIn(OMER);
    asked.length = 0;
    const other = new BroadcastChannel(o.OUT_KEY), heard: any[] = [], set = localStorage.setItem;
    other.onmessage = (e) => heard.push((e as MessageEvent).data);
    let full = true;
    (localStorage as any).setItem = (k: string, v: string) => { if (full && kept.has(SNAP)) throw new Error("full"); set(k, v); };
    kept.set(SNAP, "x".repeat(50));
    s.signOut();
    await wait(50);
    assert.ok(asked.includes("/ui/logout"), "the old mark, done, does not stand for this one");
    assert.equal(heard[0]?.done, false);
    assert.equal(JSON.parse(kept.get(o.OUT_KEY)!).at, heard[0].at, "kept, now that their things are off the device");
    full = false;
    // And the other way: another tab says so, with nothing in storage.
    signedIn = true;
    store.actions.loggedIn(OMER);
    other.postMessage({ at: Date.now() + 1000, done: false });
    await wait(50);
    assert.equal(who(), null);
    other.close();
    (localStorage as any).setItem = set;
    await s.finishSignOut();
  });
  it("a tab that slept through a sign-out and a new sign-in lets go of its own, not of what was written since", async () => {
    const DRAFT = "ahi-draft-v1:omer:michael", since = String(Number(kept.get("ahi-signed-in")) + 5);
    kept.set("ahi-signed-in", since); // on another tab: out, in again, and a draft
    kept.set(o.OUT_KEY, JSON.stringify({ at: o.lastOut() + 5, done: true }));
    kept.set(DRAFT, '{"text":"half a thought"}');
    kept.set(SNAP, JSON.stringify({ user: OMER, threads: {} }));
    tell("focus");
    assert.equal(who(), null);
    assert.ok(kept.has(DRAFT) && kept.has(SNAP));
    await s.checkSession();
    assert.equal(who(), "omer");
    s.signOut();
    assert.ok(!kept.has(DRAFT) && !kept.has(SNAP), "a sign-out asked for clears what is kept");
    await wait();
  });
  it("the sign-in could not be written down: a tab that wakes leaves what is kept alone, and who signs out here still takes it along", async () => {
    const DRAFT = "ahi-draft-v1:omer:michael", set = localStorage.setItem, put = () => { kept.set(DRAFT, '{"text":"half a thought"}'); kept.set(SNAP, JSON.stringify({ user: OMER, threads: {} })); };
    // The other tab: out and in again with no room for the mark, and room later for a draft.
    const { cameIn } = (await import("../web/src/lib/signed-out.js?other" as string)) as typeof o;
    (localStorage as any).setItem = () => { throw new Error("full"); };
    cameIn(true);
    (localStorage as any).setItem = set;
    kept.set(o.OUT_KEY, JSON.stringify({ at: o.lastOut() + 5, done: true }));
    put();
    tell("focus");
    assert.equal(who(), null);
    assert.ok(kept.has(DRAFT) && kept.has(SNAP), "not this tab's to clear");
    await s.checkSession();
    assert.equal(who(), "omer");
    s.signOut();
    assert.ok(!kept.has(DRAFT) && !kept.has(SNAP));
    await wait();
    // Signed out from elsewhere: the server says that nobody is signed in here.
    (localStorage as any).setItem = (k: string, v: string) => { if (k === "ahi-signed-in") throw new Error("full"); set(k, v); };
    signedIn = true;
    store.actions.loggedIn(OMER);
    (localStorage as any).setItem = set;
    put();
    signedIn = false;
    await s.stillSignedIn();
    assert.equal(who(), null);
    assert.ok(!kept.has(DRAFT) && !kept.has(SNAP), "what is kept is nobody else's");
  });
});
