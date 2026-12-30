/**
 * The one way out of the browser's room (scripts/browser-jail.py): a proxy that looks every name up itself and
 * connects only to an address on the public internet, the very one it checked. There is no second lookup a name
 * could answer differently, and no other road: the room has no network.
 *
 * Refused besides: this server's own public addresses, and the names the app itself is reached by. A signed-in
 * copy of the app inside this browser would let an agent answer its own questions.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { connect, isIP, type Socket, type TcpNetConnectOpts } from "node:net";
import { networkInterfaces } from "node:os";
import { Transform } from "node:stream";
import { isPublicAddress } from "../search/fetch-public.js";

export interface Door {
  /** Names of this gateway's own; what is under them counts too. */
  names(): string[];
  /** "host:port" that may be reached although it is not public: a test's own site. Empty in use. */
  allow?: string[];
  refused?(host: string, why: string): void;
  /** While live lines are held: done once everything the browser had said by now was heard. */
  heard?(): Promise<unknown> | null;
  lookup?: typeof dnsLookup;
}
type Answer = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
const PORTS = [80, 443], MOST = 256, IDLE_MS = 5 * 60_000;
const bare = (h: string) => h.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
const plain = (a: string) => a.toLowerCase().replace(/^::ffff:(?=\d+\.)/, "").replace(/%.*$/, "");

/** On the public internet, and not this very server. */
export function outside(address: string): boolean {
  const a = plain(address);
  return isPublicAddress(a) && !Object.values(networkInterfaces()).some((l) => l?.some((x) => plain(x.address) === a));
}
export function named(host: string, names: string[]): boolean {
  return names.some((n) => n && (host === n || host.endsWith(`.${n}`)));
}

/** The first thing said on a line of the web is the hello of https, for pages. A relay for calls asks for a line like a page does, and what is said on it is no request either: it says no such hello. Null: not all of it is there yet. */
function hello(b: Buffer): boolean | null {
  if (b.length && b[0] !== 22) return false;
  return b.length < 5 || b.length < 5 + b.readUInt16BE(3) ? null : b.includes("\x08http/1.1");
}

export type Egress = Server & {
  /** The door for live lines (web sockets). The room comes to it for nothing else. */
  live: Server;
  /** On the live lines to where this address leads nothing goes out any more; what comes in still does. */
  dam(url: string): void;
  /** They end, and what waited on them with them. */
  cut(url: string): void;
};
export function egress(d: Door): Egress {
  const look = d.lookup ?? dnsLookup;
  /** A line to `host`, or a word on why there is none. Nothing is sent on it before the address it really reached was checked. */
  const dial = (rawHost: string, port: number): Promise<Socket> => new Promise((ok, no) => {
    const host = bare(rawHost), own = d.allow?.includes(`${host}:${port}`), deny = (why: string) => (d.refused?.(host, why), no(new Error(why)));
    if (!host || !/^[\p{L}\p{N}._:-]+$/u.test(host)) return deny("not an address");
    if (!own && !PORTS.includes(port)) return deny("not a public web page");
    if (!own && named(host, d.names())) return deny("this app itself");
    if (!own && isIP(host) && !outside(host)) return deny("private network");
    const s = connect({
      host, port, autoSelectFamily: true,
      lookup: (name: string, o: object, cb: Answer) => look(name, { ...o, all: true }, (e, all) => {
        if (e) return cb(e, "", 0);
        // The older kind of address first: from this server some of the newer ones answer, but seconds late.
        const list = (all as LookupAddress[]).filter((x) => own || outside(x.address)).sort((x, y) => x.family - y.family);
        if (!list.length) return cb(Object.assign(new Error("private network"), { code: "EPRIVATE" }), "", 0);
        return (o as { all?: boolean }).all ? cb(null, list) : cb(null, list[0].address, list[0].family);
      }),
    } as TcpNetConnectOpts);
    s.setTimeout(20_000, () => s.destroy(new Error("took too long")));
    s.once("error", (e: NodeJS.ErrnoException) => deny(e.code === "EPRIVATE" ? "private network" : e.code === "ENOTFOUND" || e.code === "EAI_AGAIN" ? "no site by that name" : /too long/.test(e.message) ? "took too long" : "no answer"));
    s.once("connect", () => {
      if (!own && !outside(s.remoteAddress ?? "")) return s.destroy(), deny("private network");
      s.setTimeout(IDLE_MS, () => s.destroy());
      ok(s);
    });
  });

  const lines = new Set<{ to: string; line: Socket; dammed: boolean }>();
  const server = createServer(async (req, res) => {
    let u: URL;
    try {
      u = new URL(req.url ?? "");
      if (u.protocol !== "http:") throw new Error("scheme");
    } catch {
      return void res.writeHead(400).end();
    }
    let line: Socket;
    try {
      line = await dial(u.hostname, Number(u.port || 80));
    } catch {
      return void res.destroy(); // no page, so the browser says it failed; an answer from here would look like the site's
    }
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: u.host };
    for (const h of ["proxy-connection", "proxy-authorization", "connection", "keep-alive", "te", "trailer", "upgrade"]) delete headers[h];
    const out = request({ method: req.method, path: u.pathname + u.search, headers: { ...headers, connection: "close" }, createConnection: () => line }, (r) => {
      const { connection: _c, "keep-alive": _k, ...h } = r.headers;
      res.writeHead(r.statusCode ?? 502, h);
      r.pipe(res);
    });
    out.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    res.on("close", () => line.destroy());
    req.pipe(out);
  });
  const tunnel = (live: boolean) => async (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    const m = /^(\[[0-9a-f:.]+\]|[^:[\]/@\s]+):(\d{1,5})$/i.exec(req.url ?? "");
    try {
      if (!m) throw new Error("not an address");
      const line = await dial(m[1], Number(m[2])), me = { to: bare(m[1]), line, dammed: false };
      if (live) lines.add(me);
      line.on("close", () => { client.end(); lines.delete(me); /* what already came still arrives */ });
      line.on("error", () => {});
      client.on("close", () => line.destroy());
      client.write("HTTP/1.1 200 OK\r\n\r\n");
      let first: Buffer | null = Buffer.alloc(0);
      const out = new Transform({
        async transform(piece: Buffer, _e, go) {
          if (live) {
            try { await d.heard?.(); } catch { return void line.destroy(); }
            if (!me.dammed) go(null, piece); // else it stays here, and all that comes after it
            return;
          }
          if (!first) return go(null, piece);
          first = Buffer.concat([first, piece]);
          const web = hello(first);
          if (web === false) return void line.destroy();
          if (web === null) return go();
          go(null, first);
          first = null;
        },
      });
      if (head.length) out.write(head);
      line.pipe(client);
      client.pipe(out).pipe(line);
    } catch {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    }
  };
  const live = createServer((_req, res) => void res.destroy());
  server.on("connect", tunnel(false));
  live.on("connect", tunnel(true));
  server.maxConnections = live.maxConnections = MOST;
  /** By name, whatever the port: a browser may take the safe one where the page wrote the other. Where it is not known, all of them. */
  const to = (url: string) => {
    let host: string | null = null;
    try { host = bare(new URL(url).hostname); } catch { /* all */ }
    return [...lines].filter((x) => host === null || x.to === host);
  };
  return Object.assign(server, {
    live,
    dam: (url: string) => to(url).forEach((x) => (x.dammed = true)),
    cut: (url: string) => to(url).forEach((x) => x.line.destroy()),
  });
}
