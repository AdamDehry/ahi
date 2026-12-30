/**
 * The live lines (web sockets) a page keeps open. What it says on one is no request, so no request can be looked at,
 * and what it means nobody can tell. So as long as an agent has the page nothing leaves on any of them, not after a
 * yes either: the browser itself holds it back, on lines that are open already and on new ones; what comes in still
 * comes in. But it lets all of it go the moment the page or that part of it ends. So as soon as something waits on a
 * line the door (egress.ts) lets nothing out on it either, and it is cut there when the page ends or is his again.
 * The others are as they were.
 */
import type { Egress } from "./egress.js";
import type { Line } from "./line.js";

interface Lines { urls: Map<string, string>; held: boolean; waits: Set<string> }

export class Sockets {
  private readonly all = new Map<string, Lines>();
  constructor(private readonly line: Line, private readonly door: Egress, /** Something waits. */ said: (session: string) => void) {
    line.on("Network.webSocketCreated", (p, s) => void this.of(s).urls.set(p.requestId, p.url));
    line.on("Network.webSocketClosed", (p, s) => void this.all.get(s)?.urls.delete(p.requestId));
    line.on("Network.webSocketFrameSent", (p, s) => {
      const l = this.of(s), url = l.urls.get(p.requestId) ?? "";
      if (!l.held) return;
      l.waits.add(url);
      door.dam(url);
      said(s);
    });
  }
  private of(session: string): Lines { return this.all.get(session) ?? this.all.set(session, { urls: new Map(), held: false, waits: new Set() }).get(session)!; }
  /** This part of the page has one open. */
  any = (session: string): boolean => !!this.all.get(session)?.urls.size;
  /** What the browser lets go of comes to the door after it was said that it waited; an answer of the browser's is after both. */
  heard = (): Promise<unknown> | null => ([...this.all.values()].some((l) => l.held) ? this.line.send("Browser.getVersion") : null);
  /** Strict: where it cannot be held, it says so. */
  async hold(session: string): Promise<void> {
    const l = this.of(session);
    if (l.held) return;
    l.held = true;
    try { await this.rule(session, true); } catch (e) { l.held = false; throw e; }
  }
  /** No agent has it any more; what waited is gone, not sent. */
  free(session: string): void {
    const l = this.all.get(session);
    if (!l?.held) return;
    this.drop(l);
    l.held = false;
    void this.rule(session, false).catch(() => {});
  }
  gone(session: string): void {
    this.drop(this.of(session));
    this.all.delete(session);
  }
  private drop(l: Lines): void {
    for (const url of l.waits) this.door.cut(url);
    l.waits.clear();
  }
  private rule = (session: string, on: boolean) => this.line.send("Network.emulateNetworkConditionsByRule", { offline: false, matchedNetworkConditions: on ? ["ws://*:*/*", "wss://*:*/*"].map((urlPattern) => ({ urlPattern, latency: 0, downloadThroughput: -1, uploadThroughput: 1e-9, offline: false })) : [] }, session);
}
