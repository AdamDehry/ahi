/** Who gets a live line to the browser at the gateway: a person of this app, on a device that is on his list, until that device is signed out. No engine needed. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { WebSocket } from "ws";

const root = mkdtempSync(join(tmpdir(), "door-"));
process.env.AHI_GATEWAY_STATE_DIR = root;
process.env.AHI_USERS_FILE = join(root, "users.json");
const A = "a".repeat(24), B = "b".repeat(24);
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([{ token: A, name: "Omer", telegramChatId: null, agents: [], admin: true }, { token: B, name: "Dina", telegramChatId: null, agents: [] }]));
const { letIn, signOut } = await import("../src/devices.js"), { closeDevice, joinDevice, signedInOn } = await import("../src/websocket.js"), { Live, LIMITS } = await import("../src/browser/live.js");

describe("the live line's door", () => {
  const live = new Live({ may: (u) => u.userId === "omer", user: () => null, who: signedInOn, join: joinDevice, names: [] }), open: WebSocket[] = [];
  const server = createServer();
  let at = "";
  server.on("upgrade", (q, s, head) => void (live.upgrade(q, s as Socket, head) || s.destroy()));
  before(async () => { await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok)); at = `127.0.0.1:${(server.address() as AddressInfo).port}`; });
  after(() => { for (const w of open) w.terminate(); server.close(); rmSync(root, { recursive: true, force: true }); });
  /** The number the door answers with, and the line where it is one. */
  const dial = (cookie: string, query = "") => new Promise<{ code: number; ws: WebSocket }>((ok) => { const ws = new WebSocket(`ws://${at}/app/live?tab=x${query}`, { headers: { Cookie: cookie, Origin: `http://${at}` } }); open.push(ws); ws.on("open", () => ok({ code: 101, ws })); ws.on("unexpected-response", (_q, r) => ok({ code: r.statusCode!, ws })); ws.on("error", () => {}); });
  const device = (user = "omer", own = false) => letIn(user, "Mozilla/5.0 (Linux; Android 16) Chrome/141.0 Mobile", "code", own);
  const gone = (ws: WebSocket) => new Promise<number>((ok) => (ws.readyState === 3 ? ok(-1) : (ws.once("close", (c) => ok(c)), setTimeout(() => ok(0), 2000).unref())));

  test("signed in is not enough: only from a device of his that is on the list", async () => {
    const his = device().device.id, hers = device("dina").device.id, out = device().device.id;
    signOut("omer", out);
    assert.equal((await dial(`ahi_token=${A}; ahi_device=${his}`)).code, 101);
    for (const [cookie, q] of [[`ahi_token=${A}`, ""], [`ahi_token=${A}; ahi_device=made-up`, ""], [`ahi_token=${A}; ahi_device=${hers}`, ""], [`ahi_token=${A}; ahi_device=${out}`, ""], [`ahi_token=${A}; not_ahi_device=${his}`, ""], ["", `&token=${A}`], [`ahi_device=${out}`, `&token=${A}`], [`ahi_device=${his}`, ""], ["ahi_token=%", ""]]) assert.equal((await dial(cookie, q)).code, 401, `${cookie} ${q}`.replaceAll(A, "A"));
    assert.equal((await dial(`ahi_token=${B}; ahi_device=${hers}`)).code, 404, "Dina has none");
  });
  test("a computer's talk key is no sign-in here either, however it is given", async () => {
    const { device: mac, key } = letIn("omer", "AHI-Talk/0.3.0 (Mac OS X)", "code", true, "talk");
    for (const [cookie, q] of [[`ahi_token=${key}`, ""], [`ahi_token=${key}; ahi_device=${mac.id}`, ""], [`ahi_device=${mac.id}`, `&token=${key}`]]) assert.equal((await dial(cookie, q)).code, 401);
  });
  test("signing a device out ends its line, and only its", async () => {
    const one = device(), two = device("omer", true), cookies = [`ahi_token=${A}; ahi_device=${one.device.id}`, `ahi_token=${two.key}`];
    const [a, b] = await Promise.all(cookies.map((c) => dial(c)));
    assert.deepEqual([a.code, b.code], [101, 101], "a device's own key says which it is");
    signOut("omer", one.device.id);
    closeDevice(one.device.id, "omer");
    assert.equal(await gone(a.ws), 4401);
    assert.equal(b.ws.readyState, 1);
    assert.equal((await dial(cookies[0])).code, 401);
    signOut("omer", two.device.id);
    closeDevice(two.device.id, "omer");
    assert.equal(await gone(b.ws), 4401);
    assert.equal((await dial(cookies[1])).code, 401);
  });
  test("one person has only so many at once; one that closes makes room", async () => {
    for (const w of open) w.terminate();
    await new Promise((ok) => setTimeout(ok, 100));
    const cookie = `ahi_token=${A}; ahi_device=${device().device.id}`, all = await Promise.all(Array.from({ length: LIMITS.lines + 3 }, () => dial(cookie)));
    assert.deepEqual([101, 429].map((c) => all.filter((x) => x.code === c).length), [LIMITS.lines, 3]);
    const w = all.find((x) => x.code === 101)!.ws;
    w.close();
    await gone(w);
    await new Promise((ok) => setTimeout(ok, 50));
    assert.equal((await dial(cookie)).code, 101);
  });
});
