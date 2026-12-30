/**
 * Inline search: Serper (SerpApi fallback) web + image results as a
 * card in the app chat.
 *
 *  - normalizing: only http(s) links survive, bounded rows, both providers
 *  - providers: Serper's key rides in a header, SerpApi's never leaks into an
 *    error; refusals map to 429 / 503 / 502 / 504
 *  - rails: 24 h cache (a hit is free and uncounted), 30 an hour per user,
 *    one request per query in flight, a known monthly allowance stops spending
 *  - the card: `meta.search` + a true plain-text twin, posted through the one
 *    broadcast path; a search the user ran doesn't push
 *  - routes: hidden without a key, user auth + agent access, the picture proxy
 *    serves ONLY pictures stored on the user's own card, attach saves save-only
 *  - Michael: the service route and the `[[search_images: …]]` reply lines
 *  - the picture fetcher refuses private addresses, odd ports and schemes
 */
import { strict as assert } from "node:assert";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { Hono } from "hono";
import type { Context } from "hono";

const ROOT = mkdtempSync(join(tmpdir(), "inline-search-"));
process.env.SEARCH_USAGE_LOG = join(ROOT, "search-usage.jsonl");
after(() => rmSync(ROOT, { recursive: true, force: true }));

const P = await import("../src/search/providers.js");
const S = await import("../src/search/service.js");
const { registerSearchRoutes, attachName } = await import("../src/search/routes.js");
const sentinel = await import("../src/search/sentinel.js");
const { fixtureProvider } = await import("../src/search/index.js");
const { isPublicAddress, checkUrl, FetchRefused } = await import("../src/search/fetch-public.js");
type MessageEvent = import("../src/websocket.js").MessageEvent;
type SearchProvider = import("../src/search/providers.js").SearchProvider;

const FIX = join(import.meta.dirname, "fixtures/search");
const serperImages = JSON.parse(readFileSync(join(FIX, "images.json"), "utf-8"));
const serperWeb = JSON.parse(readFileSync(join(FIX, "search.json"), "utf-8"));

function countingProvider(over: Partial<SearchProvider> = {}): SearchProvider & { calls: number } {
  const p = {
    name: "serper" as const,
    calls: 0,
    async search(kind: "web" | "images", query: string) {
      p.calls++;
      return P.normalizeSerper(kind, query, kind === "web" ? serperWeb : serperImages);
    },
    ...over,
  };
  return p;
}

describe("normalizing", () => {
  it("Serper images: bounded, http(s) only, hostile and broken rows dropped", () => {
    const r = P.normalizeSerper("images", "brz", serperImages);
    assert.equal(r.images!.length, 10);
    for (const i of r.images!) {
      assert.match(i.imageUrl, /^https:\/\//);
      assert.match(i.thumbnailUrl, /^https:\/\//);
      assert.match(i.link, /^https:\/\//);
      assert.equal(i.domain, "commons.wikimedia.org");
    }
    assert.ok(!JSON.stringify(r).includes("javascript:"));
  });

  it("Serper web: javascript: links never survive; favicons are filled in", () => {
    const r = P.normalizeSerper("web", "brz", serperWeb);
    assert.equal(r.web!.length, 6);
    assert.ok(!JSON.stringify(r).includes("javascript:"));
    assert.equal(r.web![0].domain, "subaru.com");
    assert.match(r.web![0].favicon!, /s2\/favicons\?domain=subaru\.com/);
    assert.equal(r.web![1].date, "Sep 12, 2026");
  });

  it("caps at 8 web rows and clips long text", () => {
    const organic = Array.from({ length: 20 }, (_, i) => ({ title: "t".repeat(500), link: `https://e${i}.com/`, snippet: "s".repeat(900) }));
    const r = P.normalizeSerper("web", "x", { organic });
    assert.equal(r.web!.length, P.MAX_WEB);
    assert.ok(r.web![0].title.length <= 200 && r.web![0].snippet.length <= 300);
  });

  it("SerpApi bodies normalize to the same shape", () => {
    const r = P.normalizeSerpApi("images", "q", {
      images_results: [{ title: "a", thumbnail: "https://t.example/a.jpg", original: "https://o.example/a.jpg", original_width: 800, original_height: 600, link: "https://page.example/", source: "Example" }],
    });
    assert.deepEqual(r.images![0], { title: "a", imageUrl: "https://o.example/a.jpg", thumbnailUrl: "https://t.example/a.jpg", width: 800, height: 600, domain: "page.example", link: "https://page.example/" });
    const w = P.normalizeSerpApi("web", "q", { organic_results: [{ title: "T", link: "https://www.x.com/y", snippet: "s", favicon: "https://serpapi.com/fav.png" }] });
    assert.equal(w.web![0].favicon, "https://serpapi.com/fav.png");
    assert.deepEqual(P.normalizeSerpApiAccount({ this_month_usage: 12, searches_per_month: 250 }), { used: 12, limit: 250 });
  });
});

describe("providers", () => {
  it("Serper: POST, key in the X-API-KEY header (never the URL), one credit per query", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify(serperImages), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await P.serperProvider("SECRET-KEY", fake).search("images", "brz", AbortSignal.timeout(1000));
    assert.equal(r.images!.length, 10);
    assert.equal(seen!.url, "https://google.serper.dev/images");
    assert.ok(!seen!.url.includes("SECRET"));
    assert.equal((seen!.init.headers as Record<string, string>)["X-API-KEY"], "SECRET-KEY");
    assert.deepEqual(JSON.parse(String(seen!.init.body)), { q: "brz", num: 10, gl: "us", hl: "en" });
  });

  it("refusals map to statuses and never carry the key or URL", async () => {
    const answer = (status: number, body: object) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    const cases: Array<[number, object, number]> = [
      [403, { message: "Unauthorized." }, 503],
      [400, { message: "Not enough credits" }, 429],
      [429, { message: "Too many requests" }, 429],
      [500, { message: "boom" }, 502],
    ];
    for (const [status, body, want] of cases) {
      await assert.rejects(P.serperProvider("SECRET-KEY", answer(status, body)).search("web", "x", AbortSignal.timeout(1000)), (e: InstanceType<typeof P.SearchUpstreamError>) => {
        assert.equal(e.status, want);
        assert.ok(!e.message.includes("SECRET"));
        return true;
      });
    }
    const viaUrl = (async (url: string) => {
      assert.ok(url.includes("api_key=SECRET"));
      return new Response(JSON.stringify({ error: "Invalid API key." }), { status: 401 });
    }) as unknown as typeof fetch;
    await assert.rejects(P.serpApiProvider("SECRET", viaUrl).search("web", "x", AbortSignal.timeout(1000)), (e: Error) => {
      assert.ok(!e.message.includes("SECRET") && !e.message.includes("serpapi.com"));
      return true;
    });
  });

  it("timeouts are 504", async () => {
    const slow = ((_u: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(Object.assign(new Error("t"), { name: "TimeoutError" }))))) as unknown as typeof fetch;
    // A ref'd timer (AbortSignal.timeout's is unref'd: under a busy test run
    // the loop could empty before it fired and cancel the whole file).
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 20);
    await assert.rejects(P.serperProvider("k", slow).search("web", "x", ac.signal), (e: InstanceType<typeof P.SearchUpstreamError>) => e.status === 504);
    clearTimeout(t);
  });

  it("an upstream error that echoes the key never survives into the message or the usage log (review fix 2)", async () => {
    const KEY = "sk-serper-7f3a9c1e5b";
    const echo = (status: number, body: object) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    const cases: Array<[number, object]> = [
      [429, { message: `Too many requests for key ${KEY}` }],
      [400, { message: `Not enough credits (X-API-KEY: ${KEY})` }],
      [500, { message: `internal error, request headers: {"X-API-KEY":"${KEY}"}` }],
    ];
    for (const [status, body] of cases) {
      const logged: string[] = [];
      const svc = new S.SearchService({ provider: () => P.serperProvider(KEY, echo(status, body)), logUsage: (r) => void logged.push(JSON.stringify(r)) });
      const out = await svc.search("omer", "web", `q${status}`);
      assert.equal(out.ok, false);
      const msg = !out.ok ? out.error : "";
      assert.ok(!msg.includes(KEY), msg);
      assert.match(msg, /\[redacted\]/);
      assert.ok(logged.length === 1 && !logged[0].includes(KEY), logged[0]);
    }
    // SerpApi echoes its request URL: the api_key value goes even when it isn't the literal key we hold.
    const urlEcho = echo(400, { error: "Invalid request: https://serpapi.com/search.json?engine=google&api_key=SECRET-OTHER&q=x" });
    await assert.rejects(P.serpApiProvider("SECRET", urlEcho).search("web", "x", AbortSignal.timeout(1000)), (e: Error) => {
      assert.ok(!e.message.includes("SECRET"), e.message);
      assert.match(e.message, /api_key=\[redacted\]/);
      return true;
    });
    assert.equal(P.redactKey("apikey: abc123 and X-API-KEY=def", ""), "apikey: [redacted] and X-API-KEY=[redacted]");
  });

  it("a slash-bearing key echoed JSON-escaped or URL-encoded is still removed", () => {
    const KEY = "a/b+c d\"e";
    const echoes = [
      `{"X-API-KEY":"a\\/b+c d\\\"e"}`, // JSON with "\/" for the slash
      JSON.stringify({ "X-API-KEY": KEY }), // JSON without
      JSON.stringify({ note: `bad key ${KEY}` }), // the key inside another JSON value
      `GET /search?api_key=${encodeURIComponent(KEY)}&q=x`, // URL-encoded (%20)
      `GET /search?${new URLSearchParams({ api_key: KEY, q: "x" })}`, // form-encoded (+)
      `refused: ${encodeURIComponent(KEY)}`, // URL-encoded, no name
    ];
    for (const echo of echoes) {
      const out = P.redactKey(echo, KEY);
      for (const form of [KEY, "a/b", "a\\/b", encodeURIComponent(KEY), "a%2Fb"]) assert.ok(!out.includes(form), `${echo} → ${out}`);
      assert.match(out, /\[redacted\]/);
    }
    assert.equal(P.redactKey(`{"X-API-KEY":"zzz"}`, ""), `{"X-API-KEY":"[redacted]"}`);
  });

  it("SerpApi: 'no results' is an empty answer, not a failure", async () => {
    const empty = (async () => new Response(JSON.stringify({ error: "Google hasn't returned any results for this query." }), { status: 200 })) as unknown as typeof fetch;
    const r = await P.serpApiProvider("k", empty).search("images", "zzzz", AbortSignal.timeout(1000));
    assert.deepEqual(r.images, []);
  });

  it("Serper first; SerpApi only when there is no Serper key; none = off", () => {
    assert.equal(P.providerFromEnv({ SERPER_API_KEY: "a", SERPAPI_API_KEY: "b" })?.name, "serper");
    assert.equal(P.providerFromEnv({ SERPAPI_API_KEY: "b" })?.name, "serpapi");
    assert.equal(P.providerFromEnv({ SERPER_API_KEY: "  " }), null);
  });
});

describe("rails", () => {
  it("a repeat within 24 h is served from cache: free, uncounted, case-insensitive", async () => {
    let now = Date.UTC(2026, 9, 21, 12);
    const provider = countingProvider();
    const logged: unknown[] = [];
    const svc = new S.SearchService({ provider: () => provider, now: () => now, logUsage: (r) => logged.push(r) });
    const a = await svc.search("omer", "images", "Sapphire  Blue BRZ");
    const b = await svc.search("omer", "images", "sapphire blue brz");
    assert.ok(a.ok && b.ok);
    assert.equal(provider.calls, 1);
    assert.equal(logged.length, 1);
    assert.equal(b.ok && b.cached, true);
    assert.equal(b.ok && b.results.query, "sapphire blue brz");
    now += 24 * 3_600_000;
    await svc.search("omer", "images", "sapphire blue brz");
    assert.equal(provider.calls, 2, "expired after 24 h");
  });

  it("30 an hour per user; others unaffected; the slot frees after the hour", async () => {
    let now = Date.UTC(2026, 9, 21, 12);
    const provider = countingProvider();
    const svc = new S.SearchService({ provider: () => provider, now: () => now, logUsage: () => {} });
    for (let i = 0; i < 30; i++) assert.ok((await svc.search("omer", "web", `q${i}`)).ok);
    const refused = await svc.search("omer", "web", "one more");
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.status, 429);
    assert.ok(!refused.ok && refused.retryAfterSec! > 0);
    assert.ok((await svc.search("omer", "web", "q3")).ok, "a cached repeat still works");
    assert.ok((await svc.search("dana", "web", "hers")).ok);
    now += 60 * 60_000;
    assert.ok((await svc.search("omer", "web", "one more")).ok);
  });

  it("a double tap is one search", async () => {
    const provider = countingProvider();
    const svc = new S.SearchService({ provider: () => provider, logUsage: () => {} });
    const [a, b] = await Promise.all([svc.search("omer", "images", "x"), svc.search("omer", "images", "x")]);
    assert.ok(a.ok && b.ok);
    assert.equal(provider.calls, 1);
  });

  it("the month's count: our log for Serper; a known allowance stops spending", async () => {
    const provider = countingProvider();
    const svc = new S.SearchService({ provider: () => provider, logUsage: () => {}, loggedThisMonth: () => 41 }, { monthlyLimit: 42 });
    const a = await svc.search("omer", "web", "a");
    assert.deepEqual(a.ok && a.usage, { used: 42, limit: 42 });
    const b = await svc.search("omer", "web", "b");
    assert.equal(!b.ok && b.status, 429);
    assert.match(!b.ok ? b.error : "", /used up/);
    const noLimit = new S.SearchService({ provider: () => countingProvider(), logUsage: () => {}, loggedThisMonth: () => 7 });
    const c = await noLimit.search("omer", "web", "c");
    assert.deepEqual(c.ok && c.usage, { used: 8 });
  });

  it("a monthly limit holds under parallel distinct queries; a failed search gives its slot back (review fix 4)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let fail = true;
    const provider = countingProvider({
      async search(kind: "web" | "images", query: string) {
        provider.calls++;
        await gate;
        if (fail && query === "a") throw new P.SearchUpstreamError("Search timed out", 504);
        return P.normalizeSerper(kind, query, serperWeb);
      },
    });
    // 8 used of 10: room for exactly two more.
    const svc = new S.SearchService({ provider: () => provider, logUsage: () => {}, loggedThisMonth: () => 8 }, { monthlyLimit: 10 });
    const runs = ["a", "b", "c", "d"].map((q) => svc.search("omer", "web", q));
    release();
    const out = await Promise.all(runs);
    assert.equal(provider.calls, 2, "only two reached the provider");
    assert.deepEqual(out.map((o) => (o.ok ? "ok" : o.status)), [504, "ok", 429, 429]);
    // "a" timed out (not counted) → its slot came back: one more fits, then the month is full.
    fail = false;
    assert.ok((await svc.search("omer", "web", "e")).ok);
    const full = await svc.search("omer", "web", "f");
    assert.equal(!full.ok && full.status, 429);
  });

  it("a search that completes while the account snapshot is in flight is not lost", async () => {
    let answer!: (u: { used: number; limit: number }) => void;
    const provider = countingProvider({ name: "serpapi", account: () => new Promise((r) => (answer = r)) });
    const svc = new S.SearchService({ provider: () => provider, logUsage: () => {}, loggedThisMonth: () => 0 });
    const snapshot = svc.refreshAccount(true); // asked…
    assert.ok((await svc.search("omer", "web", "mid-flight")).ok); // …one search lands…
    answer({ used: 100, limit: 250 }); // …the snapshot (taken before it) arrives
    await snapshot;
    assert.deepEqual(svc.usage(), { used: 101, limit: 250 });
    assert.ok((await svc.search("omer", "web", "after")).ok);
    assert.deepEqual(svc.usage(), { used: 102, limit: 250 });
  });

  it("SerpApi's own account count wins when it has one", async () => {
    const provider = countingProvider({ name: "serpapi", account: async () => ({ used: 100, limit: 250 }) });
    const svc = new S.SearchService({ provider: () => provider, logUsage: () => {}, loggedThisMonth: () => 3 });
    await svc.refreshAccount(true);
    const r = await svc.search("omer", "web", "z");
    assert.deepEqual(r.ok && r.usage, { used: 101, limit: 250 });
  });

  it("no key → off with a clear 503; bad input → 400", async () => {
    const off = new S.SearchService({ provider: () => null });
    assert.equal(off.enabled(), false);
    const r = await off.search("omer", "web", "x");
    assert.equal(!r.ok && r.status, 503);
    const on = new S.SearchService({ provider: () => countingProvider(), logUsage: () => {} });
    assert.equal(((await on.search("omer", "web", "   ")) as { status: number }).status, 400);
    assert.equal(((await on.search("omer", "web", "x".repeat(201))) as { status: number }).status, 400);
  });

  it("usage log lines: one per upstream search, no key, replayed by their own `counted` flag (review fix 6)", () => {
    const path = join(ROOT, "count.jsonl");
    const base = { provider: "serper" as const, user: "omer", by: "omer", kind: "web" as const, query: "q", results: 3, ms: 9 };
    S.appendUsageLine({ ...base, ts: "2026-10-01T00:00:00.000Z", ok: true, counted: true }, path);
    S.appendUsageLine({ ...base, ts: "2026-10-21T00:00:00.000Z", ok: false, counted: false, error: "Search timed out" }, path);
    S.appendUsageLine({ ...base, ts: "2026-10-21T00:30:00.000Z", ok: false, counted: true, error: "Search failed: refused by upstream" }, path);
    S.appendUsageLine({ ...base, ts: "2026-09-30T23:00:00.000Z", ok: true, counted: true }, path);
    S.appendUsageLine({ ...base, ts: "2026-10-21T01:00:00.000Z", ok: true, counted: true }, path);
    // A line from before the flag: counts when it succeeded.
    appendFileSync(path, JSON.stringify({ ...base, ts: "2026-10-21T02:00:00.000Z", ok: true }) + "\n");
    assert.equal(S.countLoggedThisMonth(path, Date.UTC(2026, 9, 21)), 4);
  });

  it("runtime and replay agree: what the service counts is what a restart reads back", async () => {
    const path = join(ROOT, "agree.jsonl");
    const outcomes = [
      null,
      new P.SearchUpstreamError("Search failed: boom", 502),
      new P.SearchUpstreamError("Search timed out", 504),
      new P.SearchUpstreamError("Search key was refused", 503),
      new P.SearchUpstreamError("Search limit reached: Not enough credits", 429),
      null,
    ];
    let i = 0;
    const provider = countingProvider({
      async search(kind: "web" | "images", query: string) {
        const o = outcomes[i++];
        if (o) throw o;
        return P.normalizeSerper(kind, query, serperWeb);
      },
    });
    const svc = new S.SearchService({ provider: () => provider, logUsage: (r) => S.appendUsageLine(r, path), loggedThisMonth: () => 0 });
    for (let q = 0; q < outcomes.length; q++) await svc.search("omer", "web", `agree-${q}`);
    assert.equal(svc.usage().used, 3, "two successes + the 502; not the 504, 503 or 429");
    assert.equal(S.countLoggedThisMonth(path), 3);
    const lines = readFileSync(path, "utf-8").trim().split("\n").map((l) => JSON.parse(l) as { counted: boolean; error?: string });
    const limited = lines.find((l) => /limit reached/.test(l.error ?? ""));
    assert.equal(limited?.counted, false, "the 429 line is written and marked not counted");
  });
});

describe("the card", () => {
  const user = { userId: "omer", name: "Omer", agents: ["michael", "zali"], telegramChatId: 42 };

  it("is an out-message carrying meta.search and a true plain-text twin", async () => {
    const svc = new S.SearchService({ provider: () => countingProvider(), logUsage: () => {} });
    const outcome = await svc.search("omer", "images", "Sapphire Blue BRZ tS");
    assert.ok(outcome.ok);
    const ev = S.buildCardEvent({ bot: "michael", user, by: "omer", byName: "Omer", outcome });
    assert.equal(ev.direction, "out");
    assert.equal(ev.meta!.search!.images!.length, 10);
    assert.equal(ev.meta!.search!.provider, "serper");
    assert.match(ev.text, /^Pictures for “Sapphire Blue BRZ tS” \(searched by Omer\): 10 pictures\./);
    const web = await svc.search("omer", "web", "brz ts");
    assert.ok(web.ok);
    const wev = S.buildCardEvent({ bot: "michael", user, by: "michael", byName: "Michael", outcome: web });
    assert.match(wev.text, /^Web results for “brz ts” \(searched by Michael\):\n1\. 2026 Subaru BRZ tS \| Subaru of America — https:\/\/www\.subaru\.com/);
  });

  it("a card the user ran doesn't push; one Michael posts does", async () => {
    const src = readFileSync(join(import.meta.dirname, "../src/push.ts"), "utf-8");
    assert.match(src, /event\.meta\?\.search && event\.meta\.search\.by === event\.userId\) return;/);
  });
});

// ── Routes ────────────────────────────────────────────────────────────────

function harness(opts: { enabled?: boolean } = {}) {
  const posted: MessageEvent[] = [];
  const fetched: string[] = [];
  const saved: Array<{ userId: string; name: string; size: number; mime: string }> = [];
  const provider = countingProvider();
  const svc = new S.SearchService({ provider: () => (opts.enabled === false ? null : provider), logUsage: () => {} });
  const users: Record<string, { userId: string; name: string; agents: string[]; telegramChatId: number | null }> = {
    omer: { userId: "omer", name: "Omer", agents: ["michael", "zali"], telegramChatId: 1 },
    dana: { userId: "dana", name: "Dana", agents: ["miriam"], telegramChatId: 2 },
  };
  const app = new Hono();
  let ids = 0;
  registerSearchRoutes(app, {
    service: svc,
    resolveUser: (c: Context) => users[c.req.header("x-user") ?? ""] ?? null,
    user: (id) => users[id] ?? null,
    bots: () => ["michael", "zali", "miriam"],
    broadcast: (e) => {
      e.meta = { ...e.meta, messageId: `msg-${++ids}` };
      posted.push(e);
    },
    card: (bot, userId, m) => S.findCard(posted.filter((e) => e.bot === bot && e.userId === userId), m),
    saveImage: async (userId, name, bytes, mime) => {
      saved.push({ userId, name, size: bytes.length, mime });
      return { id: "media-1", type: "image", originalName: name, mime, size: bytes.length, path: "x" };
    },
    fetchImage: async (url) => {
      fetched.push(url);
      if (url.includes("wall")) throw new FetchRefused("upstream 403");
      return { bytes: Buffer.from("JPEGDATA"), mime: "image/jpeg", url };
    },
    serviceToken: () => "svc-token",
    botLabel: (b) => b[0].toUpperCase() + b.slice(1),
  });
  const req = (path: string, init: RequestInit & { user?: string } = {}) =>
    app.request(path, { ...init, headers: { "content-type": "application/json", ...(init.user ? { "x-user": init.user } : {}), ...(init.headers as Record<string, string>) } });
  return { app, req, posted, fetched, saved, provider };
}

describe("routes", () => {
  it("status: 401 signed out; enabled=false without a key (the app hides search)", async () => {
    const h = harness({ enabled: false });
    assert.equal((await h.req("/app/search/status")).status, 401);
    assert.deepEqual(await (await h.req("/app/search/status", { user: "omer" })).json(), { enabled: false });
    const on = harness();
    const body = (await (await on.req("/app/search/status", { user: "omer" })).json()) as { enabled: boolean; limits: { perHour: number; cacheHours: number } };
    assert.equal(body.enabled, true);
    assert.equal(body.limits.perHour, 30);
    assert.equal(body.limits.cacheHours, 24);
  });

  it("POST /app/search posts ONE card into that chat and answers its id", async () => {
    const h = harness();
    const res = await h.req("/app/search", { method: "POST", user: "omer", body: JSON.stringify({ bot: "michael", kind: "images", q: "sapphire blue brz ts" }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { messageId: string; cached: boolean };
    assert.equal(h.posted.length, 1);
    assert.equal(body.messageId, h.posted[0].meta!.messageId);
    assert.equal(h.posted[0].bot, "michael");
    assert.equal(h.posted[0].userId, "omer");
    assert.equal(h.posted[0].meta!.search!.by, "omer");
  });

  it("refuses an agent the user doesn't have, a bad kind, and an empty query — posting nothing", async () => {
    const h = harness();
    assert.equal((await h.req("/app/search", { method: "POST", user: "dana", body: JSON.stringify({ bot: "michael", kind: "web", q: "x" }) })).status, 403);
    assert.equal((await h.req("/app/search", { method: "POST", user: "omer", body: JSON.stringify({ bot: "michael", kind: "video", q: "x" }) })).status, 400);
    assert.equal((await h.req("/app/search", { method: "POST", user: "omer", body: JSON.stringify({ bot: "michael", kind: "web", q: " " }) })).status, 400);
    assert.equal(h.posted.length, 0);
  });

  it("the picture proxy serves only pictures on the user's own card", async () => {
    const h = harness();
    await h.req("/app/search", { method: "POST", user: "omer", body: JSON.stringify({ bot: "michael", kind: "images", q: "brz" }) });
    const m = h.posted[0].meta!.messageId!;
    const ok = await h.req(`/app/search/img?bot=michael&m=${m}&i=2&v=thumb`, { user: "omer" });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/jpeg");
    assert.equal(ok.headers.get("cache-control"), "private, no-cache", "every showing passes the sign-in check");
    const tag = ok.headers.get("etag")!, again = await h.req(`/app/search/img?bot=michael&m=${m}&i=2&v=thumb`, { user: "omer", headers: { "if-none-match": tag } });
    assert.equal(again.status, 304, "and costs no second download");
    assert.equal(h.fetched[0], h.posted[0].meta!.search!.images![2].thumbnailUrl);
    // Cached: a second view doesn't fetch again.
    await h.req(`/app/search/img?bot=michael&m=${m}&i=2&v=thumb`, { user: "omer" });
    assert.equal(h.fetched.length, 1);
    // Someone else's card, an unknown card, an out-of-range index, a URL param: nothing fetched.
    assert.equal((await h.req(`/app/search/img?bot=michael&m=${m}&i=2&v=thumb`, { user: "dana" })).status, 403);
    assert.equal((await h.req(`/app/search/img?bot=michael&m=nope&i=0&v=thumb`, { user: "omer" })).status, 404);
    assert.equal((await h.req(`/app/search/img?bot=michael&m=${m}&i=99&v=thumb`, { user: "omer" })).status, 404);
    assert.equal((await h.req(`/app/search/img?bot=michael&m=${m}&i=0&v=thumb&u=http://169.254.169.254/`, { user: "omer" })).status, 200);
    assert.ok(h.fetched.every((u) => u.startsWith("https://thumb.wikimedia.org/")));
    assert.equal((await h.req(`/app/search/img?bot=michael&m=${m}&i=0&v=raw`, { user: "omer" })).status, 400);
  });

  it("favicons of a web card come through the same proxy", async () => {
    const h = harness();
    await h.req("/app/search", { method: "POST", user: "omer", body: JSON.stringify({ bot: "michael", kind: "web", q: "brz" }) });
    const m = h.posted[0].meta!.messageId!;
    assert.equal((await h.req(`/app/search/img?bot=michael&m=${m}&i=0&v=icon`, { user: "omer" })).status, 200);
    assert.match(h.fetched[0], /favicons\?domain=subaru\.com/);
  });

  it("attach saves the full picture save-only (thumbnail when the site walls us) and returns its media", async () => {
    const h = harness();
    await h.req("/app/search", { method: "POST", user: "omer", body: JSON.stringify({ bot: "michael", kind: "images", q: "Sapphire Blue BRZ tS" }) });
    const m = h.posted[0].meta!.messageId!;
    const res = await h.req("/app/search/attach", { method: "POST", user: "omer", body: JSON.stringify({ bot: "michael", m, i: 0 }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { media: { id: string; originalName: string } };
    assert.equal(body.media.id, "media-1");
    assert.deepEqual(h.saved[0], { userId: "omer", name: "sapphire-blue-brz-ts-1.jpg", size: 8, mime: "image/jpeg" });
    assert.equal(h.fetched[0], h.posted[0].meta!.search!.images![0].imageUrl);
    assert.equal(h.posted.length, 1, "attaching posts nothing and runs no turn");
    // A walled full-size picture falls back to the thumbnail.
    h.posted[0].meta!.search!.images![1].imageUrl = "https://wall.example/full.jpg";
    const fb = await h.req("/app/search/attach", { method: "POST", user: "omer", body: JSON.stringify({ bot: "michael", m, i: 1 }) });
    assert.equal(fb.status, 200);
    assert.equal(h.fetched.at(-1), h.posted[0].meta!.search!.images![1].thumbnailUrl);
    assert.equal(attachName("", 0, "image/webp"), "picture-1.webp");
  });

  it("Michael's service route: token required, results returned, card posted (or not)", async () => {
    const h = harness();
    const call = (body: object, token?: string) =>
      h.app.request("/api/search", { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    assert.equal((await call({ to: "omer", kind: "images", q: "x" })).status, 401);
    assert.equal((await call({ to: "omer", kind: "images", q: "x" }, "wrong")).status, 401);
    assert.equal((await call({ to: "dana", bot: "michael", kind: "images", q: "x" }, "svc-token")).status, 403);
    const res = await call({ to: "omer", kind: "images", q: "brz" }, "svc-token");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { messageId: string; results: { images: unknown[] } };
    assert.equal(body.results.images.length, 10);
    assert.equal(h.posted.length, 1);
    assert.equal(h.posted[0].bot, "michael");
    assert.equal(h.posted[0].meta!.search!.by, "michael");
    assert.match(h.posted[0].text, /searched by Michael/);
    const quiet = await call({ to: "omer", kind: "web", q: "brz", post: false }, "svc-token");
    assert.equal(((await quiet.json()) as { messageId: null }).messageId, null);
    assert.equal(h.posted.length, 1);
  });
});

describe("Michael's reply lines", () => {
  it("parses and strips [[search_images: …]] / [[search_web: …]] lines only", () => {
    const r = sentinel.parseSearchLines("Putting them up.\n[[search_images: Sapphire Blue BRZ tS]]\nAnd the reviews:\n  [[search_web: brz ts review ]]\nInline [[search_web: not a line]] stays.");
    assert.deepEqual(r.asks, [
      { kind: "images", query: "Sapphire Blue BRZ tS" },
      { kind: "web", query: "brz ts review" },
    ]);
    assert.equal(r.cleaned, "Putting them up.\nAnd the reviews:\nInline [[search_web: not a line]] stays.");
    assert.equal(sentinel.takeSearchLines("no lines here", { userId: "omer", bot: "michael" }), "no lines here");
  });

  it("runs at most two, posts cards as the agent, only into chats the user has", async () => {
    const posted: MessageEvent[] = [];
    const provider = countingProvider();
    const deps = {
      service: new S.SearchService({ provider: () => provider, logUsage: () => {} }),
      user: (id: string) => (id === "omer" ? { userId: "omer", name: "Omer", agents: ["michael"], telegramChatId: 1 } : null),
      broadcast: (e: MessageEvent) => void posted.push(e),
      botLabel: () => "Michael",
    };
    const asks = [
      { kind: "images" as const, query: "a" },
      { kind: "web" as const, query: "b" },
      { kind: "images" as const, query: "c" },
    ];
    assert.equal(await sentinel.runSearchAsks({ userId: "omer", bot: "michael", asks }, deps, 0), 2);
    assert.deepEqual(posted.map((e) => [e.meta!.search!.kind, e.meta!.search!.by]), [["images", "michael"], ["web", "michael"]]);
    assert.equal(await sentinel.runSearchAsks({ userId: "omer", bot: "zali", asks }, deps, 0), 0);
    assert.equal(await sentinel.runSearchAsks({ userId: "unknown", bot: "michael", asks }, deps, 0), 0);
  });

  it("the hint reaches Michael only when search is on", () => {
    sentinel.setSearchSentinelDeps(null);
    assert.equal(sentinel.searchAgentHint("michael", "omer", "Omer", {}), "");
    sentinel.setSearchSentinelDeps({
      service: new S.SearchService({ provider: () => countingProvider(), loggedThisMonth: () => 5 }),
      user: () => null,
      broadcast: () => {},
      botLabel: () => "Michael",
    });
    const hint = sentinel.searchAgentHint("michael", "omer", "Omer", {});
    assert.match(hint, /\[\[search_images: <query>\]\]/);
    assert.match(hint, /5 searches used this month, 30 an hour/);
    assert.equal(sentinel.searchAgentHint("miriam", "omer", "Omer", {}), "");
    assert.equal(sentinel.searchAgentHint("miriam", "omer", "Omer", { SEARCH_AGENTS: "michael,miriam" }).length > 0, true);
    sentinel.setSearchSentinelDeps(null);
  });

  it("the voice path never speaks a search line (it is a bracketed work line)", async () => {
    const { looksTechnical } = await import("../src/voice-tts-stream.js");
    assert.equal(looksTechnical("[[search_images: Sapphire Blue BRZ tS]]"), true);
  });

  it("the shared reply hook strips them alongside send_file lines", async () => {
    const { takeSentinelFiles } = await import("../src/chat-files/sentinel.js");
    assert.equal(takeSentinelFiles("Here.\n[[search_images: brz]]\n", { userId: "unknown", bot: "michael" }), "Here.");
  });
});

describe("the fixture provider (preview only)", () => {
  it("answers from the recorded Serper bodies", async () => {
    const p = fixtureProvider(FIX);
    const r = await p.search("images", "anything", AbortSignal.timeout(2000));
    assert.equal(r.images!.length, 10);
    assert.equal(r.query, "anything");
  });
});

describe("the picture fetcher's guard", () => {
  it("private, loopback, link-local, CGNAT and v4-mapped addresses are refused", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:a9fe:a9fe", "fec0::1", "fefe::1", "2002:7f00:1::1", "2001:0:4136:e378::1", "64:ff9b::7f00:1", "64:ff9b::808:808", "64:ff9b:1::a00:1", "64:ff9b:1:ffff::1"]) {
      assert.equal(isPublicAddress(a), false, a);
    }
    for (const a of ["8.8.8.8", "208.80.154.240", "2606:4700::1111", "::ffff:8.8.8.8", "2001:4860:4860::8888"]) assert.equal(isPublicAddress(a), true, a);
  });

  it("only http(s) on 80/443, no credentials, no local names", () => {
    for (const u of ["file:///etc/passwd", "ftp://x.com/a.jpg", "http://x.com:8080/a.jpg", "https://u:p@x.com/a.jpg", "http://127.0.0.1/a.jpg", "http://[::1]/a.jpg", "http://localhost/a.jpg", "http://box.internal/a.jpg", "not a url"]) {
      assert.throws(() => checkUrl(u), FetchRefused, u);
    }
    assert.equal(checkUrl("https://upload.wikimedia.org/a.jpg").hostname, "upload.wikimedia.org");
  });
});
