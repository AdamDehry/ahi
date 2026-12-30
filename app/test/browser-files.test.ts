/** The folders the browser can write in, as the gateway touches them (src/browser/folder.ts, live.ts). A browser somebody broke into can put a link, a pipe or a giant where a file was. No engine is needed here. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { away, clear, used, wipe, wipeBut } from "../src/browser/folder.js";
import { Host } from "../src/browser/host.js";
import { LIMITS, Live } from "../src/browser/live.js";
import type { UserConfig } from "../src/users.js";

describe("the folder of what came down", () => {
  const state = mkdtempSync(join(tmpdir(), "files-")), files = join(state, "app/browser/omer/files"), omer = { userId: "omer" } as UserConfig, routes = new Map<string, (x: any) => any>(), key = join(state, "the-gateways-key"), id = "0a1b2c3d-file", at = join(files, id);
  let live: any;
  const get = async (ms = 1500): Promise<{ headers: Headers; body: string }> => {
    const late = new Promise<never>((_ok, no) => setTimeout(() => no(new Error("it hangs")), ms).unref());
    const r: Response = await Promise.race([routes.get("get /app/live/file")!({ user: omer, c: { req: { query: () => id } } }), late]);
    return { headers: r.headers, body: await Promise.race([r.text(), late]) };
  };
  const listed = () => (live.files.read().list.omer ?? []).map((f: { id: string; size: number }) => `${f.id} ${f.size}`);
  before(() => {
    process.env.AHI_GATEWAY_STATE_DIR = state;
    live = new Live({ may: () => true, user: () => omer, who: () => omer, join: () => {}, names: [] });
    live.routes((m: string, p: string, _w: string, f: any) => void routes.set(`${m} ${p}`, f));
    writeFileSync(key, "a key of the gateway");
  });
  beforeEach(() => {
    rmSync(files, { recursive: true, force: true });
    mkdirSync(files, { recursive: true });
    live.files.change((s: any) => void (s.list = { omer: [{ id, name: "a.pdf", size: 5, at: Date.now() }] }));
  });
  after(() => rmSync(state, { recursive: true, force: true }));

  test("file: what came down is handed out whole, as a file to keep", async () => {
    writeFileSync(at, "hello");
    const r = await get();
    assert.equal(r.body, "hello");
    assert.equal(r.headers.get("content-length"), "5");
    assert.match(r.headers.get("content-disposition")!, /^attachment/);
    writeFileSync(at, "");
    assert.equal((await get()).body, "");
  });
  test("file: a link in its place leads nowhere", async () => {
    symlinkSync(key, at);
    await assert.rejects(get(), /not the one that came down/);
  });
  test("file: a pipe in its place does not hold the gateway", async () => {
    execFileSync("mkfifo", [at]);
    await assert.rejects(get(), /not the one that came down/);
  });
  test("file: one that is bigger than a file may be is not sent, whatever was said of it; one that grew is sent with its real size", async () => {
    writeFileSync(at, "hello, and more");
    assert.equal((await get()).headers.get("content-length"), "15");
    truncateSync(at, LIMITS.fileMax + 1);
    await assert.rejects(get(), /not the one that came down/);
  });
  test("came: only a real file is put on the list, with the size it has and not the one it is said to have", () => {
    const came = (size: number) => { const m = { ev: "file", tab: "", id, name: "a", size, state: "here" }; live.files.change((s: any) => void (s.list = {})); live.came({ user: "omer" }, m); return m.state; };
    writeFileSync(at, "hello");
    assert.equal(came(0), "here");
    assert.deepEqual(listed(), [`${id} 5`]);
    truncateSync(at, LIMITS.fileMax + 1);
    assert.equal(came(5), "stopped");
    assert.equal(existsSync(at), false);
    symlinkSync(key, at);
    assert.equal(came(5), "stopped");
    assert.deepEqual(listed(), []);
    assert.equal(readFileSync(key, "utf8"), "a key of the gateway", "the link went, not what it led to");
  });
  test("remove: a folder in its place does not stop it from leaving the list", async () => {
    mkdirSync(at);
    await routes.get("post /app/live/file/remove")!({ user: omer, body: { id } });
    assert.deepEqual(listed(), []);
  });

  test("sweep: when a browser has ended, what is not on the list goes, and what is on it and is no file any more", async () => {
    writeFileSync(at, "hello");
    writeFileSync(join(files, "half.crdownload"), "x");
    mkdirSync(join(files, "deep/er"), { recursive: true });
    symlinkSync(state, join(files, "out"));
    await live.sweep("omer");
    assert.deepEqual(readdirSync(files), [id]);
    rmSync(at);
    symlinkSync(key, at);
    await live.sweep("omer");
    assert.deepEqual(readdirSync(files), []);
    assert.deepEqual(listed(), []);
    assert.ok(existsSync(key));
  });
  test("sweep: however many things lie there, the gateway itself reads none of their names", async () => {
    writeFileSync(at, "hello");
    for (let i = 0; i < 3000; i++) writeFileSync(join(files, `x${i}`), "");
    mkdirSync(join(files, "deep"));
    for (let i = 0; i < 300; i++) writeFileSync(join(files, `deep/x${i}`), "");
    chmodSync(join(files, "deep"), 0);
    const read: string[] = [], was = { readdirSync: fs.readdirSync, readdir: fs.readdir, opendir: fs.opendir, opendirSync: fs.opendirSync }, wasP = { readdir: fs.promises.readdir, opendir: fs.promises.opendir }, tap = (o: any, k: string) => { const f = o[k]; o[k] = (...a: unknown[]) => { if (String(a[0]).startsWith(files)) read.push(k); return f.apply(o, a); }; };
    for (const k of Object.keys(was)) tap(fs, k);
    for (const k of Object.keys(wasP)) tap(fs.promises, k);
    syncBuiltinESMExports();
    try { await live.sweep("omer"); } finally { Object.assign(fs, was); Object.assign(fs.promises, wasP); syncBuiltinESMExports(); }
    assert.deepEqual(read, []);
    assert.deepEqual(readdirSync(files), [id]);
    assert.deepEqual(listed(), [`${id} 5`]);
  });
});

describe("when a browser has ended", () => {
  const root = mkdtempSync(join(tmpdir(), "ended-")), g = join(root, "slice/ahi-browser-x.scope"), events = join(g, "cgroup.events");
  const live = new Live({ may: () => true, user: () => null, who: () => null, join: () => {}, names: [] }) as any;
  after(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => { rmSync(join(root, "slice"), { recursive: true, force: true }); mkdirSync(g, { recursive: true }); });
  /** Whether it is taken for ended, or given up on: 200 ms after the start here, eight seconds after its time in life. */
  const ended = async (proc: object = {}, cgroup: string | null = g) => {
    return live.ended({ run: "/x/ahi-browser-y", cgroup, proc: { pid: process.pid, exitCode: 0, signalCode: null, kill() {}, ...proc } }, -7800).then(() => true, (e: Error) => (assert.match(e.message, /could not be ended/), false));
  };
  test("ended: only the system's own word that nothing is left counts, or that the group is not there any more", async () => {
    writeFileSync(events, "populated 1\nfrozen 0\n");
    assert.equal(await ended(), false);
    writeFileSync(events, "populated 0\nfrozen 0\n");
    assert.equal(await ended(), true);
    assert.equal(await ended({ exitCode: null }), false, "its own end was not heard yet, so the next page would still go to it");
    for (const no of ["", "frozen 0\n"]) { writeFileSync(events, no); assert.equal(await ended(), false, `“${no}” says nothing`); }
    chmodSync(events, 0);
    assert.equal(await ended(), false, "not to be read is not gone");
    rmSync(events);
    mkdirSync(events);
    assert.equal(await ended(), false, "nor is any other failure");
    rmSync(g, { recursive: true });
    assert.equal(await ended(), true, "it is gone");
    rmSync(join(root, "slice"), { recursive: true });
    assert.equal(await ended(), false, "where the place of all groups cannot be seen, nothing is known");
  });
  test("ended: one that was never seen in its group was told nothing, so its own end is the end of it", async () => {
    assert.equal(await ended({ exitCode: null }, null), false);
    assert.equal(await ended({ exitCode: 1 }, null), true);
    assert.equal(await ended({ exitCode: null, pid: undefined }, null), true, "it never was");
  });
  test("ended: a room whose first process was not among those looked at is not taken for ended", async () => {
    const h = new Host(() => {}) as any, p = spawn("/bin/sleep", ["20"], { stdio: "ignore" });
    try {
      h.jail = p;
      assert.equal(await h.killed(), false);
    } finally { p.kill("SIGKILL"); }
  });
});

describe("clearing what pages stored", () => {
  const root = mkdtempSync(join(tmpdir(), "clear-")), profile = join(root, "profile"), other = join(root, "other");
  beforeEach(() => {
    for (const d of [profile, other]) rmSync(d, { recursive: true, force: true });
    for (const d of [join(profile, "Default/IndexedDB/a"), join(profile, "Default/Sessions"), join(other, "IndexedDB")]) mkdirSync(d, { recursive: true });
    for (const f of [join(profile, "Default/IndexedDB/a/x"), join(profile, "Default/Cookies"), join(other, "IndexedDB/keep")]) writeFileSync(f, "x".repeat(5000));
  });
  after(() => rmSync(root, { recursive: true, force: true }));
  test("clear: storage goes, sign-ins stay", async () => {
    await clear(profile);
    assert.deepEqual(readdirSync(join(profile, "Default")).sort(), ["Cookies", "Sessions"]);
  });
  test("clear: a folder that became a link is not walked through", async () => {
    rmSync(join(profile, "Default"), { recursive: true });
    symlinkSync(other, join(profile, "Default"));
    await clear(profile);
    assert.ok(existsSync(join(other, "IndexedDB/keep")), "what the link led to is still there");
    assert.equal(existsSync(join(profile, "Default")), false);
  });
  test("clear: a link among the storage goes by itself; a locked folder goes too", async () => {
    rmSync(join(profile, "Default/IndexedDB"), { recursive: true });
    symlinkSync(join(other, "IndexedDB"), join(profile, "Default/IndexedDB"));
    mkdirSync(join(profile, "Default/Cache/deep"), { recursive: true });
    chmodSync(join(profile, "Default/Cache"), 0);
    await clear(profile);
    assert.ok(existsSync(join(other, "IndexedDB/keep")));
    assert.deepEqual(readdirSync(join(profile, "Default")).sort(), ["Cookies", "Sessions"]);
  });
  test("away: past its time all of it is ended, what it started itself too, and it is over only then", async () => {
    // As a folder is cleared: one goes through it and waits for another that deletes. That one says its number, and is slow.
    const note = join(root, "number"), from = Date.now();
    await assert.rejects(away("/usr/bin/find", [root, "-maxdepth", "0", "-exec", "/bin/sh", "-c", `echo $$ > '${note}'; exec /bin/sleep 12`, ";"], 400), /could not be deleted in time/);
    assert.ok(Date.now() - from < 5000, `${Date.now() - from} ms`);
    const n = Number(readFileSync(note, "utf8")), runs = () => { try { return !/^State:\s+[ZX]/m.test(readFileSync(`/proc/${n}/status`, "utf8")); } catch { return false; } };
    try {
      for (let i = 0; i < 10 && runs(); i++) await new Promise((ok) => setTimeout(ok, 20)); // its last breath
      assert.equal(runs(), false, "what it had started is still at it");
    } finally { try { process.kill(n, "SIGKILL"); } catch { /* gone */ } }
    await assert.rejects(away("/bin/false", []), /Not all of it could be deleted/);
    await assert.rejects(away("/no/such/thing", []));
    await assert.rejects(away("/bin/sh", ["-c", "kill -9 $$"]), /Not all of it could be deleted/, "ended by somebody else is not done");
    for (let i = 0; i < 6000; i++) writeFileSync(join(profile, `x${i}`), ""); // enough that it cannot be done at once
    for (const f of [() => wipe(profile, 0), () => wipeBut(profile, ["Default"], 0)]) await assert.rejects(f(), /could not be deleted in time/, "each of them keeps to it");
    await wipe(profile);
    assert.equal(existsSync(profile), false);
  });
  test("used: both folders count, a link does not, and a folder that hides what it holds counts as full", async () => {
    const size = await used([profile, other]);
    assert.ok(size > 15_000 && size < 200_000, String(size));
    symlinkSync("/usr", join(profile, "usr"));
    assert.ok((await used([profile, other])) < size + 9000);
    chmodSync(join(profile, "Default/IndexedDB"), 0);
    assert.equal(await used([profile, other]), Number.POSITIVE_INFINITY);
    chmodSync(join(profile, "Default/IndexedDB"), 0o700);
  });
});

describe("handing a page over, at the gateway", () => {
  const user = { userId: "omer" } as UserConfig;
  /** A room without a browser: what is ordered is answered by `on`. */
  const room = (on: (o: any) => Promise<unknown>) => {
    const live = new Live({ may: () => true, user: () => user, who: () => user, join: () => {}, names: [] }) as any, told: any[] = [], passed: any[] = [];
    const t = { id: "t", url: "https://a.example/", ws: { readyState: 1, send: (s: string) => told.push(JSON.parse(s)) }, state: null, seen: true, usedAt: 0, bot: null, view: null, leaves: null, taken: null, drives: 0 };
    live.rooms.set("omer", { user: "omer", proc: { connected: true, kill: () => {}, send: (o: any) => passed.push(o) }, tabs: new Map([["t", t]]), up: Promise.resolve(), waits: new Map(), n: 0 });
    live.order = (_r: unknown, o: any) => on(o);
    return { live, t, told, passed, drive: () => live.drive("omer", "t", "zali", { leaves: async () => false, taken: () => {} }) as Promise<void> };
  };
  test("hand over: he has it only when the browser says it is watched, and a no is told on the page", async () => {
    let ok = () => {};
    const a = room(() => new Promise<void>((f) => (ok = f))), going = a.drive();
    await new Promise((f) => setTimeout(f, 30));
    assert.equal(a.live.on("omer", "t").bot, null, "not before");
    await assert.rejects(a.live.look("omer", "t"), /took the page back/);
    ok();
    await going;
    assert.equal(a.live.on("omer", "t").bot, "zali");
    const b = room(async () => { throw new Error("It could not be watched, so it was not handed over."); });
    await assert.rejects(b.drive(), /not handed over/);
    assert.equal(b.live.on("omer", "t").bot, null);
    assert.deepEqual(b.told, [{ ev: "drive", bot: null, why: "It could not be watched, so it was not handed over." }]);
  });
  test("hand over: to another agent, or to the same one anew, it ends what the one before had going", async () => {
    const a = room(async () => null), over: string[] = [];
    const give = (bot: string) => a.live.drive("omer", "t", bot, { leaves: async () => false, taken: () => over.push(bot) }) as Promise<void>;
    await give("zali");
    const first = a.live.on("omer", "t").drive;
    await give("avi");
    assert.deepEqual(over, ["zali"]);
    assert.equal(a.live.on("omer", "t").bot, "avi");
    assert.notEqual(a.live.on("omer", "t").drive, first);
    const second = a.live.on("omer", "t").drive;
    await give("avi");
    assert.notEqual(a.live.on("omer", "t").drive, second);
  });
  test("hand over: taken back before it was done, it is not done after all", async () => {
    let ok = () => {};
    const a = room(() => new Promise<void>((f) => (ok = f))), going = a.drive();
    await new Promise((f) => setTimeout(f, 30));
    a.live.take("omer", "t");
    ok();
    await assert.rejects(going, /took the page back/);
    assert.equal(a.live.on("omer", "t").bot, null);
    assert.ok(a.passed.some((o) => o.do === "drive" && o.on === false), "and the browser hears it");
  });
  test("hand over: what was seen or done under one is not told under the next", async () => {
    let ok = (_v: unknown) => {};
    const view = { look: 1, title: "", url: "https://a.example/", lang: "en", text: "his", controls: [], at: 0, high: 1, all: 1, notes: [] }, a = room((o: { do: string }) => (o.do === "drive" ? Promise.resolve(null) : new Promise((f) => (ok = f))));
    for (const [what, v] of [[() => a.live.look("omer", "t"), view], [() => a.live.act("omer", "t", { do: "scroll", tab: "t", by: 1 }), true]] as const) {
      await a.drive();
      const going = what();
      await a.drive();
      ok(v);
      await assert.rejects(going, /took the page back/);
    }
  });
});
