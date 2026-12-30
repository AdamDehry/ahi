// Files in parts: a long recording starts in its middle without what is before it being read, and every way of asking for a part is answered right.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, openSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { registerDocTreeRoutes } from "../src/doc-tree.js";
import { rangeOf, sendFile } from "../src/file-range.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "file-range-")));
after(() => rmSync(root, { recursive: true, force: true }));
const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 251));
mkdirSync(join(root, "AHI_OS")); mkdirSync(join(root, "talks"));
for (const f of ["talks/episode.mp3", "talks/clip.mov", "AHI_OS/inside.mp3", "talks/api-token.mp3"]) writeFileSync(join(root, f), bytes);
writeFileSync(join(root, "talks/empty.wav"), "");
symlinkSync(join(root, "AHI_OS/inside.mp3"), join(root, "talks/link.mp3"));
const open = () => readdirSync("/proc/self/fd").filter((f) => { try { return readlinkSync(`/proc/self/fd/${f}`).startsWith(root); } catch { return false; } }).length;

describe("the part that was asked for", () => {
  it("reads every form a browser sends, and refuses what is not in the file", () => {
    assert.deepEqual(rangeOf("bytes=0-", 10), [0, 9]); assert.deepEqual(rangeOf("bytes=0-1", 10), [0, 1]); assert.deepEqual(rangeOf("bytes=4-900", 10), [4, 9]);
    assert.deepEqual(rangeOf("bytes=-3", 10), [7, 9]); assert.deepEqual(rangeOf("bytes=-30", 10), [0, 9]);
    for (const bad of ["bytes=10-", "bytes=5-4", "bytes=-0", "bytes=-", "bytes=a-b", "bytes=0-1,4-5", "items=0-1", "bytes=99999999999999999999-"]) assert.equal(rangeOf(bad, 10), null, bad);
    assert.equal(rangeOf("bytes=0-", 0), null);
  });
  it("closes the file however the answer ends: read whole, given up, refused, or only asked about", async () => {
    const send = (range?: string, method = "GET") => sendFile(openSync(join(root, "talks/episode.mp3"), "r"), { "Content-Type": "audio/mpeg" }, { method, range });
    const whole = send(); assert.equal(whole.status, 200); assert.equal(whole.headers.get("accept-ranges"), "bytes"); assert.ok(Buffer.from(await whole.arrayBuffer()).equals(bytes));
    const part = send("bytes=200000-200099"); assert.equal(part.status, 206); assert.equal(part.headers.get("content-range"), "bytes 200000-200099/300000"); assert.equal(part.headers.get("content-length"), "100"); assert.ok(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(200000, 200100)));
    const left = send("bytes=0-").body!.getReader(); await left.read(); await left.cancel();
    const no = send("bytes=400000-"); assert.equal(no.status, 416); assert.equal(no.headers.get("content-range"), "bytes */300000");
    const head = send(undefined, "HEAD"); assert.equal(head.headers.get("content-length"), "300000"); assert.equal(head.body, null);
    // Only GET knows parts (RFC 9110, 14.2): asked about, a file is described whole, whatever part was named (r4 B5).
    for (const range of ["bytes=5-9", "bytes=400000-", "junk"]) { const h = send(range, "HEAD"); assert.deepEqual([h.status, h.headers.get("content-length"), h.headers.get("content-range"), h.body], [200, "300000", null, null], range); }
    await new Promise((r) => setTimeout(r, 50)); assert.equal(open(), 0, "nothing stays open");
  });
});

describe("a recording among All files", () => {
  let who: { userId: string; admin?: boolean; operator?: boolean } | null = null;
  const app = new Hono(); registerDocTreeRoutes(app, { resolveUser: () => who, root: () => root });
  const raw = (path: string, range?: string) => app.request(`/app/docs/raw?path=${encodeURIComponent(path)}`, { headers: range ? { Range: range } : {} });
  it("says it is sound or video, and is read in parts by whoever may open it", async () => {
    who = { userId: "omer", admin: true };
    assert.equal((await (await app.request("/app/docs/preview?path=talks/episode.mp3")).json()).kind, "audio"); assert.equal((await (await app.request("/app/docs/preview?path=talks/clip.mov")).json()).kind, "video");
    const r = await raw("talks/episode.mp3", "bytes=1000-1009"); assert.equal(r.status, 206); assert.equal(r.headers.get("content-type"), "audio/mpeg"); assert.equal(r.headers.get("cache-control"), "no-store"); assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [...bytes.subarray(1000, 1010)]);
    assert.equal((await raw("talks/empty.wav")).status, 200);
  });
  it("keeps the same doors shut as before, asked for in parts or whole", async () => {
    for (const range of [undefined, "bytes=0-1"]) {
      who = { userId: "omer", admin: true }; for (const p of ["AHI_OS/inside.mp3", "talks/link.mp3", "talks/api-token.mp3", "../x.mp3", "talks/none.mp3", "talks"]) assert.equal((await raw(p, range)).status, 404, p);
      who = { userId: "dana" }; assert.equal((await raw("talks/episode.mp3", range)).status, 403);
      who = null; assert.equal((await raw("talks/episode.mp3", range)).status, 401);
    }
    who = { userId: "omer", admin: true, operator: true }; assert.equal((await raw("AHI_OS/inside.mp3", "bytes=0-1")).status, 206);
  });
});
