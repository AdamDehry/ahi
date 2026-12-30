/* ============================================================
   bills-account-switch.test.ts — the  peer review, B1.

   The review's reproduction: delay the response to Omer's GET /app/bills,
   sign out, sign in as Dana, then release Omer's response. The Bills
   effect called setBills unconditionally and the store installed Omer's
   bills under Dana's session. Now every request carries an auth stamp,
   the STORE refuses a stale one, and the effect cancels on unmount or a
   change of account.

   The real Bills view and store, mounted with the test renderer. Synthetic
   users and bills only.
   ============================================================ */

import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import { installVoiceBrowserEnv } from "./helpers/webaudio-fake.js";

process.env.NODE_ENV = "development";
installVoiceBrowserEnv();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { act, create, createElement, installReactGlobal } = await import("../web/test-support/renderer.js");
installReactGlobal();
const store = await import("../web/src/store.js");
const Bills = (await import("../web/src/views/Bills.js")).default;

const OWNER = { name: "SynthA", userId: "synth-a", agents: ["michael"], admin: true };
const DANA = { name: "SynthL", userId: "synth-l", agents: ["miriam"], admin: false };
const bill = (name: string) => ({
  id: `b-${name}`,
  name,
  amount: 10,
  dueDay: 1,
  dueDate: null,
  recurring: "monthly" as const,
  autopay: false,
  link: null,
  notes: null,
  active: true,
  createdAt: "2026-10-14T00:00:00Z",
  updatedAt: "2026-10-14T00:00:00Z",
  updatedBy: "test",
});
const SETTINGS = { currency: "USD", remindDaysBefore: null };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
let mounted: Array<{ unmount(): void }> = [];

/** fetch("/app/bills") that waits until released, per call. */
function deferredBills() {
  const pending: Array<(body: unknown) => void> = [];
  (globalThis as { fetch: unknown }).fetch = (url: string) => {
    assert.equal(url, "/app/bills");
    return new Promise<Response>((resolve) => pending.push((body) => resolve(new Response(JSON.stringify(body), { status: 200 }))));
  };
  return pending;
}

beforeEach(() => {
  store.actions.loggedOut();
});
afterEach(async () => {
  for (const r of mounted.splice(0)) await act(async () => r.unmount());
  (globalThis as { fetch: unknown }).fetch = realFetch;
});

describe("B1 — a late Bills response never crosses an account boundary", () => {
  it("review repro: Omer's delayed response, sign out, Dana signs in, response released → Dana sees no Omer bill", async () => {
    const pending = deferredBills();
    store.actions.loggedIn(OWNER as never);
    await act(async () => {
      mounted.push(create(createElement(Bills)) as never);
      await sleep(5);
    });
    assert.equal(pending.length, 1, "Omer's request is in flight");
    // Switch accounts on the same tab, without unmounting the view.
    store.actions.loggedOut();
    store.actions.loggedIn(DANA as never);
    await act(async () => {
      pending[0]({ bills: [bill("OWNER-PRIVATE")], settings: SETTINGS });
      await sleep(10);
    });
    const s = store.getState();
    assert.equal(s.user?.userId, DANA.userId);
    assert.ok(!(s.bills ?? []).some((b) => b.name === "OWNER-PRIVATE"), "Omer's bill was installed under Dana");
    // Dana's own request (the effect re-ran for her) still lands.
    assert.equal(pending.length, 2, "Dana's own request went out");
    await act(async () => {
      pending[1]({ bills: [bill("DANA-OWN")], settings: SETTINGS });
      await sleep(10);
    });
    assert.deepEqual(store.getState().bills?.map((b) => b.name), ["DANA-OWN"]);
  });

  it("the store refuses a stale stamp by itself — whoever calls it", () => {
    store.actions.loggedIn(OWNER as never);
    const omerStamp = store.authStamp();
    store.actions.loggedOut();
    store.actions.loggedIn(DANA as never);
    assert.equal(store.actions.setBills([bill("OWNER-PRIVATE")], SETTINGS, omerStamp), false);
    assert.equal(store.getState().bills, null);
  });

  it("the same account signing out and in again also invalidates the old request", () => {
    store.actions.loggedIn(OWNER as never);
    const before = store.authStamp();
    store.actions.loggedOut();
    store.actions.loggedIn(OWNER as never);
    assert.equal(store.actions.setBills([bill("OLD")], SETTINGS, before), false);
  });

  it("signed out: nothing is installed", () => {
    const stamp = store.authStamp();
    assert.equal(store.actions.setBills([bill("X")], SETTINGS, stamp), false);
  });

  it("control: the signed-in user's own response is installed", async () => {
    const pending = deferredBills();
    store.actions.loggedIn(OWNER as never);
    await act(async () => {
      mounted.push(create(createElement(Bills)) as never);
      await sleep(5);
    });
    await act(async () => {
      pending[0]({ bills: [bill("OWNER-OWN")], settings: SETTINGS });
      await sleep(10);
    });
    assert.deepEqual(store.getState().bills?.map((b) => b.name), ["OWNER-OWN"]);
  });

  it("a live bills-update for the signed-in user still applies; one for another user does not", () => {
    store.actions.loggedIn(DANA as never);
    store.handleServerEvent({ type: "bills-update", userId: OWNER.userId, bills: [bill("OWNER-PRIVATE")], settings: SETTINGS } as never);
    assert.equal(store.getState().bills, null);
    store.handleServerEvent({ type: "bills-update", userId: DANA.userId, bills: [bill("DANA-OWN")], settings: SETTINGS } as never);
    assert.deepEqual(store.getState().bills?.map((b) => b.name), ["DANA-OWN"]);
  });
});
