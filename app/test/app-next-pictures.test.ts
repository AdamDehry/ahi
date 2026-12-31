// The pictures of a shown web page: what is not a picture is refused before its bytes come, none is huge, not all at once.
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { after, before, test } from "node:test";
import { pictureReader } from "../web/src/next/pictures";

const MB = 1_000_000, sent = new Map<string, number>(), gone: string[] = [];
let server: Server, base = "", open = 0, most = 0;
/** Sends `size` bytes a little at a time, for as long as somebody reads. */
function pour(res: ServerResponse, name: string, size: number): void {
  const piece = Buffer.alloc(64_000);
  const more = () => {
    while (!res.destroyed && sent.get(name)! < size) {
      const n = Math.min(piece.length, size - sent.get(name)!);
      sent.set(name, sent.get(name)! + n);
      if (!res.write(piece.subarray(0, n))) return void res.once("drain", more);
    }
    if (!res.destroyed) res.end();
  };
  more();
}
before(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url!, "http://x"), name = u.searchParams.get("n")!, size = Number(u.searchParams.get("size"));
    sent.set(name, 0);
    most = Math.max(most, ++open);
    res.on("close", () => { open--; if (!res.writableFinished) gone.push(name); });
    res.writeHead(Number(u.searchParams.get("status") ?? 200), { "Content-Type": u.searchParams.get("type") ?? "image/png", ...(u.searchParams.has("quiet") ? {} : { "Content-Length": String(size) }) });
    setTimeout(() => pour(res, name, size), Number(u.searchParams.get("wait") ?? 0)).unref();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
});
after(() => { server.closeAllConnections(); server.close(); });
const at = (n: string, size: number, more = "") => `${base}?n=${n}&size=${size}${more}`;
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok()); };

test("a picture comes whole", async () => {
  const b = await pictureReader()(at("one", 3 * MB));
  assert.equal(b?.size, 3 * MB);
});
test("sound, video and anything else that is not a picture is let go before it is read", async () => {
  const read = pictureReader();
  for (const type of ["video/mp4", "audio/mpeg", "application/pdf", "text/html"]) {
    const n = type.replace("/", "-");
    assert.equal(await read(at(n, 200 * MB, `&type=${type}`)), null, type);
    await until(() => gone.includes(n));
    assert.ok(sent.get(n)! < 10 * MB, `${type}: ${sent.get(n)} sent`);
  }
  assert.equal((await read(at("after", MB)))?.size, MB, "and they took nothing from the pictures");
});
test("one that is too big is let go, whether it says its size or not", async () => {
  const read = pictureReader();
  assert.equal(await read(at("huge", 200 * MB)), null);
  assert.equal(await read(at("huge-quiet", 200 * MB, "&quiet=1")), null);
  await until(() => gone.includes("huge") && gone.includes("huge-quiet"));
  assert.ok(sent.get("huge")! < 10 * MB && sent.get("huge-quiet")! < 20 * MB, `${sent.get("huge")} ${sent.get("huge-quiet")}`);
});
test("all together have a limit too: the first ones come, the rest are gaps, a small one still fits", async () => {
  const read = pictureReader(), got = await Promise.all(Array.from({ length: 6 }, (_, i) => read(at(`all-${i}`, 7 * MB))));
  assert.deepEqual(got.map((b) => b?.size ?? 0), [7 * MB, 7 * MB, 7 * MB, 7 * MB, 0, 0]);
  assert.equal((await read(at("small", MB)))?.size, MB);
});
test("a few at a time, and one that is not there or breaks gives its turn back", async () => {
  await until(() => open === 0);
  most = 0;
  const read = pictureReader(), got = await Promise.all([...Array.from({ length: 6 }, (_, i) => read(at(`no-${i}`, 10, "&status=404"))), read("http://127.0.0.1:1/"), ...Array.from({ length: 20 }, (_, i) => read(at(`few-${i}`, 1000, "&wait=20")))]);
  assert.deepEqual(got.map((b) => b?.size ?? 0), [...Array(7).fill(0), ...Array(20).fill(1000)]);
  assert.ok(most > 1 && most <= 4, `${most} at once`);
});
test("nothing comes any more: what is out and what waits are gaps after one wait, not one wait each; one that keeps coming is not cut off", { timeout: 5000 }, async () => {
  const t = Date.now(), got = await Promise.all([pictureReader(300)(at("ok", 1000)), ...((read) => Array.from({ length: 12 }, (_, i) => read(at(`stall-${i}`, 1000, "&wait=60000"))))(pictureReader(300))]);
  assert.deepEqual(got.map((b) => b?.size ?? 0), [1000, ...Array(12).fill(0)]); assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`);
  const read = pictureReader(300), slow = await Promise.all(Array.from({ length: 12 }, (_, i) => read(at(`steady-${i}`, 1000, "&wait=200"))));
  assert.deepEqual(slow.map((b) => b?.size ?? 0), Array(12).fill(1000), "600 ms in all, never 300 with nothing");
});
