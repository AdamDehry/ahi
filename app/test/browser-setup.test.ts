/** How the browser gets onto a server that Setup made (src/browser/live.ts, putIn): by itself, never in the way, and with one way to try again. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { LIMITS, Live, roomMemory } from "../src/browser/live.js";
import type { UserConfig } from "../src/users.js";

type Inside = { putIn(): void; fetch(done: (ok: boolean) => void): void; why(): string | null };
type About = { setUp: string | null; version: string | null; why: string | null };

describe("the browser on a server that Setup made", () => {
  const top = mkdtempSync(join(tmpdir(), "putin-")), kept = { ...process.env }, was = { ...LIMITS };
  let n = 0, asked = 0, end: ((ok: boolean) => void) | null = null, live: Live & Inside, call: (method: string, path: string, who?: string) => Promise<About>;
  after(() => { process.env = kept; Object.assign(LIMITS, was); rmSync(top, { recursive: true, force: true }); });
  beforeEach(() => {
    process.env.AHI_GATEWAY_STATE_DIR = join(top, String(++n));
    process.env.APP_BROWSER_ENGINE = join(top, String(n), "engine");
    delete process.env.APP_BROWSER_SETUP; delete process.env.APP_BROWSER;
    Object.assign(LIMITS, was, { memoryMin: 1 });
    (asked = 0, end = null);
    const routes = new Map<string, (c: any) => Promise<any>>();
    live = new Live({ may: (u) => u.userId === "owner", user: () => null, who: () => null, join: () => {}, names: [] }) as Live & Inside;
    live.fetch = (done) => { asked++; end = done; };
    live.routes(((m: string, p: string, _who: string, f: (c: any) => Promise<any>) => void routes.set(`${m} ${p}`, f)) as never);
    call = (m, p, who = "owner") => routes.get(`${m} ${p}`)!({ user: { userId: who } as UserConfig, body: {} });
  });
  const about = () => call("get", "/app/live/about"), arrive = () => { const d = join(process.env.APP_BROWSER_ENGINE!, "1.0.0.1"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "ready"), "1.0.0.1"); };

  test("comes by itself, is on for the owner, and is said to be on its way until then", async () => {
    process.env.APP_BROWSER_SETUP = top;
    live.putIn();
    assert.deepEqual([asked, (await about()).setUp, live.why()], [1, "working", "The live browser is not set up on this server."]);
    live.putIn();
    assert.equal(asked, 1, "one at a time");
    (arrive(), end!(true));
    const a = await about();
    assert.deepEqual([a.setUp, a.version, a.why], [null, "1.0.0.1", null]);
    live.putIn();
    assert.equal(asked, 1, "there is one");
  });
  test("one that failed is said, and tried again when the owner asks, and only the owner", async () => {
    process.env.APP_BROWSER_SETUP = top;
    (live.putIn(), end!(false));
    assert.equal((await about()).setUp, "failed");
    await assert.rejects(call("post", "/app/live/set-up", "guest"));
    assert.equal(asked, 1);
    await call("post", "/app/live/set-up");
    assert.deepEqual([asked, (await about()).setUp], [2, "working"]);
    end!(true);
    assert.equal((await about()).setUp, "failed", "a yes without a browser is no yes");
  });
  test("too little memory is said, and nothing is fetched", async () => {
    process.env.APP_BROWSER_SETUP = top;
    LIMITS.memoryMin = Number.MAX_SAFE_INTEGER;
    live.putIn();
    assert.deepEqual([asked, (await about()).setUp], [0, "small"]);
  });
  test("on a computer Setup did not make a server of, nothing is fetched, said or offered", async () => {
    await call("post", "/app/live/set-up");
    process.env.APP_BROWSER_SETUP = top; process.env.APP_BROWSER = "off";
    live.putIn();
    assert.deepEqual([asked, (await about()).setUp, (await about()).version], [0, null, null]);
  });
  test("a room never has more than half of the server", () => {
    assert.deepEqual([roomMemory(4096 * 1048576), roomMemory(64 * 1024 * 1048576)], ["2048M", LIMITS.memory]);
  });
});
