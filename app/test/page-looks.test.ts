/** What a web result looks like: its page's own mark and picture, through the guard, small, and never an error. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { PageLooks, looksOf } from "../src/search/page-looks.js";
import { normalizeSerper } from "../src/search/providers.js";

const row = (link: string, more = {}) => ({ title: "T", link, snippet: "", domain: "a.example", ...more });
const png = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: "#456" } }).png().toBuffer();
const page = (html: string) => async (url: string) => ({ url, mime: "text/html; charset=utf-8", bytes: Buffer.from(html) });

describe("looks of a web result", () => {
  it("reads the addresses a page gives, whichever way round they are written", () => {
    assert.deepEqual(looksOf(`<link href='/i.png' rel="shortcut icon"><meta content="//cdn.example/p.jpg?a=1&amp;b=2" property='og:image'>`, "https://a.example/x/y"), { icon: "https://a.example/i.png", image: "https://cdn.example/p.jpg?a=1&b=2" });
    assert.deepEqual(looksOf(`<link rel=icon href=/x.svg><link rel="apple-touch-icon" href="touch.png"><meta name="twitter:image" content="https://b.example/t.png">`, "https://a.example/x/"), { icon: "https://a.example/x/touch.png", image: "https://b.example/t.png" });
    assert.deepEqual(looksOf(`<meta property="og:image" content="javascript:alert(1)"><link rel="stylesheet" href="/a.css">`, "https://a.example/"), { icon: null, image: null });
  });
  it("the search's own picture is used without asking the page; otherwise the page is asked once for both", async () => {
    let pages = 0;
    const got: string[] = [], bytes = await png(1200, 630), l = new PageLooks({ page: async (u) => (pages++, page(`<meta property="og:image" content="/p.png"><link rel="icon" href="/i.png">`)(u)), picture: async (u) => (got.push(u), { url: u, mime: "image/png", bytes }) });
    assert.ok(await l.get(row("https://a.example/1", { image: "https://pics.example/1.png" }), "thumb"));
    assert.equal(pages, 0);
    const [icon, thumb] = await Promise.all([l.get(row("https://a.example/2"), "icon"), l.get(row("https://a.example/2"), "thumb")]);
    assert.equal(pages, 1);
    assert.deepEqual(got.slice(1).sort(), ["https://a.example/i.png", "https://a.example/p.png"]);
    assert.equal((await sharp(thumb!.bytes).metadata()).width, 320);
    assert.equal((await sharp(icon!.bytes).metadata()).width, 64);
    await l.get(row("https://a.example/2"), "thumb");
    assert.equal(got.length, 3, "kept, not fetched again");
  });
  it("a page that refuses, a broken picture, a tracking dot: no picture, no error", async () => {
    const no = new PageLooks({ page: async () => { throw new Error("403"); }, picture: async () => { throw new Error("no"); } });
    assert.equal(await no.get(row("https://a.example/", { image: "https://a.example/gone.png" }), "thumb"), null);
    const dot = await png(1, 1), junk = Buffer.from("not a picture");
    for (const bytes of [dot, junk]) assert.equal(await new PageLooks({ page: page(`<meta property="og:image" content="/d.png">`), picture: async (u) => ({ url: u, mime: "image/png", bytes }) }).get(row("https://a.example/"), "thumb"), null);
  });
  it("an address on this network is refused by the guard, wherever it is named", async () => {
    const l = new PageLooks({ page: page(`<meta property="og:image" content="http://192.168.1.1/x.png">`) });
    assert.equal(await l.get(row("https://a.example/"), "thumb"), null);
    assert.equal(await new PageLooks().get(row("http://127.0.0.1:19411/health"), "thumb"), null);
  });
  it("no more than four at once, and everyone gets a turn", async () => {
    let now = 0, most = 0;
    const l = new PageLooks({ page: async (u) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return page("")(u); } });
    await Promise.all(Array.from({ length: 20 }, (_, i) => l.get(row(`https://a.example/${i}`), "thumb")));
    assert.equal(most, 4);
  });
  it("the provider's picture comes along, and only a real address does", () => {
    const r = normalizeSerper("web", "q", { organic: [{ title: "a", link: "https://a.example/", imageUrl: "https://p.example/a.jpg" }, { title: "b", link: "https://b.example/", imageUrl: "data:image/png;base64,AA" }, { title: "c", link: "http://10.0.0.1/" }] });
    assert.equal(r.web![0].image, "https://p.example/a.jpg");
    assert.equal(r.web![1].image, undefined);
    assert.equal(r.web![2].favicon, undefined, "no outside service is asked about a bare address");
  });
});
