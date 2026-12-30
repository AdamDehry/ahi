/** How a new browser gets here (scripts/browser-engine.mjs): only from where it is asked for, only whole, and only after it has run once in its room. */
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { ENGINE, skip, withBrowser } from "./helpers/real-browser.js";

type Parts = { get?(url: string, ms: number): Promise<Response>; make?(url: string, tmp: string): Promise<void>; check?(dir: string): void; trial?(dir: string, version: string): Promise<void> };
const { get, fits, trial, update } = (await import(new URL("../scripts/browser-engine.mjs", import.meta.url).href)) as { get(url: string, ms: number): Promise<Response>; fits(dir: string): void; trial(dir: string, version: string): Promise<void>; update(root: string, o?: Parts): Promise<string> };

describe("a new browser", () => {
  const dir = mkdtempSync(join(tmpdir(), "engine-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  test("what is asked for comes from there or not at all: no redirect is followed", async () => {
    const s = createServer((q, r) => (q.url === "/moved" ? r.writeHead(302, { location: "/there" }).end() : r.end("here")));
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    try {
      assert.equal(await (await get(`${at}/there`, 3000)).text(), "here");
      await assert.rejects(get(`${at}/moved`, 3000));
    } finally { s.close(); }
  });
  test("a file of which it cannot be said what it needs is refused, like one that lacks something", () => {
    const put = (from: string | null, name: string) => { const d = join(dir, name); for (const x of ["chrome", "libs"]) mkdirSync(join(d, x), { recursive: true }); const f = join(d, "chrome/chrome-headless-shell"); if (from) copyFileSync(from, f); else writeFileSync(f, "#!/bin/sh\n"); chmodSync(f, 0o700); return d; };
    fits(put("/usr/bin/ls", "good"));
    assert.throws(() => fits(put(null, "script")), /what it needs/);
    const cut = put("/usr/bin/ls", "cut");
    writeFileSync(join(cut, "chrome/chrome-headless-shell"), readFileSync("/usr/bin/ls").subarray(0, 3000));
    assert.throws(() => fits(cut), /what it needs/);
  });
  describe("becomes the one that is used", () => {
    const root = join(dir, "root"), list = (version: string, url = "https://storage.googleapis.com/chrome-for-testing-public/x.zip") => async () => new Response(JSON.stringify({ channels: { Stable: { version, downloads: { "chrome-headless-shell": [{ platform: "linux64", url }] } } } }));
    const make = async (_url: string, tmp: string) => { mkdirSync(join(tmp, "out/chrome"), { recursive: true }); writeFileSync(join(tmp, "out/chrome/x"), "x"); }, fine: Parts = { make, check: () => {}, trial: async () => {} };
    const here = () => readdirSync(root).filter((v) => existsSync(join(root, v, "ready"))).sort();
    test("only once it has run; until then the one before stays, and nothing of the new one", async () => {
      await update(root, { ...fine, get: list("1.0.0.1") });
      assert.deepEqual(here(), ["1.0.0.1"]);
      for (const bad of [{ trial: async () => { throw new Error("no walls"); } }, { check: () => { throw new Error("lacks"); } }, { get: list("1.0.0.2", "https://storage.example.com/x.zip") }, { get: list("../../x") }] as Parts[]) await assert.rejects(update(root, { ...fine, get: list("1.0.0.2"), ...bad }));
      assert.deepEqual(readdirSync(root), ["1.0.0.1"]);
      let before: string[] = [];
      await update(root, { ...fine, get: list("1.0.0.2"), trial: async () => void (before = here()) });
      assert.deepEqual([before, here()], [["1.0.0.1"], ["1.0.0.1", "1.0.0.2"]]);
    });
    test("and counts as looked at only when it still runs", async () => {
      await update(root, { ...fine, get: list("1.0.0.2") });
      const ready = join(root, "1.0.0.2/ready"), old = new Date(Date.now() - 9e9);
      utimesSync(ready, old, old);
      await assert.rejects(update(root, { ...fine, get: list("1.0.0.2"), trial: async () => { throw new Error("broken since"); } }));
      assert.ok(statSync(ready).mtimeMs < Date.now() - 8e9);
      await update(root, { ...fine, get: list("1.0.0.2") });
      assert.ok(statSync(ready).mtimeMs > Date.now() - 60_000);
    });
  });
});

withBrowser("a new browser's first run", skip || (existsSync(join(import.meta.dirname, "../dist/browser/host.js")) ? false : "not built (npm run build)"), () => {
  let broken: string;
  before(() => {
    broken = mkdtempSync(join(tmpdir(), "broken-"));
    mkdirSync(join(broken, "chrome"));
    for (const d of ["libs", "fonts"]) symlinkSync(join(ENGINE, d), join(broken, d));
    writeFileSync(join(broken, "chrome/chrome-headless-shell"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  });
  after(() => rmSync(broken, { recursive: true, force: true }));
  test("it is started in its room, and says the number it was fetched under", async () => {
    const version = readFileSync(join(ENGINE, "ready"), "utf8").trim();
    await trial(ENGINE, version);
    await assert.rejects(trial(ENGINE, "1.2.3.4"), /says it is/);
  });
  test("one that does not start is not taken", async () => {
    await assert.rejects(trial(broken, "1.2.3.4"), /did not start in its room/);
  });
});

test("it goes where the gateway looks: the folder that was named, the same override, the same state folder", async () => {
  const { place } = (await import(new URL("../scripts/browser-engine.mjs", import.meta.url).href)) as { place(to: string | null, env: Record<string, string>): string };
  const env = { APP_BROWSER_ENGINE: "/srv/engine", AHI_GATEWAY_STATE_DIR: "/srv/state" };
  assert.equal(place("/here", env), "/here");
  assert.equal(place(null, env), "/srv/engine");
  assert.equal(place(null, { AHI_GATEWAY_STATE_DIR: "/srv/state" }), "/srv/state/app/browser/engine");
  assert.match(place(null, {}), /\/ai\/state\/app\/browser\/engine$/);
});
