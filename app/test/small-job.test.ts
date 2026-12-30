/** The app's small jobs run on Claude only: where Claude was never linked they are off, and nothing waits for them. */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { smallJob } from "../src/small-model.js";
import type { Brain, PartState } from "../src/setup/brains.js";

const home = (claude: PartState, known = true) => () => ({ known, list: () => [{ id: "claude", state: claude }, { id: "codex", state: "ready" }] as Brain[] });

test("a small job is there with Claude, also while it is signed out or not looked at yet, and off without it or when switched off", () => {
  assert.ok(smallJob(undefined, undefined, home("ready"))());
  assert.ok(smallJob(undefined, undefined, home("attention"))(), "signed out is said on the screen, and tried again");
  assert.ok(smallJob(undefined, undefined, home("off", false))(), "not known yet");
  assert.equal(smallJob(undefined, undefined, home("off"))(), null);
  assert.equal(smallJob("off", undefined, home("ready"))(), null);
});
test("linked later, it is there from then on", () => {
  let state: PartState = "off";
  const job = smallJob(undefined, undefined, () => home(state)());
  assert.equal(job(), null);
  state = "ready";
  assert.ok(job());
});
