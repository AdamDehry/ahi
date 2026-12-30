// Drives the real invokeAgent once, in a sandboxed process (env set by the caller).
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { invokeAgent } from "../../src/claude-invoke.ts";
import { SessionMap } from "../../src/session-map.ts";
const state = process.env.AHI_GATEWAY_STATE_DIR!;
mkdirSync(resolve(state, "sessions"), { recursive: true });
const result = await invokeAgent({
  chatId: Number(process.argv[2] ?? 1000),
  botName: process.argv[3] ?? "michael",
  message: "SECRET-MESSAGE-BODY should never reach the timeline",
  sessionMap: new SessionMap(resolve(state, "sessions")),
  config: { userIdentityMap: {} } as never,
  model: "claude-sonnet-5",
});
process.stdout.write(JSON.stringify({ response: result.response, sessionId: result.sessionId }) + "\n");
