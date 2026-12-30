/** Which app opens, and until when the old screens can be had back. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { Hono } from "hono";

const state = mkdtempSync(join(tmpdir(), "edition-"));
const logs = join(state, "logs");
Object.assign(process.env, { AHI_GATEWAY_LOCK_PATH: join(logs, "gateway.pid"), AHI_GATEWAY_STATE_DIR: state, AHI_GATEWAY_BUSINESS_DIR: join(state, "business"), AHI_USERS_FILE: join(state, "users.json") });
mkdirSync(logs);
writeFileSync(join(state, "users.json"), JSON.stringify([
  { token: "omer-token-000000000000", name: "Omer", telegramChatId: null, agents: ["michael"], admin: true },
  { token: "robin-token-000000000000", name: "Robin", telegramChatId: null, agents: ["michael"] },
]));
const { beginEdition, editionRoutes } = await import("../src/app-next/edition.js");
const { refuseHomeNotReadyOrExit } = await import("../src/update-gate.js");
const { StateFile, router } = await import("../src/app-next/kit.js");
const { storeMessage } = await import("../src/message-store.js");
const { loadUsers } = await import("../src/users.js");
const [omer, robin] = loadUsers(), path = new StateFile("edition.json", () => ({})).path();
const DAY = 86_400_000;
const used = (userId: string) => storeMessage({ type: "message", bot: "michael", direction: "in", contentType: "text", text: "hello", timestamp: new Date().toISOString(), chatId: 1, userId } as never);
const call = async (user: any, body?: object) => {
  const app = new Hono();
  editionRoutes(router(app, () => user));
  const r = await app.request("/app/edition", body ? { method: "POST", headers: { "x-ahi-review": "1", "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
  return { status: r.status, ...((await r.json()) as any) };
};
beforeEach(() => { rmSync(path, { force: true }); rmSync(join(state, "business"), { recursive: true, force: true }); });

test("a new home has the new app and never hears of an old one", async () => {
  beginEdition();
  assert.deepEqual(await call(omer), { status: 200, edition: "new", classicUntil: null, whatsNew: false });
  assert.equal((await call(omer, { edition: "classic" })).status, 409);
});

test("a home that was in use opens on the new app, says what is new once, and can go back for two weeks", async () => {
  used(omer.userId);
  beginEdition();
  const first = await call(omer);
  assert.equal(first.edition, "new");
  assert.equal(first.whatsNew, true);
  assert.ok(Math.abs(Date.parse(first.classicUntil) - Date.now() - 14 * DAY) < 60_000);
  assert.equal((await call(robin)).whatsNew, false, "someone who never used the old app is told nothing");
  assert.equal((await call(omer, { seen: true })).whatsNew, false);
  assert.equal((await call(omer, { edition: "classic" })).edition, "classic");
  assert.equal((await call(robin)).edition, "new", "one person's choice is theirs alone");
  assert.equal((await call(omer, { edition: "new" })).edition, "new");
});

test("a later start changes nothing, and when the two weeks are over the new app is what opens", async () => {
  used(omer.userId);
  beginEdition(new Date(Date.now() - 15 * DAY));
  const was = await call(omer);
  assert.deepEqual([was.edition, was.classicUntil], ["new", null]);
  beginEdition();
  assert.equal((await call(omer)).classicUntil, null, "the two weeks are counted from the first start");
  assert.equal((await call(omer, { edition: "classic" })).status, 409);
});

test("a home updated from an earlier version can go back even if nobody ever wrote there, and whoever runs it is told what is new", async () => {
  const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  const setup = (name: string, text: string) => writeFileSync(join(state, name), text);
  const start = async (records: Record<string, string>) => {
    for (const f of [path, join(state, "update.json"), join(state, "home-version.json")]) rmSync(f, { force: true });
    for (const [name, text] of Object.entries(records)) setup(name, text);
    beginEdition();
    const [o, m] = [await call(omer), await call(robin)];
    return [o.classicUntil !== null, o.whatsNew, m.whatsNew];
  };
  try {
    for (const phase of ["starting", "done"]) assert.deepEqual(await start({ "update.json": JSON.stringify({ from: "0.2.7", to: VERSION, phase }) }), [true, true, false], phase);
    assert.deepEqual(await start({ "home-version.json": JSON.stringify({ version: "0.2.7" }) }), [true, true, false]);
    assert.deepEqual(await start({ "update.json": "{ half a rec" }), [true, true, false], "a record that cannot be read is no new home");
    assert.deepEqual(await start({}), [false, false, false], "a new home");
    assert.deepEqual(await start({ "home-version.json": JSON.stringify({ version: VERSION }) }), [false, false, false], "a new home Setup made on this version");
    // Run without Setup, and nobody ever wrote: a record that only a server writes says so. It is looked for once, as the
    // server starts and before it writes any; how old a file is counts for nothing.
    const life = join(logs, "gateway.life.json"), marker = join(state, ".agent-renamed-zali"), now = new Date();
    const old: [string, string][] = [[life, JSON.stringify({ pid: 7, bootAt: 1, aliveAt: Date.now() - 500 })], [marker, `${now.toISOString()}\n`]];
    for (const [file, text] of old) {
      writeFileSync(file, text);
      refuseHomeNotReadyOrExit();
      assert.deepEqual(await start({}), [true, true, false], `${file}: left half a second ago`);
      assert.deepEqual(await start({ "home-version.json": JSON.stringify({ version: VERSION }) }), [false, false, false], "Setup's own record comes first");
      rmSync(file), rmSync(join(state, "home-version.json"));
    }
    refuseHomeNotReadyOrExit();
    for (const [file, text] of old) writeFileSync(file, text);
    assert.deepEqual(await start({}), [false, false, false], "written by this very server: a new home");
    for (const [file] of old) rmSync(file);
    // Nobody's server wrote these, however long they have been there.
    const other: [string, string][] = [[join(state, ".DS_Store"), "x"], [join(state, "notes.txt"), "x"], [life, "{}"], [life, "half a rec"], [marker, ""]];
    for (const [file, text] of other) {
      writeFileSync(file, text), utimesSync(file, new Date(Date.now() - DAY), new Date(Date.now() - DAY));
      refuseHomeNotReadyOrExit();
      assert.deepEqual(await start({}), [false, false, false], `${file} ${text}`);
      rmSync(file);
    }
    // Messages that cannot be read are not "no messages".
    used(robin.userId);
    rmSync(join(state, "business"), { recursive: true, force: true });
    symlinkSync("business", join(state, "business")); // leads to itself: opening it fails
    assert.deepEqual(await start({}), [true, true, true]);
  } finally {
    for (const f of ["update.json", "home-version.json"]) rmSync(join(state, f), { force: true });
  }
});
