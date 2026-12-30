/** Each person's own: messages, files, saved things, the calendar and ideas behind the new app's routes, and an answer that settles a question. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "app-own-"));
process.env.AHI_GATEWAY_STATE_DIR = join(dir, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(dir, "business");
process.env.AHI_USERS_FILE = join(dir, "users.json");
const person = (name: string, more: object = {}) => ({ token: `${name.toLowerCase()}-token-000000000000`, name, telegramChatId: null, agents: ["michael"], ...more });
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([person("Omer", { admin: true, operator: true, agents: ["michael", "zali"] }), person("Dina"), person("Ben", { admin: true })]));

const { Hono } = await import("hono");
const { loadUsers } = await import("../src/users.js");
const { router, StateFile } = await import("../src/app-next/kit.js");
const { messageRoutes, sweepMessages } = await import("../src/app-next/messages.js");
const { libraryRoutes } = await import("../src/app-next/library.js");
const { Calendar } = await import("../src/app-next/calendar.js");
const { onAnswer, registerSource, settleAnswer, cleanSource } = await import("../src/app-next/sources.js");
const { getFullThreadForUser, storeMessage } = await import("../src/message-store.js");
const { registerMedia, resolveMedia } = await import("../src/media-store.js");
const { loadDrop, dropMessage, dropSummary } = await import("../src/voice/call-drop.js");
const { multiUserPaths } = await import("../src/multi-user-paths.js");
const { shortLine } = await import("../src/voice/call-record.js");

const [omer, dina, ben] = loadUsers(), app = new Hono();
const on = router(app, (x) => loadUsers().find((u) => u.token === x.req.header("x-ahi-token")) ?? null);
const gone: string[] = [], back: string[] = [];
messageRoutes(on, { instances: [], gone: (u, b, id) => gone.push(`${u}/${b}/${id}`), back: (m) => back.push(m.meta!.messageId!) });
const docs = join(dir, "docs");
mkdirSync(join(docs, "business"), { recursive: true });
mkdirSync(join(docs, "AHI_OS"), { recursive: true });
writeFileSync(join(docs, "business/plan.md"), "The plan");
writeFileSync(join(docs, "AHI_OS/keep.md"), "The system's own");
writeFileSync(join(dir, "outside.txt"), "Not his to give");
symlinkSync(join(dir, "outside.txt"), join(docs, "business/way-out.txt"));
const library = libraryRoutes(on, { thread: getFullThreadForUser, label: (b: string) => b, call: (u, id) => (u.userId === "omer" && id === "c1" ? { bot: "michael", label: "A call" } : null), root: () => docs });
const told: string[] = [], sab = { id: "sacred@2027-01-01", start: "2026-12-29T22:00:00Z", end: "2026-12-30T23:00:00Z", title: "Shabbat", sacred: true, approx: false, unread: false };
const schedule = { view: () => ({ zone: "America/New_York", days: [], blocks: [] }), briefing: (_u: string, id: string) => (id === sab.id ? { block: sab, attention: [] } : null), markRead: () => {}, decisionsPath: join(dir, "schedule", "decisions.jsonl") };
mkdirSync(join(dir, "schedule"));
const c = new Calendar({ schedule, changed: () => {}, tell: (_u: unknown, words: string) => told.push(words) } as any);
c.routes(on);
const call = async (who: { token: string } | null, method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { ...(who ? { "x-ahi-token": who.token } : {}), "x-ahi-review": "1", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), text = await r.text();
  return { status: r.status, body: (() => { try { return JSON.parse(text); } catch { return text; } })() as any };
};
const msg = (id: string, text: string, over: object = {}) => storeMessage({ type: "message", bot: "michael", direction: "in", contentType: "text", text, timestamp: `2026-12-28T10:00:${id.padStart(2, "0")}.000Z`, chatId: 0, userId: "omer", senderName: "Omer", source: "app", meta: { messageId: `m${id}` }, ...over } as any);

test("messages: read back in pages, deleted and brought back only by the person they belong to", async () => {
  for (let i = 1; i <= 9; i++) msg(String(i), `Line ${i}`);
  msg("20", "Dina's own", { userId: "dina", senderName: "Dina" });
  assert.deepEqual((await call(omer, "GET", "/app/messages?bot=michael&before=2026-12-28T10:00:04.000Z")).body.messages.map((m: any) => m.text), ["Line 1", "Line 2", "Line 3"]);
  assert.deepEqual((await call(dina, "GET", "/app/messages?bot=michael")).body.messages.map((m: any) => m.text), ["Dina's own"]);
  assert.equal((await call(dina, "GET", "/app/messages?bot=zali")).status, 404, "an agent she does not have");
  for (const [path, body] of [["delete", { bot: "michael", id: "m5" }], ["read", { bot: "michael", id: "m5" }]] as const) assert.equal((await call(dina, "POST", `/app/messages/${path}`, body)).status, 404, path);
  assert.equal((await call(dina, "GET", "/app/messages/around?bot=michael&id=m5")).status, 404);
  assert.equal((await call(omer, "POST", "/app/messages/delete", { bot: "michael", id: "m5" })).status, 200);
  assert.ok(!getFullThreadForUser("michael", "omer").some((m) => m.meta?.messageId === "m5"));
  assert.deepEqual((await call(omer, "GET", "/app/messages/gone")).body.gone, [{ bot: "michael", id: "m5" }]);
  assert.deepEqual((await call(dina, "GET", "/app/messages/gone")).body.gone, []);
  assert.equal((await call(dina, "POST", "/app/messages/restore", { bot: "michael", id: "m5" })).status, 404);
  assert.equal((await call(omer, "POST", "/app/messages/restore", { bot: "michael", id: "m5" })).status, 200);
  assert.deepEqual(getFullThreadForUser("michael", "omer").map((m) => m.text), Array.from({ length: 9 }, (_, i) => `Line ${i + 1}`), "back in its place");
  assert.deepEqual([gone, back], [["omer/michael/m5"], ["m5"]]);
});

test("a message that is in the live thread and in the archive is deleted from both", async () => {
  msg("40", "In both places");
  const live = join(dir, "business/omer/sessions/messages/michael"), file = readdirSync(live).find((f) => f.endsWith(".json"))!, stored = JSON.parse(readFileSync(join(live, file), "utf8")) as any[];
  const archive = join(live, readdirSync(live).find((f) => f.endsWith(".jsonl")) ?? file.replace(/\.json$/, ".archive.jsonl"));
  writeFileSync(archive, `${JSON.stringify(stored.find((m) => m.meta.messageId === "m40"))}\n`, { flag: "a" });
  assert.equal((await call(omer, "GET", "/app/messages/around?bot=michael&id=m40")).status, 200);
  assert.equal((await call(omer, "POST", "/app/messages/delete", { bot: "michael", id: "m40" })).status, 200);
  assert.ok(!readFileSync(archive, "utf8").includes("In both places"));
  assert.equal((await call(omer, "GET", "/app/messages/around?bot=michael&id=m40")).status, 404);
});

test("what was deleted a month ago cannot be brought back, is not listed, and leaves the disk though nothing else is deleted", async () => {
  const file = new StateFile<{ list: any[] }>("deleted-messages.json", () => ({ list: [] })), day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  msg("41", "Thirty-one days"); msg("42", "Twenty-nine days");
  for (const id of ["m41", "m42"]) await call(omer, "POST", "/app/messages/delete", { bot: "michael", id });
  file.change((s) => { for (const x of s.list) x.at = day(x.msg.meta.messageId === "m41" ? 31 : 29); });
  assert.ok(!(await call(omer, "GET", "/app/messages/gone")).body.gone.some((x: any) => x.id === "m41"));
  assert.equal((await call(omer, "POST", "/app/messages/restore", { bot: "michael", id: "m41" })).status, 404);
  sweepMessages();
  assert.deepEqual(file.read().list.filter((x) => /^m4[12]$/.test(x.msg.meta.messageId)).map((x) => x.msg.text), ["Twenty-nine days"]);
  const docsGone = new StateFile<{ list: any[] }>("deleted-files.json", () => ({ list: [] })), was = (await call(omer, "POST", "/app/docs/delete", { path: "business/plan.md", sure: true })).body.id;
  docsGone.change((s) => void (s.list.find((x) => x.id === was).at = day(31)));
  assert.equal((await call(omer, "POST", "/app/docs/restore", { id: was })).status, 404);
  library.sweep();
  assert.deepEqual([docsGone.read().list, existsSync(join(process.env.AHI_GATEWAY_STATE_DIR!, "app/deleted-files", was))], [[], false]);
  writeFileSync(join(docs, "business/plan.md"), "The plan");
});

test("files he sent: gone from the disk when deleted, back byte for byte, and never by someone else", async () => {
  const at = join(multiUserPaths("omer").filesRoot, "omer-sheet.pdf");
  assert.ok(at.startsWith(dir), "the test writes only in its own folder");
  mkdirSync(multiUserPaths("omer").filesRoot, { recursive: true });
  writeFileSync(at, "%PDF one");
  const r = await registerMedia({ userId: "omer", bot: "michael", source: "ui-upload", type: "document", filePath: at, originalName: "sheet.pdf", mime: "application/pdf" } as any);
  assert.equal((await call(dina, "POST", "/app/files/delete", { id: r.id })).status, 404);
  assert.equal((await call(dina, "GET", "/app/library?tab=uploads")).body.items.length, 0);
  assert.equal((await call(omer, "POST", "/app/files/delete", { id: r.id })).status, 200);
  assert.ok(!existsSync(resolveMedia("omer", r.id)?.path ?? at));
  assert.equal((await call(dina, "POST", "/app/files/restore", { id: r.id })).status, 404);
  assert.equal((await call(omer, "POST", "/app/files/restore", { id: r.id })).status, 200);
  assert.equal(readFileSync(at, "utf8"), "%PDF one");
  const drop = (await loadDrop("omer", r.id))!;
  assert.equal(await loadDrop("dina", r.id), null, "nobody else's file can be dropped into a call");
  assert.match(dropMessage("", [drop]), /a file, "sheet\.pdf", at .*omer-sheet\.pdf/);
  assert.equal(dropSummary([drop]), "[file: sheet.pdf]");
});

test("saved: his own list, once each, only what he may see", async () => {
  const one = (await call(omer, "POST", "/app/saved", { kind: "message", bot: "michael", id: "m1" })).body.id;
  assert.equal((await call(omer, "POST", "/app/saved", { kind: "message", bot: "michael", id: "m1" })).body.id, one);
  assert.equal((await call(dina, "POST", "/app/saved", { kind: "message", bot: "michael", id: "m1" })).status, 404);
  assert.equal((await call(dina, "POST", "/app/saved", { kind: "call", id: "c1" })).status, 404);
  assert.equal((await call(omer, "POST", "/app/saved", { kind: "page", id: "javascript:alert(1)", label: "x" })).status, 400);
  await call(dina, "POST", "/app/saved/remove", { id: one });
  assert.equal((await call(omer, "GET", "/app/library?tab=saved")).body.items.length, 1, "she cannot take his out");
});

test("all files: never outside the folder, the system's own files stay, a delete is kept and comes back", async () => {
  assert.equal((await call(dina, "GET", "/app/docs/find?q=plan")).status, 404);
  for (const path of ["../outside.txt", "business/../../outside.txt", "/etc/passwd", "business/way-out.txt", "business/plan.md\u0000.txt"]) assert.equal((await call(omer, "GET", `/app/docs/download?path=${encodeURIComponent(path)}`)).status, 404, path);
  assert.equal((await call(ben, "POST", "/app/docs/delete", { path: "business/plan.md", sure: true })).status, 404, "only the owner deletes");
  assert.equal((await call(omer, "POST", "/app/docs/delete", { path: "business/plan.md" })).status, 400, "not without a yes");
  assert.equal((await call(omer, "POST", "/app/docs/delete", { path: "AHI_OS/keep.md", sure: true })).status, 403);
  assert.equal((await call(omer, "POST", "/app/docs/delete", { path: "business/way-out.txt", sure: true })).status, 404);
  const { id } = (await call(omer, "POST", "/app/docs/delete", { path: "business/plan.md", sure: true })).body;
  assert.ok(!existsSync(join(docs, "business/plan.md")));
  assert.equal((await call(omer, "POST", "/app/docs/restore", { id })).body.path, "business/plan.md");
  assert.equal(readFileSync(join(docs, "business/plan.md"), "utf8"), "The plan");
  assert.equal(readFileSync(join(dir, "outside.txt"), "utf8"), "Not his to give");
});

test("the Mac writes a newer version while he deletes or restores: it stays, and what is kept is what he deleted", async () => {
  const at = join(docs, "business/notes.md"), real = { copyFileSync: fs.copyFileSync, linkSync: fs.linkSync, renameSync: fs.renameSync, readdirSync: fs.readdirSync };
  /** The sync comes right after the first of these touches the file. */
  const race = async (names: Array<keyof typeof real>, words: string, fn: () => Promise<any>) => {
    let done = false;
    for (const k of names) (fs as any)[k] = (...a: any[]) => { const r = (real[k] as any)(...a); if (!done && String(a[0]).startsWith(k === "readdirSync" ? join(docs, "business") : at)) { done = true; writeFileSync(at, words); } return r; };
    syncBuiltinESMExports();
    try { return await fn(); } finally { Object.assign(fs, real); syncBuiltinESMExports(); assert.ok(done, "the sync came in between"); }
  };
  writeFileSync(at, "Old words");
  const { id } = (await race(["copyFileSync", "renameSync"], "Newer words from the Mac", () => call(omer, "POST", "/app/docs/delete", { path: "business/notes.md", sure: true }))).body;
  assert.equal(readFileSync(at, "utf8"), "Newer words from the Mac");
  assert.equal((await call(omer, "POST", "/app/docs/restore", { id })).status, 409);
  fs.rmSync(at);
  assert.equal((await race(["readdirSync"], "Written on the Mac", () => call(omer, "POST", "/app/docs/restore", { id }))).status, 409);
  assert.equal(readFileSync(at, "utf8"), "Written on the Mac", "never over a file that is there");
  fs.rmSync(at);
  assert.equal((await call(omer, "POST", "/app/docs/restore", { id })).status, 200);
  assert.equal(readFileSync(at, "utf8"), "Old words");
  assert.deepEqual(readdirSync(join(docs, "business")).filter((n) => n.startsWith(".")), [], "nothing left behind");
});

test("a safe copy that can not be made: the file is where it was", async () => {
  const at = join(docs, "business/full.md"), real = { copyFileSync: fs.copyFileSync, linkSync: fs.linkSync };
  writeFileSync(at, "Still here");
  let n = 0;
  const full = (k: keyof typeof real) => (...a: any[]) => { if (String(a[1]).includes("deleted-files")) { n++; throw Object.assign(new Error("no space"), { code: k === "linkSync" ? "EXDEV" : "ENOSPC" }); } return (real[k] as any)(...a); };
  Object.assign(fs, { copyFileSync: full("copyFileSync"), linkSync: full("linkSync") });
  syncBuiltinESMExports();
  const r = await call(omer, "POST", "/app/docs/delete", { path: "business/full.md", sure: true });
  Object.assign(fs, real);
  syncBuiltinESMExports();
  assert.deepEqual([r.status, n > 0, readFileSync(at, "utf8")], [502, true, "Still here"]);
  assert.ok(!(await call(omer, "GET", "/app/docs/deleted")).body.items.some((x: any) => x.path === "business/full.md"));
});

test("the server stops in the middle of a delete: at the next start no file waits where nobody finds it", async () => {
  const root = mkdtempSync(join(tmpdir(), "app-cut-")), child = join(root, "child.mts"), src = join(import.meta.dirname, "../src");
  // One process deletes and is gone at the asked moment; the next one starts on the same disk.
  writeFileSync(child, `
// @ts-nocheck
import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; import { join } from "node:path";
const [stop, newer] = [process.argv[2], process.argv[3]], root = ${JSON.stringify(root)}, docs = join(root, "docs"), at = join(docs, "plan.md");
const { Hono } = await import(${JSON.stringify(import.meta.resolve("hono"))}); const { router } = await import("${src}/app-next/kit.js"); const { libraryRoutes } = await import("${src}/app-next/library.js"); const { loadUsers } = await import("${src}/users.js");
const start = () => { const app = new Hono(); libraryRoutes(router(app, () => loadUsers()[0]), { thread: () => [], label: (b) => b, call: () => null, root: () => docs }); return app; };
const post = (app, p, b) => app.request("/app/docs/" + p, { method: "POST", headers: { "x-ahi-review": "1", "content-type": "application/json" }, body: JSON.stringify(b) });
if (stop !== "after") {
  const real = { ...fs }, end = () => { if (newer) real.writeFileSync(at, newer); process.exit(7); };
  fs.renameSync = (a, b) => { real.renameSync(a, b); if (stop === "moved" && String(b).includes(".syncthing.")) end(); };
  fs.linkSync = (a, b) => { real.linkSync(a, b); if (stop === "copied" && String(b).includes("deleted-files")) end(); };
  fs.rmSync = (a, o) => { if (stop === "written" && String(a).includes(".syncthing.")) end(); real.rmSync(a, o); };
  syncBuiltinESMExports();
  await post(start(), "delete", { path: "plan.md", sure: true });
} else {
  const app = start(), items = (await (await app.request("/app/docs/deleted")).json()).items, there = fs.existsSync(at) ? fs.readFileSync(at, "utf8") : null;
  if (items.length) { fs.rmSync(at, { force: true }); await post(app, "restore", { id: items[0].id }); }
  console.log("SAW" + JSON.stringify({ there, listed: items.length, back: items.length ? fs.readFileSync(at, "utf8") : null, left: fs.readdirSync(docs).filter((n) => n.startsWith(".")) }));
}`);
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "users.json"), JSON.stringify([person("Omer", { admin: true, operator: true })]));
  const run = (...a: string[]) => spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), child, ...a], { encoding: "utf8", env: { ...process.env, AHI_GATEWAY_STATE_DIR: join(root, "state"), AHI_USERS_FILE: join(root, "users.json") } });
  for (const [stop, newer, want] of [
    ["moved", "", { there: "The plan", listed: 0, back: null, left: [] }],
    ["copied", "", { there: "The plan", listed: 0, back: null, left: [] }],
    ["written", "", { there: null, listed: 1, back: "The plan", left: [] }],
    ["moved", "Newer, from the Mac", { there: "Newer, from the Mac", listed: 1, back: "The plan", left: [] }],
  ] as const) {
    fs.rmSync(join(root, "state"), { recursive: true, force: true });
    for (const n of readdirSync(join(root, "docs"))) fs.rmSync(join(root, "docs", n));
    writeFileSync(join(root, "docs/plan.md"), "The plan");
    const one = run(stop, newer);
    assert.equal(one.status, 7, `${stop}: ${one.stderr.slice(-400)}`);
    const two = run("after");
    assert.deepEqual(JSON.parse(/SAW(.*)/.exec(two.stdout)?.[1] ?? `"${two.stderr.slice(-300)}"`), want, `${stop} ${newer}`);
  }
});

test("two messages of the same moment: reading back misses neither", async () => {
  for (let i = 0; i < 130; i++) storeMessage({ type: "message", bot: "zali", direction: "in", contentType: "text", text: `T${i}`, timestamp: `2026-12-27T10:00:${String(Math.floor(i / 3)).padStart(2, "0")}.000Z`, chatId: 0, userId: "omer", senderName: "Omer", source: "app", meta: { messageId: `t${i}` } } as any);
  const got: string[] = [];
  for (let page = (await call(omer, "GET", "/app/messages?bot=zali")).body, n = 0; n < 5; n++) {
    got.unshift(...page.messages.map((m: any) => m.text));
    if (!page.more) break;
    const o = page.messages[0];
    page = (await call(omer, "GET", `/app/messages?bot=zali&before=${encodeURIComponent(o.timestamp)}&id=${o.meta.messageId}`)).body;
  }
  assert.deepEqual(got, Array.from({ length: 130 }, (_, i) => `T${i}`));
});

test("a spoken or typed reply settles the question it was attached to, and nothing else does", () => {
  const heard: string[] = [];
  onAnswer((_u, bot, id, words) => heard.push(`${bot}/${id}/${words}`));
  registerSource("item", () => "x");
  const ref = (action: string) => cleanSource({ kind: "item", id: "q1", label: "The question", action })!;
  settleAnswer(omer, "michael", ref("reply"), "The blue one");
  settleAnswer(omer, "michael", ref("ask"), "Why blue?");
  settleAnswer(omer, "michael", ref("reply"), "  ");
  settleAnswer(omer, "michael", undefined, "Loose words");
  onAnswer(null);
  assert.deepEqual(heard, ["michael/q1/The blue one"]);
});

test("a talk's one line: the first sentence of In short, or his first words until it is written", () => {
  const transcript = [{ role: "agent", text: "Hello." }, { role: "user", text: "How is  the sheet?" }] as any;
  assert.equal(shortLine({ transcript, summary: null } as any), "“How is the sheet?”");
  assert.equal(shortLine({ transcript, summary: { text: "The sheet goes Monday. Then the sign." } } as any), "The sheet goes Monday.");
});

test("calendar: Shabbat stays, a move can be put back, and what is not an event is refused", async () => {
  assert.equal((await call(dina, "POST", "/app/calendar/events", { title: "x", date: "2027-01-05", start: "10:00" })).status, 404);
  for (const bad of [{ title: "x", date: "2027-13-05", start: "10:00" }, { title: "x", date: "2027-01-05", start: "25:00" }, { date: "2027-01-05", start: "10:00" }]) assert.equal((await call(omer, "POST", "/app/calendar/events", bad)).status, 400, JSON.stringify(bad));
  const { id } = (await call(omer, "POST", "/app/calendar/events", { title: "Roof visit", date: "2027-01-05", start: "10:00", end: "11:00" })).body;
  assert.equal((await call(omer, "PUT", `/app/calendar/events/${id}`, { start: "12:00", end: "13:00" })).status, 200);
  assert.match(c.describe(omer, id)!, /Roof visit\. Tuesday, January 5 at 12:00 PM to 1:00 PM/);
  assert.equal((await call(omer, "POST", "/app/calendar/overrule", { id })).status, 409, "his own move is not one to overrule");
  assert.equal((await call(omer, "POST", "/app/calendar/remove", { id: sab.id })).status, 400);
  assert.equal((await call(omer, "POST", "/app/calendar/remove", { id })).status, 200);
  assert.equal(c.describe(omer, id), null);
  assert.equal((await call(omer, "POST", "/app/calendar/restore", { id })).status, 200);
  assert.ok(c.describe(omer, id));
  assert.equal((await call(omer, "POST", "/app/calendar/restore", { id: "../../x" })).status, 404);
  assert.deepEqual(told, []);
});

test("a file named by its full address: only one All files would show, and only to the owner", async () => {
  const at = async (who: { token: string } | null, path: string) => call(who, "GET", `/app/docs/at?path=${encodeURIComponent(path)}`);
  writeFileSync(join(docs, "business/page one.html"), "<h1>Hi</h1>");
  writeFileSync(join(docs, "business/.env"), "A=1");
  writeFileSync(join(docs, "business/api-token.png"), "x");
  assert.deepEqual((await at(omer, join(docs, "business/page one.html"))).body.file, { path: "business/page one.html", name: "page one.html", size: 11, modified: statSync(join(docs, "business/page one.html")).mtime.toISOString() });
  symlinkSync(join(docs, "business"), join(dir, "layer"));
  assert.equal((await at(omer, join(dir, "layer/page one.html"))).body.file.path, "business/page one.html", "by another road to the same file");
  for (const path of [join(dir, "outside.txt"), join(docs, "business/way-out.txt"), join(docs, "business/.env"), join(docs, "business/api-token.png"), join(docs, "business"), join(docs, "../outside.txt"), "/etc/passwd", "business/page one.html", join(docs, "nothing.html"), "~/../../etc/passwd", "/etc/passwd\0.png"]) assert.equal((await at(omer, path)).body.file, null, path);
  assert.equal((await at(dina, join(docs, "business/plan.md"))).status, 404);
  assert.equal((await at(ben, join(docs, "business/plan.md"))).status, 404);
  assert.equal((await at(null, join(docs, "business/plan.md"))).status, 401);
});
