// A stand-in for the claude CLI (AHI_CLAUDE_BIN): records what a turn was started with — its arguments and its
// stdin — to FAKE_CLAUDE_OUT (and appends it to FAKE_CLAUDE_LOG, one line per turn, when set), then answers one
// successful stream-json result. No network, no model.
import { appendFileSync, writeFileSync } from "node:fs";

let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (stdin += d));
process.stdin.on("end", () => {
  const call = JSON.stringify({ args: process.argv.slice(2), stdin });
  if (process.env.FAKE_CLAUDE_OUT) writeFileSync(process.env.FAKE_CLAUDE_OUT, call);
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, call + "\n");
  const result = { type: "result", subtype: "success", is_error: false, result: "שלום", session_id: "fake-session", total_cost_usd: 0, duration_ms: 1 };
  process.stdout.write(JSON.stringify(result) + "\n");
});
