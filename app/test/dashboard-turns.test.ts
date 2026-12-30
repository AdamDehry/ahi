import assert from "node:assert/strict";
import test from "node:test";

import { isManualTurnCancel, runDashboardTurn, steerDashboardTurn, stopDashboardTurn } from "../src/dashboard-turns.js";

test("stop aborts the active user and agent turn", async () => {
  let signal!: AbortSignal;
  const turn = runDashboardTurn("omer", "michael", async (s) => {
    signal = s;
    await new Promise<void>((_, reject) => s.addEventListener("abort", () => reject(new Error("AbortError: aborted by signal"))));
  });
  assert.equal(stopDashboardTurn("omer", "michael"), true);
  assert.equal(signal.aborted, true);
  await assert.rejects(turn, /AbortError/);
  assert.equal(stopDashboardTurn("omer", "michael"), false);
});

test("stop is isolated by user and agent", async () => {
  let release!: () => void;
  const turn = runDashboardTurn("omer", "michael", () => new Promise<void>((resolve) => { release = resolve; }));
  assert.equal(stopDashboardTurn("dana", "michael"), false);
  assert.equal(stopDashboardTurn("omer", "zali"), false);
  release();
  await turn;
});

test("a second turn queues and steer promotes it without concurrency", async () => {
  let firstAbort!: AbortSignal;
  let secondStarted = false;
  const first = runDashboardTurn("omer", "michael", async (signal) => {
    firstAbort = signal;
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(new Error("AbortError: steered"))));
  });
  const second = runDashboardTurn("omer", "michael", async () => { secondStarted = true; return "next"; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(secondStarted, false);
  assert.equal(steerDashboardTurn("omer", "michael"), true);
  assert.equal(firstAbort.aborted, true);
  await assert.rejects(first, /steered/);
  assert.equal(await second, "next");
  assert.equal(secondStarted, true);
});

test("manual cancellation errors are recognized without swallowing other failures", () => {
  assert.equal(isManualTurnCancel(new Error("AbortError: claude aborted by signal")), true);
  assert.equal(isManualTurnCancel(new Error("rate limit")), false);
});
