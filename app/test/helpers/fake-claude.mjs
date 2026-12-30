#!/usr/bin/env node
// Stand-in for the `claude` CLI in invoke tests. Snapshots the temporal
// timeline at the moment it is spawned (i.e. when the UserPromptSubmit hook
// would run), then emits a minimal stream-json result.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const state = process.env.AHI_GATEWAY_STATE_DIR;
const timeline = resolve(state, "temporal", `events-${process.env.AHI_USER_ID}.jsonl`);
const seen = existsSync(timeline) ? readFileSync(timeline, "utf-8") : "";
appendFileSync(resolve(state, "fake-claude-probe.txt"), JSON.stringify({ agent: process.env.AHI_AGENT, user: process.env.AHI_USER_ID, timelineAtSpawn: seen }) + "\n");
process.stdin.resume();
process.stdin.on("data", () => {});
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", result: "ok", session_id: "fake-session-1", total_cost_usd: 0, duration_ms: 5, usage: {} }) + "\n");
  process.exit(0);
});
