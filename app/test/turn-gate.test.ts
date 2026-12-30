/* ============================================================
   turn-gate.test.ts — the "replies never drop" guarantee.

   The failure these tests encode is
   not "the gate is slow" — it is two spoken utterances producing zero replies,
   silently, because two turns ran at once and killed each other. Any change
   that lets `run` overlap must fail here.
   ============================================================ */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { makeTurnGate } from "../src/voice/turn-gate.js";

/** A turn that resolves when we say so — lets a test hold one in flight. */
function deferred<T = void>() {
  let resolveFn!: (value: T) => void;
  let rejectFn!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

const tick = () => new Promise((r) => setImmediate(r));

describe("makeTurnGate", () => {
  it("never re-enters run — concurrency is exactly one", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    const gate = makeTurnGate<[number]>({
      run: async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await tick();
        concurrent -= 1;
      },
      supersede: () => {},
    });

    await Promise.all([gate.submit(1), gate.submit(2), gate.submit(3)]);

    assert.equal(maxConcurrent, 1, "two turns ran at once — this is the 02:57:02 bug");
  });

  it("runs every submitted turn — none are dropped", async () => {
    const ran: number[] = [];
    const gate = makeTurnGate<[number]>({
      run: async (n) => {
        await tick();
        ran.push(n);
      },
      supersede: () => {},
    });

    gate.submit(1);
    gate.submit(2);
    gate.submit(3);
    await gate.drain();

    // The regression: two utterances, zero replies. Every turn must land.
    assert.deepEqual(ran, [1, 2, 3], "a submitted turn produced no run");
  });

  it("preserves submit order", async () => {
    const ran: string[] = [];
    const gate = makeTurnGate<[string]>({
      run: async (label) => {
        // Deliberately uneven durations — order must come from submit order,
        // not from how fast each turn happens to finish.
        await new Promise((r) => setTimeout(r, label === "first" ? 20 : 1));
        ran.push(label);
      },
      supersede: () => {},
    });

    gate.submit("first");
    gate.submit("second");
    await gate.drain();

    assert.deepEqual(ran, ["first", "second"]);
  });

  it("supersedes SYNCHRONOUSLY when a turn is already in flight", async () => {
    const held = deferred();
    let supersededAt = -1;
    let calls = 0;
    const gate = makeTurnGate<[]>({
      run: () => {
        calls += 1;
        return calls === 1 ? held.promise : Promise.resolve();
      },
      supersede: () => {
        supersededAt = calls;
      },
    });

    gate.submit();
    await tick(); // let turn 1 actually start

    gate.submit();
    // Must have fired on THIS tick, before any await — the in-flight turn has
    // to begin unwinding immediately or the second turn stacks on top of it.
    assert.equal(supersededAt, 1, "supersede was not synchronous");

    held.resolve();
    await gate.drain();
  });

  it("does not supersede when idle", async () => {
    let superseded = 0;
    const gate = makeTurnGate<[]>({
      run: async () => {},
      supersede: () => {
        superseded += 1;
      },
    });

    await gate.submit();
    await gate.submit();

    assert.equal(superseded, 0, "an idle gate superseded a turn that was not running");
  });

  it("reports busy only while a turn is actually running", async () => {
    const held = deferred();
    const gate = makeTurnGate<[]>({
      run: () => held.promise,
      supersede: () => {},
    });

    assert.equal(gate.busy, false);
    gate.submit();
    await tick();
    assert.equal(gate.busy, true);
    held.resolve();
    await gate.drain();
    assert.equal(gate.busy, false);
  });

  it("survives a throwing turn — onError fires and the chain keeps running", async () => {
    const errors: string[] = [];
    const ran: string[] = [];
    const gate = makeTurnGate<[string]>({
      run: async (label) => {
        if (label === "bad") throw new Error("turn exploded");
        ran.push(label);
      },
      supersede: () => {},
      onError: (err) => errors.push(err.message),
    });

    gate.submit("bad");
    gate.submit("good");
    await gate.drain();

    assert.deepEqual(errors, ["turn exploded"]);
    assert.deepEqual(ran, ["good"], "a throwing turn wedged the queue");
    assert.equal(gate.busy, false);
  });

  it("drain() settles after everything queued so far", async () => {
    let done = 0;
    const gate = makeTurnGate<[]>({
      run: async () => {
        await new Promise((r) => setTimeout(r, 5));
        done += 1;
      },
      supersede: () => {},
    });

    gate.submit();
    gate.submit();
    await gate.drain();

    assert.equal(done, 2);
  });

  it("THE REGRESSION: a THIRD rapid turn never runs beside a queued second", async () => {
    // The gate-lifecycle bug. Callers retire a gate when it goes quiet, and
    // `busy` looked like the right signal — but between a settling turn and
    // the queued one behind it, `busy` is false while work is still pending.
    // Retiring there hands the next utterance a FRESH gate, which supersedes
    // nothing, and two turns run side by side and kill each other.
    //
    // `idle` is the honest signal: nothing running AND nothing queued.
    let concurrent = 0;
    let maxConcurrent = 0;
    const idleObservations: boolean[] = [];

    const gate = makeTurnGate<[string]>({
      run: async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 10));
        concurrent -= 1;
      },
      supersede: () => {},
    });

    // Three utterances in rapid succession, each landing while the previous
    // is still in flight — the real voice-mode cadence.
    const first = gate.submit("A");
    await tick();
    gate.submit("B");
    // A settles here; with a `busy` check the gate would be retired NOW,
    // while B is still queued.
    await first;
    idleObservations.push(gate.idle);
    gate.submit("C");

    await gate.drain();

    assert.equal(
      idleObservations[0],
      false,
      "gate reported idle while a turn was still queued — retiring here resurrects the bug",
    );
    assert.equal(maxConcurrent, 1, "a third turn ran beside a queued second");
    assert.equal(gate.idle, true, "gate should be idle once everything has settled");
  });

  it("idle stays false across the whole queue, not just while running", async () => {
    const gate = makeTurnGate<[]>({
      run: () => new Promise((r) => setTimeout(r, 5)),
      supersede: () => {},
    });

    assert.equal(gate.idle, true, "a fresh gate is idle");
    gate.submit();
    gate.submit();
    assert.equal(gate.idle, false, "two queued turns — not idle");
    await gate.drain();
    assert.equal(gate.idle, true, "idle again once drained");
  });

  it("THE REGRESSION: two utterances back-to-back produce two replies", async () => {
    // Utterance A's turn is still generating when utterance B commits — the
    // exact window transcription latency opens. Before the gate, A's chunks
    // were dropped by the seq guard and B was rejected as "already in flight".
    const replies: string[] = [];
    const aborted: string[] = [];
    let current: string | null = null;

    const gate = makeTurnGate<[string]>({
      run: async (utterance) => {
        current = utterance;
        await new Promise((r) => setTimeout(r, 10));
        replies.push(`reply to ${utterance}`);
        current = null;
      },
      supersede: () => {
        if (current) aborted.push(current);
      },
    });

    gate.submit("A");
    await tick();
    gate.submit("B"); // lands mid-A
    await gate.drain();

    assert.deepEqual(aborted, ["A"], "the in-flight turn was never signalled");
    assert.deepEqual(
      replies,
      ["reply to A", "reply to B"],
      "an utterance produced no reply — the bug is back",
    );
  });
});
