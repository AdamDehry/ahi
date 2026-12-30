/**
 * Omer's answer in the app clears the build's question — the gateway half.
 *
 *  - his added words → one plain line that passes fm_status's rails (quote dropped, folded, cut)
 *  - an answer clears only the exact needs_operator it quoted — never a newer one, checked again at ingest
 *  - only words he added count; words not in the sent message never ride
 *  - one cap for the app and the gateway; over-cap answers are logged, never silent
 *  - in-flight is per question — an answer to a newer question is never held back
 *  - the writer runs in its own process group; a timeout kills all of it, the guard holds until it is gone
 *  - a sent answer posts the later record and the card stops asking (+ the app is told)
 *  - quote only / already answered → nothing posted; a failed post → the card keeps asking, logged
 *  - a newer question after his answer shows as a fresh question
 *  - the record is the one fm_status.py make builds for build_answered.sh (when the foreman is on this box)
 *  - the /app/send hook runs the script with the run id and his line, against THIS gateway's port
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ANSWER_FALLBACK, answerLine, hasOpenQuestion, MAX_ANSWERS, openQuestionId, parseAnswers, recordBuildAnswers, runWriter, type AppAnswer, type BuildAnswerDeps } from "../src/foreman-messages/answer.js";
import { MAX_ANSWERS as APP_MAX_ANSWERS } from "../web/src/lib/answers.js";
import { ForemanMessages } from "../src/foreman-messages/service.js";
import { railHits } from "../src/foreman-messages/record.js";
import { deriveBuildsView, type BuildsInput } from "../src/review/builds.js";
import type { BuildSummary } from "../src/review/ledger.js";
import type { Track } from "../src/review/tracks.js";

const BUILD = "20260110-120000-answer-clears-question";
const FM_STATUS = join(import.meta.dirname, "../../foreman/bin/fm_status.py");
const QUOTE = "> Answer clears question — Zali asks: Keep the old card style?";

function desk() {
  const changes: string[] = [];
  const d = new ForemanMessages({
    root: mkdtempSync(join(tmpdir(), "fm-answer-")),
    deps: { postAsAgent: () => {}, onBuildChange: (b) => changes.push(b), now: () => new Date() },
  });
  return { desk: d, changes };
}

let seq = 0;
const rec = (kind: string, at: string, extra: Record<string, unknown> = {}) => ({
  v: 1, id: `e-test-${++seq}`, build: BUILD, kind, finished: "Built the read", now: "Wiring the panel", source: "executor", at, ...extra,
});
const ask = (at: string, question = "Keep the old card style?") => rec("needs_operator", at, { question });

/** What build_answered.sh posts: fm_status.py make --source michael --kind progress, finished fixed, now = his line. */
const answeredRecord = (line: string, at: string) => rec("progress", at, { source: "michael", id: `m-test-${++seq}`, finished: "The owner answered the question.", now: line });

function card(d: ForemanMessages) {
  const run: BuildSummary = { id: BUILD, name: "answer-clears-question", agent: "zali", created: new Date("2026-10-19T12:00:00Z"), state: "running", stateAt: null, lastEventAt: new Date("2026-10-19T20:00:00Z"), stateDetail: null, superseded: null, startedAt: new Date("2026-10-19T19:58:00Z") };
  const track: Track = { id: `bld-${BUILD}`, title: "answer-clears-question", order: null, state: "running", done: "", left: "", builds: [BUILD], source: "build", created: "2026-10-19T12:00:00.000Z", updated: "2026-10-19T12:00:00.000Z", missing_from_source: false, closed_at: null, closed_how: null };
  const input: BuildsInput = { now: new Date("2026-10-19T21:00:00Z"), tz: "America/New_York", tracks: [track], runs: [run], timelines: new Map([[BUILD, d.timeline.read(BUILD)]]), reviewItems: [] };
  return Object.values(deriveBuildsView(input).sections).flat()[0]!;
}

/** Seed an ask; returns its record id. */
function asked(d: ForemanMessages, at: string, question?: string): string {
  const r = ask(at, question);
  d.ingest(r, { userId: "omer" });
  return r.id;
}
const answer = (record: string, added: string, build = BUILD): AppAnswer => ({ build, record, added });
const deps = (d: ForemanMessages, run: BuildAnswerDeps["run"], log: (m: string) => void = () => {}): BuildAnswerDeps => ({
  read: (b) => d.timeline.read(b),
  guard: (b, r, l) => d.guardAnswer(b, r, l),
  run,
  log,
});

/** The writer, in-process: what the script does end to end (make → POST /foreman/status → ingest). */
function writer(d: ForemanMessages, calls: Array<[string, string]>, at = "2026-10-19T20:30:00Z"): BuildAnswerDeps["run"] {
  return async (build, line) => {
    calls.push([build, line]);
    const out = d.ingest(answeredRecord(line, at), { userId: "omer" });
    return { ok: out.ok, detail: out.ok ? "recorded" : out.errors.join("; ") };
  };
}

describe("answerLine — his text as one plain line", () => {
  it("drops the quote and folds the rest to one line; quote alone is no answer", () => {
    assert.equal(answerLine(`${QUOTE}\n\nYes, keep it.\nAnd ship it Friday.`), "Yes, keep it. And ship it Friday.");
    assert.equal(answerLine(`${QUOTE}\n\n`), null);
    assert.equal(answerLine("   \n\t"), null);
  });

  it("cuts a long answer at a word under the 200-character cap, with an ellipsis", () => {
    const long = `${QUOTE}\n\n${"Keep the old style on every card for now ".repeat(12)}`;
    const line = answerLine(long)!;
    assert.ok([...line].length <= 200, `${[...line].length} characters`);
    assert.ok(line.endsWith("…"));
    assert.match(line, /^Keep the old style/);
    assert.ok(!/\s…$/.test(line));
  });

  it("strips what the rails ban — brackets, markup, paths, links, ids — and keeps the sentence", () => {
    const line = answerLine("Yes (keep it) — see https://example.com and /srv/home/x, not F-9 or 75730f0. **Go**")!;
    assert.deepEqual(railHits(line), []);
    assert.equal(line, "Yes keep it — see and not or Go");
    assert.equal(answerLine("https://example.com/a"), ANSWER_FALLBACK);
    assert.equal(answerLine("Fine, no reply needed"), ANSWER_FALLBACK, "a phrase the rails ban falls back, never posts");
  });

  it("every line it makes passes fm_status.py's own rails", { skip: !existsSync(FM_STATUS) }, () => {
    const samples = [
      `${QUOTE}\n\nYes.`,
      "line one\nline two\r\nline three\u2028four",
      "tabs\tand\u00a0odd   spaces",
      "x".repeat(500),
      `${"word ".repeat(80)}`,
      "C:\\path\\thing | pipe `code` #tag <b>",
      "ok $HOME and ${X} and build 20260110-120000",
      "relative a/b/c and foo/bar.ts, G1 gate set",
      "émoji 🚗 and Hebrew ברוך השם, all fine",
    ];
    const lines = samples.map((s) => answerLine(s)!);
    const py = `import sys, json; sys.path.insert(0, sys.argv[1]); import fm_status as f
print(json.dumps([f.line_errors(f.normalize_line(l), f.CAP_LINE) for l in json.loads(sys.argv[2])]))`;
    const errs = JSON.parse(execFileSync("python3", ["-B", "-c", py, join(FM_STATUS, ".."), JSON.stringify(lines)], { encoding: "utf8" }));
    assert.deepEqual(errs, lines.map(() => []), JSON.stringify(lines));
  });
});

describe("parseAnswers — what a send may name", () => {
  it("keeps well-formed answers, one per run, at most the cap; counts the rest", () => {
    const ok = { build: BUILD, record: "e-test-x1", added: "Yes." };
    let p = parseAnswers([ok, ok, { build: "bld-x", record: "e-1234", added: "y" }, { build: BUILD.replace("question", "q2"), record: "bad id!", added: "y" }, "nope", 7]);
    assert.deepEqual(p.answers, [ok]);
    assert.equal(p.malformed, 5);
    assert.equal(p.overCap, 0);
    p = parseAnswers(Array.from({ length: 7 }, (_, i) => ({ build: `20260110-12000${i}-b`, record: `e-rec-${i}`, added: "Yes." })));
    assert.equal(p.answers.length, MAX_ANSWERS);
    assert.equal(p.overCap, 2);
    assert.deepEqual(parseAnswers("nope"), { answers: [], malformed: 0, overCap: 0 });
  });

  it("P3: the app and the gateway share one cap", () => {
    assert.equal(APP_MAX_ANSWERS, MAX_ANSWERS);
  });
});

describe("the clear path", () => {
  it("a sent answer posts the later record: the card stops asking and the app is told", async () => {
    const { desk: d, changes } = desk();
    d.ingest(rec("progress", "2026-10-19T20:00:00Z"), { userId: "omer" });
    const q = asked(d, "2026-10-19T20:10:00Z");
    let c = card(d);
    assert.equal(c.kicker, "question");
    assert.equal(c.ask, "Keep the old card style?");
    assert.equal(c.ask_build, BUILD);
    assert.equal(c.ask_record, q);
    changes.length = 0;

    const calls: Array<[string, string]> = [];
    const out = await recordBuildAnswers(deps(d, writer(d, calls)), [answer(q, "Yes, keep it.")], `${QUOTE}\n\nYes, keep it.`);
    assert.deepEqual(out.map((o) => o.result), ["answered"]);
    assert.deepEqual(calls, [[BUILD, "Yes, keep it."]]);
    c = card(d);
    assert.equal(c.ask, null);
    assert.equal(c.ask_record, null);
    assert.notEqual(c.kicker, "question");
    assert.deepEqual(c.now, { text: "Yes, keep it.", at: "2026-10-19T20:30:00Z" });
    assert.deepEqual(changes, [BUILD], "the answering progress rings the app's change signal");
    assert.equal(hasOpenQuestion(d.timeline.read(BUILD)), false);
  });

  it("an ordinary progress (no open question) stays quiet, as before", () => {
    const { desk: d, changes } = desk();
    d.ingest(rec("progress", "2026-10-19T20:00:00Z"), { userId: "omer" });
    d.ingest(rec("progress", "2026-10-19T20:05:00Z"), { userId: "omer" });
    assert.deepEqual(changes, []);
  });

  it("nothing added, or a question already answered: nothing is posted", async () => {
    const { desk: d } = desk();
    const q = asked(d, "2026-10-19T20:10:00Z");
    const calls: Array<[string, string]> = [];
    const dd = deps(d, writer(d, calls));
    assert.deepEqual((await recordBuildAnswers(dd, [answer(q, "")], `${QUOTE}\n\n`)).map((o) => o.result), ["no-answer"]);
    assert.deepEqual((await recordBuildAnswers(dd, [answer(q, QUOTE)], `${QUOTE}\n\n`)).map((o) => o.result), ["no-answer"], "a quote is never an answer");
    assert.equal(card(d).ask, "Keep the old card style?");
    await recordBuildAnswers(dd, [answer(q, "Yes.")], "Yes.");
    assert.deepEqual((await recordBuildAnswers(dd, [answer(q, "Yes, again.")], "Yes, again.")).map((o) => o.result), ["not-asking"]);
    assert.equal(calls.length, 1, "a second send never stacks a second answered record");
  });

  it("P2a: an answer to an older question never clears a newer one", async () => {
    const { desk: d } = desk();
    const older = asked(d, "2026-10-19T20:10:00Z");
    asked(d, "2026-10-19T20:20:00Z", "Ship the dark mode too?");
    const calls: Array<[string, string]> = [];
    const logs: string[] = [];
    const out = await recordBuildAnswers(deps(d, writer(d, calls), (m) => logs.push(m)), [answer(older, "Yes, keep it.")], `${QUOTE}\n\nYes, keep it.`);
    assert.deepEqual(out.map((o) => o.result), ["not-asking"]);
    assert.equal(calls.length, 0);
    assert.equal(card(d).ask, "Ship the dark mode too?");
    assert.match(logs.join("\n"), /no longer the newest record \(a newer question\)/);
  });

  it("P2a: a newer question that lands while the script runs makes the desk refuse the answered record", async () => {
    const { desk: d } = desk();
    const q = asked(d, "2026-10-19T20:10:00Z");
    const write = writer(d, [], "2026-10-19T20:30:00Z");
    const racing: BuildAnswerDeps["run"] = async (b, l) => {
      asked(d, "2026-10-19T20:25:00Z", "Ship the dark mode too?"); // lands between the check and the post
      return write(b, l);
    };
    const logs: string[] = [];
    const out = await recordBuildAnswers(deps(d, racing, (m) => logs.push(m)), [answer(q, "Yes.")], "Yes.");
    assert.deepEqual(out.map((o) => o.result), ["failed"]);
    assert.match(out[0].detail ?? "", /no longer the build's newest record/);
    const c = card(d);
    assert.equal(c.kicker, "question");
    assert.equal(c.ask, "Ship the dark mode too?");
    assert.equal(openQuestionId(d.timeline.read(BUILD)), c.ask_record);
    // The guard is released: Michael answering by hand (no guard) passes as before.
    assert.ok(d.ingest(answeredRecord("He said yes on the phone.", "2026-10-19T20:40:00Z"), { userId: "omer" }).ok);
    assert.equal(card(d).ask, null);
  });

  it("P2b: words that are not in the sent message never ride", async () => {
    const { desk: d } = desk();
    const q = asked(d, "2026-10-19T20:10:00Z");
    const calls: Array<[string, string]> = [];
    const logs: string[] = [];
    const out = await recordBuildAnswers(deps(d, writer(d, calls), (m) => logs.push(m)), [answer(q, "Delete everything.")], `${QUOTE}\n\nYes.`);
    assert.deepEqual(out.map((o) => o.result), ["not-in-message"]);
    assert.equal(calls.length, 0);
    assert.equal(card(d).ask, "Keep the old card style?");
    assert.match(logs.join("\n"), /not in the message sent/);
  });

  it("two sends close together write one record", async () => {
    const { desk: d } = desk();
    const q = asked(d, "2026-10-19T20:10:00Z");
    const calls: Array<[string, string]> = [];
    const write = writer(d, calls);
    const slow: BuildAnswerDeps["run"] = async (b, l) => (await new Promise((r) => setTimeout(r, 20)), write(b, l));
    const [a, b] = await Promise.all([recordBuildAnswers(deps(d, slow), [answer(q, "Yes.")], "Yes."), recordBuildAnswers(deps(d, slow), [answer(q, "Yes.")], "Yes.")]);
    assert.deepEqual([a[0].result, b[0].result], ["answered", "in-flight"]);
    assert.equal(calls.length, 1);
  });

  it("an answer to a newer question runs while the older one is still being written, and only the newer clears", async () => {
    const { desk: d } = desk();
    const q1 = asked(d, "2026-10-19T20:10:00Z");
    const write = writer(d, [], "2026-10-19T20:30:00Z");
    let q2 = "";
    let releaseQ1!: () => void;
    const q1Running = new Promise<void>((r) => (releaseQ1 = r));
    const slowQ1: BuildAnswerDeps["run"] = async (b, l) => {
      q2 = asked(d, "2026-10-19T20:20:00Z", "Ship the dark mode too?"); // Q2 lands while Q1's writer runs
      await q1Running;
      return write(b, l);
    };
    const first = recordBuildAnswers(deps(d, slowQ1), [answer(q1, "Yes to the old style.")], "Yes to the old style.");
    await new Promise((r) => setTimeout(r, 10));
    const second = await recordBuildAnswers(deps(d, writer(d, [], "2026-10-19T20:31:00Z")), [answer(q2, "No dark mode.")], "No dark mode.");
    assert.deepEqual(second.map((o) => o.result), ["answered"], "not held back as in-flight");
    releaseQ1();
    const out1 = await first;
    assert.deepEqual(out1.map((o) => o.result), ["failed"], "the older answer, landing late, is refused");
    const c = card(d);
    assert.equal(c.ask, null);
    assert.deepEqual(c.now?.text, "No dark mode.", "the card says the newer answer, not the stale one");
  });

  it("a writer that never exits keeps its guard — a late post can never clear a newer question", async () => {
    const { desk: d } = desk();
    const q = asked(d, "2026-10-19T20:10:00Z");
    const logs: string[] = [];
    const out = await recordBuildAnswers(deps(d, async () => ({ ok: false, detail: "timed out", gone: false }), (m) => logs.push(m)), [answer(q, "Yes.")], "Yes.");
    assert.deepEqual(out.map((o) => o.result), ["failed"]);
    assert.match(logs.join("\n"), /did not exit — its guard stays held/);
    asked(d, "2026-10-19T20:40:00Z", "Ship the dark mode too?");
    const late = d.ingest(answeredRecord("Yes.", "2026-10-19T20:45:00Z"), { userId: "omer" });
    assert.equal(late.ok, false, "the straggler's record is refused");
    assert.equal(card(d).ask, "Ship the dark mode too?");
  });

  it("a failed post leaves the card asking and is logged", async () => {
    const { desk: d } = desk();
    const q = asked(d, "2026-10-19T20:10:00Z");
    const logs: string[] = [];
    const failing = deps(d, async () => ({ ok: false, detail: "ERROR: not recorded (rc=1)" }), (m) => logs.push(m));
    const out = await recordBuildAnswers(failing, [answer(q, "Yes.")], "Yes.");
    assert.deepEqual(out.map((o) => o.result), ["failed"]);
    assert.equal(card(d).ask, "Keep the old card style?");
    assert.match(logs.join("\n"), /NOT recorded — the card keeps asking: ERROR: not recorded/);
    const throwing = { ...failing, run: async () => { throw new Error("spawn ENOENT"); } };
    assert.deepEqual((await recordBuildAnswers(throwing, [answer(q, "Yes.")], "Yes.")).map((o) => o.result), ["failed"], "a throw is caught, never reaches the send");
    assert.match(logs.at(-1)!, /spawn ENOENT/);
  });

  it("a newer question after his answer shows as a fresh question", async () => {
    const { desk: d } = desk();
    const q = asked(d, "2026-10-19T20:10:00Z");
    await recordBuildAnswers(deps(d, writer(d, [])), [answer(q, "Yes.")], "Yes.");
    assert.equal(card(d).ask, null);
    const q2 = asked(d, "2026-10-19T20:40:00Z", "Ship the dark mode too?");
    const c = card(d);
    assert.equal(c.kicker, "question");
    assert.equal(c.ask, "Ship the dark mode too?");
    assert.equal(c.ask_build, BUILD);
    assert.equal(c.ask_record, q2);
  });

  it("the record fm_status.py make builds for build_answered.sh clears the card", { skip: !existsSync(FM_STATUS) }, () => {
    const { desk: d } = desk();
    d.ingest(ask(new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/, "Z")), { userId: "omer" });
    const line = answerLine(`Yes, keep it — and long answers get cut ${"sensibly ".repeat(30)}`)!;
    const made = JSON.parse(execFileSync("python3", ["-B", FM_STATUS, "make", "--build", BUILD, "--source", "michael", "--kind", "progress", "--finished", "The owner answered the question.", "--now", line, "--title", "answer-clears-question"], { encoding: "utf8" }));
    const out = d.ingest(made, { userId: "omer" });
    assert.ok(out.ok);
    assert.deepEqual(out.textErrors, {}, "his line passes the gateway's rails too");
    assert.equal(card(d).ask, null);
  });
});

describe("runWriter — the writer's own process group", () => {
  const dir = mkdtempSync(join(tmpdir(), "fm-answer-writer-"));
  const script = (name: string, body: string) => {
    const f = join(dir, name);
    writeFileSync(f, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(f, 0o755);
    return f;
  };

  it("a normal run passes its words back", async () => {
    const r = await runWriter(script("ok.sh", 'echo "recorded: $1 $2"'), [BUILD, "Yes."], { timeoutMs: 5000, env: process.env });
    assert.deepEqual(r, { ok: true, detail: `recorded: ${BUILD} Yes.`, gone: true });
  });

  it("a timeout kills the whole group — a child that would post later never does — and settles only once it is gone", async () => {
    const posted = join(dir, "late-post.txt");
    // The script's own child (like its command-substitution python) outlives the shell's wait.
    const f = script("hang.sh", `( sleep 1; echo late > ${JSON.stringify(posted)} ) &\nsleep 30`);
    const t0 = Date.now();
    const r = await runWriter(f, [BUILD, "Yes."], { timeoutMs: 300, env: process.env });
    assert.equal(r.ok, false);
    assert.equal(r.gone, true);
    assert.match(r.detail, /timed out after 300 ms, process group killed/);
    assert.ok(Date.now() - t0 < 3000);
    await new Promise((res) => setTimeout(res, 1500));
    assert.equal(existsSync(posted), false, "the straggler died with its group");
  });

  it("a straggler left behind after a normal exit is killed too", async () => {
    const posted = join(dir, "straggler.txt");
    const f = script("leave.sh", `( sleep 1; echo late > ${JSON.stringify(posted)} ) >/dev/null 2>&1 &\necho "recorded: ok"`);
    const r = await runWriter(f, [BUILD, "Yes."], { timeoutMs: 5000, env: process.env });
    assert.equal(r.ok, true);
    assert.equal(r.gone, true);
    await new Promise((res) => setTimeout(res, 1500));
    assert.equal(existsSync(posted), false);
  });

  it("a writer that cannot start fails, never throws", async () => {
    const r = await runWriter(join(dir, "missing.sh"), [BUILD, "Yes."], { timeoutMs: 1000, env: process.env });
    assert.equal(r.ok, false);
    assert.match(r.detail, /ENOENT/);
  });
});

describe("the /app/send hook", () => {
  it("runs the writer with the run id and his added words against this gateway's port; Michael's thread + admin only; over-cap is logged", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fm-answer-hook-"));
    const log = join(dir, "calls.txt");
    const script = join(dir, "build_answered.sh");
    writeFileSync(script, `#!/usr/bin/env bash\nprintf '%s|%s|%s\\n' "$1" "$2" "$GATEWAY_URL" >> ${JSON.stringify(log)}\necho "recorded: ok"\n`);
    chmodSync(script, 0o755);
    process.env.FOREMAN_MESSAGES_STATE_DIR = join(dir, "state");
    process.env.FOREMAN_ANSWERED_SCRIPT = script;
    const { installForemanMessages, recordAppAnswers } = await import("../src/foreman-messages/index.js");
    const installed = installForemanMessages(new Hono(), [], { port: 18999 } as never, () => null)!;
    // Seeded straight onto the timeline: an ingested ask would post to Omer's chat (live users file).
    const q = ask("2026-10-19T20:10:00Z");
    installed.timeline.append(BUILD, { ts: "2026-10-19T20:10:00Z", type: "record", record: q as never, chat: false, rendered: null, dedupedBy: null, textErrors: {} });

    const omer = { userId: "omer", admin: true };
    const sent = `${QUOTE}\n\nYes, keep it.\nThanks.`;
    const ans = [{ build: BUILD, record: q.id, added: "Yes, keep it.\nThanks." }];
    assert.deepEqual(await recordAppAnswers({ userId: "dana", admin: false }, "michael", ans, sent), []);
    assert.deepEqual(await recordAppAnswers(omer, "zali", ans, sent), []);
    assert.deepEqual(await recordAppAnswers(omer, "michael", [BUILD], sent), []);
    assert.equal(existsSync(log), false, "nothing ran for a non-admin, another thread, or a bad shape");

    const out = await recordAppAnswers(omer, "michael", ans, sent);
    assert.deepEqual(out.map((o) => o.result), ["answered"]);
    assert.equal(readFileSync(log, "utf8"), `${BUILD}|Yes, keep it. Thanks.|http://localhost:18999\n`);

    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (m: unknown) => void warned.push(String(m));
    try {
      const many = Array.from({ length: MAX_ANSWERS + 2 }, (_, i) => ({ build: `20260110-12000${i}-b`, record: `e-rec-${i}`, added: "Yes." }));
      await recordAppAnswers(omer, "michael", many, "Yes.");
      await recordAppAnswers(omer, "michael", [{ build: BUILD, record: "bad id!", added: "x" }], "x");
    } finally {
      console.warn = warn;
    }
    assert.ok(warned.some((m) => /2 answer link\(s\) over the cap of 5 not recorded/.test(m)), warned.join("\n"));
    assert.ok(warned.some((m) => /1 malformed or repeated answer link\(s\) ignored/.test(m)), warned.join("\n"));

    writeFileSync(script, "#!/usr/bin/env bash\necho 'ERROR: not recorded (rc=7)' >&2\nexit 1\n");
    const failed = await recordAppAnswers(omer, "michael", ans, sent);
    assert.equal(failed[0].result, "failed");
    assert.match(failed[0].detail ?? "", /not recorded \(rc=7\)/);
    delete process.env.FOREMAN_ANSWERED_SCRIPT;
    delete process.env.FOREMAN_MESSAGES_STATE_DIR;
  });
});
