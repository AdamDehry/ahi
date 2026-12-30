/** The real browser in its real room, for tests. They are skipped where its engine is not installed: AHI_BROWSER_ENGINE names one version's folder (scripts/browser-engine.mjs --to <folder> puts it there). */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { Yes } from "../../src/browser/risk.js";
import { isSaid, isView } from "../../src/browser/shape.js";
import { Host, type Hand, type PageState, type Said, type Size, type Start, type View } from "../../src/browser/host.js";

export const ENGINE = process.env.AHI_BROWSER_ENGINE ?? "";
export const skip = existsSync(join(ENGINE, "ready")) ? false : "no browser engine here (AHI_BROWSER_ENGINE)";
/** Tests that need the real browser. Where they cannot run they are counted as skipped, by name; the runner leaves a whole skipped group out of its count. */
export const withBrowser = (name: string, why: string | false, body: () => void): void => void (why ? test(`${name}: NOT TESTED`, { skip: why }, () => {}) : describe(name, body));
export const DESK: Size = { w: 1000, h: 700, scale: 1, touch: false, dark: false };
export const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
export async function until<T>(f: () => T | Promise<T>, ms = 6000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await wait(25)) {
    const v = await f();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Waited in vain for: ${f}`);
  }
}

/** A site of the test's own. `hits`: every request that reached it. */
export async function site(pages: Record<string, string | ((q: IncomingMessage, r: ServerResponse, body: string) => void)>): Promise<{ port: number; hits: Array<{ method: string; url: string; body: string; host: string }>; server: Server; close(): void }> {
  const hits: Array<{ method: string; url: string; body: string; host: string }> = [];
  const server = createServer((q, r) => {
    let body = "";
    q.on("data", (d) => (body += d));
    q.on("end", () => {
      const path = (q.url ?? "/").split("?")[0], p = pages[path];
      hits.push({ method: q.method!, url: q.url!, body, host: q.headers.host ?? "" });
      if (typeof p === "function") return p(q, r, body);
      r.writeHead(p === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(p === undefined ? "nothing here" : `<!doctype html><html lang=en><meta name=viewport content="width=device-width">${p}`);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "::", ok));
  return { port: (server.address() as AddressInfo).port, hits, server, close: () => (server.closeAllConnections(), server.close()) };
}

/** One room, driven straight, with everything it said kept. */
export async function room(allow: string[], o: Partial<Start> = {}) {
  const run = mkdtempSync(join(tmpdir(), "room-")), said: Said[] = [], odd: unknown[] = [], root = resolve(import.meta.dirname, "../..");
  const host = new Host((m) => { if ("ev" in m && m.ev === "frame") void host.order({ do: "ack", tab: m.tab, fine: m.fine }).catch(() => {}); if (!isSaid(m)) odd.push(m); said.push(m); });
  const c: Start = { run, engine: ENGINE, profile: join(run, "profile"), downloads: join(run, "downloads"), jail: join(root, "scripts/browser-jail.py"), sight: join(root, "scripts/browser-sight.js"), tz: "America/New_York", names: ["example.com"], allow, pages: 6, fileMax: 3_000_000, diskMax: 1e9, ...o };
  await host.order({ do: "start", c });
  const last = (tab: string) => said.findLast((m) => "ev" in m && m.ev === "page" && m.tab === tab) as { s: PageState } | undefined;
  return {
    host, said, c, last, /** What the gateway would not have taken from it (shape.ts). */ odd,
    /** Opens it and waits until it stands, or has failed. */
    open: async (tab: string, url: string, size = DESK) => { said.length = 0; await host.order({ do: "show", tab, url, size, seen: true, fresh: true }); return (await until(() => { const p = last(tab)?.s; return p && !p.loading && (p.title || p.fail || p.status) ? p : null; }, 12_000)); },
    drive: (tab: string, on = true) => host.order({ do: "drive", tab, on }), look: async (tab: string) => { const v = await host.order({ do: "look", tab }); if (!isView(v)) odd.push(v); return v as View; },
    press: async (tab: string, label: RegExp, yes: Yes | null = null) => host.order({ do: "press", tab, ...(await find(host, tab, label)), say: "", yes }),
    type: async (tab: string, label: RegExp, text: string, enter = false) => host.order({ do: "type", tab, ...(await find(host, tab, label)), text, enter, say: "", yes: null }),
    hand: (tab: string, e: Hand) => host.order({ do: "in", tab, e }),
    /** His own click and his own typing. */
    click: async (tab: string, x: number, y: number) => { for (const t of ["down", "up"] as const) await host.order({ do: "in", tab, e: { k: "mouse", t, x, y, b: 0, n: 1, mod: 0 } }); await wait(120); },
    keys: async (tab: string, s: string) => { for (const c of s) for (const t of ["down", "up"] as const) await host.order({ do: "in", tab, e: { k: "key", t, key: c, code: "", vk: /[a-z0-9]/i.test(c) ? c.toUpperCase().charCodeAt(0) : 0, mod: 0, ...(t === "down" ? { text: c } : {}) } }); await wait(150); },
    // Ending it is asked for; its last processes write in the folder until they are gone.
    close: () => (host.stop(), rmSync(run, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })),
  };
}
async function find(host: Host, tab: string, label: RegExp) {
  const v = (await host.order({ do: "look", tab })) as View, c = v.controls.find((x) => label.test(x.label));
  if (!c) throw new Error(`No ${label} in: ${v.text}`);
  return { n: c.n, look: v.look };
}
