/* ============================================================
   app-held-reads.test.ts — a page opens with what it last read and
   refreshes behind (web/src/lib/held.ts). Memory only; emptied when the
   signed-in user changes, so one person's pages never open for another.
   ============================================================ */
import { strict as assert } from "node:assert";
import { beforeEach, describe, it } from "node:test";

(globalThis as Record<string, unknown>).localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
(globalThis as Record<string, unknown>).window ??= { addEventListener() {}, removeEventListener() {} };

const { clearHeld, getHeld, readHeld, setHeld } = await import("../web/src/lib/held.js");
const { actions } = await import("../web/src/store.js");
const tick = () => new Promise((r) => setImmediate(r));

describe("held page reads", () => {
  beforeEach(() => clearHeld());

  it("a first read applies once, when the answer arrives", async () => {
    const seen: unknown[] = [];
    readHeld("k", async () => ({ n: 1 }), (v) => seen.push(v));
    assert.deepEqual(seen, [], "nothing held yet");
    await tick();
    assert.deepEqual(seen, [{ n: 1 }]);
    assert.deepEqual(getHeld("k"), { n: 1 });
  });

  it("a later read applies what is held at once, and the fresh answer only when it differs", async () => {
    setHeld("k", { n: 1 });
    const same: unknown[] = [];
    readHeld("k", async () => ({ n: 1 }), (v) => same.push(v));
    assert.deepEqual(same, [{ n: 1 }], "shown before any network");
    await tick();
    assert.equal(same.length, 1, "the same answer again redraws nothing");

    const changed: unknown[] = [];
    readHeld("k", async () => ({ n: 2 }), (v) => changed.push(v));
    await tick();
    assert.deepEqual(changed, [{ n: 1 }, { n: 2 }]);
  });

  it("a failed or empty read keeps what is held; a cancelled one applies nothing more", async () => {
    setHeld("k", { n: 1 });
    readHeld("k", async () => null, () => {});
    readHeld("k", () => Promise.reject(new Error("offline")), () => {});
    await tick();
    assert.deepEqual(getHeld("k"), { n: 1 });

    const seen: unknown[] = [];
    const cancel = readHeld("k", async () => ({ n: 3 }), (v) => seen.push(v));
    cancel(); // the page was left before the answer came
    await tick();
    assert.deepEqual(seen, [{ n: 1 }]);
    assert.deepEqual(getHeld("k"), { n: 3 }, "the answer is still kept for the next visit");
  });

  it("an answer that arrives after a sign-out or a change of user is neither kept nor shown", async () => {
    let answerLate!: (v: unknown) => void;
    const seen: unknown[] = [];
    readHeld("/app/builds", () => new Promise((r) => (answerLate = r)), (v) => seen.push(v));
    clearHeld(); // he signed out (or someone else signed in) while the request was out
    answerLate({ cards: "the user before's builds" });
    await tick();
    assert.equal(getHeld("/app/builds"), undefined, "the next user's page store stays empty");
    assert.deepEqual(seen, []);
  });

  it("is emptied when a different user signs in, and on sign-out", () => {
    actions.loggedIn({ userId: "omer", name: "Omer", admin: true, agents: ["michael"] } as never);
    setHeld("/app/builds", { cards: 3 });
    actions.loggedIn({ userId: "omer", name: "Omer", admin: true, agents: ["michael"] } as never);
    assert.deepEqual(getHeld("/app/builds"), { cards: 3 }, "the same person signing in again keeps their pages");
    actions.loggedIn({ userId: "dana", name: "Dana", admin: false, agents: ["miriam"] } as never);
    assert.equal(getHeld("/app/builds"), undefined);
    setHeld("/app/bills", { bills: 2 });
    actions.loggedOut();
    assert.equal(getHeld("/app/bills"), undefined);
  });
});
