/** What the browser's process says, held against its shape at the gateway: a bad one ends that browser and hurts nothing else. No engine needed. (Every real message of the room tests is held against the same shapes.) */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { Host } from "../src/browser/host.js";
import { fit, isSaid, isView } from "../src/browser/shape.js";
import type { UserConfig } from "../src/users.js";

const root = mkdtempSync(join(tmpdir(), "shape-"));
process.env.AHI_GATEWAY_STATE_DIR = root;
const { Live } = await import("../src/browser/live.js");

const GOOD: Array<Record<string, any>> = [
  { re: 3, ok: true, v: { any: 1 } }, { re: 4, ok: false, why: "It did not work." },
  { ev: "frame", tab: "t", jpg: Buffer.from("x"), w: 393.2, h: 700, fine: false },
  { ev: "page", tab: "t", s: { url: "https://a.example/", title: "A", loading: false, back: false, fwd: true, fail: null, status: 200 } },
  { ev: "ptr", tab: "t", x: 4.5, y: 9, say: "Pressing" }, { ev: "tell", tab: "t", m: { t: "pick", label: "Which", list: [{ i: 0, x: "Red", on: true, off: false, g: "" }] } }, { ev: "tell", tab: "t", m: { t: "focus", secret: true } },
  { ev: "fields", tab: "t", list: [[1, 2, 3, 4, 0]] }, { ev: "dialog", tab: "t", type: "confirm", text: "Sure?", fill: "" }, { ev: "gone", tab: "t", why: "" }, { ev: "moot", tab: "t" },
  { ev: "file", tab: "", id: "0123456789", name: "a.pdf", size: 4, state: "here" }, { ev: "leaving", tab: "t", ask: "ab", list: [{ kind: "money", why: "x", url: "https://a.example/pay" }, { kind: "change", why: "x", url: "https://a.example/a", does: "/a, /b", times: 2 }] }, { ev: "tell", tab: "t", m: { t: "unsaved" } },
];
const VIEW = { look: 1, title: "A", url: "https://a.example/", lang: "en", text: "words", controls: [{ n: 1, what: "link", label: "Go", near: "", link: true, to: "https://a.example/b" }], at: 0, high: 700, all: 900, notes: [] };
/** Every place in it, with something else put there. */
function* spoilt(v: any, put: (x: any) => any = (x) => x): Generator<[string, any]> {
  for (const [k, was] of Object.entries(v)) {
    if (k === "v") continue; // held against its own shape by who asked for it
    for (const bad of [undefined, null, Number.NaN, -1e12, 1e12, "x".repeat(300_000), {}, [], [[]], () => 1]) {
      if (k === "re" && bad === 1e12) continue;
      if (bad === undefined && ["why", "list", "secret", "label", "link", "to", "does", "times"].includes(k) && !("ev" in v && v.ev !== "tell")) continue; // may be missing
      if ((bad === null && k === "fail") || (Array.isArray(bad) && !bad.length && Array.isArray(was) && k !== "list") || (k === "list" && Array.isArray(bad) && !bad.length)) continue; // an empty list is one
      yield [`${k} = ${String(bad).slice(0, 12)}`, put({ ...v, [k]: bad })];
    }
    if (was && typeof was === "object" && !(was instanceof Uint8Array)) yield* spoilt(was, (x) => put({ ...v, [k]: Array.isArray(was) ? Object.values(x) : x }));
  }
}
describe("what the browser's process says", () => {
  after(() => rmSync(root, { recursive: true, force: true }));
  test("the right ones pass; with any one thing in them wrong they do not", () => {
    for (const g of GOOD) assert.ok(isSaid(g), JSON.stringify(g));
    assert.ok(isView(VIEW));
    let n = 0;
    for (const g of GOOD) for (const [what, bad] of spoilt(g)) (n++, assert.equal(isSaid(bad), false, `${JSON.stringify(g).slice(0, 60)}: ${what}`));
    for (const [what, bad] of spoilt(VIEW)) (n++, assert.equal(isView(bad), false, `view: ${what}`));
    assert.ok(n > 400, String(n));
    for (const bad of [null, undefined, 3, "frame", [], { ev: "constructor", tab: "t" }, { ev: "toString", tab: "t" }, { ev: "nothing", tab: "t" }, { ev: "leaving", tab: "t", ask: "a", list: [] }, /* An event and an answer at once. */ ...GOOD.map((g) => ("ev" in g ? { ...g, re: 3, ok: true, v: 1 } : { ...g, ev: "moot", tab: "t" })), { re: 3, ok: true, ev: undefined }, { ev: "moot", tab: "t", re: undefined }]) assert.equal(isSaid(bad), false, JSON.stringify(bad));
  });
  test("however much a page is made of, its host cuts it to what is taken here; what fits stays as it is", async () => {
    assert.deepEqual(fit(VIEW as never), VIEW);
    const L = "long ".repeat(100_000), c = { ...VIEW.controls[0], label: L, near: L, value: L, to: L, what: L, choices: Array(3000).fill(L), form: { sends: true, get: true, to: L, search: false, secret: false } };
    for (const [what, v] of Object.entries({ text: { ...VIEW, text: L }, title: { ...VIEW, title: L, url: L, lang: L }, notes: { ...VIEW, notes: Array(900).fill(L) }, control: { ...VIEW, controls: [c] }, "many controls": { ...VIEW, controls: Array(3000).fill(c) }, "many small ones": { ...VIEW, controls: Array(3000).fill(VIEW.controls[0]) } })) {
      assert.equal(isView(v), false, what);
      const cut = fit(v as never);
      assert.ok(isView(cut), what);
      assert.ok(JSON.stringify(cut).length < 2_200_000, `${what}: all of it`);
    }
    assert.match(fit({ ...VIEW, controls: Array(3000).fill(c) } as never).notes.at(-1)!, /more on this page than can be told/);
    const host = Object.assign(new Host(() => {}) as any, { framesOf: async () => [{}], ask: async () => ({ ...VIEW, title: L, text: L, controls: [c] }) });
    assert.ok(isView(await host.look({ sheets: [{ url: L }], notes: [L], refused: new Set() })), "and it does so before it sends it");
  });
  test("a bad one ends that browser, and nothing is thrown at the gateway; a bad answer to a look too", async () => {
    const user = { userId: "omer" } as UserConfig;
    for (const bad of [{ ev: "frame", tab: "t", jpg: Buffer.from("x"), w: 70_000, h: 1, fine: false }, { ev: "frame", tab: "t", jpg: "x", w: 7, h: 1, fine: false }, { ev: "page", tab: "t", s: null }, null, { re: "x" }]) {
      const live = new Live({ may: () => true, user: () => user, who: () => user, join: () => {}, names: [] }) as any, proc = Object.assign(new EventEmitter(), { connected: true, killed: "", kill(s: string) { this.killed = s; }, send() {} }), told: string[] = [];
      const r = { user: "omer", proc, tabs: new Map([["t", { id: "t", ws: { readyState: 1, bufferedAmount: 0, send: (s: string) => told.push(s) }, bot: "zali" }]]), waits: new Map(), n: 0, usedAt: 0 };
      live.rooms.set("omer", r);
      live.listens(r);
      proc.emit("message", bad);
      assert.equal(proc.killed, "SIGKILL", JSON.stringify(bad));
      assert.deepEqual(told, []);
      proc.killed = "";
      live.order = async () => ({ ...VIEW, text: 5 });
      await assert.rejects(live.look("omer", "t"), /stopped/);
      assert.equal(proc.killed, "SIGKILL");
    }
  });
});
