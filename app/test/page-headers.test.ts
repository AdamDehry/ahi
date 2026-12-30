/** The headers of every answer, and a PDF that is shown a second time from the browser's own copy. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { pageHeaders } from "../src/page-headers.js";
import { mine, tagOf } from "../src/private-cache.js";

const app = new Hono();
app.use("*", pageHeaders(" https://voice.example"));
app.get("/", (c) => c.html("<p>app"));
app.get("/pdf", (c) => { const as = mine(c, tagOf("one")); return as.have ?? new Response("%PDF-1.4", { headers: { ...as.headers, "Content-Type": "application/pdf" } }); });
const frame = (r: Response) => [r.headers.get("x-frame-options"), /frame-ancestors '(\w+)'/.exec(r.headers.get("content-security-policy") ?? "")?.[1]];

test("nothing may frame the app; the app may frame its own PDF", async () => {
  const page = await app.request("/");
  assert.deepEqual(frame(page), ["DENY", "none"]);
  assert.match(page.headers.get("content-security-policy")!, /connect-src [^;]*https:\/\/voice\.example/);
  assert.deepEqual(frame(await app.request("/pdf")), ["SAMEORIGIN", "self"]);
});
test("shown again from the browser's copy, it keeps what it came with", async () => {
  const again = await app.request("/pdf", { headers: { "if-none-match": tagOf("one") } });
  assert.equal(again.status, 304);
  assert.deepEqual(frame(again), [null, undefined]);
});
