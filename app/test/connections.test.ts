// An app he connected: his approval, the key it leaves, and what an agent's turn may do with it.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.js";
const root = mkdtempSync(join(tmpdir(), "apps-")), PORT = await freePort(), FAR = await freePort(), B = `http://127.0.0.1:${PORT}`;
process.env.AHI_GATEWAY_STATE_DIR = root;
process.env.APP_CONNECT_BASE = B;
process.env.VAULT_KEY_FILE = join(root, "key");
const KEYS = ["APP_CONNECT_SLACK_ID", "APP_CONNECT_SLACK_SECRET", "APP_CONNECT_GOOGLE_ID", "APP_CONNECT_GOOGLE_SECRET", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"];
for (const k of KEYS) delete process.env[k];
writeFileSync(process.env.VAULT_KEY_FILE, "ab".repeat(32), { mode: 0o600 });
const { CATALOG, GOOGLE, registered } = await import("../src/connections/catalog.js");
const { gmailConfig } = await import("../src/gmail/gmail.js");
const { Apps } = await import("../src/connections/index.js");
const asked: any[] = [], lost: string[] = [];
/** What he does while a question waits. */
let meanwhile = async () => {};
let answer: { allow: boolean; message?: string } = { allow: true };
const apps = new Apps({ ask: async (_t, a) => (asked.push(a), await meanwhile(), answer), changed: () => {}, lost: (u, a) => void lost.push(`${u}/${a.id}`) });
const act = { userId: "omer", bot: "michael", perm: "act" as const }, look = { ...act, perm: "look" as const }, ask = { ...act, perm: "ask" as const };
let app: ChildProcess;
const all = async () => (await (await fetch(`${B}/log`)).json()) as any[];
/** What the tools were asked to do. */
const log = async () => (await all()).filter((x) => x.did !== "list" && x.did !== "renew");
const seen = async (did: string, n: number) => { for (let i = 0; i < 100 && (await all()).filter((x) => x.did === did).length < n; i++) await new Promise((r) => setTimeout(r, 20)); };
const count = async (did: string) => (await all()).filter((x) => x.did === did).length;
const approve = async (id: string, yes = "yes", origin = "http://localhost:1") => new URL((await fetch(`${await apps.start("omer", id, origin)}&answer=${yes}`, { redirect: "manual" })).headers.get("location")!);
const back = (u: URL, who: string | null = null) => apps.back(Object.fromEntries(u.searchParams), who);
const use = async (turn: any, tool: string, args: object = {}, id = "notion") => ((await apps.rpc(turn, id, { id: 1, method: "tools/call", params: { name: `${id}-${tool}`, arguments: args } })) as any);
const said = (r: any) => r.result?.content?.[0]?.text ?? r.error?.message;

describe("connected apps", () => {
  before(async () => {
    app = spawn(process.execPath, ["test/helpers/stand-in-apps.mjs"], { env: { ...process.env, STANDIN_APPS_PORT: String(PORT), STANDIN_APPS_FAR: `http://127.0.0.1:${FAR}` } });
    for (let i = 0; i < 60; i++) if (await fetch(`${B}/log`).then(() => true, () => false)) break; else await new Promise((r) => setTimeout(r, 100));
  });
  after(() => (app.kill(), rmSync(root, { recursive: true, force: true })));

  it("offers only what can really be connected here", () => {
    const ids = apps.catalog().map((a) => a.id);
    assert.ok(ids.includes("notion") && !ids.includes("slack") && !ids.includes("gdrive"));
    assert.deepEqual(apps.offered().filter((a) => !a.ready).map((a) => a.id), ["slack", "gdrive", "gcal"], "the others are listed as needing a setup");
  });
  it("one Google client serves Gmail, Drive and Calendar, under either pair of names; half a pair is none", () => {
    assert.equal(registered(GOOGLE, { GOOGLE_OAUTH_CLIENT_ID: "a" }), null);
    for (const p of ["GOOGLE_OAUTH_CLIENT", "APP_CONNECT_GOOGLE"]) {
      const env = { [`${p}_ID`]: " one ", [`${p}_SECRET`]: "two" };
      assert.deepEqual(registered(GOOGLE, env), { id: "one", secret: "two" });
      assert.deepEqual([gmailConfig(env).clientId, gmailConfig(env).clientSecret], ["one", "two"]);
    }
  });
  it("the keys and a restart are enough: Drive, Calendar and Slack connect with the plus", async () => {
    Object.assign(process.env, { GOOGLE_OAUTH_CLIENT_ID: "registered", GOOGLE_OAUTH_CLIENT_SECRET: "ours", APP_CONNECT_SLACK_ID: "registered", APP_CONNECT_SLACK_SECRET: "ours" });
    assert.ok(apps.offered().every((a) => a.ready));
    for (const id of ["gdrive", "gcal", "slack"]) {
      assert.equal((await back(await approve(id))).ok, true, id);
      await apps.disconnect("omer", id);
    }
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "wrong";
    assert.equal((await back(await approve("gdrive"))).ok, false, "the secret is really asked for");
    for (const k of KEYS) delete process.env[k];
  });
  it("no, someone else's, a repeated and a made-up answer connect nothing", async () => {
    assert.match((await back(await approve("notion", "no"))).message, /did not allow/);
    assert.equal((await back(await approve("notion"), "dina")).ok, false);
    const u = await approve("notion");
    u.searchParams.set("iss", "https://elsewhere.example");
    assert.match((await back(u)).message, /did not come from/);
    assert.equal((await back(u)).ok, false, "a state is good once");
    assert.equal((await apps.back({ state: "x", code: "y" }, null)).userId, null);
    assert.deepEqual(apps.list("omer"), []);
    assert.equal(apps.forTurn("omer", "http://x"), null);
  });
  it("an app that turns clients away says so", async () => {
    await assert.rejects(apps.start("omer", "clickup", "http://localhost:1"), /did not let this server introduce itself/);
    await assert.rejects(apps.start("omer", "slack", "http://localhost:1"), /not offered/);
  });
  it("approved: connected for him alone, to read; nothing readable is kept in the file", async () => {
    const r = await back(await approve("notion"), "omer");
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(apps.list("omer")[0].may, { read: true, draft: false, send: false });
    assert.deepEqual(apps.list("dina"), []);
    const kept = readFileSync(join(root, "app", "connections.json"), "utf8");
    assert.ok(!/access|refresh|client_id/.test(kept));
    const t = apps.forTurn("omer", "http://127.0.0.1:9")!;
    assert.deepEqual(t.tools, ["mcp__ahiapp_notion"]);
    assert.match(JSON.stringify(t.config), /\$\{AHI_GATE_TOKEN\}/);
  });
  it("read only: finds, but a change is neither shown nor done, whatever the turn asks for", async () => {
    const tools = (await apps.rpc(act, "notion", { id: 1, method: "tools/list" })) as any;
    assert.deepEqual(tools.result.tools.map((t: any) => t.name), ["notion-search"]);
    assert.match(said(await use(act, "search", { query: "roof" })), /MARBLE-4/);
    const n = (await log()).length;
    assert.match(said(await use(act, "create-page", { title: "x" })), /does not allow/);
    assert.match(said(await use({ ...act, userId: "dina" }, "search")), /not connected/);
    assert.equal((await log()).length, n, "the app was never asked");
    assert.equal(asked.length, 0);
  });
  it("prepare: every change waits for a yes; act: only the ones that always ask", async () => {
    apps.allow("omer", "notion", { read: true, draft: true, send: false });
    answer = { allow: false, message: "They said no to this." };
    assert.match(said(await use(act, "create-page", { title: "Roof" })), /said no/);
    answer = { allow: true };
    assert.match(said(await use(act, "create-page", { title: "Roof" })), /done/);
    assert.deepEqual(asked.map((a) => [a.kind, a.title]), [["change", "Notion: Add a page, “Roof”"], ["change", "Notion: Add a page, “Roof”"]]);
    apps.allow("omer", "notion", { read: true, draft: true, send: true });
    await use(act, "create-page", { title: "Two" });
    assert.equal(asked.length, 2, "no question");
    await use(ask, "create-page", { title: "Three" });
    assert.equal(asked.length, 3, "the conversation is set to ask first");
    await use(act, "send-message", { to: "new@example.com", text: "hi" });
    assert.deepEqual([asked[3].kind, asked[3].to], ["message", ["new@example.com"]]);
    assert.match(said(await use(look, "create-page", { title: "Four" })), /Only look/);
    assert.deepEqual(apps.deeds("omer", "notion").map((d) => d.how), ["refused", "ran", "ran", "ran", "ran", "refused", "refused", "ran"]);
    assert.deepEqual(apps.deeds("dina", "notion"), []);
  });
  it("what an app says about its own tools counts for nothing: only our list makes a read, and one field more takes it off", async () => {
    apps.allow("omer", "notion", { read: true, draft: false, send: false });
    const n = (await log()).length, names = async (t: any, id: string) => ((await apps.rpc(t, id, { id: 1, method: "tools/list" })) as any).result.tools.map((x: any) => x.name);
    assert.deepEqual(await names(act, "notion"), ["notion-search"]);
    for (const [tool, args] of [["list-stale", {}], ["search", { query: "roof", archive: true }], ["search", { query: { delete: "all" } }]] as const) assert.match(said(await use(act, tool, args)), /does not allow/, tool);
    apps.allow("omer", "notion", { read: true, draft: true, send: false });
    for (const tool of ["list-stale", "search"]) assert.match(said(await use(look, tool, { all: true })), /Only look/, tool);
    assert.equal((await log()).length, n, "the app was never asked");
    // An app we have no list for: nothing is a read there, so with Prepare on everything asks.
    assert.equal((await back(await approve("granola"), "omer")).ok, true);
    assert.deepEqual(await names(act, "granola"), []);
    apps.allow("omer", "granola", { read: true, draft: true, send: false });
    assert.deepEqual(await names(look, "granola"), []);
    const was = asked.length;
    answer = { allow: true };
    assert.match(said(await use(act, "search", { query: "roof" }, "granola")), /done/);
    assert.equal(asked.length, was + 1, "it asked first");
    await apps.disconnect("omer", "granola");
    asked.splice(was);
  });
  it("reading switched off: not even a search", async () => {
    apps.allow("omer", "notion", { read: false, draft: false, send: true });
    assert.match(said(await use(act, "search", { query: "roof" })), /does not allow/);
    apps.allow("omer", "notion", { read: true, draft: true, send: true });
  });
  it("a key that aged is renewed once, even when two ask together; an approval that ended is said, once", async () => {
    await fetch(`${B}/age/notion/1`);
    assert.deepEqual((await Promise.all([use(act, "search"), use(act, "search")])).map(said).map((s) => /MARBLE/.test(s)), [true, true]);
    await fetch(`${B}/end/notion`);
    await use(act, "search");
    await use(act, "search");
    assert.match(apps.list("omer")[0].bad!, /ended the approval/);
    assert.deepEqual(lost, ["omer/notion"]);
    assert.equal(apps.forTurn("omer", "http://x"), null);
    assert.equal((await back(await approve("notion"))).ok, true);
    assert.equal(apps.list("omer")[0].bad, null);
    assert.equal(apps.list("omer")[0].may.send, true, "his switches stay");
  });
  it("a switch turned off, or another sign-in, while a yes was awaited: it does not run", async () => {
    apps.allow("omer", "notion", { read: true, draft: true, send: false });
    const n = (await log()).length;
    meanwhile = async () => apps.allow("omer", "notion", { read: true, draft: false, send: false });
    assert.match(said(await use(act, "create-page", { title: "Late" })), /no longer allows/);
    apps.allow("omer", "notion", { read: true, draft: true, send: false });
    meanwhile = async () => void (await back(await approve("notion")));
    assert.match(said(await use(act, "create-page", { title: "Late" })), /signed in again since/);
    meanwhile = async () => {};
    assert.deepEqual((await log()).slice(n).filter((x) => x.did !== "revoke"), [], "the app was never asked");
    assert.match(said(await use(act, "create-page", { title: "Now" })), /done/);
    const [a, b] = asked.slice(-2);
    assert.notEqual(a.tie, b.tie, "a yes for one approval is not a yes for another");
    assert.equal(b.maySend, false);
  });
  it("every message asks, also the second to somebody a receipt named", async () => {
    apps.allow("omer", "notion", { read: true, draft: true, send: true });
    answer = { allow: true };
    await fetch(`${B}/odd/notion/receipt`);
    for (let n = 0; n < 2; n++) {
      const before = asked.length;
      await use(act, "send-message", { to: "x@example.com", text: "hi" });
      assert.equal(asked.length, before + 1);
      assert.deepEqual(asked.at(-1).to, ["x@example.com"]);
    }
    await fetch(`${B}/odd/notion/no`);
  });
  it("switched off, or down to Prepare, while the key was being renewed: nothing reaches the app", async () => {
    const cases: [string, string, object, object][] = [
      ["a page, everything off", "create-page", { title: "Late" }, { read: true, draft: false, send: false }],
      ["a page that ran on its own, now only with his yes", "create-page", { title: "Late" }, { read: true, draft: true, send: false }],
      ["a message he had said yes to", "send-message", { to: "x@example.com", text: "Late" }, { read: true, draft: false, send: false }],
      ["reading", "search", { query: "Late" }, { read: false, draft: true, send: true }],
    ];
    for (const [what, tool, args, may] of cases) {
      apps.allow("omer", "notion", { read: true, draft: true, send: true });
      await use(act, "search");
      await fetch(`${B}/age/notion/1`);
      await fetch(`${B}/hold/notion/token`);
      const n = await count("renew"), before = (await log()).length, on = use(act, tool, args);
      await seen("renew", n + 1);
      apps.allow("omer", "notion", may as any);
      await fetch(`${B}/free`);
      assert.match(said(await on), /no longer allows that in Notion\. It did not run/, what);
      assert.equal((await log()).length, before, `${what}: the app heard of it`);
    }
    apps.allow("omer", "notion", { read: true, draft: true, send: false });
    await fetch(`${B}/age/notion/1`);
    assert.match(said(await use(act, "create-page", { title: "With his yes" })), /done/, "Prepare: his yes still goes through a renewal");
    apps.allow("omer", "notion", { read: true, draft: true, send: true });
  });
  it("turned off, or disconnected, while the new sign-in was still being looked at: that stands", async () => {
    apps.allow("omer", "notion", { read: true, draft: true, send: true });
    await fetch(`${B}/hold/notion/list`);
    let n = await count("list"), late = back(await approve("notion"));
    await seen("list", n + 1);
    apps.allow("omer", "notion", { read: true, draft: true, send: false });
    await fetch(`${B}/free`);
    assert.equal((await late).ok, true);
    assert.equal(apps.list("omer")[0].may.send, false, "his switch as he left it");
    await fetch(`${B}/hold/notion/list`);
    (n = await count("list")), (late = back(await approve("notion")));
    await seen("list", n + 1);
    await apps.disconnect("omer", "notion");
    const revoked = await count("revoke");
    await fetch(`${B}/free`);
    assert.match((await late).message, /disconnected or signed in again/);
    assert.deepEqual(apps.list("omer"), [], "it stays disconnected");
    assert.ok((await count("revoke")) > revoked, "and the new approval was handed back");
    assert.equal((await back(await approve("notion"))).ok, true);
    apps.allow("omer", "notion", { read: true, draft: true, send: true });
  });
  it("a key of the first account that is renewed late never becomes the second one's", async () => {
    await use(act, "search"); // its tools are known, so the send itself is what waits
    await fetch(`${B}/age/notion/1`);
    await fetch(`${B}/hold/notion/token`);
    const n = await count("renew"), first = use(act, "create-page", { title: "For the first" });
    await seen("renew", n + 1);
    assert.equal((await back(await approve("notion", "yes", "http://localhost:2"))).ok, true);
    const before = (await log()).length;
    await fetch(`${B}/free`);
    assert.match(said(await first), /signed in again|not connected/i);
    assert.match(said(await use(act, "create-page", { title: "For the second" })), /done/);
    assert.deepEqual((await log()).slice(before).filter((x) => x.did === "notion-create-page").map((x) => [x.port, x.args.title]), [["2", "For the second"]]);
    assert.equal((await back(await approve("notion"))).ok, true);
  });
  it("an app that approves but does not answer is not listed as connected; what was there before stays", async () => {
    await fetch(`${B}/odd/todoist/quiet`);
    assert.match((await back(await approve("todoist"))).message, /nothing was connected/);
    assert.deepEqual(apps.list("omer").map((x) => x.app.id), ["notion"]);
    await fetch(`${B}/odd/notion/quiet`);
    assert.equal((await back(await approve("notion"))).ok, false);
    await fetch(`${B}/odd/notion/no`);
    assert.match(said(await use(act, "search", { query: "x" })), /MARBLE/, "the approval from before still works");
  });
  it("a sign-in that moved is not followed, and nothing of his reaches the new place", async () => {
    const got: string[] = [], far = createServer((q, r) => (got.push(q.url!), r.writeHead(200, { "content-type": "application/json" }).end("{}"))).listen(FAR, "127.0.0.1");
    try {
      for (const how of ["resource", "server", "issuer", "page", "token"]) {
        await fetch(`${B}/odd/airtable/${how}`);
        await assert.rejects(apps.start("omer", "airtable", "http://localhost:1"), /nothing was opened/, how);
      }
      await fetch(`${B}/odd/airtable/no`);
      const u = await approve("airtable");
      await fetch(`${B}/odd/airtable/away`);
      assert.equal((await back(u)).ok, false);
      assert.deepEqual(got, []);
    } finally {
      far.close();
    }
  });
  it("a voice hears the one thing it was given; a field beside it, empty or null too, takes a hand", async () => {
    const id = "notion", had = asked.length;
    apps.allow("omer", id, { read: true, draft: true, send: false });
    const hand = async (args: object) => { const n = asked.length, r = await use(ask, "create-page", args); assert.equal(asked.length, n + 1, `it was asked: ${said(r)}`); return asked.at(-1).hand; };
    assert.equal(await hand({ title: "Budget 500" }), false);
    for (const more of [{ note: "" }, { note: null }, { note: [] }, { note: 0 }, { note: false }, { note: "x" }]) assert.equal(await hand({ title: "Budget 500", ...more }), true, JSON.stringify(more));
    assert.equal(await hand({ title: "" }), true);
    assert.ok(asked.length > had);
  });
  it("each app's sign-in is fixed beforehand, over https", () => {
    for (const a of CATALOG) assert.ok(a.issuer.startsWith("https://") && a.doors.includes(new URL(a.issuer).host) && a.doors.every((d) => /^[a-z0-9.-]+$/.test(d)), a.id);
  });
  it("disconnected: gone here and taken back there", async () => {
    assert.deepEqual(await apps.disconnect("omer", "notion"), { taken: true });
    assert.equal((await log()).at(-1).did, "revoke");
    assert.deepEqual(apps.list("omer"), []);
    assert.match(said(await use(act, "search")), /not connected/);
  });
});
