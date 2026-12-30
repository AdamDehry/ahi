/* talker-lookup-worker.ts — the talker's lookup process (talker-lookup.ts).
   Forked once by the gateway; answers { id, kind: "gather", req } with
   { id, result }. Read-only by construction: the network and every file
   write are refused before the retrieval code is loaded. */

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { LookupRequest, LookupResult } from "./talker-lookup.js";

let refusedWrites = 0;
globalThis.fetch = (async () => {
  throw new Error("network blocked in the talker lookup");
}) as typeof fetch;
// Only its own scratch folder may be written (a library's temp file); nothing in AHI, nothing of the gateway's.
const SCRATCH = resolve(tmpdir(), "ahi-talker-lookup");
const writers = ["writeFileSync", "appendFileSync", "mkdirSync", "renameSync", "unlinkSync", "rmSync", "copyFileSync"] as const;
for (const name of writers) {
  const orig = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
  (fs as unknown as Record<string, unknown>)[name] = (p: unknown, ...rest: unknown[]) => {
    const target = resolve(String(p));
    if (target !== SCRATCH && !target.startsWith(`${SCRATCH}/`)) {
      // Said once: a write here means a library changed under us, and the lookup is meant to be read-only.
      if (refusedWrites++ === 0) process.stderr.write(`[talker-lookup] refused a write (${name})\n`);
      throw new Error("write refused in the talker lookup");
    }
    return orig(p, ...rest);
  };
}
syncBuiltinESMExports();

// Loaded only after the guards are in place.
const { gatesForQuery, formatGateHints, episodesForGates, EPISODE_INJECTION_AGENTS } = await import("../shaar-shoresh.js");
const { getRelevantContext } = await import("../retrieval.js");
const { buildBoard, CAP, cap, CancelBook } = await import("./talker-lookup.js");
const { defaultForemanBuildsDir } = await import("../review/ledger.js");

/** Requests the gateway stopped waiting for (late, or the turn moved on). */
const book = new CancelBook();

/** One source, never throwing: a broken one costs its block only. */
const source = async (fn: () => string | Promise<string>): Promise<string> => {
  try {
    return ((await fn()) ?? "").trim();
  } catch {
    return "";
  }
};

/** The sources run one after another: they are synchronous reads, so overlapping them buys nothing. Null = cancelled. */
async function gather(id: number, req: LookupRequest): Promise<LookupResult | null> {
  const start = performance.now();
  const address = await source(() => {
    const hits = gatesForQuery(req.query);
    // Episodes only where the main brain's recall injects them (Michael's): the same scope as its hook.
    return formatGateHints(hits, EPISODE_INJECTION_AGENTS.has(req.agent) ? episodesForGates(hits, { agent: req.agent, principal: req.principal }) : []);
  });
  if (book.isCancelled(id)) return null;
  const memory = await source(() => getRelevantContext(req.agent, req.query, req.principal));
  let board: string | null = null;
  if (req.board && !book.isCancelled(id)) {
    try {
      board = cap(buildBoard(defaultForemanBuildsDir(), req.atMs), CAP.board);
    } catch {
      board = null;
    }
  }
  return { address: cap(address, CAP.address), memory: cap(memory, CAP.memory), board, ms: performance.now() - start };
}

process.on("message", (m: { id: number; kind: string; req?: LookupRequest }) => {
  if (m?.kind === "cancel") {
    book.cancel(m.id);
    return;
  }
  if (m?.kind === "warm") {
    // Load the indexes now: a throwaway recall, answered to nobody.
    void gather(0, { query: "warm up", agent: "michael", principal: null, board: false, atMs: Date.now() });
    return;
  }
  if (m?.kind !== "gather" || !m.req) return;
  const req = m.req;
  book.start(m.id);
  // Started on the next tick, so a cancel already queued behind it is seen first.
  setImmediate(() => {
    if (book.isCancelled(m.id)) return book.finish(m.id);
    void gather(m.id, req).then((result) => {
      book.finish(m.id);
      if (result) process.send?.({ id: m.id, result });
    });
  });
});
process.on("disconnect", () => process.exit(0));
process.stderr.write(`[talker-lookup] worker ${process.pid} ready (network blocked, writes refused)\n`);
