// Drives the real invokeAgent once and prints, on a line starting "DRIVER ",
// the response (or thrown error), the stream events and when it returned.
// ABORT_AFTER_CHUNK_MS / ABORT_REASON abort the turn that long after its first
// streamed chunk, like a Stop or a voice barge-in.
// DRIVER_ERROR_AT_CHUNK=1: the spawned process emits a real `error` (a failed
// kill, EPERM) at the first streamed chunk, before its result, through a
// wrapped child_process.spawn.
// DRIVER_FAIL_RECOVERY=1: notifyRecovered rejects (its log line throws).
import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
const spawned: ChildProcess[] = [];
{
  const cp = createRequire(import.meta.url)("node:child_process");
  const realSpawn = cp.spawn;
  cp.spawn = (...a: unknown[]) => {
    const p = realSpawn(...a);
    spawned.push(p);
    return p;
  };
  syncBuiltinESMExports();
}
if (process.env.DRIVER_FAIL_RECOVERY) {
  const log = console.log.bind(console);
  console.log = (...a: unknown[]) => {
    if (String(a[0]).startsWith("[degraded-notifier] recovered")) throw new Error("recovery write failed (test)");
    log(...a);
  };
}
import { invokeAgent, type GatewayStreamEvent } from "../../src/claude-invoke.ts";
import { SessionMap } from "../../src/session-map.ts";
const state = process.env.AHI_GATEWAY_STATE_DIR!;
mkdirSync(resolve(state, "sessions"), { recursive: true });
const events: Array<Pick<GatewayStreamEvent, "type" | "chunk" | "error" | "finalText">> = [];
const ac = new AbortController();
let abortedAt: number | null = null;
const abortLater = (): void => {
  if (!process.env.ABORT_AFTER_CHUNK_MS || abortedAt !== null) return;
  abortedAt = 0;
  setTimeout(() => {
    abortedAt = Date.now();
    ac.abort(process.env.ABORT_REASON);
  }, Number(process.env.ABORT_AFTER_CHUNK_MS));
};
// DRIVER_TURNS > 1 sends follow-ups in the same chat right after each reply
// (the session map carries the session over, so they resume it).
const sessionMap = new SessionMap(resolve(state, "sessions"));
let errorSent = false;
const started = Date.now();
let out: Record<string, unknown> = {};
for (let turn = 0; turn < Number(process.env.DRIVER_TURNS ?? 1); turn++) {
  try {
    const r = await invokeAgent({
      chatId: 1000,
      botName: "michael",
      message: "hello",
      sessionMap,
      config: { userIdentityMap: {} } as never,
      model: "claude-sonnet-5",
      abortSignal: ac.signal,
      onStreamEvent: ({ type, chunk, error, finalText }) => {
        events.push({ type, chunk, error, finalText });
        if (type === "stream-chunk") abortLater();
        if (type === "stream-chunk" && process.env.DRIVER_ERROR_AT_CHUNK && !errorSent) {
          errorSent = true;
          const p = spawned.at(-1)!;
          setImmediate(() => p.emit("error", Object.assign(new Error("kill EPERM"), { code: "EPERM", syscall: "kill" })));
        }
      },
    });
    out = { response: r.response };
  } catch (err) {
    out = { error: (err as Error).message };
  }
  process.stdout.write(`DRIVER-TURN ${turn} done\n`);
}
process.stdout.write("DRIVER " + JSON.stringify({ ...out, events, elapsedMs: Date.now() - started, afterAbortMs: abortedAt ? Date.now() - abortedAt : null }) + "\n");
