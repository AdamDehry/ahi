#!/usr/bin/env node
// Stand-in for a `claude -p --output-format stream-json` that writes its reply
// and then does not exit (an open background task held the process).
// FAKE_CLAUDE_MODE:
//   result-linger        reply + success result, then stay alive with a child in the group;
//                        (FAKE_SECOND_TURN=1: an unasked-for second turn follows 300ms later,
//                        as the CLI does when a background task finishes)
//   result-ignore-term   as result-linger, but SIGTERM is ignored
//   stubborn-child       as result-linger, but the CHILD ignores SIGTERM
//   clean-exit-child     reply + result, leaves a SIGTERM-proof child in the group, exits 0 by itself
//   error-result         an error result (not budget), then stay alive
//   budget-linger        no reply, budget-exhaustion result, then stay alive
//   no-result            reply text but no result, then hang
// FAKE_RESULT_DELAY_MS delays the result after the reply text.
// Writes { pid, childPid, backgroundTasksFlag } to $AHI_GATEWAY_STATE_DIR/fake-claude-linger.json.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const mode = process.env.FAKE_CLAUDE_MODE ?? "result-linger";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const text = (t) => {
  out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } } });
  out({ type: "assistant", message: { content: [{ type: "text", text: t }] } });
};
const result = (o) => out({ type: "result", subtype: "success", is_error: false, session_id: "fake-session-linger", total_cost_usd: 0.01, duration_ms: 5, usage: {}, ...o });
const later = (fn) => setTimeout(fn, Number(process.env.FAKE_RESULT_DELAY_MS ?? 0));

process.stdin.resume();
process.stdin.on("end", () => {
  if (mode === "result-ignore-term") process.on("SIGTERM", () => {});
  // A foreground child in the turn's process group (what a lingering tool leaves behind).
  // An ignored SIGTERM survives exec, so the stubborn child's sleep ignores it too.
  const child = mode === "stubborn-child" || mode === "clean-exit-child"
    ? spawn("sh", ["-c", "trap '' TERM; exec sleep 300"], { stdio: "ignore" })
    : spawn("sleep", ["300"], { stdio: "ignore" });
  writeFileSync(
    resolve(process.env.AHI_GATEWAY_STATE_DIR, "fake-claude-linger.json"),
    JSON.stringify({ pid: process.pid, childPid: child.pid, backgroundTasksFlag: process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS ?? null }),
  );
  if (mode === "budget-linger") {
    result({ subtype: "error_max_budget_usd", is_error: true, result: "", total_cost_usd: 999 });
  } else if (mode === "error-result") {
    result({ subtype: "error_during_execution", is_error: true, result: "", errors: ["the tool blew up"] });
  } else if (mode === "no-result") {
    text("let me check that");
  } else {
    text("the reply");
    later(() => {
      result({ result: "the reply" });
      if (mode === "clean-exit-child") setTimeout(() => process.exit(0), 200);
      if (process.env.FAKE_SECOND_TURN) {
        setTimeout(() => {
          text("the background task finished");
          result({ result: "the background task finished" });
        }, 300);
      }
    });
  }
  setInterval(() => {}, 60_000);
});
