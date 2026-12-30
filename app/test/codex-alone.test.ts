/** An install with Codex and no Claude: when Codex cannot answer, he is told what is wrong with Codex, and an older one starts. */
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "codex-alone-")), root = join(dir, "AHI_OS"), bin = join(dir, "codex.mjs"), how = join(dir, "how");
for (const d of ["state", "providers/codex/.codex"]) mkdirSync(join(root, d), { recursive: true });
writeFileSync(bin, `#!${process.execPath}
import { readFileSync } from "node:fs";
const a = process.argv.slice(2), how = readFileSync(${JSON.stringify(how)}, "utf8"), say = (o) => console.log(JSON.stringify(o));
if (a[0] !== "exec") { console.log(a[0] === "login" ? "Logged in using ChatGPT" : "codex-cli 0.142.2"); process.exit(0); }
// One from before that name existed.
for (let i = 0; i < a.length; i++) if (/^--(disable|enable)$/.test(a[i]) && a[i + 1] === "unified_exec_tty") { console.error("Error: Unknown feature flag: unified_exec_tty"); process.exit(1); }
process.stdin.resume(); process.stdin.on("end", () => {
  if (how === "limit") { console.error("ERROR: You've hit your usage limit."); process.exit(1); }
  say({ type: "thread.started", thread_id: "019a0000-0000-7000-8000-000000000001" }); say({ type: "item.completed", item: { id: "1", type: "agent_message", text: "Codex is here", phase: "final_answer" } }); say({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0 } });
});
`);
chmodSync(bin, 0o755);
for (const k of ["OPENAI_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "AHI_CLAUDE_BIN"]) delete process.env[k];
Object.assign(process.env, { AHI_AI_ROOT: root, AHI_GATEWAY_STATE_DIR: join(root, "state"), AHI_GATEWAY_BUSINESS_DIR: join(root, "state/business"), AHI_USERS_FILE: join(root, "state/users.json"), AHI_CODEX_BIN: bin, PATH: "/usr/bin:/bin", HOME: dir, AHI_WORK_ROOT: dir });
writeFileSync(process.env.AHI_USERS_FILE!, JSON.stringify([{ token: "o".repeat(64), name: "דנה", timezone: "UTC", agents: ["michael"], admin: true }]));
writeFileSync(join(root, "state/bot-settings.json"), JSON.stringify({ michael: { brain: "codex" } })); // as Setup leaves it

const { installBrains } = await import("../src/setup/brains.js");
const { invokeAgent } = await import("../src/claude-invoke.js");
const { loadConfig } = await import("../src/config.js");
const { SessionMap } = await import("../src/session-map.js");
const { loadUsers } = await import("../src/users.js");
const { applySavedSettings } = await import("../src/bot-settings.js");
const { jobsOf } = await import("../src/studio/jobs.js");
const config = loadConfig(), sessionMap = new SessionMap(join(dir, "sessions"));
loadUsers(); applySavedSettings(config.bots);
const turn = (toolHook?: { command: string }, more: object = {}) => invokeAgent({ botName: "michael", chatId: 0, principalUserId: "דנה", message: "hi", sessionMap, config, toolHook, ...more } as never);

test("it answers, with the check in front of its tools as well, though this Codex is older than the check's own setting", { skip: process.platform === "win32" }, async () => {
  writeFileSync(how, "well"); await installBrains().refresh();
  assert.equal((await turn()).response, "Codex is here");
  assert.equal((await turn({ command: "node gate.mjs" })).response, "Codex is here");
});
test("what the turn is told, and what it may do, go by the brain that really runs it, once that is known", { skip: process.platform === "win32" }, async () => {
  const asked: string[] = [];
  const r = await turn(undefined, { message: "/codex hi", runsOn: (id: string) => (asked.push(id), { hint: "ask once, in one line", readOnly: true }) });
  assert.match(r.response, /Codex is here/);
  assert.deepEqual(asked, ["codex"]);
});
test("it cannot: he hears that it is Codex and what is wrong, and no word of Claude", { skip: process.platform === "win32" }, async () => {
  writeFileSync(how, "limit");
  const r = await turn();
  assert.match(r.response, /Codex is limited right now\. Nothing was done\./);
  assert.doesNotMatch(r.response, /Claude/);
  assert.equal(r.failed, true);
});
test("whoever makes a person's studio jobs and whoever looks at them use one folder", () => {
  assert.notEqual(jobsOf("/r", "דנה"), jobsOf("/r", "נועה"));
  assert.match(jobsOf("/r", "דנה"), /^\/r\/person-[0-9a-f]{12}$/);
});
