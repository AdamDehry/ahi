/** Michael puts a file, a list or a page on the owner's screen: who may, what may be shown, who is told, and that he hears the truth back. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
const dir = mkdtempSync(join(tmpdir(), "show-")), root = join(dir, "root");
process.env.AHI_GATEWAY_STATE_DIR = join(dir, "state");
process.env.AHI_HOME = dir;
process.env.AHI_USERS_FILE = join(dir, "users.json");
const person = (name: string, more: object = {}) => ({ userId: name.toLowerCase(), token: `token-${name}-0123456789abcdef`, name, telegramChatId: null, agents: ["michael"], admin: false, timezone: "America/New_York", locationLabel: "Springfield", ...more });
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([person("Omer", { admin: true, operator: true, agents: ["michael", "zali"] }), person("Dina")]));
mkdirSync(join(root, "work"), { recursive: true });
writeFileSync(join(root, "work", "offers.md"), "# Offers"); writeFileSync(join(root, "work", ".env"), "KEY=1"); writeFileSync(join(dir, "outside.md"), "x"); symlinkSync(join(dir, "outside.md"), join(root, "work", "link.md"));
const { Show } = await import("../src/app-next/show.js");
const { libraryRoutes } = await import("../src/app-next/library.js");
const { leadOf, router } = await import("../src/app-next/kit.js");
const { resolveMedia } = await import("../src/media-store.js");

const omer = { userId: "omer", name: "Omer", admin: true, operator: true, agents: ["michael", "zali"], telegramChatId: null } as any, dina = { userId: "dina", name: "Dina", admin: false, agents: ["michael", "miriam"], telegramChatId: null } as any;
const users: Record<string, any> = { omer, dina }, turns: Record<string, any> = { m: { userId: "omer", bot: "michael", perm: "act", from: { how: "typed" } }, look: { userId: "omer", bot: "michael", perm: "look", from: { how: "typed" } }, t: { userId: "omer", bot: "zali", perm: "act", from: { how: "typed" } }, l: { userId: "dina", bot: "michael", perm: "act", from: { how: "typed" } },
  alone: { userId: "omer", bot: "michael", perm: "act", from: { how: "alone" } }, aside: { userId: "omer", bot: "michael", perm: "act", from: { how: "aside", call: "v1" } }, glasses: { userId: "omer", bot: "michael", perm: "act", from: { how: "aside", call: null } }, unmarked: { userId: "omer", bot: "michael", perm: "act" } };
let call: { bot: string; voiceStreamId: string } | null = null, who: any = omer, app: ((id: string) => unknown) | null = null;
const cards: any[] = [], steps: string[] = [];
const hono = new Hono(), on = router(hono as any, () => who), at = libraryRoutes(on, { root: () => root } as any).at;
const bots = ["michael", "zali", "miriam"].map((name) => ({ config: { name } }));
const make = () => new Show({ gate: { turnFor: (h?: string) => turns[(h ?? "").replace("Bearer ", "")] ?? null }, user: (u) => users[u] ?? null, lead: (u) => leadOf(bots, u), call: () => call, file: at, broadcast: (e) => void cards.push(e), step: (u, id) => { steps.push(`${u} ${id}`); void app?.(id); }, takeMs: 60 });
const show = make(); show.routes(hono as any, on);
const post = async (path: string, body: unknown, key?: string) => { const r = await hono.request(path, { method: "POST", headers: { "Content-Type": "application/json", "X-AHI-Review": "1", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json().catch(() => null)) as any }; };
const use = async (args: object, key = "m") => { const r = await post("/api/app/show", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "show", arguments: args } }, key); return { ...r, text: String(r.body?.result?.content?.[0]?.text ?? r.body?.error?.message ?? r.body?.error), bad: !!r.body?.result?.isError }; };
/** His app, answering a step. */
const answers = (how: string, seen: any[] = []) => (app = async (id) => { const { body } = await post("/app/show/take", { id }); if (body.item) { seen.push(body.item); await post("/app/show/did", { id, how }); } });
const fresh = () => { cards.length = steps.length = 0; app = null; who = omer; (show as any).lately.clear(); (show as any).cards.clear(); };

test("only the lead agent's turns with the owner have it: typed, or while a call with him is on in the app; never one nobody sits with", () => {
  const has = (u: string, b: string, how: any, id: string | null = "v1") => !!show.forTurn(u, b, { how, call: how === "aside" ? id : null }, "http://x");
  call = null;
  assert.deepEqual([has("omer", "michael", "typed"), has("omer", "michael", "aside"), has("omer", "michael", "alone")], [true, false, false]);
  call = { bot: "zali", voiceStreamId: "v1" }; assert.equal(has("omer", "michael", "aside"), false, "the call is with somebody else");
  call = { bot: "michael", voiceStreamId: "v1" }; assert.equal(has("omer", "michael", "aside", "v0"), false, "a turn of an earlier call"); assert.equal(has("omer", "michael", "aside", null), false, "the glasses, while a call is on"); assert.deepEqual([has("omer", "michael", "aside"), has("omer", "michael", "alone"), has("omer", "zali", "typed"), has("omer", "zali", "aside"), has("dina", "michael", "typed"), has("nobody", "michael", "typed")], [true, false, false, false, false, false]);
  const c = JSON.stringify(show.forTurn("omer", "michael", { how: "typed", call: null }, "http://x")!.config); assert.match(c, /\$\{AHI_GATE_TOKEN\}/); assert.doesNotMatch(c, /Bearer [a-z0-9]{8}/i, "the key itself is not in it");
});
test("the door checks again: another agent's key, somebody else's, none, and a turn that is over", async () => {
  fresh();
  for (const k of ["t", "l"]) { const r = await use({ path: join(root, "work/offers.md") }, k); assert.ok(r.bad, k); assert.match(r.text, /not offered/); }
  assert.equal((await use({ path: "x" }, "gone")).status, 401); assert.equal((await use({ path: "x" }, "")).status, 401);
  assert.deepEqual((await post("/api/app/show", { id: 1, method: "tools/list" }, "t")).body.result.tools, []);
  assert.equal((await post("/api/app/show", { id: 1, method: "tools/list" }, "m")).body.result.tools.length, 1);
  assert.deepEqual([steps, cards], [[], []]);
});
test("a file he can open: the step names nothing, only his session learns what it is, it opens once, and a card stays in the chat", async () => {
  fresh(); const seen: any[] = []; answers("beside", seen);
  const r = await use({ path: join(root, "work/offers.md") });
  assert.match(r.text, /^Their app opened “offers\.md” in a window beside the conversation\./); assert.match(r.text, /not known.*Do not say that they see it/); assert.doesNotMatch(r.text, /He sees|sees it now/); assert.deepEqual(seen, [{ title: "offers.md", doc: "work/offers.md" }]);
  assert.equal(steps.length, 1); assert.match(steps[0], /^omer [0-9a-f]{24}$/);
  assert.equal(cards.length, 1); assert.deepEqual(cards[0].meta, { shown: { path: "work/offers.md", name: "offers.md", size: 8 }, quiet: true }); assert.deepEqual([cards[0].text, cards[0].userId, cards[0].bot], ["offers.md", "omer", "michael"]);
  await use({ path: "~/root/work/offers.md" }); assert.equal(cards.length, 1, "the same file again: no second card"); assert.equal(seen.length, 2, "but it opens again");
  writeFileSync(join(root, "work", "offers.md"), "# Offers, second draft"); utimesSync(join(root, "work", "offers.md"), new Date(), new Date(Date.now() + 5000));
  await use({ path: "~/root/work/offers.md" }); assert.equal(cards.length, 2, "it was changed since: a card for the new version"); writeFileSync(join(root, "work", "offers.md"), "# Offers");
  assert.equal((await use({ path: join(root, "work/offers.md") }, "look")).bad, false, "showing changes nothing, so Only look may");
});
test("what All files does not show him is not here either, and nothing happens", async () => {
  fresh(); answers("beside");
  for (const p of [join(root, "work/.env"), join(dir, "outside.md"), join(root, "work/link.md"), join(root, "work"), `${root}/work/../../outside.md`, "/etc/passwd", "work/offers.md", "../outside.md", join(root, "work/none.md"), "\0"]) { const r = await use({ path: p }); assert.ok(r.bad, p); assert.match(r.text, /nothing was opened|Nothing was opened|Give one of/); }
  assert.deepEqual([steps, cards], [[], []]);
});
test("a list he wrote becomes a file of his own and opens; it needs a title", async () => {
  fresh(); const seen: any[] = []; answers("beside", seen);
  assert.ok((await use({ text: "- one" })).bad);
  const r = await use({ title: "Calls / this week", text: "- Ruth\n- Noa" }); assert.equal(r.bad, false, r.text);
  assert.equal(seen[0].title, "Calls / this week"); assert.equal(cards[0].media.originalName, "Calls - this week.md"); assert.equal(cards[0].media.id, seen[0].media); assert.equal(cards[0].meta.quiet, true);
  assert.ok(await resolveMedia("omer", seen[0].media)); 
  assert.ok((await use({ title: "x", text: "a".repeat(200_001) })).bad);
});
test("a page never opens by itself: whatever the device says, he gets its whole address on a card, and Michael hears that it is NOT open and waits for their tap", async () => {
  const url = "https://shop.example/a/very/long/way/in?who=omer&said=" + "x".repeat(300);
  for (const how of ["beside", "behind", "card", "busy", null]) {
    fresh(); const seen: any[] = []; if (how) answers(how, seen);
    const r = await use({ url: `${url}#there` }); assert.equal(r.bad, false, r.text);
    assert.match(r.text, /NOT open/, String(how)); assert.match(r.text, /tap/); assert.doesNotMatch(r.text, /” is open|sees it now|in front of them/i);
    if (how) assert.deepEqual(seen, [{ title: "shop.example", page: url }], "nothing in it that an app would open");
    assert.equal(cards.length, 1); assert.deepEqual([cards[0].meta.page, cards[0].text, cards[0].userId], [{ url }, url, "omer"]); assert.equal(cards[0].meta.quiet, how ? true : undefined);
  }
});
test("a page: a web address only, one he can read whole, that does not dress up as another", async () => {
  fresh(); answers("card");
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "http://", "https://bank.example@evil.example/", "https://me:pw@evil.example/", `https://evil.example/${"a".repeat(1000)}`]) assert.ok((await use({ url })).bad, url);
  assert.deepEqual([steps, cards], [[], []]);
  await use({ url: "https://b\u0430nk.example/\u202egnp.exe" }); assert.match(cards[0].meta.page.url, /^https:\/\/xn--[a-z0-9-]+\.example\/%E2%80%AEgnp\.exe$/, "a letter that only looks right is shown as what it is");
  assert.ok((await use({ url: "https://a.b", path: "/x" })).bad, "one thing at a time"); assert.ok((await use({})).bad);
});
test("the door goes by the kind of turn the server wrote down: one nobody sits with never, a call's only while that very call is on, and the list of tools says the same", async () => {
  const tools = async (k: string) => (await post("/api/app/show", { id: 1, method: "tools/list" }, k)).body.result.tools.length, may = async (k: string) => { fresh(); answers("beside"); const r = await use({ path: join(root, "work/offers.md") }, k); assert.equal(steps.length, r.bad ? 0 : 1, k); assert.equal(await tools(k), r.bad ? 0 : 1, k); return !r.bad; };
  call = { bot: "michael", voiceStreamId: "v1" };
  assert.deepEqual([await may("m"), await may("alone"), await may("aside"), await may("glasses"), await may("unmarked")], [true, false, true, false, false]);
  call = { bot: "michael", voiceStreamId: "v2" }; assert.equal(await may("aside"), false, "another call since");
  call = { bot: "zali", voiceStreamId: "v1" }; assert.equal(await may("aside"), false);
  call = null; assert.deepEqual([await may("aside"), await may("m")], [false, true]);
});
test("it is looked at again once the order was read: a call that ended meanwhile, or a turn that is over, opens nothing", async () => {
  const slow = async (key: string, meanwhile: () => void) => {
    fresh(); answers("beside"); let go!: () => void; const rest = new Promise<void>((ok) => (go = ok)), text = new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "show", arguments: { path: join(root, "work/offers.md") } } }));
    const body = new ReadableStream({ async start(c) { c.enqueue(text.slice(0, 20)); await rest; c.enqueue(text.slice(20)); c.close(); } });
    const answer = hono.request("/api/app/show", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body, duplex: "half" } as any); await new Promise((ok) => setTimeout(ok, 20)); meanwhile(); go();
    const r = await answer, b: any = await r.json(); assert.ok(r.status === 401 || b.result?.isError, JSON.stringify(b)); assert.deepEqual([steps, cards], [[], []]);
  };
  call = { bot: "michael", voiceStreamId: "v1" }; await slow("aside", () => (call = null));
  const m = turns.m; await slow("m", () => delete turns.m); turns.m = m;
});
test("a call that ends while the list is being saved: nothing opens, and its place is given back", async () => {
  fresh(); answers("beside"); let asked = 0;
  const own = { bot: "michael", get voiceStreamId() { return ++asked > 1 ? "over" : "v1"; } }; call = own;
  const r = await use({ title: "Late", text: "- one" }, "aside"); assert.ok(r.bad, r.text); assert.deepEqual([steps, cards], [[], []]); assert.equal((show as any).lately.get("omer")?.length ?? 0, 0); call = null;
});
test("many at once: never more than twelve; and where nothing reached him, the place is given back", async () => {
  fresh(); answers("beside"); const list = (i: number) => use({ title: `List ${i}`, text: "- one" });
  const got = await Promise.all(Array.from({ length: 30 }, (_, i) => list(i))); assert.deepEqual([got.filter((r) => !r.bad).length, steps.length, cards.length], [12, 12, 12]);
  // An app that does not answer, and no new card either: nothing reached him, so it does not count.
  fresh(); for (let i = 0; i < 14; i++) assert.match((await use({ path: join(root, "work/offers.md") })).text, /did not answer/);
  assert.equal(cards.length, 1);
});
test("he hears the truth: not open on a phone, over his typing, behind another window, or with no app there; an alert only when nobody was", async () => {
  for (const [how, says, quiet] of [["card", /NOT open.*card/, true], ["busy", /NOT opened/, true], ["behind", /not in front/, true], [null, /did not answer.*NOT on their screen/, undefined]] as const) {
    fresh(); if (how) answers(how); const r = await use({ path: join(root, "work/offers.md") });
    assert.match(r.text, says); assert.doesNotMatch(r.text, how === "behind" ? /he sees|sees it now/i : /app opened|sees it now/); assert.equal(cards[0].meta.quiet, quiet);
  }
  // It took it and never said what happened.
  fresh(); app = (id) => post("/app/show/take", { id });
  const t = Date.now(), lost = (await use({ path: join(root, "work/offers.md") })).text; assert.ok(Date.now() - t > 2_500);
  // r4 B4
  assert.match(lost, /may be open/); assert.match(lost, /not confirmed/); assert.doesNotMatch(lost, /NOT on their screen|sees it now|app opened/);
});
test("a step is for his session alone, once; a made-up one is nothing", async () => {
  fresh(); let id = "", got: any[] = [];
  app = async (x) => { id = x; who = dina; got.push(await post("/app/show/take", { id: x }), await post("/app/show/did", { id: x, how: "beside" })); who = omer; };
  assert.match((await use({ path: join(root, "work/offers.md") })).text, /NOT on their screen/); assert.ok(got.every((r) => r.status === 404 || r.status === 403), JSON.stringify(got));
  fresh(); app = async (x) => { got = [await post("/app/show/did", { id: x, how: "beside" }), await post("/app/show/take", { id: x }), await post("/app/show/take", { id: x })]; await post("/app/show/did", { id: x, how: "nonsense" }); await post("/app/show/did", { id: x, how: "card" }); };
  assert.match((await use({ path: join(root, "work/offers.md") })).text, /NOT open/, "saying what happened before taking it is nothing"); assert.deepEqual([got[1].body.item.doc, got[2].body.item], ["work/offers.md", null]);
  assert.deepEqual((await post("/app/show/take", { id: "f".repeat(24) })).body, { item: null });
});
test("not more than twelve in a minute; what was refused does not count", async () => {
  fresh(); answers("beside");
  for (let i = 0; i < 20; i++) await use({ path: "/etc/passwd" });
  for (let i = 0; i < 12; i++) assert.equal((await use({ path: join(root, "work/offers.md") })).bad, false);
  const r = await use({ path: join(root, "work/offers.md") }); assert.ok(r.bad); assert.equal(steps.length, 12);
});
test("a chat that cannot be saved right now does not turn an open file into a failure: Michael hears that there is no card, and the next time leaves one", async () => {
  fresh(); let broken = true;
  const own = new Hono(), s = new Show({ gate: { turnFor: () => turns.m }, user: (u) => users[u] ?? null, lead: (u) => leadOf(bots, u), call: () => call, file: at, broadcast: (e) => { if (broken) throw new Error("the store cannot be read"); cards.push(e); }, step: () => {}, takeMs: 5 });
  s.routes(own as any, router(own as any, () => omer)); (s as any).ask = async () => how; let how: string | null = "beside";
  const told = await s.use(turns.m, { path: join(root, "work", "offers.md") }); assert.match(told, /^Their app opened/); assert.match(told, /no card/); assert.doesNotMatch(told, /A card for it is in the chat/);
  how = "card"; assert.doesNotMatch(await s.use(turns.m, { text: "# One", title: "One" }), /A card for it is in the chat/);
  broken = false; how = "beside"; assert.match(await s.use(turns.m, { path: join(root, "work", "offers.md") }), /A card for it is in the chat/); assert.equal(cards.length, 1);
});

test("the lead is the first agent that runs here and is this person's, whatever it is called", () => {
  const here = (...names: string[]) => names.map((name) => ({ config: { name } }));
  assert.equal(leadOf(here("noor", "zali"), { agents: ["zali", "noor"] }), "noor");
  assert.equal(leadOf(here("michael", "zali"), { agents: ["zali"] }), "zali");
  assert.equal(leadOf(here("michael"), { agents: ["noor"] }), null);
});
