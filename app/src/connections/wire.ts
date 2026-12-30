/** Talking to a connected app: the few lines of MCP over HTTP this gateway needs (list its tools, use one). */
import { SignInError } from "./oauth.js";

export interface Tool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
}
const WAIT = 90_000, MAX = 4 * 1024 * 1024;

/** The answer to our question out of a stream that may carry other things first. */
async function answerIn(r: Response, id: number): Promise<any> {
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader(), stream = (r.headers.get("content-type") ?? "").includes("event-stream");
  let text = "", size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      size += value?.length ?? 0;
      if (size > MAX) throw new Error("It answered with too much at once.");
      text += value ?? "";
      if (stream) {
        const parts = text.split(/\r?\n\r?\n/);
        text = done ? "" : parts.pop()!;
        for (const p of parts) {
          const data = p.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
          const m = data ? JSON.parse(data) : null;
          if (m?.id === id) return m;
        }
      }
      if (done) return stream || !text ? null : JSON.parse(text);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export class Wire {
  private session: string | null = null;
  private ready = false;
  private n = 0;
  constructor(private readonly url: string, private readonly key: (fresh: boolean) => Promise<string>) {}

  /** `still`: throws when this may not be done any more. Asked at the last moment, after the key was fetched or renewed. */
  private async send(method: string, params: unknown, still: () => void, note = false, again = false): Promise<any> {
    const id = ++this.n, key = await this.key(again);
    still();
    const r = await fetch(this.url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(WAIT),
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}`, "mcp-protocol-version": "2025-06-18", ...(this.session ? { "mcp-session-id": this.session } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", ...(note ? {} : { id }), method, ...(params ? { params } : {}) }),
    });
    this.session = r.headers.get("mcp-session-id") ?? this.session;
    if (r.status === 401) {
      void r.body?.cancel();
      if (again) throw new SignInError("It no longer accepts the approval.", true);
      return this.send(method, params, still, note, true);
    }
    if (r.status === 404 && this.session && method !== "initialize") {
      void r.body?.cancel();
      this.session = null;
      this.ready = false;
      await this.hello(still);
      return this.send(method, params, still, note, again);
    }
    if (note) return void r.body?.cancel();
    if (!r.ok) {
      void r.body?.cancel();
      throw new Error(`It answered ${r.status}.`);
    }
    const m = await answerIn(r, id);
    if (!m) throw new Error("It did not answer.");
    if (m.error) throw new Error(String(m.error.message ?? "It refused.").slice(0, 500));
    return m.result;
  }
  private async hello(still: () => void): Promise<void> {
    if (this.ready) return;
    await this.send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "AHI", version: "1" } }, still);
    this.ready = true;
    await this.send("notifications/initialized", undefined, still, true);
  }
  async tools(still: () => void): Promise<Tool[]> {
    await this.hello(still);
    const all: Tool[] = [];
    let cursor: string | undefined;
    do {
      const r = await this.send("tools/list", cursor ? { cursor } : {}, still);
      all.push(...((r?.tools ?? []) as Tool[]));
      cursor = r?.nextCursor;
    } while (cursor && all.length < 500);
    return all;
  }
  async use(name: string, args: unknown, still: () => void): Promise<unknown> {
    await this.hello(still);
    return this.send("tools/call", { name, arguments: args ?? {} }, still);
  }
}
