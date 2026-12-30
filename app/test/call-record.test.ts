/* The whole call, kept: every turn with its time, nothing cut silently, "In short" on top. */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";

process.env.AHI_GATEWAY_STATE_DIR = mkdtempSync(join(tmpdir(), "ahi-calls-state-"));
process.env.AHI_GATEWAY_BUSINESS_DIR = mkdtempSync(join(tmpdir(), "ahi-calls-biz-"));
const { cardCopy, cleanLines, mergeCopies, readCall, saveCall } = await import("../src/voice/call-record.js");
const { registerCallRecordRoutes } = await import("../src/voice/call-record-routes.js");
const { multiUserPaths } = await import("../src/multi-user-paths.js");

const T0 = Date.UTC(2026, 11, 28, 5, 0, 0);
/** A 45-minute call: 270 turns each way, one long answer past the old 4,000 characters. */
const longCall = () =>
  Array.from({ length: 540 }, (_, i) => ({
    role: (i % 2 ? "agent" : "user") as "user" | "agent",
    text: i === 301 ? `long answer ${"word ".repeat(1_200)}end` : `${i % 2 ? "answer" : "question"} number ${i} about the garage door`,
    at: T0 + i * 5_000,
  }));
const base = { bot: "michael", userId: "omer", startedAt: T0, durationSec: 2_700, turns: 270 };
const tick = () => new Promise((r) => setTimeout(r, 20));

function rig(ask: ((s: string, p: string) => Promise<string>) | null, thread: any[] = []) {
  const app = new Hono();
  const linked: string[][] = [];
  const told: string[] = [];
  let who: any = { userId: "omer", name: "Omer", agents: ["michael"] };
  const calls = registerCallRecordRoutes(app, {
    resolveUser: () => who, ask, agentLabel: () => "Michael", userName: () => "Omer", thread: () => thread,
    linkCard: (...a) => void linked.push(a), notify: (_u, id) => void told.push(id),
  });
  const get = async (id: string) => { const r = await app.request(`/app/calls/${id}`); return { status: r.status, body: (await r.json()) as any }; };
  const post = async (p: string, body: unknown = {}, h: Record<string, string> = { "X-AHI-Review": "1" }) => {
    const r = await app.request(p, { method: "POST", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { calls, get, post, linked, told, as: (u: any) => (who = u) };
}

describe("call record", () => {
  it("a 45-minute call comes back whole, in order, every turn with its time", async () => {
    const lines = longCall();
    const r = rig(async () => "You talked about the garage door.");
    const kept = r.calls.keep({ ...base, transcript: lines });
    const { body } = await r.get(kept.id);
    assert.deepEqual(body.call.transcript, lines);
    assert.equal(body.call.cut, 0);
    assert.ok(body.call.transcript.every((l: any) => l.at));
    assert.equal(statSync(join(multiUserPaths("omer").sessionsDir, "calls", `${kept.id}.json`)).mode & 0o777, 0o600);
  });

  it("the card carries the end of the call and says how many lines there are; a short call rides whole", () => {
    const c = cardCopy(longCall());
    assert.equal(c.transcript.length, 200);
    assert.equal(c.lines, 540);
    assert.equal(c.transcript.at(-1)!.text, "answer number 539 about the garage door");
    assert.equal(cardCopy(longCall().slice(0, 10)).lines, undefined);
  });

  it("an app that reloaded mid-call does not cost the first half; otherwise its words win and take our times", () => {
    const server = longCall().slice(0, 20);
    assert.deepEqual(mergeCopies(server.slice(12).map(({ at: _, ...l }) => l), server), server);
    const app = server.map(({ at: _, ...l }, i) => (i === 3 ? { ...l, text: "answer number 3 about" } : l));
    const merged = mergeCopies(app, server);
    assert.equal(merged[3].text, "answer number 3 about");
    assert.deepEqual(merged.map((l) => l.at), server.map((l) => l.at));
  });

  it("an answer only the server has stays in, in its place and with its time; a line the app shows inside a longer one is not doubled", () => {
    const L = (role: "user" | "agent", text: string, at?: number) => ({ role, text, ...(at ? { at } : {}) });
    const server = [L("user", "Did the roof quote come in", T0), L("agent", "Yes, it came this morning from Harbor", T0 + 5), L("user", "Read me the total", T0 + 9), L("agent", "Eleven thousand four hundred", T0 + 14), L("agent", "(on screen) the quote", T0 + 15), L("user", "Thanks", T0 + 20)];
    // Two of his turns in both; the connection was away while the first answer came.
    const app = [L("user", "Did the roof quote come in"), L("user", "Read me the total"), L("agent", "Eleven thousand\n(on screen) the quote"), L("user", "Thanks")];
    assert.deepEqual(mergeCopies(app, server), [server[0], server[1], server[2], { ...app[2], at: T0 + 14 }, server[5]]);
    // What only the app has stays as well.
    assert.deepEqual(mergeCopies([server[0], server[1], L("user", "One moment", T0 + 7)], server.slice(0, 2)).map((l) => l.text), [server[0].text, server[1].text, "One moment"]);
    assert.deepEqual(mergeCopies([], server), server);
    const many = Array.from({ length: 1_900 }, (_, i) => L(i % 2 ? "agent" : "user", `line ${i} of a very long day of talking`, T0 + i)), began = Date.now();
    const both = mergeCopies(many.filter((_, i) => i % 7), many);
    assert.equal(new Set(both.map((l) => l.text)).size, 1_900);
    assert.ok(both.length <= 1_900 + 1_900 / 14 + 1, `an answer stands there twice only where his question was missing: ${both.length}`);
    assert.ok(Date.now() - began < 3_000, "an all-day call is put together in a moment");
  });

  it("a call of any length: what only one copy has is in the one made of both", () => {
    const L = (role: "user" | "agent", text: string, at?: number) => ({ role, text, ...(at ? { at } : {}) });
    const server = Array.from({ length: 6_000 }, (_, i) => (i % 9 === 4 ? L("agent", "Sure.", T0 + i * 10) : L(i % 2 ? "agent" : "user", `line ${i} of a very long day of talking`, T0 + i * 10)));
    const app: any[] = server.flatMap((l, i) => (i % 500 === 7 ? [] : i % 700 === 9 ? [L(l.role, l.text), L("agent", `(on screen) step ${i}`)] : [L(l.role, l.text)])), began = Date.now();
    const both = mergeCopies(app, server), took = Date.now() - began;
    assert.equal(both.filter((l) => l.text.startsWith("(on screen)")).length, 9, "what only the app showed");
    assert.equal(both.length, server.length + 9, "every line of the server's, none twice");
    assert.deepEqual(both.filter((l) => !l.text.startsWith("(on screen)")).map((l) => l.text), server.map((l) => l.text));
    assert.ok(took < 4_000, `${took} ms`);
    // Two copies with nothing in common to line them up by: both are kept.
    const odd = mergeCopies(Array.from({ length: 2_500 }, () => L("agent", "Mm hm")), Array.from({ length: 2_500 }, () => L("agent", "Right")));
    assert.equal(odd.length, 5_000);
  });

  it("a short answer to another question is not taken for a piece of a longer one", () => {
    const L = (role: "user" | "agent", text: string, at: number) => ({ role, text, at });
    const server = [L("user", "Is the permit in", T0), L("agent", "Yes, since Monday", T0 + 5), L("user", "And is it paid", T0 + 9), L("agent", "Yes", T0 + 12), L("user", "Good, thanks", T0 + 20)];
    assert.deepEqual(mergeCopies([server[0], server[1], server[4]], server).map((l) => l.text), server.map((l) => l.text));
  });

  describe("nothing said is lost where the copies differ; twice is fine", () => {
    const L = (role: "user" | "agent", text: string, at?: number) => ({ role, text, ...(at ? { at } : {}) }), texts = (l: Array<{ text: string }>) => l.map((x) => x.text), bare = (l: ReturnType<typeof L>[]) => l.map(({ at: _, ...x }) => x);
    const count = (l: Array<{ role: string; text: string }>, t: { role: string; text: string }) => l.filter((x) => x.role === t.role && x.text.split("\n").includes(t.text)).length;
    /** Every line of the talk that at least one copy has is there, as often as it was said. */
    const whole = (got: Array<{ role: string; text: string }>, talk: ReturnType<typeof L>[], why: string) => { for (const t of talk) assert.ok(count(got, t) >= count(talk, t), `${why}: “${t.text}” is there ${count(got, t)} of ${count(talk, t)} times in ${JSON.stringify(texts(got))}`); };

    it("an answer in the words of another answer, after a question only one copy has", () => {
      const q = L("user", "When is the invoice due?", T0), end = L("user", "Thanks.", T0 + 20), due = L("agent", "It is due Friday."), other = [L("user", "When is the inspection?", T0 + 9), L("agent", "Friday.", T0 + 12)];
      assert.deepEqual(texts(mergeCopies(bare([q, due, end]), [q, ...other, end])).sort(), ["Friday.", "It is due Friday.", "Thanks.", "When is the inspection?", "When is the invoice due?"]);
      assert.deepEqual(texts(mergeCopies(bare([q, ...other, end]), [q, due, end])).sort(), ["Friday.", "It is due Friday.", "Thanks.", "When is the inspection?", "When is the invoice due?"]);
      // His questions, near in words, are two; so are two answers that only begin alike.
      const near = [L("user", "What is the payment on the GV70 for Dana?"), L("user", "What is the payment on the GV80 for Dana?")], two = [L("agent", "The city has it and they answer by Friday."), L("agent", "The city has it and they answer by Monday, I will call.")];
      assert.equal(mergeCopies([q, near[0], end], [q, near[1], end]).length, 4), assert.equal(mergeCopies([q, two[0], end], [q, two[1], end]).length, 4);
      // The same long answer to two questions, each in one copy.
      const long = L("agent", "That one is with the city and they answer within ten days.");
      assert.equal(mergeCopies([q, long, end], [other[0], long, end]).filter((l) => l.text === long.text).length, 2);
    });
    it("the same short answer to one question after another, whichever pair a copy lacks", () => {
      const talk = [L("user", "Is the permit approved?", T0), L("agent", "Yes.", T0 + 3), L("user", "Is the invoice paid?", T0 + 9), L("agent", "Yes.", T0 + 12), L("user", "Did the roofer call back?", T0 + 15), L("agent", "Yes.", T0 + 18), L("user", "Thanks.", T0 + 20)];
      for (const gone of [[0, 1], [2, 3], [4, 5], [2, 3, 4, 5], [0, 1, 2, 3], [0], [2], [4], [1], [3], [5], [1, 3, 5]]) {
        const less = talk.filter((_, i) => !gone.includes(i));
        whole(mergeCopies(bare(less), talk), talk, `the app lacks ${gone}`), whole(mergeCopies(bare(talk), less), talk, `the server lacks ${gone}`);
      }
      // With only answers missing, or whole pairs, nothing is shown twice either.
      for (const gone of [[1], [3], [5], [1, 3, 5]]) assert.deepEqual(texts(mergeCopies(bare(talk.filter((_, i) => !gone.includes(i))), talk)), texts(talk));
    });
    it("4,000 talks of few words, each copy with holes of its own, also when a long one is cut into parts", () => {
      let seed = 7;
      const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n, answers = ["Yes.", "No.", "Friday.", "It is due Friday.", "Yes, it is due Friday.", "That one is with the city and they answer within ten days."];
      for (let round = 0; round < 4_000; round++) {
        const talk = Array.from({ length: 2 + rnd(5) }, (_, k) => [L("user", `Question ${k} about ${["the roof", "the permit", "the car"][rnd(3)]} number ${k * 7}`, T0 + k * 10), L("agent", answers[rnd(answers.length)], T0 + k * 10 + 4)]).flat();
        // Holes of whole exchanges, and holes anywhere when no two answers are the same words.
        if (round % 2) talk.forEach((l, i) => l.role === "agent" && (l.text = `${"abcdefg"[i >> 1]} ${l.text}`));
        const holes = () => { const pair = talk.map(() => rnd(4)); return talk.filter((_, i) => pair[round % 2 ? i : i >> 1]); }, a = holes(), b = holes();
        whole(mergeCopies(bare(a), b), talk.filter((l) => a.includes(l) || b.includes(l)), `round ${round}`);
      }
      const talk = Array.from({ length: 2_600 }, (_, k) => [L("user", `Question number ${k}`, T0 + k * 10), L("agent", k % 900 === 5 ? `Only once ${k % 7}` : answers[k % answers.length], T0 + k * 10 + 4)]).flat(), a = talk.filter((_, i) => (i >> 1) % 11 !== 3), b = talk.filter((_, i) => (i >> 1) % 13 !== 4);
      const got = mergeCopies(bare(a), b), tally = (l: Array<{ text: string }>) => { const n = new Map<string, number>(); for (const x of l) n.set(x.text, (n.get(x.text) ?? 0) + 1); return n; }, have = tally(got);
      for (const [t, n] of tally(talk.filter((l) => a.includes(l) || b.includes(l)))) assert.ok((have.get(t) ?? 0) >= n, `long: ${t} ${have.get(t)} of ${n}`);
    });
    it("said once and cut up differently, with nothing of his in between: once", () => {
      assert.deepEqual(texts(mergeCopies([L("user", "And now?"), L("agent", "Yes.\nThe roofer called.")], [L("user", "And now?", T0), L("agent", "Yes.", T0 + 2), L("agent", "The roofer called.", T0 + 4)])), ["And now?", "Yes.\nThe roofer called."]);
    });
  });

  it("what a client sends is checked, and what does not fit is counted", () => {
    const { lines, cut } = cleanLines([{ role: "user", text: "hi", at: T0 + 1 }, { role: "system", text: "x" }, { role: "agent", text: "x".repeat(300_000) }, { role: "agent", text: "yes", at: 5 }, null], T0, T0 + 9);
    assert.deepEqual(lines, [{ role: "user", text: "hi", at: T0 + 1 }, { role: "agent", text: "yes" }]);
    assert.equal(cut, 1);
  });

  it("In short: writing, then ready and kept; the app is told", async () => {
    let done!: (s: string) => void;
    const r = rig(() => new Promise((ok) => (done = ok)));
    const k = r.calls.keep({ ...base, transcript: longCall() });
    assert.equal((await r.get(k.id)).body.short, "writing");
    done("You talked about the garage door.");
    await tick();
    assert.deepEqual(r.told, [k.id]);
    const { body } = await r.get(k.id);
    assert.equal(body.short, "ready");
    assert.equal(body.call.summary.text, "You talked about the garage door.");
  });

  it("In short: a failure says so and never loses the call; trying again works; off and too short are their own states", async () => {
    let fail = true;
    const r = rig(async () => { if (fail) throw new Error("limit"); return "Fine."; });
    const k = r.calls.keep({ ...base, transcript: longCall() });
    await tick();
    const f = await r.get(k.id);
    assert.equal(f.body.short, "failed");
    assert.equal(f.body.call.transcript.length, 540);
    fail = false;
    await r.post(`/app/calls/${k.id}/short`);
    await tick();
    assert.equal((await r.get(k.id)).body.short, "ready");
    const off = rig(null);
    assert.equal((await off.get(off.calls.keep({ ...base, transcript: longCall() }).id)).body.short, "off");
    assert.equal((await off.get(off.calls.keep({ ...base, transcript: longCall().slice(0, 2) }).id)).body.short, "too-short");
  });

  it("only its owner: another user, a bad id, no sign-in, no write header", async () => {
    const r = rig(async () => "x");
    const k = r.calls.keep({ ...base, transcript: longCall() });
    assert.equal((await r.get("..%2F..%2Fomer")).status, 404);
    assert.equal((await r.post(`/app/calls/${k.id}/short`, {}, {})).status, 403);
    r.as({ userId: "dana", name: "Dana", agents: ["miriam", "michael"] });
    assert.equal((await r.get(k.id)).status, 404);
    assert.equal(readCall("dana", k.id), null);
    r.as({ userId: "omer", name: "Omer", agents: ["miriam"] });
    assert.equal((await r.get(k.id)).status, 404);
    r.as(null);
    assert.equal((await r.get(k.id)).status, 401);
    assert.equal((await r.post("/app/calls/from-message", {})).status, 401);
  });

  it("a card from before records opens too, says its end may be missing, and is linked once", async () => {
    const old = longCall().slice(0, 200).map(({ at: _, ...l }) => l);
    const card = { bot: "michael", userId: "omer", meta: { messageId: "m1", voiceSession: { startedAt: T0, durationSec: 60, turns: 100, transcript: old } } } as any;
    const r = rig(async () => "x", [card]);
    const first = await r.post("/app/calls/from-message", { bot: "michael", messageId: "m1" });
    assert.equal(first.body.call.maybeCut, true);
    assert.equal(first.body.call.transcript.length, 200);
    assert.deepEqual(r.linked, [["michael", "omer", "m1", first.body.call.id]]);
    card.meta.voiceSession.recordId = first.body.call.id;
    assert.equal((await r.post("/app/calls/from-message", { bot: "michael", messageId: "m1" })).body.call.id, first.body.call.id);
    assert.equal(r.linked.length, 1);
    assert.equal((await r.post("/app/calls/from-message", { bot: "michael", messageId: "nope" })).status, 404);
  });
});
