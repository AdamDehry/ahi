/** The front door's promises that do not need a browser: the installed app stays the same app, every icon it names is there, and the owner's name for it is only a name. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Hono } from "hono";

const state = mkdtempSync(join(tmpdir(), "front-door-"));
Object.assign(process.env, { AHI_GATEWAY_STATE_DIR: state, AHI_USERS_FILE: join(state, "users.json") });
writeFileSync(join(state, "users.json"), JSON.stringify([
  { token: "omer-token-000000000000", name: "Omer", telegramChatId: null, agents: ["michael"], admin: true },
  { token: "robin-token-000000000000", name: "Robin", telegramChatId: null, agents: ["michael"], admin: true },
]));
const web = join(import.meta.dirname, "..", "web"), read = (p: string) => readFileSync(join(web, p), "utf8");
const { IPHONES, SET, still } = await import("../web/scripts/startup.mjs");
const { installNameRoutes, named } = await import("../src/app-next/install-name.js");
const { StateFile, router } = await import("../src/app-next/kit.js");
const { loadUsers } = await import("../src/users.js");
const { AREAS } = await import("../web/src/i18n/catalog/index.js");
const size = (p: string) => { const b = readFileSync(join(web, "public", p)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

describe("front door", () => {
  it("the installed app keeps who it is: the start address is the same and no id or scope is given", () => {
    const manifest = read("vite.config.ts").split("manifest: {")[1].split("workbox:")[0];
    assert.match(manifest, /start_url: "\/"/);
    assert.doesNotMatch(manifest, /^\s*(id|scope):/m);
  });
  it("every icon is there at its size, and an app installed before still finds the old ones", () => {
    for (const [file, px] of [["icon-192", 192], ["icon-512", 512], ["mono-512", 512], ["touch-180", 180], ["badge-96", 96], ["tab-32", 32]] as const) assert.deepEqual(size(`${SET}/${file}.png`), [px, px], file);
    for (const phone of IPHONES) assert.deepEqual(size(still(phone)), [phone[0] * phone[2], phone[1] * phone[2]]);
    for (const old of ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "icon.svg"]) assert.ok(existsSync(join(web, "public", old)), old);
  });
  it("the page and the alerts name only icons that exist", () => {
    const names = [...(read("index.html") + read("public/push-sw.js")).matchAll(/"(\/original-\d+\/[^"]+)"/g)].map((m) => m[1]);
    assert.ok(names.length >= 6);
    for (const n of names) assert.ok(existsSync(join(web, "public", n)), n);
  });
  it("a release takes over an open page, and only src/main.tsx loads that page again for it", () => {
    assert.match(read("vite.config.ts"), /registerType: "autoUpdate",\s*injectRegister: null,/); // anything else drops the take-over or adds a second registration
    const main = read("src/main.tsx");
    assert.doesNotMatch(main, /from "virtual:pwa-register/);
    assert.match(main, /navigator\.serviceWorker\.register\("\/sw\.js"\)/);
  });
  it("what a device kept is gone the moment its person signs out", async () => {
    const kept = new Map<string, string>(), had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; } } });
    try {
      const { saveSnapshot } = await import("../web/src/lib/cache.js"), at = { user: { userId: "omer", name: "Omer" }, threads: {}, activeBot: null, drafts: { michael: "half a thought" } } as never;
      saveSnapshot(at);
      await new Promise((r) => setTimeout(r, 700));
      assert.match([...kept.values()].join(), /half a thought/);
      (await import("../web/src/lib/signed-out.js")).nobodyHere(); // as session.ts says before it
      saveSnapshot({ user: null, threads: {}, activeBot: null, drafts: {} });
      assert.equal(kept.size, 0, "at once, not half a second later");
    } finally {
      had ? Object.defineProperty(globalThis, "localStorage", had) : Reflect.deleteProperty(globalThis, "localStorage");
    }
  });
  it("a scanned code leaves the address before the page names a single file", () => {
    const page = read("index.html"), gone = page.indexOf('searchParams.delete("pair")');
    assert.ok(gone > 0 && gone < page.search(/<(link|img|script[^>]+src)/), "the code goes first");
    assert.match(page.slice(0, gone), /name="referrer" content="strict-origin"/);
  });
  it("offers no account and promises none: that part of sign-up is off", () => {
    for (const [lang, words] of Object.entries({ en: AREAS.login.en, he: AREAS.login.he })) assert.doesNotMatch(Object.values(words).join(" "), /create|sign up|account|חשבון|הרשמה|Hostinger|\$/i, lang);
  });
});

describe("the name under the icon", () => {
  const [omer, robin] = loadUsers(), built = JSON.stringify({ name: "AHI", short_name: "AHI", start_url: "/", icons: [{ src: "/original-1/icon-192.png" }] });
  const call = async (user: unknown, body?: object) => {
    const app = new Hono();
    installNameRoutes(router(app, () => user as never));
    const r = await app.request("/app/install-name", body ? { method: "POST", headers: { "x-ahi-review": "1", "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
    return { status: r.status, ...((await r.json()) as { name?: string }) };
  };
  it("is AHI, and the app's description is served as it was built", async () => {
    assert.deepEqual(await call(robin), { status: 200, name: "AHI" });
    assert.equal(named(built), built);
  });
  it("changes only for its owner, and changes only the name", async () => {
    assert.equal((await call(robin, { name: "Robin's" })).status, 404);
    assert.deepEqual(await call(omer, { name: "  Home   AHI " }), { status: 200, name: "Home AHI" });
    assert.deepEqual(JSON.parse(named(built)), { ...JSON.parse(built), name: "Home AHI", short_name: "Home AHI" });
    for (const bad of ["x".repeat(25), "<b>", "a\u0000b", 7, null]) assert.equal((await call(omer, { name: bad })).status, 400, String(bad));
    assert.deepEqual(await call(omer, { name: "" }), { status: 200, name: "AHI" });
  });
  it("a file that cannot be read never stops the app from opening", () => {
    writeFileSync(new StateFile("install-name.json", () => ({})).path(), "{ half");
    assert.equal(named(built), built);
  });
});

describe("signing in, on any browser and whatever else happens", () => {
  it("gives up on an ask that gets no answer, and says that is what it was, in a browser without AbortSignal.timeout too", async () => {
    const { within } = await import("../web/src/lib/within.js"), was = AbortSignal.timeout;
    Reflect.deleteProperty(AbortSignal, "timeout");
    try {
      assert.equal(typeof AbortSignal.timeout, "undefined");
      assert.equal(await within(1000, async () => 7), 7);
      const never = (signal: AbortSignal) => new Promise<never>((_, no) => signal.addEventListener("abort", () => no(new DOMException("stopped", "AbortError"))));
      await assert.rejects(within(20, never), { name: "TimeoutError" });
      await assert.rejects(within(1000, async () => { throw new TypeError("no line"); }), { name: "TypeError" });
    } finally {
      AbortSignal.timeout = was;
    }
    for (const f of ["door/Door.tsx", "lib/edition.ts", "lib/api.ts", "next/net.ts"]) assert.ok(!read(`src/${f}`).includes("AbortSignal.timeout"), f);
  });
  it("holds a new release back while somebody signs in, and lets it go when they have let go", async () => {
    const { signingIn } = await import("../web/src/door/signing-in.js"), ran: string[] = [];
    signingIn.after(() => ran.push("nobody there"));
    signingIn.set(true);
    signingIn.after(() => ran.push("later"));
    signingIn.set(true);
    assert.deepEqual([ran, signingIn.waiting], [["nobody there"], true]);
    signingIn.set(false);
    signingIn.set(false);
    assert.deepEqual([ran, signingIn.waiting], [["nobody there", "later"], false]);
  });
});

describe("AHI Setup wears the same look", () => {
  const setup = (p: string) => readFileSync(join(web, "..", "onboarding", p), "utf8");
  const named = (css: string, from: string) => Object.fromEntries([...css.slice(css.indexOf(from)).split("}")[0]!.matchAll(/--([\w-]+):\s*([^;]+)/g)].map((m) => [m[1]!, m[2]!]));
  it("has the sign-in page's colours, light and dark, and the same mark", () => {
    const door = read("index.html"), css = setup("ui/styles.css");
    const same = { bg: "f-bg", ink: "f-ink", muted: "f-muted", surface: "f-surface", line: "f-edge", accent: "f-main", "on-accent": "f-on", bad: "f-bad", dot: "f-dot" };
    for (const [ours, theirs] of [[":root{", "html[data-front] {"], [":root[data-look=dark]{", 'html[data-front="dark"] {']] as const) {
      const a = named(css, ours), b = named(door, theirs);
      for (const [x, y] of Object.entries(same)) assert.ok(a[x] && a[x] === b[y], `${ours} ${x}: ${a[x]} and ${b[y]}`);
    }
    const dot = /<path fill="var\(--f-dot\)" d="([^"]+)"/.exec(door)![1]!;
    for (const page of ["ui/index.html", "ui/start.html"]) assert.ok(setup(page).includes(dot), page);
  });
  it("is light until this computer is told otherwise, before the first paint", () => {
    assert.match(setup("ui/look.js"), /let look='light'/);
    for (const page of ["ui/index.html", "ui/start.html"]) assert.match(setup(page), /<script src="look\.js"><\/script>[\s\S]*<\/head>[\s\S]*id="look"/, page);
  });
});
