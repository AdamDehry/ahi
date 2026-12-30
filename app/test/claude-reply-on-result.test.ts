/**
 * claude-reply-on-result.test.ts — a reply Michael has written always reaches
 * the person ( incident: a background task kept `claude -p` alive after
 * the reply, the turn hit the ceiling and the reply was dropped).
 * Through the real invokeAgent with a fake `claude` (fake-claude-linger.mjs):
 *   - result, then the process lingers → delivered at once, process group killed,
 *     the global slot held until the process is really gone, no second turn streamed;
 *   - a process that ignores SIGTERM after its result is SIGKILLed;
 *   - with settle-on-result off, a finished reply at the ceiling is delivered;
 *   - budget exhaustion, no result at the ceiling, Stop and barge-in → unchanged;
 *   - review fixes: same-session follow-up waits for the old process, a stopped turn never
 *     delivers, a SIGTERM-proof descendant is SIGKILLed, an error result keeps its reason,
 *     the first result wins with the switch off.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { after, describe, it } from "node:test";

import { GATEWAY_ROOT, Sandbox, runTs } from "./helpers/temporal-sandbox.ts";

const boxes: Sandbox[] = [];
after(() => boxes.forEach((b) => b.cleanup()));

interface DriverOut {
  response?: string;
  error?: string;
  events: Array<{ type: string; chunk?: string; error?: string; finalText?: string }>;
  elapsedMs: number;
  afterAbortMs: number | null;
}

function drive(mode: string, env: Record<string, string> = {}, preState?: Record<string, unknown>) {
  const sb = new Sandbox(undefined, { style: null });
  boxes.push(sb);
  for (const [file, body] of Object.entries(preState ?? {})) writeFileSync(resolve(sb.state, file), JSON.stringify(body));
  const res = runTs(sb, "test/helpers/reply-on-result-driver.mts", [], {
    AHI_CLAUDE_BIN: resolve(GATEWAY_ROOT, "test/helpers/fake-claude-linger.mjs"),
    AHI_AGENT: undefined,
    AHI_USER_ID: undefined,
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: undefined,
    TURN_SETTLE_ON_RESULT: undefined,
    BOT_MAX_TURN_SECONDS_MICHAEL: "30",
    BOT_MAX_BUDGET_USD_MICHAEL: "5",
    TURN_FAILURE_GRACE_MS: "0",
    FAKE_CLAUDE_MODE: mode,
    ...env,
  });
  assert.equal(res.status, 0, res.stderr.slice(-800));
  const log = res.stdout + res.stderr;
  const line = res.stdout.split("\n").find((l) => l.startsWith("DRIVER "));
  assert.ok(line, `no driver line:\n${log.slice(-1500)}`);
  const fake = JSON.parse(readFileSync(resolve(sb.state, "fake-claude-linger.json"), "utf-8"));
  return { out: JSON.parse(line.slice(7)) as DriverOut, log, stdout: res.stdout, fake };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function assertGone(...pids: number[]): Promise<void> {
  // A reparented child is reaped by init a moment later.
  for (let i = 0; i < 40 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 50));
  for (const pid of pids) assert.equal(alive(pid), false, `pid ${pid} survived the turn`);
}
const types = (o: DriverOut) => o.events.map((e) => e.type);

describe("reply delivered on the result event", () => {
  it("result, then the process lingers: delivered at once, process group terminated, slot held to the exit", async () => {
    const { out, log, stdout, fake } = drive("result-linger", { TURN_RESULT_EXIT_GRACE_MS: "800", FAKE_SECOND_TURN: "1" });
    assert.equal(out.response, "the reply");
    assert.deepEqual(types(out), ["stream-start", "stream-chunk", "stream-end"]);
    assert.equal(out.events.at(-1)!.finalText, "the reply");
    assert.doesNotMatch(log, /background task finished/, "the unasked-for second turn must not stream");
    assert.match(log, /\[claude-telemetry\] michael-1000-\d+ ttft=/);
    assert.match(log, /\[claude\] michael-1000-\d+ bot=michael settled on result; process lingered \d+ms — terminated/);
    // The reply went out before the process exited; the slot is released at the exit.
    const delivered = stdout.indexOf("DRIVER ");
    assert.ok(stdout.indexOf("[claude-spawn] EXIT") > delivered, "the turn waited for the process to exit");
    assert.ok(stdout.indexOf("[claude-spawn] RELEASE") > delivered, "global spawn slot released before the process exited");
    assert.match(stdout, /\[claude-spawn\] EXIT spawn#\d+ bot=michael code=n\/a signal=SIGTERM/);
    assert.equal(fake.backgroundTasksFlag, "1", "spawn env must disable background tasks");
    await assertGone(fake.pid, fake.childPid);
  });

  it("a process that ignores SIGTERM after its result is killed", async () => {
    const { out, log, fake } = drive("result-ignore-term", { TURN_RESULT_EXIT_GRACE_MS: "100" });
    assert.equal(out.response, "the reply");
    assert.match(log, /signal=SIGKILL/);
    assert.match(log, /settled on result; process lingered \d+ms — terminated/);
    await assertGone(fake.pid, fake.childPid);
  });

  it("settle-on-result off: a finished reply at the ceiling is delivered, not cut short", () => {
    const { out, log } = drive("result-linger", { TURN_SETTLE_ON_RESULT: "0", BOT_MAX_TURN_SECONDS_MICHAEL: "1.5", FAKE_SECOND_TURN: "1" });
    assert.equal(out.response, "the reply", "the first result is the turn's, not the background second turn's");
    assert.doesNotMatch(log, /background task finished/, "output after the first result is ignored with the switch off too");
    assert.ok(out.elapsedMs >= 1400, `returned after ${out.elapsedMs}ms — the switch did not turn it off`);
    assert.equal(out.events.at(-1)!.type, "stream-end");
    assert.match(log, /\[claude\] michael-1000-\d+ bot=michael timed out but a finished reply existed — delivered/);
  });
});

describe("a reply is taken from the result", () => {
  it("a follow-up resuming the same session waits for the previous process to close", () => {
    const { out, stdout } = drive("result-linger", { DRIVER_TURNS: "2", TURN_RESULT_EXIT_GRACE_MS: "800" });
    assert.equal(out.response, "the reply");
    const order = [...stdout.matchAll(/\[claude-spawn\] (SPAWN|EXIT) spawn#(\d+)/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(order.map(([kind]) => kind), ["SPAWN", "EXIT", "SPAWN", "EXIT"], "second turn spawned while the first still ran");
    assert.equal(order[0][1], order[1][1]);
    assert.match(stdout, /session: fake-session-linger/, "the follow-up resumed the session");
    assert.match(stdout, /waited \d+ms for the previous process on session fake-session-linger to exit/);
  });

  it("Stop just before the result: never delivered, even after a linger kill", async () => {
    const { out, log, fake } = drive("result-ignore-term", {
      FAKE_RESULT_DELAY_MS: "600",
      ABORT_AFTER_CHUNK_MS: "100",
      TURN_RESULT_EXIT_GRACE_MS: "100",
    });
    assert.match(out.error!, /AbortError: claude aborted by signal/);
    assert.equal(out.events.at(-1)!.error, "stopped");
    assert.ok(!types(out).includes("stream-end"), "a stopped turn delivered its reply");
    assert.match(log, /signal=SIGKILL/);
    await assertGone(fake.pid, fake.childPid);
  });

  it("a descendant that ignores SIGTERM is SIGKILLed after the CLI closes", async () => {
    const { out, log, fake } = drive("stubborn-child", { TURN_RESULT_EXIT_GRACE_MS: "1000" });
    assert.equal(out.response, "the reply");
    assert.match(log, /settled on result; process lingered \d+ms — terminated/);
    await assertGone(fake.pid, fake.childPid);
  });

  it("an error result just before the ceiling keeps its own error, not 'timeout'", () => {
    const { out, log } = drive("error-result", { BOT_MAX_TURN_SECONDS_MICHAEL: "1", TURN_RESULT_EXIT_GRACE_MS: "30000" });
    assert.equal(out.events.at(-1)!.error, "result_error");
    assert.match(log, /claude result error: the tool blew up/);
    assert.doesNotMatch(log, /timed out after/);
    assert.notEqual(out.response, "That one cut short — try again.");
  });
});

describe("what the review added", () => {
  const spawnOrder = (stdout: string) => [...stdout.matchAll(/\[claude-spawn\] (SPAWN|EXIT|RELEASE) spawn#(\d+)/g)].map((m) => `${m[1]}#${m[2]}`);

  it("A: a Stop during the same-session wait starts nothing", () => {
    const { out, log, stdout } = drive("result-linger", { DRIVER_TURNS: "2", TURN_RESULT_EXIT_GRACE_MS: "2000", ABORT_AFTER_CHUNK_MS: "300" });
    assert.match(out.error!, /AbortError: claude aborted by signal/);
    assert.equal(out.events.at(-1)!.error, "stopped");
    assert.equal(spawnOrder(stdout).filter((e) => e.startsWith("SPAWN")).length, 1, "the stopped follow-up spawned a CLI");
    assert.match(log, /aborted by signal before spawn — nothing started/);
  });

  it("B: a CLI that exits by itself after its result leaves its group's jobs running, logged", () => {
    const { out, log, fake } = drive("clean-exit-child");
    try {
      assert.equal(out.response, "the reply");
      assert.match(log, /\[claude-spawn\] EXIT spawn#\d+ bot=michael code=0/);
      assert.match(log, /\[claude\] michael-1000-\d+ bot=michael 1 process\(es\) still in the turn's group after a clean exit — left running/);
      assert.equal(alive(fake.childPid), true, "deliberate work left in the group was killed");
    } finally {
      try {
        process.kill(fake.childPid, "SIGKILL"); // the test's own leftover, by exact pid
      } catch {}
    }
  });

  it("C: a process error after a good spawn (failed kill) does not end the turn: the later result is delivered", () => {
    const { out, log, stdout } = drive("result-linger", { DRIVER_ERROR_AT_CHUNK: "1", FAKE_RESULT_DELAY_MS: "500", TURN_RESULT_EXIT_GRACE_MS: "300" });
    assert.equal(out.response, "the reply");
    assert.equal(out.events.at(-1)!.type, "stream-end");
    assert.equal(out.events.at(-1)!.finalText, "the reply");
    assert.ok(!out.events.some((e) => e.type === "stream-error"), "the error ended the turn");
    assert.match(log, /process error after spawn \(kill EPERM\) — waiting for its result or exit/);
    const order = spawnOrder(stdout);
    const first = order[0].split("#")[1];
    assert.ok(order.indexOf(`RELEASE#${first}`) > order.indexOf(`EXIT#${first}`), `slot released before the exit: ${order}`);
  });

  it("D: a failing recovery notice is logged, not an unhandled rejection", () => {
    const { out, log } = drive(
      "result-linger",
      { TURN_RESULT_EXIT_GRACE_MS: "200", DRIVER_FAIL_RECOVERY: "1" },
      { "gateway_degraded.json": { degraded: true, states: { "pre-flight-low-disk": { reason: "pre-flight-low-disk", since: 1 } } } },
    );
    assert.equal(out.response, "the reply");
    assert.match(log, /recovery notice for pre-flight-low-disk failed: recovery write failed \(test\)/);
  });
});

describe("unchanged paths", () => {
  it("budget-exhaustion result, process lingers: the budget message", async () => {
    const { out, log, fake } = drive("budget-linger", { TURN_RESULT_EXIT_GRACE_MS: "200" });
    assert.match(out.response!, /Hit the per-turn budget ceiling at \$999\.00/);
    assert.match(log, /\[claude-budget-exhaustion\] bot=michael/);
    await assertGone(fake.pid, fake.childPid);
  });

  it("budget-exhaustion result at the ceiling (settle-on-result off): the budget message", () => {
    const { out, log } = drive("budget-linger", { TURN_SETTLE_ON_RESULT: "0", BOT_MAX_TURN_SECONDS_MICHAEL: "1" });
    assert.match(out.response!, /Hit the per-turn budget ceiling/);
    assert.match(log, /SIGTERM raced budget — preferring budget message/);
  });

  it("no result and SIGTERM at the ceiling: cut short", () => {
    const { out } = drive("no-result", { BOT_MAX_TURN_SECONDS_MICHAEL: "1" });
    assert.equal(out.response, "That one cut short — try again.");
    assert.equal(out.events.at(-1)!.error, "timeout_sigterm");
  });

  for (const [reason, state] of [["steered", "steered"], [undefined, "stopped"]] as const) {
    it(`abort (${state}) kills the turn at once`, async () => {
      const { out, fake } = drive("no-result", { ABORT_AFTER_CHUNK_MS: "200", ...(reason ? { ABORT_REASON: reason } : {}) });
      assert.match(out.error!, /AbortError: claude aborted by signal/);
      assert.equal(out.events.at(-1)!.error, state);
      assert.ok(out.afterAbortMs !== null && out.afterAbortMs < 1000, `abort took ${out.afterAbortMs}ms`);
      await assertGone(fake.pid, fake.childPid);
    });
  }
});
