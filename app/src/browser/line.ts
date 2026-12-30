/** The private line to the browser: its own orders and answers over one socket. No port is opened for them. */
import type { Socket } from "node:net";

type Params = Record<string, any>;
/** More than this in one message is not something it was asked for. */
const MOST = 96 * 1024 * 1024;

/** The one thing that is said of an order the browser refused. */
export const NOT_DONE = "The browser did not do it.";

export class Line {
  private n = 0;
  private readonly waits = new Map<number, { ok(v: Params): void; no(e: Error): void }>();
  private readonly ears = new Map<string, Array<(p: Params, session: string) => void>>();
  constructor(private readonly s: Socket) {
    let held: Buffer[] = [], size = 0;
    s.on("data", (d: Buffer) => {
      for (let i; (i = d.indexOf(0)) >= 0; d = d.subarray(i + 1)) {
        this.heard(Buffer.concat([...held, d.subarray(0, i)]).toString("utf8"));
        held = [];
        size = 0;
      }
      if (!d.length) return;
      held.push(d);
      if ((size += d.length) > MOST) s.destroy();
    });
    s.on("error", () => s.destroy());
    s.on("close", () => { for (const w of this.waits.values()) w.no(new Error("The browser is gone.")); this.waits.clear(); });
  }
  private heard(text: string): void {
    const m = JSON.parse(text) as { id?: number; method?: string; params?: Params; result?: Params; error?: { message: string }; sessionId?: string };
    if (m.id === undefined) return void this.ears.get(m.method!)?.forEach((f) => f(m.params ?? {}, m.sessionId ?? ""));
    const w = this.waits.get(m.id);
    this.waits.delete(m.id);
    if (m.error) w?.no(new Error(NOT_DONE)); // in its own words it could say anything, to an agent too
    else w?.ok(m.result ?? {});
  }
  send(method: string, params: Params = {}, sessionId?: string, ms = 20_000): Promise<Params> {
    return new Promise((ok, no) => {
      if (this.s.destroyed) return no(new Error("The browser is gone."));
      const id = ++this.n, timer = setTimeout(() => (this.waits.delete(id), no(new Error("The page did not answer."))), ms);
      this.waits.set(id, { ok: (v) => (clearTimeout(timer), ok(v)), no: (e) => (clearTimeout(timer), no(e)) });
      this.s.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }
  on(method: string, fn: (p: Params, session: string) => void): void {
    this.ears.set(method, [...(this.ears.get(method) ?? []), fn]);
  }
}
