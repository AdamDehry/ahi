// A stand-in for the claude CLI (AHI_CLAUDE_BIN): records what a turn was started with — its arguments and its
// stdin — to FAKE_CLAUDE_OUT, then answers one successful stream-json result. No network, no model.
import { writeFileSync } from "node:fs";

let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (stdin += d));
process.stdin.on("end", () => {
  writeFileSync(process.env.FAKE_CLAUDE_OUT, JSON.stringify({ args: process.argv.slice(2), stdin }));
  const result = { type: "result", subtype: "success", is_error: false, result: "שלום", session_id: "fake-session", total_cost_usd: 0, duration_ms: 1 };
  process.stdout.write(JSON.stringify(result) + "\n");
});
