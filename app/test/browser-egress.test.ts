/** The browser's one door (src/browser/egress.ts): what it lets through, and what gets by without it. */
import assert from "node:assert/strict";
import { lookup as realLookup, type LookupAddress } from "node:dns";
import { createServer, get, type Server } from "node:http";
import { connect, createServer as createTcp, isIP, type AddressInfo, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { after, before, describe, test } from "node:test";
import { connect as connectTls } from "node:tls";
import { egress, named, outside, type Door, type Egress } from "../src/browser/egress.js";
import type { Line } from "../src/browser/line.js";
import { Sockets } from "../src/browser/sockets.js";

const listen = async (s: Server, host = "127.0.0.1") => (await new Promise<void>((ok) => s.listen(0, host, ok)), (s.address() as AddressInfo).port);
/** One CONNECT; the first line of the answer. */
const tunnel = (port: number, to: string, then = "") => new Promise<string>((ok) => {
  const s = connect(port, "127.0.0.1", () => s.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n${then}`));
  let said = "";
  s.on("data", (d) => { said += d; if (said.includes("inside") || !/^HTTP\/1.1 200/.test(said)) s.destroy(); });
  s.on("close", () => ok(said));
  s.setTimeout(3000, () => s.destroy());
});
const plain = (port: number, url: string) => new Promise<string>((ok) => { const u = new URL(url); get({ port, host: "127.0.0.1", path: url, headers: { host: u.host } }, (r) => { let b = ""; r.on("data", (d) => (b += d)); r.on("end", () => ok(`${r.statusCode} ${b}`)); }).on("error", (e: NodeJS.ErrnoException) => ok(e.code!)); });
type Look = NonNullable<Door["lookup"]>;
/** A name server that says what it is told, one answer after the other. */
const says = (...answers: string[][]) => { let n = 0; const f = ((_h: string, _o: unknown, cb: (e: null, a: LookupAddress[]) => void) => { const a = answers[Math.min(n++, answers.length - 1)]; setImmediate(() => cb(null, a.map((address) => ({ address, family: isIP(address) })))); }) as unknown as Look; return Object.assign(f, { times: () => n }); };

describe("the door", () => {
  let inside: Server, hits = 0, port = 0;
  const doors: Server[] = [];
  const open = async (d: Partial<Door> = {}) => { const refused: string[] = [], s = egress({ names: () => ["example.com", "mine.example"], refused: (h, why) => refused.push(`${h}: ${why}`), ...d }); doors.push(s, s.live); return { port: await listen(s), live: await listen(s.live), refused }; };
  before(async () => { inside = createServer((_q, r) => (hits++, r.end("inside"))); port = await listen(inside); });
  after(() => { for (const s of [inside, ...doors]) s.closeAllConnections(), s.close(); });

  test("private: refused in every way of writing it, by tunnel and by plain request", async () => {
    const d = await open();
    for (const h of ["127.0.0.1", "127.1", "2130706433", "0x7f000001", "0177.0.0.1", "0.0.0.0", "[::1]", "[::]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "10.0.0.8", "172.16.4.1", "192.168.1.1", "169.254.169.254", "[fd00:ec2::254]", "[fe80::1]", "100.64.0.1", "100.100.100.100", "[fd7a:115c:a1e0::1]", "168.63.129.16", "192.0.0.192", "224.0.0.1", "255.255.255.255", "[64:ff9b::7f00:1]", "[2002:7f00:1::]", "localhost", "LOCALHOST.", "a.localhost"]) {
      for (const at of [d.port, d.live]) assert.match(await tunnel(at, `${h}:80`), /^HTTP\/1.1 403/, h);
      assert.equal(await plain(d.port, `http://${h}/`), "ECONNRESET", h);
    }
  });
  test("private: a name that leads inside is refused, also when one of its addresses is public", async () => {
    for (const a of [["127.0.0.1"], ["10.1.2.3", "::1"], ["100.101.102.103"], ["169.254.169.254"], ["::ffff:10.0.0.1"]]) {
      const d = await open({ lookup: says(a) });
      assert.match(await tunnel(d.port, "innocent.example:443"), /403/);
      assert.deepEqual(d.refused, ["innocent.example: private network"]);
    }
    const mixed = says(["127.0.0.1", "192.0.2.1", "::1"]);
    assert.match(await tunnel((await open({ lookup: mixed })).port, "innocent.example:443"), /403/);
  });
  test("private: this server's own addresses count as inside", () => {
    for (const [i, x] of Object.values(networkInterfaces()).flatMap((l) => l ?? []).entries()) assert.equal(outside(x.address), false, `address ${i}`); // never written out
    assert.equal(outside("1.1.1.1"), true);
    assert.equal(outside("::ffff:1.1.1.1"), true);
  });
  test("private: at the door too, each address of this server is refused, written out or behind a name", async () => {
    const own = [...new Set(Object.values(networkInterfaces()).flatMap((l) => (l ?? []).map((x) => x.address)))];
    assert.ok(own.length > 1);
    for (const [i, a] of own.entries()) {
      assert.match(await tunnel((await open()).port, `${isIP(a) === 6 ? `[${a}]` : a}:443`), /403/, `address ${i}`);
      const d = await open({ lookup: says([a]) });
      assert.match(await tunnel(d.port, "innocent.example:443"), /403/, `a name for address ${i}`);
      assert.deepEqual(d.refused, ["innocent.example: private network"]);
    }
  });
  test("rebinding: a name that changes its answer is asked once, and the address that was checked is the one it goes to", async () => {
    const look = says(["1.1.1.1"], ["127.0.0.1"]), d = await open({ lookup: look });
    hits = 0;
    await tunnel(d.live, "turncoat.example:80", "GET /x HTTP/1.1\r\nHost: turncoat.example\r\nConnection: close\r\n\r\n");
    assert.equal(look.times(), 1);
    assert.equal(hits, 0);
  });
  test("rebinding, with the usual way of checking first and connecting by name after: it arrives inside", async () => {
    const look = says(["1.1.1.1"], ["127.0.0.1"]);
    hits = 0;
    const first = await new Promise<string>((ok) => (look as unknown as typeof realLookup)("turncoat.example", { all: true }, (_e, a) => ok((a as LookupAddress[])[0].address)));
    assert.ok(outside(first));
    await new Promise<void>((ok) => { const s: Socket = connect({ host: "turncoat.example", port, lookup: look } as never, () => s.write("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")); s.on("data", () => ok()); });
    assert.equal(hits, 1);
  });
  test("own: the app's names, their subdomains, any case, a dot at the end", async () => {
    const d = await open();
    for (const h of ["example.com", "app.example.com", "APP.EXAMPLE.COM.", "mine.example"]) assert.match(await tunnel(d.port, `${h}:443`), /403/, h);
    assert.ok(d.refused.every((r) => r.endsWith(": this app itself")));
    assert.equal(named("notexample.com", ["example.com"]), false);
  });
  test("only web pages: other ports, other schemes and broken addresses are refused", async () => {
    const d = await open();
    for (const to of ["1.1.1.1:22", "1.1.1.1:25", "1.1.1.1:3128", "1.1.1.1:0", "a b:80", "user@1.1.1.1:80", "x/y:80", ":80"]) assert.match(await tunnel(d.port, to), /^HTTP\/1.1 40[03]/, to);
    assert.match(await plain(d.port, "ftp://1.1.1.1/").catch(() => "400"), /^400/);
  });
  test("where a site has both kinds of address, the older one is tried first", async () => {
    const four = createServer((_q, r) => void r.end("four")), six = createServer((_q, r) => void r.end("six")), at = await listen(four);
    await new Promise<void>((ok) => six.listen({ port: at, host: "::1", ipv6Only: true }, ok));
    try {
      const d = await open({ allow: [`both.example:${at}`], lookup: says(["::1", "127.0.0.1"]) });
      assert.match(await tunnel(d.live, `both.example:${at}`, "GET / HTTP/1.1\r\nHost: both.example\r\nConnection: close\r\n\r\n"), /four$/);
    } finally { four.close(), six.close(); }
  });
  test("what is allowed by name is that name and port only, and is passed on unchanged", async () => {
    const d = await open({ allow: [`127.0.0.1:${port}`] });
    assert.equal(await plain(d.port, `http://127.0.0.1:${port}/`), "200 inside");
    assert.match(await tunnel(d.live, `127.0.0.1:${port}`, "GET / HTTP/1.1\r\nHost: x\r\n\r\n"), /inside/);
    assert.match(await tunnel(d.port, `localhost:${port}`), /403/);
    assert.match(await tunnel(d.port, `127.0.0.1:${port + 1}`), /403/);
  });
  test("a line that is cut ends at the page too; one the site ends gives up all it had first, however slowly it is taken", async () => {
    const big = createTcp((x) => { x.on("error", () => {}); x.once("data", (d) => (String(d).startsWith("all") ? x.end(Buffer.alloc(6e6, 1)) : x.write("kept open"))); });
    await new Promise<void>((ok) => big.listen(0, "127.0.0.1", ok));
    const to = `127.0.0.1:${(big.address() as AddressInfo).port}`, door = egress({ names: () => [], allow: [to] }), at = await listen(door.live);
    doors.push(door.live);
    const talk = (then: string) => new Promise<Socket>((ok) => { const s = connect(at, "127.0.0.1", () => s.write(`CONNECT ${to} HTTP/1.1\r\n\r\n`)); s.on("error", () => {}); s.once("data", () => (s.write(then), ok(s))); });
    try {
      const slow = await talk("all"); let n = 0;
      slow.pause();
      setTimeout(() => slow.on("data", (d) => (n += d.length)).resume(), 400);
      await new Promise((ok) => slow.on("close", ok));
      assert.equal(n, 6e6);
      const kept = await talk("hello"), other = new Promise((ok) => kept.on("close", ok));
      kept.resume();
      await new Promise((ok) => setTimeout(ok, 50));
      door.cut("wss://elsewhere.example/");
      assert.equal(kept.destroyed, false);
      door.cut(`ws://${to}/line`);
      await other;
    } finally { big.close(); }
  });
  test("a live line that is held: what comes in still comes, what goes out stays, also what was on its way when it became so; it leaves with no cut", async () => {
    let came = "", site!: Socket, said!: () => void;
    const far = createTcp((x) => { site = x.on("error", () => {}).on("data", (d) => (came += d)); });
    await new Promise<void>((ok) => far.listen(0, "127.0.0.1", ok));
    const to = `127.0.0.1:${(far.address() as AddressInfo).port}`, nap = () => new Promise((ok) => setTimeout(ok, 80));
    let heard: Promise<void> | null = null;
    const door = egress({ names: () => [], allow: [to], heard: () => heard }), at = await listen(door.live);
    doors.push(door.live);
    const s = connect(at, "127.0.0.1", () => s.write(`CONNECT ${to} HTTP/1.1\r\n\r\n`)).on("error", () => {});
    let got = "";
    s.on("data", (d) => (got += d));
    try {
      while (!got) await nap();
      s.write("free ");
      await nap();
      assert.equal(came, "free ");
      heard = new Promise((ok) => (said = ok));
      s.write("on its way");
      await nap();
      assert.equal(came, "free ", "the browser is asked first");
      door.dam(`wss://${to.split(":")[0]}/other-port`);
      said();
      s.write(" and more");
      await nap();
      site.write("still comes");
      await nap();
      assert.equal(came, "free ");
      assert.match(got, /still comes$/);
      door.cut(`ws://${to}/`);
      await nap();
      assert.deepEqual([came, s.destroyed || s.readableEnded], ["free ", true]);
    } finally { s.destroy(), far.close(); }
  });
  test("the moment something waits on a live line the door holds it; when its page ends, or is his again, it is cut", async () => {
    const hear = new Map<string, (p: object, s: string) => void>(), did: string[] = [], told: string[] = [];
    const lines = new Sockets({ on: (m: string, f: (p: object, s: string) => void) => void hear.set(m, f), send: async (m: string) => void did.push(m) } as unknown as Line, { dam: (u: string) => void did.push(`dam ${u}`), cut: (u: string) => void did.push(`cut ${u}`) } as unknown as Egress, (s) => void told.push(s));
    const says = (s: string, requestId: string) => hear.get("Network.webSocketFrameSent")!({ requestId }, s);
    for (const s of ["his", "ends", "back"]) hear.get("Network.webSocketCreated")!({ requestId: s, url: `wss://${s}.example/` }, s);
    assert.equal(lines.heard(), null, "nothing is held");
    await lines.hold("ends");
    await lines.hold("back");
    did.length = 0;
    for (const s of ["his", "ends", "back"]) says(s, s);
    assert.deepEqual([did.splice(0), told], [["dam wss://ends.example/", "dam wss://back.example/"], ["ends", "back"]]);
    says("ends", "one it never told of");
    assert.deepEqual(did.splice(0), ["dam "], "then all of them");
    lines.gone("ends");
    assert.deepEqual(did.splice(0), ["cut wss://ends.example/", "cut "]);
    await lines.heard();
    assert.deepEqual(did.splice(0), ["Browser.getVersion"], "one is still held");
    lines.free("back");
    assert.equal(did[0], "cut wss://back.example/", "before the browser lets go");
    assert.equal(lines.heard(), null);
  });
  test("a page's line begins like https or not at all: a relay for calls gets no word through", async () => {
    let came = Buffer.alloc(0);
    const far = createTcp((x) => void x.on("error", () => {}).on("data", (d: Buffer) => (came = Buffer.concat([came, d]))));
    await new Promise<void>((ok) => far.listen(0, "127.0.0.1", ok));
    const to = `127.0.0.1:${(far.address() as AddressInfo).port}`, d = await open({ allow: [to] });
    /** What a client of https says first, with this list of what it speaks. */
    const says = async (ALPNProtocols?: string[]) => { let b = Buffer.alloc(0); const s = createTcp((x) => void x.on("error", () => {}).on("data", (p) => ((b = Buffer.concat([b, p])), x.destroy()))); await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); await new Promise((ok) => connectTls({ port: (s.address() as AddressInfo).port, host: "127.0.0.1", ALPNProtocols }).on("error", ok).on("close", ok)); s.close(); return b; };
    const send = async (...pieces: Buffer[]) => {
      came = Buffer.alloc(0);
      const s = connect(d.port, "127.0.0.1", () => s.write(`CONNECT ${to} HTTP/1.1\r\n\r\n`)).on("error", () => {});
      await new Promise((ok) => s.once("data", ok));
      for (const p of pieces) s.write(p), await new Promise((ok) => setTimeout(ok, 40));
      s.destroy();
      return came;
    };
    try {
      const page = await says(["h2", "http/1.1"]), relay = await says();
      assert.deepEqual(await send(page), page);
      assert.deepEqual(await send(page.subarray(0, 3), page.subarray(3, 90), page.subarray(90), Buffer.from("and on")), Buffer.concat([page, Buffer.from("and on")]));
      for (const b of [relay, Buffer.from([0, 3, 0, 8, 33, 18, 164, 66]), Buffer.from("GET / HTTP/1.1\r\n\r\n")]) assert.equal((await send(b, page)).length, 0);
      assert.equal((await send(page.subarray(0, 90))).length, 0, "half a hello waits");
    } finally { far.close(); }
  });
});
