/**
 * A page load that nobody asked for never costs a voice note (Michael). The recorders say what only this page has
 * (lib/releaseCheck.ts); the real recorders, both apps and the change of person are in test/helpers/waits.mjs.
 */
import { strict as assert } from "node:assert";
import { afterEach, describe, it, mock } from "node:test";

const storage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
Object.assign(globalThis, { localStorage: storage(), sessionStorage: storage(), document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, window: { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) } });
mock.timers.enable({ apis: ["setInterval"] });
const { holdReloads, holdsReload, holdsReloadUntil, onUpdateWaits, recordingHere, reloadWhenNoCall, stays, staysIn, updateWaits } = await import("../web/src/lib/releaseCheck.js");
const { openEdition } = await import("../web/src/lib/edition.js");
const { actions, getState } = await import("../web/src/store.js");

let has = false;
let whose: string | null = null;
holdsReload((who) => has && (!who || !whose || who === whose));
const wait = () => { let n = 0; const off = reloadWhenNoCall(() => n++); return { n: () => n, off }; };
const later = () => mock.timers.tick(500);
afterEach(() => { has = false; later(); });

describe("a reload nobody asked for", () => {
  it("waits as long as a recorder has something, says so once it does, and comes when it is gone", () => {
    let said = 0;
    const stop = onUpdateWaits(() => said++);
    has = true;
    const r = wait();
    assert.equal(r.n(), 0);
    assert.equal(said, 1);
    assert.equal(updateWaits(), true);
    for (let i = 0; i < 20; i++) later();
    assert.equal(r.n(), 0);
    has = false;
    later();
    assert.equal(r.n(), 1);
    later();
    assert.equal(r.n(), 1, "once");
    assert.equal(updateWaits(), false);
    stop();
  });
  it("waits while a note goes out, from the moment it is handed on", async () => {
    let done!: () => void;
    holdsReloadUntil(new Promise<void>((r) => (done = r)));
    const r = wait();
    later();
    assert.equal(r.n(), 0);
    done();
    await new Promise((x) => setImmediate(x));
    later();
    assert.equal(r.n(), 1);
    const item = { id: "v1", bot: "zali", durationSec: 1, sizeBytes: 1, createdAt: 1, attempts: 0 };
    actions.setVoiceOutbox([{ ...item, state: "sending" }]);
    const again = wait();
    assert.equal(again.n(), 0);
    actions.setVoiceOutbox([{ ...item, state: "queued" }]); // it is on the device: the next start sends it
    assert.equal(again.n(), 1);
    actions.setVoiceOutbox([]);
  });
  it("a try that fails lets go too", async () => {
    holdsReloadUntil(Promise.reject(new Error("no line")));
    await new Promise((x) => setImmediate(x));
    assert.equal(recordingHere(), false);
  });
  it("a recording that ends during a call, or while somebody signs in, does not let it through", () => {
    has = true;
    actions.startCall("michael");
    const r = wait();
    assert.equal(updateWaits(), false, "the call is what it waits for");
    has = false;
    later();
    assert.equal(r.n(), 0);
    holdReloads(true);
    actions.leaveCall();
    later();
    assert.equal(r.n(), 0);
    holdReloads(false);
    assert.equal(r.n(), 1);
  });
  it("can be called off", () => {
    has = true;
    const r = wait();
    r.off();
    has = false;
    later();
    assert.equal(r.n(), 0);
  });
});

describe("a reload or a change of view he asks for himself", () => {
  const reloads = { n: 0 };
  Object.assign(globalThis, { location: { reload: () => void reloads.n++ } });
  it("is not made over a recording: he is told what to send or delete first, and nothing is asked of the server", async () => {
    let asked = 0;
    mock.method(globalThis, "fetch", async () => (asked++, new Response(JSON.stringify({ edition: "classic" }))));
    has = true;
    assert.equal(stays(), "recording");
    assert.equal(staysIn(), "recording");
    whose = "omer";
    actions.loggedIn({ userId: "noa", name: "Noa", agents: ["michael"] } as never);
    assert.deepEqual([stays(), staysIn()], ["recording", null], "what somebody else recorded here does not keep her signed in");
    actions.loggedIn({ userId: "omer", name: "Omer", agents: ["michael"] } as never);
    assert.equal(staysIn(), "recording");
    whose = null;
    assert.equal(await openEdition("classic", (why) => `first: ${why}`), "first: recording");
    assert.deepEqual([asked, reloads.n], [0, 0]);
    has = false;
    assert.equal(await openEdition("classic", String), null);
    assert.deepEqual([asked, reloads.n], [1, 1]);
  });
  it("one he started while the server answered holds it too", async () => {
    reloads.n = 0;
    mock.method(globalThis, "fetch", async () => ((has = true), new Response("{}")));
    assert.equal(await openEdition("new", String), null);
    assert.equal(reloads.n, 0);
    has = false;
    later();
    assert.equal(reloads.n, 1);
  });
  it("no page starts again by hand without the check", async () => {
    const { readFileSync, readdirSync } = await import("node:fs"), root = new URL("../web/src/", import.meta.url), bare: string[] = [];
    for (const f of readdirSync(root, { recursive: true }) as string[]) {
      if (!/\.tsx?$/.test(f) || f === "main.tsx") continue;
      readFileSync(new URL(f, root), "utf8").split("\n").forEach((l) => /location\.reload\(/.test(l) && !/reloadWhenNoCall\(/.test(l) && bare.push(`${f}: ${l.trim()}`));
    }
    assert.deepEqual(bare, ["next/settings.tsx: location.reload();"], "the one in Settings looks again right before it");
  });
});

describe("a message or a draft the device would not keep", () => {
  const omer = { userId: "omer", name: "Omer", agents: ["michael", "avi"] } as never, keep = localStorage.setItem;
  const full = () => void (localStorage.setItem = () => { throw new Error("QuotaExceededError"); }), room = () => void (localStorage.setItem = keep);
  afterEach(() => { room(); actions.loggedOut(); });
  it("a typed message: no reload until the gateway has it", () => {
    actions.loggedIn(omer);
    full();
    const id = actions.enqueueSend("michael", "the only copy", omer);
    const r = wait();
    later();
    assert.equal(r.n(), 0);
    assert.equal(stays(), "message");
    actions.sendDelivered(id);
    later();
    assert.equal(r.n(), 1);
  });
  it("or until there is room for it", () => {
    actions.loggedIn(omer);
    full();
    const id = actions.enqueueSend("michael", "the only copy", omer), r = wait();
    room();
    later();
    assert.equal(r.n(), 1);
    assert.match(localStorage.getItem(`ahi-outbox-v2:omer:${id}`)!, /the only copy/);
    actions.sendDelivered(id);
  });
  it("it is there again for its writer when they were signed out in between, and for nobody else", () => {
    actions.loggedIn(omer);
    full();
    const id = actions.enqueueSend("michael", "the only copy", omer);
    actions.loggedOut();
    actions.loggedIn({ userId: "noa", name: "Noa", agents: ["michael"] } as never);
    assert.deepEqual(getState().outbox, []);
    // Somebody else's words hold a reload of the page, but nobody is kept from signing out by them.
    assert.deepEqual([stays(), staysIn()], ["message", null]);
    actions.loggedIn(omer);
    assert.deepEqual(getState().outbox.map((e) => e.text), ["the only copy"]);
    actions.dropUnsent("michael", id);
    assert.equal(stays(), null);
  });
  it("a draft: the same, and signing out does not wait for it", () => {
    actions.loggedIn(omer);
    full();
    actions.setDraft("michael", "half a thought");
    assert.equal(stays(), "draft");
    assert.equal(staysIn(), null);
    room();
    assert.equal(stays(), null);
    assert.match(localStorage.getItem("ahi-draft-v1:omer:michael")!, /half a thought/);
  });
});
