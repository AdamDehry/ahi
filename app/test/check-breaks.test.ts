/**
 * A check that breaks is a no, on every system. The line is the one written for Windows, which has nothing after it
 * that could make a no of another code: the check has to end with 2 by itself.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { HOOK_FILES, hookCommand } from "../src/runtimes/hooked.js";

const root = mkdtempSync(join(tmpdir(), "check-breaks-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const PATH = `${dirname(process.execPath)}${delimiter}${process.env.PATH}`;
type Mode = "boxed" | "act";

/** The check as it is shipped, in a folder of its own, with one thing in it changed. */
let made = 0;
function check(change: (dir: string) => void = () => {}): (mode?: Mode) => string {
  const dir = join(root, `c${made++}`);
  mkdirSync(dir);
  for (const f of HOOK_FILES) cpSync(f, join(dir, basename(f)));
  change(dir);
  return (mode) => hookCommand({ script: join(dir, basename(HOOK_FILES[0])), mode }, "win32");
}
const put = (file: string, from: string | RegExp, to: string) => (dir: string) => {
  const was = readFileSync(join(dir, file), "utf8"), is = was.replace(from, () => to);
  assert.notEqual(is, was, `${file} no longer has ${from}`);
  writeFileSync(join(dir, file), is);
};
/** Done in the middle of reading a command, where a rule that goes wrong would do it. */
const inRules = (what: string) => put("ask-gate.mjs", /const verdict = classify\(/, `${what}\n  const verdict = classify(`);
const sooner = (dir: string) => existsSync(join(dir, "ask-start.mjs")) && put("ask-start.mjs", "READING_MS = 30_000", "READING_MS = 1_500")(dir);

const LS = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, cwd: root };
const env = (more: Record<string, string> = {}) => ({ ...process.env, PATH, NODE_OPTIONS: "", AHI_GATE_MODE: "look", AHI_GATE_URL: "http://127.0.0.1:9/", AHI_GATE_TOKEN: "x", ...more });
const run = (line: string, e: object = LS, more: Record<string, string> = {}) => {
  const r = spawnSync(line, { shell: true, input: JSON.stringify(e), encoding: "utf8", env: env(more), timeout: 60_000, killSignal: "SIGKILL" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const isNo = (r: ReturnType<typeof run>, why: RegExp) => {
  assert.deepEqual([r.code, r.out], [2, ""]);
  assert.match(r.err, why);
  assert.match(r.err, /so this did not run\.$/, "and the brain is told");
};

test("a check that runs out of memory is a no", () => {
  // Both ways it ends: an error somebody could catch is not one of them.
  isNo(run(check(inRules("const all = []; for (;;) all.push({ a: [all.length] });"))()), /broke off/);
  isNo(run(check(inRules("let all = [1]; for (;;) all = all.concat(all, [{}]);"))()), /broke off|could not be reached/);
});
test("a check with a file missing, or one that cannot be read as a program, is a no", () => {
  for (const f of HOOK_FILES.slice(1).map((x) => basename(x))) {
    isNo(run(check((dir) => rmSync(join(dir, f)))()), /broke off/);
    isNo(run(check((dir) => writeFileSync(join(dir, f), "export const = ;"))()), /broke off/);
  }
});
test("a check that throws is a no, wherever it does", () => {
  isNo(run(check(inRules('setImmediate(() => { throw new Error("x"); }); await new Promise(() => {});'))()), /broke off/);
  isNo(run(check(put("ask-lines.mjs", /^import /m, 'throw new Error("x");\nimport '))()), /broke off/);
  isNo(run(check(inRules("process.exit(0);"))()), /broke off/);
  isNo(run(check(inRules('throw new RangeError("x");'))()), /could not be reached \(RangeError\)/);
});
test("a check that does not come to an end is a no, also inside one search", () => {
  isNo(run(check((dir) => (sooner(dir), inRules("for (;;);")(dir)))()), /too long/);
  isNo(run(check((dir) => (sooner(dir), inRules('/^(a+)+$/.test("a".repeat(60) + "b");')(dir)))()), /too long/);
  isNo(run(check((dir) => (sooner(dir), inRules("await new Promise(() => setInterval(() => {}, 1000));")(dir)))()), /too long/);
});
test("what is no request is a no", () => {
  const line = check()();
  for (const input of ["", "{", "null"]) assert.equal(spawnSync(line, { shell: true, input, env: env(), timeout: 60_000 }).status, 2, JSON.stringify(input));
});


const RM = { ...LS, tool_input: { command: "rm a" } };
/** The words take their time to go out, as they can on Windows. */
const late = (stream: "stdout" | "stderr", ms: number) => put("ask-start.mjs", "process.exitCode = 2;", `process.exitCode = 2;\nconst out = process.${stream}.write.bind(process.${stream});\nprocess.${stream}.write = (words, done) => setTimeout(() => out(words, done), ${ms});`);
test("an answer that cannot be handed over is a no", async () => {
  const line = check()(), whole = run(line, RM);
  assert.deepEqual([whole.code, JSON.parse(whole.out).hookSpecificOutput.permissionDecision, whole.err], [0, "deny", ""]);
  if (existsSync("/dev/full")) assert.equal(run(`${line} > /dev/full`, RM).code, 2, "no room for it");
  // Whoever started it no longer listens.
  const p = spawn(line, { shell: true, env: env(), stdio: ["pipe", "pipe", "ignore"] }), code = new Promise((done) => p.on("exit", done));
  p.stdout.destroy();
  p.stdin.end(JSON.stringify(RM));
  assert.equal(await code, 2);
  // It does not arrive, and nobody says so.
  assert.equal(run(check(late("stdout", 60_000))(), RM).code, 2);
});
test("there is one end: what comes while the words are on their way changes nothing", () => {
  const says = (...changes: ((dir: string) => void)[]) => run(check((dir) => changes.forEach((c) => c(dir)))(), RM);
  const left = put("ask-gate.mjs", "say({ answer })", "say({ answer }).then(() => process.exit(0))"), clock = put("ask-start.mjs", "WHOLE_MS = 590_000", "WHOLE_MS = 2_500");
  for (const r of [says(late("stdout", 1_000), left), says(late("stdout", 3_500), clock)]) assert.deepEqual([r.code, JSON.parse(r.out).hookSpecificOutput.permissionDecision, r.err], [0, "deny", ""]);
  // And a no is not taken back by an answer that comes after it.
  isNo(says(late("stderr", 3_000), sooner, inRules("await new Promise((go) => setTimeout(go, 2_000));")), /too long/);
});

test("a check that works answers each brain in its own words", async () => {
  const seen: { kind: string }[] = [], server = createServer((q, r) => {
    let b = "";
    // Longer than the check may read for: the owner's own time does not count. Both long enough for a busy machine.
    q.on("data", (c) => (b += c)).on("end", () => (seen.push(JSON.parse(b)), setTimeout(() => r.end(JSON.stringify({ allow: !b.includes("--tag"), message: "Not now." })), 12_000)));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const line = check(put("ask-start.mjs", "READING_MS = 30_000", "READING_MS = 10_000")), url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const go = (e: object, mode?: Mode) => new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const p = spawn(line(mode), { shell: true, env: env({ AHI_GATE_MODE: "act", AHI_GATE_URL: url }) }), r = { code: null as number | null, out: "", err: "" };
    p.stdout.on("data", (d) => (r.out += d));
    p.stderr.on("data", (d) => (r.err += d));
    p.on("close", (code) => done({ ...r, code }));
    p.stdin.end(JSON.stringify(e));
  });
  const bash = (command: string) => ({ ...LS, tool_input: { command } });
  const each = (command: string) => { const e = bash(command); return [go(e), go({ ...e, turn_id: "t" }, "act"), go({ ...e, hook_event_name: "BeforeTool", tool_name: "run_shell_command" }, "act")]; };
  try {
    assert.deepEqual(await go(bash("ls")), { code: 0, out: "", err: "" });
    assert.equal(seen.length, 0);
    const all = await Promise.all([...each("npm publish"), ...each("npm publish --tag next")]), yes = all.slice(0, 3), no = all.slice(3);
    assert.deepEqual(yes.map((r) => [r.code, r.err]), [[0, ""], [0, ""], [0, ""]]);
    assert.equal(JSON.parse(yes[0].out).hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual([yes[1].out, yes[2].out], ["", ""]);
    assert.deepEqual(seen.map((s) => s.kind), Array(6).fill("publish"));
    assert.deepEqual(no.map((r) => [r.code, r.err]), [[0, ""], [0, ""], [0, ""]]);
    for (const r of no.slice(0, 2)) assert.deepEqual(JSON.parse(r.out).hookSpecificOutput, { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Not now." });
    assert.deepEqual(JSON.parse(no[2].out), { decision: "deny", reason: "Not now." });
    assert.match((await go({ ...bash("npm publish"), turn_id: "t" }, "boxed")).out, /"deny"/, "the word after the script reaches the check");
  } finally {
    server.close();
  }
});
