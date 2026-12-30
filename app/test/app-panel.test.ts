/** The panel: pages taken apart to read, addresses that may not be read, a preview kept apart from the app, and what an agent may press. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { createServer as tls } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { around, matcher } from "../src/app-next/find.js";
import { router } from "../src/app-next/kit.js";
import { Panel, addressOf, cardNumber, pressing } from "../src/app-next/panel.js";
import { home, rehome } from "../src/browser/home.js";
import { linksOf, readPage, textOf } from "../src/browser/page.js";
import { answers, previewOf, previewRoad, ticketFor } from "../src/browser/preview.js";
import { getPicture, getPublic } from "../src/browser/road.js";

test("a page becomes headings, lists, links, tables and pictures; nothing that runs is kept", () => {
  const p = readPage(`<title>A guide | The Desk</title><meta property="og:site_name" content="The Desk"><nav><a href="/x">Menu</a></nav><article><h1>A guide</h1><p>Two <b>bold</b> words &amp; <a href="/next#a">a link</a>, <a href="javascript:alert(1)">not one</a>.<p>Second.<ul><li>One<li>Two</ul><ol><li>First<li>Second</ol><h2>Later</h2><script>bad()</script><p onclick="bad()" style="display:none">hidden</p><blockquote>Said</blockquote><pre>a\n b</pre><table><tr><th>K</th></tr><tr><td>V</td></tr></table><img src="/p.png" alt="A plan"><img src="/dot.gif" width="1" height="1"><img src="data:image/png;base64,AA">${"<p>Words to fill the page with something to read.</p>".repeat(6)}</article>`, "https://desk.example/guide");
  assert.equal(p.title, "A guide");
  assert.equal(p.site, "The Desk");
  assert.deepEqual(p.blocks.slice(0, 7).map((b) => b.t), ["p", "p", "li", "li", "li", "li", "h"]);
  assert.deepEqual(p.blocks.filter((b) => b.t === "li").map((b) => ("n" in b ? b.n : 0)), [0, 0, 1, 2]);
  assert.deepEqual(linksOf(p), [{ url: "https://desk.example/next#a", label: "a link" }]);
  assert.deepEqual(p.blocks.filter((b) => b.t === "img").map((b) => (b as { src: string }).src), ["https://desk.example/p.png"]);
  const all = JSON.stringify(p);
  for (const no of ["bad()", "hidden", "Menu", "javascript:", "data:"]) assert.ok(!all.includes(no), no);
  assert.match(textOf(p), /a link \[1\]/);
  assert.equal(p.thin, false);
  assert.equal(readPage(`<title>App</title><div id="root"></div><script src="/x.js"></script>`, "https://a.example/").thin, true);
});
test("broken and hostile markup neither hangs nor throws", () => {
  const t = Date.now();
  for (const s of ["<".repeat(50_000), "<a ".repeat(20_000), "<div>".repeat(30_000), `<p title="${"x".repeat(100_000)}`, "<!--".repeat(20_000), "</p></div></li>".repeat(5_000), `<li>`.repeat(20_000), "&#99999999;&#xD800;&bogus;", "<script>".repeat(5_000)]) readPage(s, "https://a.example/");
  assert.ok(Date.now() - t < 6000, `${Date.now() - t} ms`);
});

test("only public addresses are read, on each redirect again", async () => {
  delete process.env.APP_READ_ALLOW;
  for (const u of ["http://127.0.0.1/", "http://10.0.0.4/", "http://169.254.169.254/latest", "http://[::1]/", "http://localhost/", "http://100.100.1.1/", "http://a.internal/", "https://x.example:8443/", "file:///etc/passwd", "http://user:pw@example.com/", "http://[::ffff:127.0.0.1]/", "http://0.0.0.0/", "http://2130706433/"]) await assert.rejects(getPublic(u, "*/*"), undefined, u);
  const s = createServer((q, r) => (q.url === "/away" ? r.writeHead(302, { location: "http://127.0.0.1:1/secret" }).end() : q.url === "/svg" ? r.writeHead(200, { "content-type": "image/svg+xml" }).end("<svg/>") : r.writeHead(200, { "content-type": "text/html" }).end("x".repeat(q.url === "/big" ? 5_000_000 : 5)))).listen(0, "127.0.0.1");
  await new Promise((ok) => s.once("listening", ok));
  const at = `127.0.0.1:${(s.address() as AddressInfo).port}`;
  process.env.APP_READ_ALLOW = at;
  try {
    assert.equal((await getPublic(`http://${at}/`, "*/*")).bytes.length, 5);
    await assert.rejects(getPublic(`http://${at}/away`, "*/*"), /port|private/);
    await assert.rejects(getPublic(`http://${at}/big`, "*/*"), /too big/);
    const seen: string[] = [];
    await assert.rejects(getPublic(`http://${at}/away`, "*/*", undefined, (to) => { seen.push(to); throw new Error("not there"); }), /not there/);
    assert.deepEqual(seen, ["http://127.0.0.1:1/secret"], "each address it is sent on to is seen before it is called on");
    await assert.rejects(getPicture(`http://${at}/svg`), /not a picture/);
  } finally {
    delete process.env.APP_READ_ALLOW;
    s.close();
  }
});
test("an address he types is a web address or nothing", () => {
  assert.equal(addressOf("example.com/a#b"), "https://example.com/a");
  assert.equal(addressOf("example.com:8080"), "https://example.com:8080/");
  for (const no of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", " "]) assert.throws(() => addressOf(no), /not a web address/, no);
});

let site: ChildProcess, dir: string, port: number;
/** A page served by a program of its own, started in `cwd`; what it was asked is at /seen. */
const serve = async (cwd: string): Promise<{ proc: ChildProcess; port: number }> => {
  const proc = spawn(process.execPath, ["-e", SITE], { cwd, stdio: ["ignore", "pipe", "inherit"] }), at = await new Promise<number>((ok) => proc.stdout!.once("data", (b) => ok(Number(b))));
  return { proc, port: at };
};
const asked = async (p = port) => (await (await fetch(`http://127.0.0.1:${p}/seen`)).json()) as Array<Record<string, unknown>>;
const SITE = `const seen = [];
require("node:http").createServer((q, r) => {
    if (q.url === "/seen") return void r.writeHead(200).end(JSON.stringify(seen));
    seen.push({ url: q.url, how: q.method, cookie: q.headers.cookie, auth: q.headers.authorization, all: JSON.stringify(q.headers) });
    if (q.url === "/out") return void r.writeHead(302, { location: "https://elsewhere.example/" }).end();
    if (q.url === "/in") return void r.writeHead(302, { location: "/there?x=1" }).end();
    if (q.url === "/a.js") return void r.writeHead(200, { "content-type": "text/javascript" }).end('import a from "/b.js"; const x = "/api";');
    r.writeHead(200, { "content-type": "text/html", "set-cookie": "theirs=1; Path=/" }).end('<html><head><link rel="stylesheet" href="/a.css"></head><body>hi</body></html>');
  }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });`;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "previews-"));
  for (const d of ["b1", "b2", "work", "elsewhere"]) mkdirSync(join(dir, d));
  ({ proc: site, port } = await serve(join(dir, "b1")));
  writeFileSync(join(dir, "b1/preview.json"), JSON.stringify({ url: `http://127.0.0.1:${port}/`, title: "Desk", at: "x" }));
});
after(() => void site.kill());
test("a preview passes through under its ticket: fenced, without his sign-in, and never a way back into the gateway", async () => {
  const note = previewOf(dir, "b1")!, app = new Hono();
  app.use("*", previewRoad(19999));
  app.all("*", (c) => c.text("the app itself"));
  const src = ticketFor("omer", "b1", note), his = { Cookie: "ahi_token=secret", Authorization: "Bearer secret", "X-AHI-Token": "secret" };
  const r = await app.request(src, { headers: his }), html = await r.text();
  assert.match(r.headers.get("content-security-policy")!, /^sandbox (?!.*allow-same-origin)/);
  assert.equal(r.headers.get("set-cookie"), null);
  assert.ok(html.includes(`href="${src}a.css"`));
  assert.ok(!JSON.stringify(await asked()).includes("secret"));
  await app.request(src);
  assert.equal((await asked()).at(-1)!.cookie, "theirs=1", "its own cookie comes back to it, kept here");
  assert.equal(ticketFor("omer", "b1", note), src, "one ticket for him");
  assert.notEqual(ticketFor("dina", "b1", note), src, "another for somebody else");
  assert.equal((await app.request(`${src}in`)).headers.get("location"), `${src}there?x=1`);
  assert.match(await (await app.request(`${src}out`)).text(), /leads outside/);
  assert.match(await (await app.request(`${src}a.js`)).text(), new RegExp(`from "${src}b.js".*"/api"`));
  assert.equal((await app.request(`/app/preview/${"x".repeat(32)}/`)).status, 410);
  assert.equal(await (await app.request("/app/preview/short/")).text(), "the app itself");
  assert.equal((await app.request(`${src}/elsewhere.example/`)).status, 403, "//host is not a way out");
  const back = new Hono();
  back.use("*", previewRoad(port));
  assert.equal((await back.request(src)).status, 403, "the gateway's own port");
  assert.equal(previewOf(dir, "../b1"), null);
});
test("only what the build started itself is its page: not another program of this machine, not the network", async () => {
  const other = await serve(join(dir, "elsewhere")), app = new Hono();
  app.use("*", previewRoad(19999));
  const note = (url: string) => { writeFileSync(join(dir, "b2/preview.json"), JSON.stringify({ url, title: "x", at: "x" })); return previewOf(dir, "b2"); };
  try {
    const n = note(`http://127.0.0.1:${other.port}/`)!;
    assert.equal(await answers(n), false);
    assert.match(await (await app.request(ticketFor("omer", "b2", n))).text(), /not running right now/);
    assert.deepEqual(await asked(other.port), [], "nothing was asked of it");
    for (const far of ["http://10.0.0.4/", "http://169.254.169.254/latest", "https://example.com/", "http://vault.internal:8200/"]) assert.equal(note(far), null, far);
    writeFileSync(join(dir, "b2/meta.json"), JSON.stringify({ workdir: join(dir, "elsewhere") }));
    assert.equal(await answers(note(`http://127.0.0.1:${other.port}/`)!), true, "the build's own work folder");
  } finally {
    other.proc.kill();
  }
});
test("a preview's own addresses are put right, others are left alone; the script that does it is sound", () => {
  assert.equal(rehome(`<img src="/a.png" srcset="/a.png 1x, /b.png 2x"><a href="//x.example/">x</a><a href="b">`, "text/html", "/P"), `<img src="/P/a.png" srcset="/P/a.png 1x, /P/b.png 2x"><a href="//x.example/">x</a><a href="b">`);
  assert.equal(rehome(`a{background:url(/x.png)}b{background:url("//c/x")}`, "text/css", "/P"), `a{background:url(/P/x.png)}b{background:url("//c/x")}`);
  assert.equal(rehome(`import("/a.js"); import '/b.css'; export * from "/c.js"; fetch("/api")`, "text/javascript", "/P"), `import("/P/a.js"); import '/P/b.css'; export * from "/P/c.js"; fetch("/api")`);
  assert.doesNotThrow(() => new Function(home("/P")));
});

test("what pressing something would do", () => {
  for (const [label, want] of [["Place order", "money"], ["Pay $40", "money"], ["Publish", "publish"], ["Send", "message"], ["Reply", "message"], ["Money down: $2950", null], ["Next", null], ["Show details", null]] as const) assert.equal(pressing({ label }), want, label);
  assert.equal(pressing({ label: "Continue", sends: true }), "message", "a form that is sent off, whatever its button says");
  assert.ok(cardNumber("my card 4242 4242 4242 4242 thanks"));
  assert.ok(!cardNumber("order 1234567890123"));
});
test("an agent uses only what he was handed: links in Only look, a yes for what buys, and nothing after it is taken back", async () => {
  const asked: string[] = [], shown: Array<Record<string, unknown>> = [];
  let yes = false, turn: { userId: string; bot: string; perm: "look" | "ask" | "act" } | null = { userId: "omer", bot: "michael", perm: "act" };
  const user = { userId: "omer", agents: ["michael", "zali"] } as never, handlers = new Map<string, (x: { user: never; body: Record<string, unknown> }) => unknown>();
  const controls = [{ n: 1, what: "button", label: "Next" }, { n: 2, what: "button", label: "Buy now" }, { n: 3, what: "text field", label: "Name" }, { n: 4, what: "password field", label: "Your word is opal-tide-9", secret: true }, { n: 5, what: "link", label: "Second screen", link: true, to: "/two" }, { n: 6, what: "link", label: "Buy it now", link: true, to: "/two" }, { n: 7, what: "link", label: "Here", link: true, to: "/account/delete?id=4" }, { n: 8, what: "link", label: "Runs something" }, { n: 9, what: "password field", label: "4242 4242 4242 4242", value: "hunter2", secret: true }];
  const panel = new Panel({
    gate: { askFor: async (_t: unknown, a: { title: string }) => (asked.push(a.title), { allow: yes, message: "No." }), turnFor: () => turn } as never,
    previews: () => [{ id: "bld-1", title: "Desk", who: "zali", build: "1", live: true, note: { url: "http://127.0.0.1:1/", title: "Desk", at: "", home: [] } }],
    user: (id) => (id === "omer" ? user : null), may: () => true,
    step: (_u, id) => queueMicrotask(async () => {
      const s = (await handlers.get("/app/panel/take")!({ user, body: { id, tabs: ["t1"] } })) as { do: Record<string, unknown> | null };
      if (!s.do) return;
      shown.push(s.do);
      await handlers.get("/app/panel/did")!({ user, body: { id, ok: true, v: s.do.do === "look" ? { title: "Desk", at: "/", text: "Hi", controls } : {} } });
    }),
  });
  const app = new Hono();
  panel.routes(app, ((_m: string, path: string, _l: string, fn: never) => void handlers.set(path, fn)) as never);
  const call = async (name: string, args = {}) => { const r = await (await app.request("/api/app/panel", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json(); return `${r.result.isError ? "NO " : ""}${r.result.content[0].text}`; };
  assert.match(await call("look"), /^NO No page was handed to you/);
  const hand = (bot: string | null) => handlers.get("/app/panel/drive")!({ user, body: { tab: "t1", bot, build: "bld-1" } });
  await hand("zali");
  assert.match(await call("look"), /^NO/, "handed to somebody else");
  await hand("michael");
  assert.match(await call("look"), /\[2\] button: Buy now/);
  assert.doesNotMatch(await call("look"), /opal-tide/, "a secret field is only called a password field, whatever the page calls it");
  assert.match(await call("look"), /\[4\] password field: password field/);
  assert.doesNotMatch(await call("click", { n: 5 }), /^NO/);
  assert.deepEqual(shown.filter((s) => s.do !== "look").map((s) => [s.do, s.to]), [["follow", "/two"]], "a link that asks nobody runs none of the page's code in Work without asking either, and goes only where it led when it was read");
  assert.doesNotMatch(await call("click", { n: 1 }), /^NO/);
  assert.equal(asked.length, 0);
  assert.match(await call("click", { n: 2 }), /^NO No\./);
  assert.equal(asked.length, 1, "asked even in Work without asking");
  assert.ok(!shown.some((s) => s.do === "click" && s.n === 2), "not pressed");
  assert.match(await call("type", { n: 4, text: "x" }), /^NO Passwords/);
  assert.match(await call("type", { n: 3, text: "4242 4242 4242 4242" }), /^NO Passwords and card/);
  turn = { ...turn!, perm: "look" };
  assert.match(await call("click", { n: 1 }), /^NO .*Only look/);
  assert.doesNotMatch(await call("click", { n: 5 }), /^NO/, "a link");
  assert.equal(shown.filter((s) => s.do !== "look").at(-1)!.do, "follow", "gone to, not pressed: none of the page's own code runs");
  for (const n of [6, 7, 8]) assert.match(await call("click", { n }), /^NO .*Only look/, `link ${n}`);
  assert.equal(asked.length, 1);
  turn = { ...turn, perm: "act" };
  for (const n of [6, 7]) assert.match(await call("click", { n }), /^NO No\./, `link ${n} asks`);
  assert.equal(asked.length, 3);
  assert.doesNotMatch(await call("look"), /hunter2|4242/, "what stands in a password field, or is a card number, stays on his screen");
  asked.length = 1;
  turn = { ...turn, perm: "ask" };
  yes = true;
  assert.doesNotMatch(await call("click", { n: 1 }), /^NO/);
  assert.equal(asked.length, 2, "Ask first asks for a plain button");
  await hand(null);
  assert.match(await call("click", { n: 1 }), /^NO No page was handed to you/);
  turn = null;
  assert.equal((await app.request("/api/app/panel", { method: "POST", body: "{}" })).status, 401, "a turn that is over");
});
test("finding: each word anywhere, accents and case aside, and the part where it stands", () => {
  const { match } = matcher("Résumé deal");
  assert.ok(match("The DEAL", "my resume"));
  assert.ok(!match("the deal"));
  assert.match(around(`${"word ".repeat(60)}needle ${"tail ".repeat(60)}`, "needle"), /^… .*needle.* …$/);
});

test("a page is read only when the app asks for it: a picture, a frame or a link in something shown cannot make this server call on an address by itself", async () => {
  const hits: string[] = [], site = createServer((q, a) => { hits.push(q.url!); a.setHeader("content-type", "text/html"); a.end("<title>x</title><article><p>words</p></article>"); });
  await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok)); const at = `127.0.0.1:${(site.address() as AddressInfo).port}`, had = process.env.APP_READ_ALLOW; process.env.APP_READ_ALLOW = at;
  const app = new Hono(), who = { userId: "omer", admin: true, agents: ["michael"] } as any, p = new Panel({ gate: {} as never, previews: () => [], user: () => who, may: () => true, step: () => {} } as never); p.routes(app, router(app as any, () => who));
  const ask = (dest?: string) => app.request(`/app/web/page?url=${encodeURIComponent(`http://${at}/?said=secret`)}`, { headers: dest ? { "Sec-Fetch-Dest": dest } : {} });
  try {
    for (const dest of ["image", "style", "document", "iframe", "font", "video", "audio", "script"]) assert.equal((await ask(dest)).status, 404, dest);
    assert.deepEqual(hits, []);
    for (const dest of ["empty", undefined]) assert.equal((await ask(dest)).status, 200, dest);
    assert.equal(hits.length > 0, true);
  } finally { site.close(); if (had === undefined) delete process.env.APP_READ_ALLOW; else process.env.APP_READ_ALLOW = had; }
});

test("a page that is only read: the same questions as the real one, before this server calls on the address", async () => {
  const hits: string[] = [], site = createServer((q, a) => { hits.push(q.url!); if (q.url!.startsWith("/story?")) return void a.writeHead(302, { location: q.url!.includes("on") && !q.url!.includes("gone") ? "/vote?s=1" : "http://127.0.0.1:1/x" }).end(); a.setHeader("content-type", "text/html"); a.end(`<title>x</title><article>${"<p>words and more words, enough of them to be a page that somebody reads</p>".repeat(6)}</article>`); });
  await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
  const at = `127.0.0.1:${(site.address() as AddressInfo).port}`, had = process.env.APP_READ_ALLOW, asked: string[] = [];
  process.env.APP_READ_ALLOW = `${at},127.0.0.1:1`;
  let yes = false;
  const user = { userId: "omer", agents: ["michael"] } as never, handlers = new Map<string, (x: never) => unknown>();
  const p = new Panel({ gate: { askFor: async (_t: unknown, a: { title: string }) => (asked.push(a.title), { allow: yes, message: "No." }) } as never, previews: () => [], user: () => user, may: () => true, step: (_u, id) => queueMicrotask(async () => { await handlers.get("/app/panel/take")!({ user, body: { id, tabs: [] } } as never); await handlers.get("/app/panel/did")!({ user, body: { id, ok: true } } as never); }) } as never);
  p.routes(new Hono(), ((_m: string, path: string, _l: string, fn: never) => void handlers.set(path, fn)) as never);
  const open = (perm: "look" | "act", path: string) => p.use({ userId: "omer", bot: "michael", perm }, "open", { url: `http://${at}${path}` });
  try {
    for (const path of ["/unsubscribe?u=77", "/account/delete?id=4", "/?m=him%40example.com"]) {
      await assert.rejects(open("look", path), /Only look/, path);
      await assert.rejects(open("act", path), /^Error: No\./, path);
    }
    await assert.rejects(open("act", "/?c=4242424242424242"), /card number or a key/);
    assert.deepEqual(hits, [], "nothing was asked of the site");
    assert.equal(asked.length, 3);
    assert.match(await open("look", "/story"), /words/);
    yes = true;
    assert.match(await open("act", "/unsubscribe?u=77"), /words/);
    assert.deepEqual(hits, ["/story", "/unsubscribe?u=77"]);
    // A vote behind a link is a vote however he gets there: opened, followed, or led on to it.
    hits.length = 0, asked.length = 0, yes = false;
    await assert.rejects(open("look", "/vote?s=1"), /Only look/);
    await assert.rejects(open("act", "/vote?s=1"), /^Error: No\./);
    assert.match(await open("look", "/post/7"), /words/, "that only names a page");
    await assert.rejects(open("act", "/story?on=1"), /leads on to an address at 127\.0\.0\.1 where being opened does something, so it was not followed/);
    await assert.rejects(open("act", "/story?gone=1"), /leads on to did not answer/);
    assert.deepEqual(hits, ["/post/7", "/story?on=1", "/story?gone=1"]);
    assert.match(textOf(await p.read(`http://${at}/story?on=1`)), /words/, "his own way there stays as it is");
    assert.equal(hits.at(-1), "/vote?s=1");
  } finally { site.close(); if (had === undefined) delete process.env.APP_READ_ALLOW; else process.env.APP_READ_ALLOW = had; }
});
test("the page before is not kept any more and is not opened again: that stops no other address, and what is a deed is still asked about", async (t) => {
  const hits: string[] = [], asked: string[] = [], handlers = new Map<string, (x: never) => unknown>(), user = { userId: "omer", agents: ["michael"] } as never;
  let yes = true;
  const get = async (url: string) => (hits.push(new URL(url).pathname), { url, mime: "text/html", bytes: Buffer.from(`<title>x</title><article><p>${"plain words ".repeat(60)}</p></article>`) });
  const p = new Panel({ gate: { askFor: async (_t: unknown, a: { title: string }) => (asked.push(a.title), { allow: yes, message: "No." }) } as never, previews: () => [], user: () => user, may: () => true, get, step: (_u, id) => queueMicrotask(async () => { await handlers.get("/app/panel/take")!({ user, body: { id, tabs: [] } } as never); await handlers.get("/app/panel/did")!({ user, body: { id, ok: true } } as never); }) } as never);
  p.routes(new Hono(), ((_m: string, path: string, _l: string, fn: never) => void handlers.set(path, fn)) as never);
  const open = (path: string) => p.use({ userId: "omer", bot: "michael", perm: "act" }, "open", { url: `https://a.example${path}` });
  await open("/unsubscribe?u=77");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 11 * 60_000 });
  assert.match(await open("/story"), /plain words/);
  assert.deepEqual(hits, ["/unsubscribe", "/story"], "the one before is not opened again");
  t.mock.timers.setTime(Date.now() + 1);
  yes = false;
  await assert.rejects(open("/vote?s=1"), /^Error: No\./);
  assert.equal(asked.length, 2);
});
test("without the lock a page is read only where he wrote http, or wrote neither and nobody answers to https", async () => {
  const tried: string[] = [];
  let why = "ECONNREFUSED";
  const get = async (url: string) => { tried.push(url); if (url.startsWith("https:")) throw Object.assign(new Error("x"), { code: why }); return { url, mime: "text/html", bytes: Buffer.from("<title>x</title><article><p>plain words</p></article>") }; };
  const p = new Panel({ gate: {} as never, previews: () => [], user: () => null, may: () => true, step: () => {}, get } as never), S = "https://old.example/", H = "http://old.example/";
  await assert.rejects(p.read(S), /did not open/);
  assert.deepEqual(tried.splice(0), [S], "he wrote https");
  for (why of ["ECONNRESET", "EPROTO", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED"]) await assert.rejects(p.read(S, true), /did not open/, why);
  assert.deepEqual([...new Set(tried.splice(0))], [S], "it was not refused, somebody was there");
  why = "ECONNREFUSED";
  assert.equal((await p.read(S, true)).url, H);
  assert.deepEqual(tried.splice(0), [S, H]);
  await assert.rejects(p.read(S), /did not open/, "and what was read so is not given out for the https address");
  assert.deepEqual(tried.splice(0), [S]);
  assert.equal((await p.read(H)).url, H);
});
const selfSigned = () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-")), [key, cert] = ["k.pem", "c.pem"].map((f) => join(dir, f));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
    return { privateKey: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
test("from an address with a lock nobody is led on to one without; and it is the first address that has to refuse before the old way is tried", async () => {
  const { privateKey, cert } = selfSigned(), hits: string[] = [], at = (s: Server) => `127.0.0.1:${(s.address() as AddressInfo).port}`;
  const plain = createServer((q, a) => { hits.push(q.url!); a.end("x"); }).listen(0, "127.0.0.1");
  const locked = tls({ key: privateKey, cert }, (q, a) => void a.writeHead(302, { location: q.url === "/down" ? `http://${at(plain)}/down` : "https://127.0.0.1:1/" }).end()).listen(0, "127.0.0.1");
  await Promise.all([plain, locked].map((s) => new Promise((ok) => s.once("listening", ok))));
  const had = [process.env.APP_READ_ALLOW, process.env.NODE_TLS_REJECT_UNAUTHORIZED];
  process.env.APP_READ_ALLOW = `${at(plain)},${at(locked)},127.0.0.1:1`;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const p = new Panel({ gate: {} as never, previews: () => [], user: () => null, may: () => true, step: () => {} } as never);
  try {
    await assert.rejects(p.read(`https://${at(locked)}/down`), /without a lock/);
    await assert.rejects(p.read(`https://${at(locked)}/refused`, true), /leads on to did not answer/);
    assert.deepEqual(hits, []);
  } finally {
    (plain.close(), locked.close());
    for (const [i, k] of ["APP_READ_ALLOW", "NODE_TLS_REJECT_UNAUTHORIZED"].entries()) if (had[i] === undefined) delete process.env[k]; else process.env[k] = had[i];
  }
});
