/** A picture or a page from a search: the one he sees is the one he gets, also when the same words bring another list by now. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { findRoutes } from "../src/app-next/find.js";

test("the picture on the screen is the one attached; one that is gone from the list says so, and no search is paid for again", async () => {
  const pic = (n: string) => ({ title: n, link: `https://${n}.test/`, imageUrl: `https://${n}.test/full.jpg`, thumbnailUrl: `https://${n}.test/small.jpg`, domain: `${n}.test` });
  let now: ReturnType<typeof pic>[] | null = [pic("barn"), pic("house")], asked = 0;
  const kept: string[] = [], routes = new Map<string, (x: never) => Promise<{ images: Array<{ id: string }> }>>();
  findRoutes(((_m: string, path: string, _who: string, fn: never) => routes.set(path, fn)) as never, {
    thread: () => [], label: (b) => b, more: [],
    search: () => ({ search: async () => (asked++, { ok: true, usage: {}, results: { images: now } }), known: () => (now ? { images: now } : null) }) as never,
    keep: async (_u, _n, data) => (kept.push(String(data)), { id: "m1" }),
    image: async (url) => ({ bytes: Buffer.from(url), mime: "image/jpeg" }) as never,
  });
  const user = { userId: "omer", agents: [] }, ask = (path: string, more: object) => routes.get(path)!({ user, ...more } as never);
  const { images } = await ask("/app/find/web", { c: { req: { query: (k: string) => ({ q: "barn", kind: "images" })[k] } } });
  now = [pic("shed"), pic("barn"), pic("house")];
  await ask("/app/find/attach", { body: { q: "barn", id: images[0].id } });
  assert.deepEqual(kept, ["https://barn.test/full.jpg"]);
  now = null;
  await assert.rejects(ask("/app/find/attach", { body: { q: "barn", id: images[0].id } }), /Search again/);
  assert.equal(asked, 1);
});
