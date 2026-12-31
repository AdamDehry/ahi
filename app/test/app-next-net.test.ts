/** What the screens hold of the gateway's answers (web/src/next/net.ts): a file he opens is asked for again, and the last asking wins. */
import assert from "node:assert/strict";
import { test } from "node:test";

const g = globalThis as Record<string, any>, nothing = { matches: false, addEventListener() {}, removeEventListener() {} };
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {}, getElementById: () => null };
g.window ??= { addEventListener() {}, removeEventListener() {} };
g.matchMedia = () => nothing;
if (!g.navigator) g.navigator = { userAgent: "test", platform: "test", maxTouchPoints: 0 };
Object.assign(g, { innerWidth: 1200, innerHeight: 800 });
const asked: Array<(status: number, body: unknown) => void> = [];
g.fetch = () => new Promise((ok) => asked.push((status, body) => ok(new Response(JSON.stringify(body), { status }))));
const { again, use } = await import("../web/src/next/net.js");
const tick = () => new Promise((r) => setTimeout(r, 5));
/** A draw of the screen: what it shows, with whatever it asks for sent off. */
const draw = async (url: string) => { const r = { ...use(url) }; await tick(); return r; };
const answer = async (n: number, status: number, body: unknown) => { asked[n](status, body); await tick(); };

test("opened again: asked for again, and what is held stands until the answer", async () => {
  const at = "/app/docs/preview?path=a"; asked.length = 0;
  again(at); // never opened yet: nothing to do
  await draw(at); await answer(0, 200, { text: "one" });
  assert.deepEqual((await draw(at)).data, { text: "one" }); assert.equal(asked.length, 1, "drawing alone does not ask");
  again(at); again(at);
  const now = await draw(at); assert.deepEqual([now.data, now.loading], [{ text: "one" }, false]); assert.equal(asked.length, 2, "once for one opening");
  await answer(1, 200, { text: "two" }); assert.deepEqual((await draw(at)).data, { text: "two" });
});
test("an earlier asking, answered or failed late, changes nothing and does not hold up the later one", async () => {
  for (const late of [[200, { text: "early" }], [404, { error: "gone" }]] as const) {
    const at = `/app/docs/preview?path=${late[0]}`; asked.length = 0;
    await draw(at); again(at); await draw(at); assert.equal(asked.length, 2, "asked at once");
    await answer(1, 200, { text: "late" }); await answer(0, ...late);
    const r = await draw(at); assert.deepEqual([r.data, r.error], [{ text: "late" }, undefined]); assert.equal(asked.length, 2);
  }
});
test("opened again after a failure: the failure goes while it is asked for, and a new one is said beside what was held", async () => {
  const at = "/app/docs/preview?path=f"; asked.length = 0;
  await draw(at); await answer(0, 500, { error: "no" }); assert.equal((await draw(at)).error, "no");
  again(at); const r = await draw(at); assert.deepEqual([r.error, r.loading], [undefined, true]);
  await answer(1, 200, { text: "x" }); again(at); await draw(at); await answer(2, 500, { error: "no" });
  const s = await draw(at); assert.deepEqual([s.data, s.error], [{ text: "x" }, "no"]);
});
