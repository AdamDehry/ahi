/** The real browser as the gateway keeps it (src/browser/live.ts): its limits, who has one, what is left of it, and the ways it is off. The process and its memory limit are real; it needs a build (dist/browser/host.js). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { WebSocket } from "ws";
import type { PageState } from "../src/browser/host.js";
import { LIMITS, Live } from "../src/browser/live.js";
import type { UserConfig } from "../src/users.js";
import { DESK, ENGINE, site, skip, until, wait, withBrowser } from "./helpers/real-browser.js";

const built = existsSync(resolve(import.meta.dirname, "../dist/browser/host.js"));

withBrowser("the browser the gateway keeps", skip || (built ? false : "not built"), () => {
  const state = mkdtempSync(join(tmpdir(), "live-")), user = (userId: string) => ({ userId, timezone: "America/New_York" }) as UserConfig, was = { ...LIMITS };
  let web: Awaited<ReturnType<typeof site>>, live: Live, port = 0, at = "";
  const server = createServer((_q, r) => r.end("the gateway answers"));
  const inner = () => live as unknown as { rooms: Map<string, { proc: { pid: number }; tabs: Map<string, unknown>; run: string }>; tidy(): void; failed: { n: number } };
  /** One open page of one person's app. */
  const app = async (who: string, tab: string) => {
    const said: any[] = [], ws = new WebSocket(`ws://localhost:${port}/app/live?tab=${tab}`, { headers: { origin: `http://localhost:${port}`, "x-who": who } });
    ws.on("message", (d, binary) => (binary ? ws.send(JSON.stringify({ do: "ack", fine: (d as Buffer).readUInt16LE(4) === 1 })) : said.push(JSON.parse(String(d)))));
    await new Promise((ok, no) => (ws.once("open", ok), ws.once("error", no)));
    const say = (m: object) => ws.send(JSON.stringify(m)), page = () => said.findLast((m) => m.ev === "page")?.s as PageState | undefined;
    return { said, ws, say, page, open: async (path: string, ready: (s: PageState) => unknown = (s) => !s.loading && s.title, ms = 15_000) => { said.length = 0; say({ do: "show", url: at + path, size: DESK, seen: true, fresh: true }); return until(() => { const s = page(); return s && ready(s) ? s : null; }, ms); } };
  };
  const group = (pid: number) => `/sys/fs/cgroup${readFileSync(`/proc/${pid}/cgroup`, "utf8").trim().split("::")[1]}`;
  const alive = (pid: number) => existsSync(`/proc/${pid}`);

  before(async () => {
    process.env.AHI_GATEWAY_STATE_DIR = state;
    process.env.APP_BROWSER_ENGINE = dirname(ENGINE);
    web = await site({
      "/": "<title>home</title>hello",
      "/eat": `<title>eating</title><script>const a=[];setInterval(()=>{for(let i=0;i<4;i++){const b=new Uint8Array(6e7);for(let j=0;j<b.length;j+=4096)b[j]=j;a.push(b)}},30)</script>`,
      "/in": (_q, r) => void r.writeHead(200, { "content-type": "text/html", "set-cookie": "who=me; Max-Age=86400" }).end("<title>signed in</title>"),
      "/who": (q, r) => void r.writeHead(200, { "content-type": "text/html" }).end(`<title>${q.headers.cookie ?? "nobody"}</title>`),
    });
    process.env.APP_BROWSER_ALLOW = `shop.localhost:${web.port}`;
    at = `http://shop.localhost:${web.port}`;
    live = new Live({ may: (u) => u.userId !== "guest", user, who: (q) => (q.headers["x-who"] ? user(String(q.headers["x-who"])) : null), join: () => {}, names: ["example.com"] });
    server.on("upgrade", (q, s, h) => void live.upgrade(q, s as import("node:net").Socket, h));
    await new Promise<void>((ok) => server.listen(0, "localhost", ok));
    port = (server.address() as AddressInfo).port;
  });
  after(async () => {
    for (const r of inner().rooms.values()) process.kill(r.proc.pid, "SIGTERM");
    await wait(300);
    (server.closeAllConnections(), server.close(), web.close());
    rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test("memory: a page that eats without end is stopped at the limit; the gateway answers all the while and the next page opens", async () => {
    LIMITS.memory = "900M";
    const a = await app("eater", "e1");
    await a.open("/");
    const pid = inner().rooms.get("eater")!.proc.pid, limit = Number(readFileSync(`${group(pid)}/memory.max`, "utf8")), before_ = readFileSync(`${group(pid)}/memory.events`, "utf8");
    assert.equal(limit, 900 * 1024 * 1024);
    assert.equal(readFileSync(`${group(pid)}/memory.swap.max`, "utf8").trim(), "0");
    assert.match(before_, /oom_kill 0/);
    let slowest = 0, on = true;
    const asks = (async () => { while (on) { const t = Date.now(); assert.equal(await (await fetch(`http://localhost:${port}/`)).text(), "the gateway answers"); slowest = Math.max(slowest, Date.now() - t); await wait(20); } })();
    a.say({ do: "go", url: `${at}/eat` });
    const end = await until(() => (/too much memory/.test(a.page()?.fail ?? "") ? "the page" : a.said.some((m) => m.ev === "gone" && /stopped/.test(m.why)) ? "the browser" : null), 30_000);
    on = false;
    await asks;
    if (end === "the page") assert.ok(Number(/oom_kill (\d+)/.exec(readFileSync(`${group(pid)}/memory.events`, "utf8"))![1]) >= 1, "the limit did it");
    assert.ok(slowest < 1000, `the gateway answered within ${slowest} ms`);
    console.log(`    stopped: ${end}; the gateway's slowest answer meanwhile ${slowest} ms`);
    LIMITS.memory = was.memory;
    assert.equal((await a.open("/")).title, "home");
    a.ws.close();
  });

  test("dead: a browser that falls over is said, leaves nothing running, and the next page starts it anew", async () => {
    const a = await app("faller", "d1");
    await a.open("/");
    const { proc, run } = inner().rooms.get("faller")!, g = group(proc.pid), all = readFileSync(`${g}/cgroup.procs`, "utf8").trim().split("\n").map(Number);
    assert.ok(all.length > 4, "the whole browser is under the one limit");
    process.kill(proc.pid, "SIGKILL");
    assert.match((await until(() => a.said.find((m) => m.ev === "gone"))).why, /stopped/);
    await until(() => !all.some(alive));
    await until(() => !existsSync(run));
    assert.equal((await a.open("/")).title, "home");
    a.ws.close();
  });

  test("dead: one that is not seen within its limits is told nothing, starts nothing, and is ended", async () => {
    const l = live as any, was_ = { group: l.group, order: l.order, placeMs: l.placeMs }, told: string[] = [];
    let pid = 0;
    l.placeMs = 400;
    l.group = () => ((pid ||= inner().rooms.get("nowhere")?.proc.pid ?? 0), null);
    l.order = (r: { user: string }, o: { do: string }, ms: number) => (r.user === "nowhere" && told.push(o.do), was_.order.call(l, r, o, ms));
    try {
      const a = await app("nowhere", "n1");
      a.say({ do: "show", url: `${at}/`, size: DESK, seen: true, fresh: true });
      assert.match((await until(() => a.said.find((m) => m.ev === "off"))).why, /its limits are not there/);
      assert.deepEqual(told, []);
      assert.ok(pid > 0);
      await until(() => !alive(pid));
      a.ws.close();
    } finally { delete l.group; delete l.order; l.placeMs = was_.placeMs; l.failed.n = 0; }
  });

  test("one each: another person has another browser, with none of his sign-ins; his are there again tomorrow, until he forgets it all", async () => {
    const a = await app("omer", "a1"), b = await app("dana", "b1");
    await a.open("/in");
    assert.equal((await a.open("/who")).title, "who=me");
    assert.equal((await b.open("/who")).title, "nobody");
    assert.notEqual(inner().rooms.get("omer")!.proc.pid, inner().rooms.get("dana")!.proc.pid);
    // The same tab name in her app is her own page, not his.
    const c = await app("dana", "a1");
    assert.equal((await c.open("/who")).title, "nobody");
    assert.equal((await a.open("/who")).title, "who=me");
    await (live as any).shut("omer");
    assert.equal((await a.open("/who")).title, "who=me", "kept");
    const routes = new Map<string, (x: any) => any>();
    live.routes(((m: string, p: string, _w: string, f: any) => void routes.set(`${m} ${p}`, f)) as never);
    await routes.get("post /app/live/forget")!({ user: user("omer") });
    assert.equal(existsSync(join(state, "app/browser/omer")), false);
    assert.equal((await a.open("/who")).title, "nobody", "forgotten");
    assert.ok(existsSync(join(state, "app/browser/dana/profile")), "hers is hers");
    await assert.rejects(async () => routes.get("get /app/live/about")!({ user: user("guest") }), /Not found/);
    for (const x of [a, b, c]) x.ws.close();
  });

  test("forget: whatever still runs in the browser's group is ended before a file of it is deleted, and nothing is there afterwards", async () => {
    const a = await app("forgetter", "f1"), dir = join(state, "app/browser/forgetter"), routes = new Map<string, (x: any) => any>();
    live.routes(((m: string, p: string, _w: string, f: any) => void routes.set(`${m} ${p}`, f)) as never);
    await a.open("/in");
    const { proc } = inner().rooms.get("forgetter")!;
    // One that does not end with the browser, and goes on writing in its folder.
    const stray = spawn("/bin/bash", ["-c", `while :; do mkdir -p ${dir}/profile; echo x >> ${dir}/profile/still-here; sleep 0.01; done`], { stdio: "ignore" });
    try {
      writeFileSync(`${group(proc.pid)}/cgroup.procs`, String(stray.pid));
      process.kill(proc.pid, "SIGSTOP"); // and a host that does not hear that it should go
      await routes.get("post /app/live/forget")!({ user: user("forgetter") });
      assert.equal(existsSync(dir), false);
      await wait(200);
      assert.equal(existsSync(dir), false, "nothing wrote it again");
      assert.equal(alive(proc.pid), false);
      assert.equal((await a.open("/who")).title, "nobody", "and it opens anew");
    } finally { stray.kill("SIGKILL"); if (alive(proc.pid)) writeFileSync(`${group(proc.pid)}/cgroup.kill`, "1"); a.ws.close(); }
  });

  test("alone: with the gateway gone the browser goes too, and leaves no folder of the moment behind", async () => {
    const top = resolve(import.meta.dirname, ".."), keep = mkdtempSync(join(state, "alone-")), run = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "ahi-browser-"));
    const p = spawn(process.execPath, [join(top, "dist/browser/host.js")], { env: { PATH: "/usr/bin:/bin", XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR }, stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", cwd: "/" });
    const said = new Promise<any>((ok) => p.once("message", ok)), gone = new Promise((ok) => p.once("exit", ok));
    p.send({ id: 1, do: "start", c: { run, engine: ENGINE, profile: join(keep, "profile"), downloads: join(keep, "files"), jail: join(top, "scripts/browser-jail.py"), sight: join(top, "scripts/browser-sight.js"), tz: "UTC", names: [], allow: [], pages: 1, fileMax: 1, diskMax: 1e9 } });
    assert.equal((await said).ok, true);
    p.disconnect();
    await gone;
    assert.deepEqual([existsSync(run), existsSync(join(keep, "profile"))], [false, true], "his sign-ins stay");
  });

  test("idle: a page nobody looks at or drives is closed, and the browser goes with the last one; one he looks at stays", async () => {
    const a = await app("idler", "i1"), b = await app("idler", "i2");
    await a.open("/");
    await b.open("/");
    const pid = inner().rooms.get("idler")!.proc.pid, tabs = () => [...(inner().rooms.get("idler")?.tabs.keys() ?? [])];
    a.say({ do: "seen", seen: false });
    LIMITS.idleMs = 600;
    await wait(900);
    inner().tidy();
    assert.deepEqual(tabs(), ["i2"]);
    b.ws.close();
    await wait(900);
    inner().tidy();
    await wait(700);
    inner().tidy();
    LIMITS.idleMs = was.idleMs;
    await until(() => !alive(pid));
    assert.equal(inner().rooms.has("idler"), false);
    assert.equal((await a.open("/")).title, "home", "and it opens again when he comes back");
    a.ws.close();
  });

  test("one that is too old to be safe is closed under whoever has it open, also where a newer one is here by now; the next page opens in that", async () => {
    const root = join(state, "two"), old = join(root, basename(ENGINE)), long = new Date(Date.now() - LIMITS.engineMs - 1000);
    mkdirSync(old, { recursive: true });
    for (const f of readdirSync(ENGINE)) if (f !== "ready") symlinkSync(join(ENGINE, f), join(old, f));
    writeFileSync(join(old, "ready"), "");
    process.env.APP_BROWSER_ENGINE = root;
    const a = await app("older", "v1");
    await a.open("/");
    const pid = inner().rooms.get("older")!.proc.pid;
    inner().tidy();
    assert.equal(inner().rooms.has("older"), true, "it was checked lately");
    mkdirSync(join(root, "999.0.0.0"));
    writeFileSync(join(root, "999.0.0.0/ready"), "");
    utimesSync(join(old, "ready"), long, long);
    assert.equal(live.why(), null, "the newer one is fine");
    inner().tidy();
    await until(() => !alive(pid));
    assert.match((await until(() => a.said.find((m) => m.ev === "gone"))).why, /a newer browser/);
    assert.equal(inner().rooms.has("older"), false);
    process.env.APP_BROWSER_ENGINE = dirname(ENGINE);
    assert.equal((await a.open("/")).title, "home");
    a.ws.close();
  });

  test("off: the switch ends it at once; the variable, a missing engine, an old one and one that will not start are said", async () => {
    const a = await app("omer", "o1"), omer = user("omer"), routes = new Map<string, (x: any) => any>();
    live.routes(((m: string, p: string, _w: string, f: any) => void routes.set(`${m} ${p}`, f)) as never);
    await a.open("/");
    const pid = inner().rooms.get("omer")!.proc.pid, turn = (on: boolean) => routes.get("post /app/live/switch")!({ user: omer, body: { on } });
    assert.equal(live.has(omer), true);
    await turn(false);
    assert.equal(alive(pid), false);
    assert.equal(live.has(omer), false);
    a.say({ do: "show", url: `${at}/`, size: DESK, seen: true, fresh: true });
    assert.match((await until(() => a.said.find((m) => m.ev === "off"))).why, /switched off in Settings/);
    assert.equal(inner().rooms.has("omer"), false, "nothing was started");
    await turn(true);
    assert.equal(live.why(), null);
    process.env.APP_BROWSER = "off";
    assert.match(live.why()!, /switched off on this server/);
    delete process.env.APP_BROWSER;
    LIMITS.engineMs = 1;
    assert.match(live.why()!, /too old to be safe/);
    LIMITS.engineMs = was.engineMs;
    process.env.APP_BROWSER_ENGINE = join(state, "none");
    assert.match(live.why()!, /not set up/);
    // One that is there and does not start: three tries, then it is left alone for a while and pages are read as before.
    mkdirSync(join(state, "none/1.2.3.4"), { recursive: true });
    writeFileSync(join(state, "none/1.2.3.4/ready"), "");
    a.said.length = 0;
    for (let i = 1; i < 4; i++) {
      a.say({ do: "show", url: `${at}/`, size: DESK, seen: true, fresh: true });
      await until(() => inner().failed.n === i && !inner().rooms.has("omer"), 30_000);
    }
    assert.match(live.why()!, /did not start/);
    process.env.APP_BROWSER_ENGINE = dirname(ENGINE);
    inner().failed.n = 0;
    assert.equal((await a.open("/")).title, "home");
    a.ws.close();
    assert.equal(readdirSync(process.env.XDG_RUNTIME_DIR ?? tmpdir()).filter((x) => x.startsWith("ahi-browser-") && !existsSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), x))).length, 0);
  });
});
