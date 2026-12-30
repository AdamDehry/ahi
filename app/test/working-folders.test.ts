/**
 * Working location: the composer's folder picker is
 * real — host folders under the AHI root, a real mkdir, a stored pin, and the
 * pin rides every app turn to that agent. Owner only; AHI_OS, dot-folders and
 * symlinks never appear and are never accepted.
 */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { Hono } from "hono";

const TMP = mkdtempSync(join(tmpdir(), "working-folders-"));
const ROOT = join(TMP, "AHI");
const OUTSIDE = join(TMP, "outside");
for (const d of ["AHI_OS/gateway", "business/harbor/website", "personal", ".hidden", "node_modules/x"]) mkdirSync(join(ROOT, d), { recursive: true });
mkdirSync(OUTSIDE);
writeFileSync(join(ROOT, "notes.txt"), "a file, not a folder");
symlinkSync(OUTSIDE, join(ROOT, "escape"));
process.env.AHI_WORK_ROOT = ROOT;
process.env.AHI_WORKING_FOLDERS_FILE = join(TMP, "pins.json");
after(() => rmSync(TMP, { recursive: true, force: true }));

const W = await import("../src/working-folders.js");
const { tagDashboardMessageForBot } = await import("../src/dashboard.js");

const OWNER = { userId: "omer", admin: true, agents: ["michael", "zali"] };
const MEMBER = { userId: "dana", admin: false, agents: ["miriam"] };
function app(user: typeof OWNER | typeof MEMBER | null) {
  const a = new Hono();
  W.registerFolderRoutes(a, { resolveUser: () => user, bots: () => ["michael", "zali", "miriam"] });
  return a;
}
const post = (a: Hono, path: string, body: unknown, type = "application/json") =>
  a.request(path, { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) });

describe("listing", () => {
  it("shows real folders at the root, never AHI_OS, dot-folders, node_modules, files or links", () => {
    const names = W.listFolders(W.workRoot()!, "")!.map((f) => f.name);
    assert.deepEqual(names, ["business", "personal"]);
  });
  it("reads one level at a time and says which rows open further", () => {
    const biz = W.listFolders(W.workRoot()!, "business")!;
    assert.deepEqual(biz, [{ path: "business/harbor", name: "harbor", hasChildren: true }]);
    assert.equal(W.listFolders(W.workRoot()!, "personal")!.length, 0);
  });
  it("refuses paths that leave the tree or name hidden places", () => {
    const root = W.workRoot()!;
    for (const bad of ["..", "../outside", "AHI_OS", "ahi_os/gateway", ".hidden", "escape", "business/../..", "node_modules", "business//harbor"])
      assert.equal(W.resolveFolder(root, bad), null, bad);
    assert.equal(W.listFolders(root, "escape"), null);
  });
});

describe("routes", () => {
  it("status: the owner sees the root label; a member gets Automatic only", async () => {
    const s = await (await app(OWNER).request("/app/folders/status?bot=michael")).json();
    assert.equal(s.enabled, true);
    assert.equal(s.pin, null);
    const m = await (await app(MEMBER).request("/app/folders/status?bot=miriam")).json();
    assert.deepEqual(m, { enabled: false, root: null, host: null, pin: null });
  });
  it("a member cannot list, create or pin; no session is 401", async () => {
    assert.equal((await app(MEMBER).request("/app/folders")).status, 403);
    assert.equal((await post(app(MEMBER), "/app/folders", { parent: "", name: "x" })).status, 403);
    assert.equal((await post(app(MEMBER), "/app/folders/pin", { bot: "miriam", path: "personal" })).status, 403);
    assert.equal((await app(null).request("/app/folders")).status, 401);
  });
  it("Add a subfolder makes it on disk; bad names and duplicates are refused", async () => {
    const a = app(OWNER);
    const r = await post(a, "/app/folders", { parent: "business", name: "Client portal" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { path: "business/Client portal" });
    assert.ok(existsSync(join(ROOT, "business", "Client portal")));
    assert.equal((await post(a, "/app/folders", { parent: "business", name: "Client portal" })).status, 409);
    for (const name of ["", "a/b", "..", "con", ".dot", "x".repeat(61), "trailing."]) assert.equal((await post(a, "/app/folders", { parent: "", name })).status, 400, name);
    assert.equal((await post(a, "/app/folders", { parent: "AHI_OS", name: "x" })).status, 404);
    assert.equal((await post(a, "/app/folders", { parent: "", name: "AHI_OS" })).status, 400); // reserved at the root
    assert.equal((await post(a, "/app/folders", { parent: "", name: "x" }, "text/plain")).status, 415);
  });
  it("pin stores per agent, refuses unknown folders, and clears back to Automatic", async () => {
    const a = app(OWNER);
    assert.equal((await post(a, "/app/folders/pin", { bot: "michael", path: "escape" })).status, 404);
    assert.equal((await post(a, "/app/folders/pin", { bot: "nobody", path: "personal" })).status, 404);
    assert.deepEqual(await (await post(a, "/app/folders/pin", { bot: "michael", path: "business/harbor" })).json(), { pin: "business/harbor" });
    assert.equal((await (await a.request("/app/folders/status?bot=michael")).json()).pin, "business/harbor");
    assert.equal((await (await a.request("/app/folders/status?bot=zali")).json()).pin, null);
  });
});

describe("the turn carries the pin", () => {
  it("adds one working-location line for the pinned agent only", () => {
    const t = tagDashboardMessageForBot("Draft the checklist", "michael", { userId: "omer" });
    assert.match(t, /^Draft the checklist\n\n\[working location: .*\/AHI\/business\/harbor — chosen in the app/);
    assert.equal(tagDashboardMessageForBot("Hi", "zali", { userId: "omer" }), "Hi");
    assert.equal(tagDashboardMessageForBot("Hi", "michael", { userId: "someone-else" }), "Hi");
  });
  it("a pin whose folder has gone is Automatic again", () => {
    W.setPin("omer", "zali", "personal/gone");
    assert.equal(W.pinnedFolder("omer", "zali"), null);
    assert.equal(tagDashboardMessageForBot("Hi", "zali", { userId: "omer" }), "Hi");
  });
  it("clearing the pin stops the line", async () => {
    await post(app(OWNER), "/app/folders/pin", { bot: "michael", path: null });
    assert.equal(tagDashboardMessageForBot("Hi", "michael", { userId: "omer" }), "Hi");
  });
});
