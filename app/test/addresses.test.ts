import assert from "node:assert/strict";
import test from "node:test";
import { cutWhole, plain } from "../src/app-next/needs.js";
import { addresses, brief, filePaths } from "../web/src/lib/addresses.js";

const hrefs = (s: string) => addresses(s).map((x) => x.href);
test("web addresses in plain words: whole, without the sentence's own marks", () => {
  assert.deepEqual(hrefs("It is up at https://app-dev.example.com/front-door/. Look (https://a.org/x_(y)), or see shop.example.com/cars?m=1, today."), ["https://app-dev.example.com/front-door/", "https://a.org/x_(y)", "https://shop.example.com/cars?m=1"]);
  assert.deepEqual(hrefs("**https://a.com/b** and [the page](https://c.io/d)"), ["https://a.com/b", "https://c.io/d"]);
  assert.deepEqual(hrefs("Write to info@example.com, read web/src/a.com.ts, version 1.2.io3, file notes.md, e.g. this, ~/x.com/y"), []);
  for (const { at, said } of addresses("see example.com/a, then b.org")) assert.ok("see example.com/a, then b.org".startsWith(said, at));
  const t = Date.now(); addresses("a".repeat(60_000) + " " + "a-".repeat(30_000) + " " + "a.".repeat(20_000)); filePaths("~/" + "a/".repeat(30_000) + " `~/".repeat(3000));
  assert.ok(Date.now() - t < 2000, "a long line does not hold the app up");
});
test("in short, an address still says where it really goes", () => {
  const says = (s: string) => brief(s, addresses(s)[0]?.href ?? s);
  assert.equal(says("https://long-trusted-looking-username-of-your-own-bank.com@evil.com/pay"), "evil.com/pay");
  assert.equal(says("https://bank.com:pw@evil.com"), "evil.com");
  assert.equal(says("https://bank.com\\@evil.com/x"), "bank.com\\@evil.com/x"); // a browser reads \ as /, so this one does go to the bank
  const far = `${"signin.bank.com.".repeat(6)}evil.com`;
  assert.ok(says(`https://${far}/${"x".repeat(80)}`).startsWith(`${far}/`), "the site is never cut");
  assert.equal(says("https://www.a.com/"), "a.com");
  assert.ok(says(`https://a.com:8443/${"x".repeat(80)}`).endsWith("…"));
});
test("files on this server: pages, PDFs and pictures, by full address only", () => {
  assert.deepEqual(filePaths("Saved to ~/AHI/a/page.html. Also `/home/x/AHI/my notes/Sheet 2.pdf`, (/mnt/v/b.PNG) and ~/AHI/a/page.html"), ["~/AHI/a/page.html", "/home/x/AHI/my notes/Sheet 2.pdf", "/mnt/v/b.PNG"]);
  assert.deepEqual(filePaths("https://a.com/home/x/b.html, /etc/x.png, ~/AHI/run.sh, src/a.html, ~/a.html.bak"), []);
});
test("a note cut short never ends inside an address", () => {
  const url = "https://app-dev.example.com/front-door/index.html", s = `${"word ".repeat(80)}${url} and more after it`;
  assert.ok(cutWhole(s, 420).includes(`${url} …`));
  assert.equal(cutWhole("short", 420), "short");
  assert.equal(cutWhole("word ".repeat(200), 420).length <= 420, true);
  assert.ok(!cutWhole(`${"word ".repeat(80)}https://a.com/${"x".repeat(900)}`, 420).includes("https"));
});
test("the note behind an update keeps its addresses whole", () => {
  assert.equal(plain("## Done\n**https://a.com/x__y** [the sheet](https://b.org/s?a=1) `npm test`"), "Done\nhttps://a.com/x__y the sheet (https://b.org/s?a=1) npm test");
  assert.equal(plain("Open\n```\nhttps://a.com/b\n```\n[https://a.com/b](https://a.com/b)"), "Open\nhttps://a.com/b\n\nhttps://a.com/b");
  assert.deepEqual(filePaths(plain("Kept at `~/AHI/my notes/a.html`, ran ```\nrm x\n```")), ["~/AHI/my notes/a.html"]);
});
