#!/usr/bin/env node
// Stand-in for the `claude` CLI that records which session it was asked to
// resume (B6 test) and answers with a fresh session id.
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
const argv = process.argv.slice(2);
const i = argv.indexOf("--resume");
const resumed = i >= 0 ? argv[i + 1] : null;
const sessionId = `sess-${process.pid}-${Date.now()}`;
appendFileSync(resolve(process.env.AHI_GATEWAY_STATE_DIR, "fake-claude-resume.jsonl"), JSON.stringify({ resumed, sessionId }) + "\n");
process.stdin.resume();
process.stdin.on("data", () => {});
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", result: "ok", session_id: sessionId, total_cost_usd: 0, duration_ms: 5, usage: {} }) + "\n");
  process.exit(0);
});
