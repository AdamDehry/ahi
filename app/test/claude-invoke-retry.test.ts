import assert from "node:assert/strict";
import test from "node:test";

import { shouldRetryWithoutSessionResume } from "../src/claude-invoke.js";

test("retries only explicit missing or invalid saved sessions", () => {
  assert.equal(shouldRetryWithoutSessionResume("No conversation found for session"), true);
  assert.equal(shouldRetryWithoutSessionResume("Invalid session ID"), true);
  assert.equal(shouldRetryWithoutSessionResume("session does not exist"), true);
});

test("does not replay resource failures or emergency stops", () => {
  assert.equal(shouldRetryWithoutSessionResume("process exited with signal SIGKILL"), false);
  assert.equal(shouldRetryWithoutSessionResume("rate limit reached"), false);
  assert.equal(shouldRetryWithoutSessionResume("max budget exceeded"), false);
  assert.equal(shouldRetryWithoutSessionResume("claude exited with code 1"), false);
  assert.equal(shouldRetryWithoutSessionResume("AbortError: aborted by signal"), false);
});
