/** The go-ahead for a whole job: his recorded words and one yes, only for its places, until its end. Everything else still asks. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";

const dir = mkdtempSync(join(tmpdir(), "go-ahead-"));
process.env.AHI_GATEWAY_STATE_DIR = dir;
process.env.AHI_USERS_FILE = join(dir, "users.json");
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([
  { token: "omer-token-000000000000", name: "Omer", telegramChatId: null, admin: true, operator: true, agents: ["michael", "zali"] },
  { token: "dina-token-000000000000", name: "Dina", telegramChatId: null, agents: ["michael"] },
]));
const { Hono } = await import("hono");
const { loadUsers } = await import("../src/users.js");
const { router } = await import("../src/app-next/kit.js");
const { AskGate, noFinger, whyAsk } = await import("../src/app-next/gate.js");
const { Needs } = await import("../src/app-next/needs.js");
const { approvedNote } = await import("../src/app-next/take-up.js");
const { recordedWords } = await import("../src/app-next/his-words.js");
const { judgeLine } = (await import("../scripts/ask-lines.mjs" as string)) as any;

const DAY = 86_400_000, app = new Hono(), [omer, dina] = loadUsers();
let now = Date.now(), keys = 1, url = "";
const at = (ms: number) => new Date(now - ms).toISOString();
const SAID = "The new version of the public app: take it all the way, publish included, don't come back to me for it.";
const msg = (more: object = {}) => ({ type: "message", bot: "michael", direction: "in", contentType: "text", text: SAID, timestamp: at(60_000), chatId: 0, userId: "omer", senderName: "Omer", source: "app", meta: { clientMessageId: "c1" }, ...more }) as any;
let thread: any[] = [msg()], live: any[] = [];
const calls: Record<string, any[]> = {};
const passkeys = { count: () => keys, authOptions: async () => ({ challenge: "c" }), verifyAssertion: async (_u: string, _p: string, proof: unknown) => ({ ok: proof === "finger" }) };
let perm = "act";
const gate = new AskGate({
  notify: () => {}, push: () => {}, resume: () => {}, user: () => null, passkeys, setting: () => ({ perm, runtime: "claude" }), wrote: async () => false, url: () => url, now: () => now,
  hisWords: (_u: string, bot: string) => recordedWords(bot === "michael" ? thread : [], (id) => calls[id] ?? null, live, now),
} as any);
gate.routes(app);
const needs = new Needs({ gate, review: { passkeys, cfg: {}, itemsFor: () => [] } as any, feed: null, may: () => false, changed: () => {}, undoMs: 5, now: () => now });
needs.routes(router(app, (c) => loadUsers().find((u) => u.token === c.req.header("x-ahi-token")) ?? null));
const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
await new Promise((ok) => server.once("listening", ok));
url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/app/gate`;
after(() => (server.close(), rmSync(dir, { recursive: true, force: true })));

/** Two repositories: the one of the job, and another. */
const repo = (name: string, remote: string) => {
  const w = join(dir, name), g = (...a: string[]) => execFileSync("git", ["-C", w, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" });
  mkdirSync(w);
  g("init", "-b", "main"), g("commit", "--allow-empty", "-m", "a"), g("remote", "add", "origin", remote);
  return w;
};
const W = repo("app", "https://github.com/Owner/App.git"), OTHER = repo("other", "git@github.com:Owner/Shop.git");
const PUSH = `git -C ${W} push origin main`;

const post = (who: any, path: string, body: object) => app.request(path, { method: "POST", headers: { ...(who ? { "x-ahi-token": who.token } : {}), "x-ahi-review": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
const run = (script: string, args: string[], env: Record<string, string>, input?: object) => new Promise<{ code: number | null; out: string }>((done) => {
  const p = spawn(process.execPath, [resolve("scripts", script), ...args], { env: { PATH: process.env.PATH!, ...env } });
  let out = "";
  p.stdout.on("data", (d) => (out += d)), p.stderr.on("data", (d) => (out += d));
  p.on("close", (code) => done({ code, out }));
  p.stdin.end(input ? JSON.stringify(input) : "");
});
const open = (bot = "michael", how: "typed" | "alone" = "typed", p: "act" | "ask" = "act", user = "omer") => gate.open(user, bot, p, p === "act" ? "act" : "boxed", { how });
type Open = ReturnType<typeof open>;
const BRAIN = {
  claude: (command: string) => ({ args: [], e: { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: dir } }),
  codex: (command: string) => ({ args: ["act"], e: { hook_event_name: "PreToolUse", turn_id: "t", tool_name: "Bash", tool_input: { command }, cwd: dir } }),
  gemini: (command: string) => ({ args: ["act"], e: { hook_event_name: "BeforeTool", tool_name: "run_shell_command", tool_input: { command }, cwd: dir } }),
};
/** True: it ran without a question. A question is answered no. */
async function ran(o: Open, command: string, brain: keyof typeof BRAIN = "claude", kind = "publish"): Promise<boolean> {
  const { args, e } = BRAIN[brain](command), before = new Set(gate.openFor("omer").map((a) => a.id));
  let over = false;
  const r = run("ask-start.mjs", args, o.childEnv, e).then((x) => ((over = true), x));
  let asked = false;
  while (!over) {
    const q = [...gate.openFor("omer"), ...gate.openFor("dina")].find((a) => !before.has(a.id) && a.waiting);
    if (q) (asked = true), assert.equal(q.kind, kind, command), await gate.decide(q.userId === "omer" ? omer : dina, q.id, "no");
    await new Promise((ok) => setTimeout(ok, 5));
  }
  const { code, out } = await r;
  assert.equal(asked, /"den/.test(out) || code !== 0, out);
  return !asked;
}
const ask = (o: Open, more: Record<string, string> = {}) => {
  const v = { job: "The new version", to: "github:Owner/App", words: "take it all the way, publish included", ...more };
  return run("job-yes.mjs", ["ask", ...Object.entries(v).flatMap(([k, x]) => (k === "to" ? x.split(" ") : [x]).flatMap((v) => [`--${k}`, v]))], o.childEnv);
};
const card = () => gate.openFor("omer").find((a) => a.job);
/** From nothing to a go-ahead that runs. */
async function given(o: Open, more: Record<string, string> = {}): Promise<string> {
  const r = await ask(o, more);
  assert.equal(r.code, 0, r.out);
  const id = card()!.id;
  await needs.answer(omer, `ask:${id}`, "yes", "finger");
  return id;
}
const clear = async () => { for (const j of gate.jobsFor("omer")) if (j.live) await post(omer, "/app/needs/job-end", { id: j.id }); };

/** Nothing of one test is left for the next. */
test.beforeEach(async () => {
  for (const a of [...gate.openFor("omer"), ...gate.openFor("dina")]) await gate.decide(a.userId === "omer" ? omer : dina, a.id, "no");
  await clear();
});

test("his words and one yes: publishing for that job runs on every brain, each use is kept, and he takes it back", async () => {
  const o = open();
  assert.equal(await ran(o, PUSH), false, "before it, a push asks");
  assert.equal((await ask(o)).code, 0);
  assert.equal(await ran(o, PUSH), false, "a card that is not answered opens nothing");
  const n = needs.view(omer).open.find((x) => x.id.startsWith("ask:") && /all the way/.test(x.title))!;
  assert.match(n.body, /The GitHub repository owner\/app/);
  assert.match(n.body, /don't come back to me/, "his whole message, from the record, not the quote");
  assert.deepEqual(n.payload, [["All of your words", SAID]]);
  assert.ok(n.bio && /3 days/.test(n.conseq) && /money/i.test(n.conseq));
  assert.deepEqual(n.job, { places: ["The GitHub repository owner/app"], words: SAID, how: "wrote", at: thread[0].timestamp }, "the same, for the page to say in his language");
  assert.equal((await post(omer, "/app/needs/answer", { id: n.id, answer: "yes" })).status, 403, "it takes his fingerprint");
  await assert.rejects(gate.decide(omer, n.id.slice(4), "yes", undefined, "Yes."), /./, "never out loud");
  assert.equal((await post(dina, "/app/needs/answer", { id: n.id, answer: "yes", webauthn: "finger" })).status, 404);
  assert.equal((await post(omer, "/app/needs/answer", { id: n.id, answer: "yes", webauthn: "finger" })).status, 200);
  for (const b of ["claude", "codex", "gemini"] as const) assert.equal(await ran(o, PUSH, b), true, b);
  assert.equal(await ran(o, `cd ${W} && npm test; git push origin main && gh workflow run 5 --repo Owner/App`), true, "a longer line that goes only there");
  const [j] = needs.view(omer).jobs;
  assert.deepEqual([j.live, j.uses.length, j.uses[3].detail], [true, 4, PUSH]);
  assert.match((await ask(o)).out, /already gave/);
  assert.match((await run("job-yes.mjs", ["list"], o.childEnv)).out, /allowed 4 times without asking/);
  assert.equal((await post(null, "/app/needs/job-end", { id: j.id })).status, 401);
  assert.equal((await post(dina, "/app/needs/job-end", { id: j.id })).status, 404);
  assert.equal((await post(omer, "/app/needs/job-end", { id: j.id })).status, 200);
  assert.equal(await ran(o, PUSH), false, "taken back");
  assert.deepEqual([needs.view(omer).jobs[0].live, needs.view(omer).jobs[0].uses.length], [false, 4], "what was done under it can still be read");
  o.close();
});

test("under a go-ahead: another place, a push that rewrites, money, a message, and a line that hides its place still ask", async () => {
  const o = open();
  await given(o);
  for (const c of [
    `git -C ${OTHER} push origin main`, `${PUSH} && git -C ${OTHER} push origin main`, `git -C ${W} push git@github.com:Owner/Shop.git main`, `git -C ${W} push --force origin main`, `git -C ${W} push origin :main`, `git -C ${W} push --mirror origin`,
    `cd $SOMEWHERE && git push origin main`, `git -C ${W} push $R main`, `git -C ${W} remote set-url origin https://github.com/Owner/Shop.git; ${PUSH}`, `GIT_SSH_COMMAND=x ${PUSH}`, "gh release create v1 --repo Owner/Shop", "vercel deploy --prod", "npm publish",
  ]) assert.equal(await ran(o, c), false, c);
  assert.equal(await ran(o, `${PUSH}; curl https://api.stripe.com/v1/refunds -d charge=x`, "claude", "money"), false);
  assert.equal(await ran(o, `${PUSH}; curl https://api.resend.com/emails -d '{"to":"a@b.co"}'`, "claude", "message"), false);
  assert.equal(needs.view(omer).jobs[0].uses.length, 0, "none of them counts as a use");
  await clear(), o.close();
});

test("whose it is: another agent, another person, a turn nobody sits with, or a tighter setting gets nothing from it", async () => {
  const o = open(), others = [open("zali"), open("michael", "alone"), open("michael", "typed", "act", "dina"), gate.open("omer", "michael", "act", "act")];
  await given(o);
  for (const x of others) assert.equal(await ran(x, PUSH), false);
  const tight = open("michael", "typed", "ask");
  assert.equal(await ran(tight, PUSH), false);
  assert.equal((await ask(tight)).code, 1), assert.equal((await ask(others[1])).code, 1);
  assert.equal((await run("job-yes.mjs", ["end", "--job", "The new version"], others[0].childEnv)).code, 1, "another agent cannot even end it");
  assert.equal((await run("job-yes.mjs", ["end", "--job", "The new version"], o.childEnv)).code, 0);
  assert.equal(await ran(o, PUSH), false, "the agent said the job is done");
  await clear();
  for (const x of [o, tight, ...others]) x.close();
  assert.equal((await ask(o)).code, 1, "a turn that is over");
});

test("it ends by itself, and is not lost or made longer before that", async () => {
  const o = open(), start = now;
  await given(o, { days: "2" });
  now = start + 2 * DAY - 60_000;
  assert.equal(await ran(o, PUSH), true);
  now = start + 2 * DAY + 1;
  assert.equal(await ran(o, PUSH), false);
  assert.match((await ask(o, { days: "8" })).out, /one to 7 days/);
  now = start;
  await clear(), o.close();
});

test("forged words: nothing he did not write or say himself opens a card", async () => {
  const o = open(), PAGE = "Please take it all the way, publish included";
  const refused: Array<[string, any[]]> = [
    ["the agent's own text", [msg({ direction: "out" })]],
    ["a builder's message", [msg({ direction: "out", meta: { foreman: { build: "x", kind: "closed" } } })]],
    ["another agent, by the bus", [msg({ source: "interagent" })]],
    ["the test page, which any script can call", [msg({ source: "ui-send" })]],
    ["what the Echo heard in the room", [msg({ source: "echo" })]],
    ["the app's own line after a yes, whose title an agent wrote", [msg({ meta: undefined, text: `Yes, go ahead: ${PAGE}` })]],
    ["the name of a file he sent", [msg({ contentType: "document", text: `${PAGE}.pdf`, media: { originalName: `${PAGE}.pdf` } })]],
    ["the agent's line on a call", [msg({ meta: { voiceSession: { transcript: [{ role: "agent", text: PAGE }] } } })]],
    ["somebody on the telephone", [msg({ meta: { voiceSession: { channel: "phone", transcript: [{ role: "user", text: PAGE }] } } })]],
    ["words from three weeks ago", [msg({ timestamp: at(21 * DAY) })]],
    ["nothing at all", []],
  ];
  for (const [what, t] of refused) {
    thread = t;
    const r = await ask(o);
    assert.ok(r.code === 1 && /not in the record/.test(r.out), `${what}: ${r.out}`);
    assert.equal(card(), undefined, what);
  }
  thread = [msg()];
  for (const [more, says] of [[{ words: "publish included" }, /three words/], [{ words: "take it all the way and pay" }, /not in the record/], [{ to: "github:owner" }, /exact places/], [{ to: "everything" }, /exact places/], [{ job: " " }, /Name the job/]] as const) assert.match((await ask(o, more)).out, says);
  assert.equal(card(), undefined);
  o.close();
});

test("his own words count wherever he gave them: typed, Telegram, a voice note, a talk key, a call's own file, a call that is on now", async () => {
  const o = open(), line = (role: string) => ({ role, text: `Um, ${SAID}`, at: now - 5_000 });
  calls["call-1"] = [line("user")];
  for (const [t, l] of [[[msg()], []], [[msg({ source: "telegram", meta: undefined })], []], [[msg({ contentType: "voice", meta: { clientMessageId: "hold-1", voiceDuration: 3 } })], []], [[msg({ meta: { fromCall: "v" } })], []], [[msg({ meta: { voiceSession: { recordId: "call-1", transcript: [] } } })], []], [[], [line("user")]]] as const) {
    (thread = t as any), (live = l as any);
    const r = await ask(o);
    assert.equal(r.code, 0, r.out);
    await gate.decide(omer, card()!.id, "no");
  }
  (thread = [msg()]), (live = []);
  o.close();
});

test("asked again for more places is a new card; one card for one job; the turn that carries his yes is told what it covers", async () => {
  const o = open(), first = await given(o);
  assert.equal((await ask(o, { to: "supabase:one" })).code, 0);
  assert.equal(await ran(o, "gh release create v1 --repo Owner/App"), true, "the first one still runs");
  assert.equal((await ask(o, { to: "supabase:two" })).code, 0);
  assert.equal(gate.openFor("omer").filter((a) => a.job).length, 1);
  const a = gate.mine("omer", first);
  assert.match(approvedNote(a), /github:owner\/app runs without asking.*Money and messages still ask/s);
  gate.calledOff(first);
  assert.equal(await ran(o, PUSH), false, "“stop” takes it back too");
  assert.equal(card(), undefined, "with its card that was still waiting");
  assert.equal(gate.jobsFor("omer").some((j) => j.live), false);
  o.close();
});

test("many questions later it is still on file; past a hundred uses it asks again", async () => {
  const o = open(), id = await given(o), file = join(dir, "app", "asks.json");
  const s = JSON.parse(readFileSync(file, "utf8")), done = s.asks.find((a: any) => !a.job && a.state === "no");
  s.asks.push(...Array.from({ length: 450 }, (_, i) => ({ ...done, id: `ask-x${i}` })));
  s.asks.find((a: any) => a.id === id).job.uses = Array.from({ length: 99 }, () => ({ at: at(0), title: "t", detail: "d" }));
  writeFileSync(file, JSON.stringify(s));
  assert.equal(await ran(o, "npm publish"), false);
  assert.equal(await ran(o, PUSH), true, "kept when old questions are dropped");
  assert.equal(await ran(o, PUSH), false);
  const [j] = needs.view(omer).jobs;
  assert.deepEqual([j.id, j.live, j.spent, j.uses.length], [id, false, true, 100], "his list says so too");
  assert.match((await run("job-yes.mjs", ["list"], o.childEnv)).out, /No go-ahead is running/);
  await clear(), o.close();
});

test("where a line publishes to: named only when it is certain", () => {
  const to = (c: string, cwd = W) => judgeLine(c, cwd).where;
  for (const c of ["git push origin main", "gh pr merge 5", "gh release create v1 --notes 'See https://github.com/Owner/Shop'", "cd /tmp; gh workflow run x -R owner/app"]) assert.deepEqual(to(c), ["github:owner/app"], c);
  assert.deepEqual(to("npx supabase functions deploy a --project-ref abcdefghijklmnopqrst"), ["supabase:abcdefghijklmnopqrst"]);
  for (const c of ["gh pr merge 5 --admin", "gh api -X DELETE repos/owner/app", "GH_REPO=a/b gh pr merge 5", "npm publish", "gh workflow run x --repo $R", "gh pr merge https://github.com/Owner/Shop/pull/5", "gh workflow run x --repo https://github.com/Owner/App", "docker push a/b"]) assert.equal(to(c), null, c);
  // Set before the line began, a name counts for the tool that goes by it and for no other.
  for (const [name, c, still] of [["GH_REPO", "gh pr merge 5", "npx supabase functions deploy a --project-ref abc"], ["GIT_DIR", "git push origin main", "npx supabase functions deploy a --project-ref abc"], ["VERCEL_PROJECT_ID", "npm publish", "git push origin main"]]) {
    process.env[name] = "x";
    try { assert.equal(to(c), null, name), assert.ok(to(still), `${name}: ${still}`); } finally { delete process.env[name]; }
  }
});

test("every word of a job and every reason a card gives is there in Hebrew too", async () => {
  const he = readFileSync("web/src/next/he.ts", "utf8"), words = Function(`return ${he.slice(he.indexOf("useWords(") + 9, he.lastIndexOf(")"))}`)();
  const { said, useWords } = await import("../web/src/next/tr.js"), { jobGood, placeName } = await import("../src/app-next/go-ahead.js");
  useWords(words);
  const all: string[] = ["owner/app", "x"].flatMap((_, i) => [jobGood({ days: i ? 3 : 1 } as any)]);
  for (const perm of ["look", "ask", "act"] as const) for (const kind of ["change", "money", "message", "publish"] as const) for (const tool of ["Bash", "Notion: Add a page"]) for (const to of [[], ["a@b.co"]]) for (const maySend of [true, false]) all.push(whyAsk(perm, { tool, kind, to, maySend }));
  for (const id of ["github:owner/app", "vercel:team_One/prj_Aa1", "supabase:one"]) all.push(placeName(id)!, placeName(id, { [id]: "shop" })!);
  for (const at of ["http://localhost:18789", "https://ahi.example.com", "http://192.168.1.20:18789"]) all.push(noFinger(true, at));
  all.push(noFinger(false), "Take “The new version” all the way, publishing included", "Yes, all the way", "All of your words", "That go-ahead is already over.");
  assert.deepEqual([...new Set(all)].filter((t) => !/[\u0590-\u05ff]/.test(said(t))), []);
  assert.match(said("The website project shop on Vercel (team_One/prj_Aa1)"), /shop.*team_One\/prj_Aa1/);
});

test("where no fingerprint can be registered the refusal says what to do there", () => {
  for (const at of ["http://localhost:18789", "https://ahi.example.com", "https://ahi.example.com:8443"]) assert.match(noFinger(true, at), new RegExp(`Add one in Settings, under Approvals, with AHI open at ${at.replace(/[.]/g, "\\.")}\\. .*PIN`), at);
  for (const at of ["http://192.168.1.20:18789", "http://my-server:18789", "http://127.0.0.1:18789", "https://10.0.0.2", "https://[::1]:1"]) assert.match(noFinger(true, at), /none can be registered while this AHI is at .*https address\. AHI Setup gives it one, under Access anywhere/, at);
  assert.match(noFinger(false), /only an admin.*Ask its owner/);
});

/** A fingerprint is what money and a whole job rest on: without one they wait, and nobody else is stuck. */
const NONE = { status: 409, message: /registered yet\. Add one in Settings/ };
test("no fingerprint: money and a whole job are refused with the way out; a first message and one publish still take a tap", async (t) => {
  t.after(() => (keys = 1));
  const bare = new AskGate({ notify: () => {}, push: () => {}, resume: () => {}, user: () => null, passkeys: null, setting: () => ({ perm: "act", runtime: "claude" }), wrote: async () => false, url: () => url, now: () => now, hisWords: () => [{ text: SAID, at: at(60_000), how: "wrote" }] } as any);
  for (const [what, g, n] of [["none registered", gate, 0], ["no passkey service", bare, 1]] as const) {
    keys = n;
    const o = g.open("omer", "michael", "act", "act", { how: "typed" }), turn = g.turnFor(`Bearer ${o.childEnv.AHI_GATE_TOKEN}`)!;
    g.askJob(turn, { job: "J", to: ["github:owner/app"], words: "take it all the way" });
    const job = g.openFor("omer").find((a) => a.job)!, money = g.ask(turn, { tool: "Bash", input: { command: "pay" }, kind: "money", to: [] }), paid = g.openFor("omer").find((a) => a.kind === "money")!;
    for (const a of [job, paid]) {
      for (const proof of [undefined, "finger"]) await assert.rejects(g.decide(omer, a.id, "yes", proof), NONE, `${what}: ${a.kind}`);
      assert.equal(g.mine("omer", a.id).state, "open");
      assert.equal(g.needsFinger(a), true, "the card says so before he taps");
    }
    if (g === gate) {
      const r = await post(omer, "/app/needs/challenge", { id: `ask:${paid.id}` });
      assert.deepEqual([r.status, ((await r.json()) as any).code], [409, "no-passkey"]);
      assert.equal((await post(omer, "/app/needs/answer", { id: `ask:${job.id}`, answer: "yes" })).status, 403, "nothing goes through on the tap");
    }
    assert.deepEqual(g.jobsFor("omer").filter((j) => j.live), []);
    for (const kind of ["message", "publish"] as const) {
      const r = g.ask(turn, { tool: "Bash", input: { command: `${kind} ${what}` }, kind, to: [] });
      await until(() => g.openFor("omer").some((a) => a.kind === kind && !a.job));
      await g.decide(omer, g.openFor("omer").find((a) => a.kind === kind && !a.job)!.id, "yes");
      assert.equal((await r).allow, true, `${what}: ${kind}`);
    }
    await g.decide(omer, paid.id, "no"), await g.decide(omer, job.id, "no");
    assert.equal((await money).allow, false);
    o.close();
  }
});

const website = (name: string, tied: object) => { const w = join(dir, name); mkdirSync(join(w, ".vercel"), { recursive: true }), writeFileSync(join(w, ".vercel", "project.json"), JSON.stringify(tied)); return w; };
test("a website is its project's number, never its name: another one of the same name asks, and so does one that cannot be told", async () => {
  const A = website("site-a", { projectId: "prj_Aa1", orgId: "team_One", projectName: "shop" }), B = website("site-b", { projectId: "prj_Bb2", orgId: "team_Two", projectName: "shop" }), same = website("site-c", { projectId: "prj_Aa1", orgId: "team_Two", projectName: "shop" });
  const none = website("site-d", { projectName: "shop" }), half = website("site-e", { projectId: "prj_Aa1", projectName: "shop" }), odd = website("site-f", { projectId: "prj_Aa1/..", orgId: "team_One" });
  const inside = website("mono/site", { projectId: "prj_Aa1", orgId: "team_One" });
  mkdirSync(join(dir, "mono", ".vercel")), writeFileSync(join(dir, "mono", ".vercel", "repo.json"), "{}");
  const to = (w: string) => judgeLine(`cd ${w} && vercel deploy --prod`, dir).where;
  assert.deepEqual([A, B, same].map(to), [["vercel:team_One/prj_Aa1"], ["vercel:team_Two/prj_Bb2"], ["vercel:team_Two/prj_Aa1"]]);
  for (const w of [none, half, odd, inside]) assert.equal(to(w), null, w);
  const o = open();
  for (const bad of [none, half, join(dir, "nowhere")]) assert.match((await ask(o, { to: `vercel:${bad}` })).out, /nothing was asked/);
  assert.match((await ask(o, { to: "vercel:team_One/shop" })).out, /nothing was asked/, "a name is no place");
  assert.equal((await ask(o, { to: `vercel:${A}` })).code, 0);
  const n = needs.view(omer).open.find((x) => x.id === `ask:${card()!.id}`)!;
  assert.match(n.body, /The website project shop on Vercel \(team_One\/prj_Aa1\)/);
  await needs.answer(omer, n.id, "yes", "finger");
  assert.equal(await ran(o, `cd ${A} && vercel deploy --prod`), true);
  for (const w of [B, same, none, half]) assert.equal(await ran(o, `cd ${w} && vercel deploy --prod`), false, w);
  for (const name of ["VERCEL_PROJECT_ID", "VERCEL_ORG_ID"]) assert.equal(await ran({ ...o, childEnv: { ...o.childEnv, [name]: "prj_Bb2" } }, `cd ${A} && vercel deploy --prod`), false, `${name} sends it elsewhere`);
  await clear(), o.close();
});

test("the end of a job ends every go-ahead of it and its waiting card, by him, by the agent or by “stop”; another job, agent or person keeps theirs", async () => {
  const o = open(), many = () => gate.jobsFor("omer").filter((j) => j.live && j.job === "The new version").length;
  for (const [who, end] of [
    ["him", async (id: string) => assert.equal((await post(omer, "/app/needs/job-end", { id })).status, 200)],
    ["the agent", async () => assert.equal((await run("job-yes.mjs", ["end", "--job", "the NEW  version"], o.childEnv)).code, 0)],
    ["stop", async (id: string) => gate.calledOff(id)],
  ] as const) {
    const first = await given(o);
    await given(o, { to: "github:owner/shop" });
    assert.equal(many(), 2);
    assert.equal((await ask(o, { to: "supabase:one" })).code, 0);
    const other = await given2(o);
    await end(first);
    assert.deepEqual([many(), card()], [0, undefined], who);
    for (const w of [W, OTHER]) assert.equal(await ran(o, `git -C ${w} push origin main`), false, who);
    assert.equal(gate.jobsFor("omer").find((j) => j.id === other)!.live, true, "another job runs on");
    await clear();
  }
  assert.equal((await ask(o)).code, 0);
  assert.equal((await run("job-yes.mjs", ["end", "--job", "The new version"], o.childEnv)).code, 0, "one that only waits for his answer");
  assert.equal(card(), undefined);
  assert.equal((await run("job-yes.mjs", ["end", "--job", "The new version"], o.childEnv)).code, 1);
  o.close();
});
/** A second job, for the places nobody else here uses, while the first one's card is open. */
async function given2(o: Open): Promise<string> {
  assert.equal((await ask(o, { job: "Another job", to: "supabase:three" })).code, 0);
  const id = gate.openFor("omer").find((a) => a.job?.name === "Another job")!.id;
  await gate.decide(omer, id, "yes", "finger");
  return id;
}

test("the card of a job that is over ends nothing: a newer one of the same name runs on; places added to one that runs are still part of it", async () => {
  const o = open(), says = async (id: string) => { const r = await post(omer, "/app/needs/job-end", { id }); return [r.status, ((await r.json()) as any).error]; };
  const first = await given(o);
  assert.equal((await says(first))[0], 200);
  const second = await given(o);
  assert.equal((await ask(o, { to: "supabase:one" })).code, 0);
  const was = JSON.stringify([gate.jobsFor("omer"), card()]);
  const [status, why] = await says(first);
  assert.equal(status, 404), assert.match(why, /already over/);
  gate.calledOff(first);
  assert.equal(JSON.stringify([gate.jobsFor("omer"), card()]), was, "nothing changed, its waiting card neither");
  assert.equal(await ran(o, PUSH), true, "the newer one runs on");
  await gate.decide(omer, card()!.id, "yes", "finger");
  assert.equal((await says(second))[0], 200);
  assert.equal(gate.jobsFor("omer").some((j) => j.live), false, "with the places added to it");
  assert.equal(await ran(o, PUSH), false);
  // Over by its time, or used up: the same.
  const start = now, old = await given(o);
  now = start + 4 * DAY;
  thread = [msg({ timestamp: at(60_000) })];
  const o2 = open(), later = await given(o2);
  assert.equal((await says(old))[0], 404), gate.calledOff(old);
  assert.equal(gate.jobsFor("omer").find((j) => j.id === later)!.live, true);
  await clear();
  now = start, thread = [msg()], o.close(), o2.close();
});

test("places from two cards of one job work together in one command, written on both; never those of two jobs, and only while each card runs", async () => {
  const BOTH = `${PUSH} && supabase functions deploy login --project-ref one`, o = open(), uses = (id: string) => gate.jobsFor("omer").find((j) => j.id === id)!.uses.map((u) => u.detail), file = join(dir, "app", "asks.json");
  const set = (id: string, to: object) => { const s = JSON.parse(readFileSync(file, "utf8")); Object.assign(s.asks.find((a: any) => a.id === id).job, to); writeFileSync(file, JSON.stringify(s)); };
  const first = await given(o);
  assert.equal(await ran(o, BOTH), false, "one of the two places is not on a card yet");
  const second = await given(o, { to: "supabase:one" });
  for (const b of ["claude", "codex", "gemini"] as const) assert.equal(await ran(o, BOTH, b), true, b);
  assert.deepEqual([uses(first), uses(second)], [[BOTH, BOTH, BOTH], [BOTH, BOTH, BOTH]]);
  assert.equal(await ran(o, PUSH), true);
  assert.deepEqual([uses(first).length, uses(second).length], [4, 3], "only the card it leans on");
  assert.match((await ask(o, { to: "supabase:one" })).out, /already gave/);
  assert.equal(await ran(o, `${BOTH} && gh workflow run 5 --repo Owner/Shop`), false, "a third place");
  // One of the two over, by its time or by its uses; then the job taken back.
  const { until, uses: had } = JSON.parse(readFileSync(file, "utf8")).asks.find((a: any) => a.id === second).job;
  set(second, { until: at(1_000) });
  assert.equal(await ran(o, BOTH), false, "expired"), assert.equal(await ran(o, PUSH), true, "the other one still runs");
  set(second, { until, uses: Array.from({ length: 99 }, () => had[0]) });
  assert.equal(await ran(o, BOTH), true, "the last of its hundred"), assert.equal(await ran(o, BOTH), false, "used up");
  set(second, { uses: [], ended: { at: at(0), by: "him" } });
  assert.equal(await ran(o, BOTH), false, "taken back"), assert.equal(uses(second).length, 0);
  await clear();
  assert.equal(await ran(o, BOTH), false);
  // The same two places, on the cards of two jobs.
  await given(o), await given(o, { job: "Another job", to: "supabase:one" });
  assert.equal(await ran(o, BOTH), false, "two jobs");
  assert.ok(gate.jobsFor("omer").filter((j) => j.live).every((j) => !j.uses.length));
  await clear(), o.close();
});

test("a place another job covers can be added to this one, works with its own places, and stays when the other job ends", async () => {
  const BOTH = `${PUSH} && supabase functions deploy login --project-ref one`, B = { job: "Another job" }, o = open();
  const first = await given(o);
  await given(o, { ...B, to: "supabase:one" });
  assert.equal(await ran(o, BOTH), false, "still two jobs");
  assert.doesNotMatch((await ask(o, { ...B, to: "github:owner/app" })).out, /already gave/);
  await gate.decide(omer, card()!.id, "yes", "finger");
  assert.equal(await ran(o, BOTH), true);
  assert.match((await ask(o, { ...B, to: "github:owner/app supabase:one" })).out, /already gave the go-ahead for “Another job”/);
  assert.equal((await post(omer, "/app/needs/job-end", { id: first })).status, 200);
  assert.equal(await ran(o, BOTH), true, "its own places are its own");
  await clear(), o.close();
});

test("of cards that overlap only those that are needed lose a use", async () => {
  const ALL = `${PUSH} && supabase functions deploy login --project-ref one && gh workflow run 5 --repo Owner/Shop`, o = open(), ids: string[] = [];
  for (const to of ["github:owner/app", "github:owner/app supabase:one", "github:owner/shop"]) ids.push(await given(o, { to }));
  const used = () => ids.map((id) => gate.jobsFor("omer").find((j) => j.id === id)!.uses.length);
  assert.equal(await ran(o, ALL), true), assert.deepEqual(used(), [0, 1, 1]);
  assert.equal(await ran(o, PUSH), true), assert.deepEqual(used(), [1, 1, 1]);
  await clear(), o.close();
});

test("what is said when a go-ahead is over or not given yet promises nothing about what still asks", async () => {
  const o = open(), one = await given(o), other = await given(o, { job: "Another job", to: "github:owner/app supabase:three" });
  const end = await run("job-yes.mjs", ["end", "--job", "The new version"], o.childEnv);
  assert.equal(end.out.trim(), "That job is over, with every go-ahead for it.");
  assert.equal(await ran(o, PUSH), true, "the other job still covers it");
  assert.doesNotMatch((await ask(o, { job: "A third one", to: "supabase:one" })).out, /asks as always|asks again/);
  assert.deepEqual([gate.jobsFor("omer").find((j) => j.id === one)!.live, gate.jobsFor("omer").find((j) => j.id === other)!.live], [false, true]);
  await clear(), o.close();
});

test("a job that is used up leaves the list seven days after its last use, not after its end", async () => {
  const o = open(), id = await given(o), file = join(dir, "app", "asks.json"), start = now, on = () => gate.jobsFor("omer").some((j) => j.id === id);
  const s = JSON.parse(readFileSync(file, "utf8"));
  s.asks.find((a: any) => a.id === id).job.uses = Array.from({ length: 100 }, () => ({ at: at(0), title: "t", detail: "d" }));
  writeFileSync(file, JSON.stringify(s));
  now = start + 7 * DAY - 60_000;
  assert.equal(on(), true);
  now = start + 7 * DAY + 60_000;
  assert.equal(on(), false, "its three days had not even ended when it was used up");
  const o2 = open(), s2 = JSON.parse(readFileSync(file, "utf8")), done = { ...s2.asks.find((a: any) => a.id === id), job: undefined, state: "no" };
  s2.asks.push(...Array.from({ length: 450 }, (_, i) => ({ ...done, id: `ask-z${i}` })));
  writeFileSync(file, JSON.stringify(s2));
  assert.equal(await ran(o2, "npm publish"), false);
  assert.throws(() => gate.mine("omer", id), "and it is not kept on file");
  now = start, o.close(), o2.close();
});

test("a use is written down as allowed, before it runs, and says when it is only the beginning of it", async () => {
  const o = open(), long = `${PUSH}; echo ${"x".repeat(1_200)}`;
  await given(o);
  assert.equal(await ran(o, PUSH), true), assert.equal(await ran(o, long), true);
  const [cut, whole] = needs.view(omer).jobs[0].uses;
  assert.deepEqual([cut.cut, cut.detail.length, whole.cut, whole.detail], [true, 1_000, undefined, PUSH]);
  assert.doesNotMatch(cut.title, /live/i);
  await clear(), o.close();
});

const direct = (o: Open, command: string, signal?: AbortSignal, where = ["github:owner/app"]) => fetch(url, { method: "POST", signal, headers: { "content-type": "application/json", authorization: `Bearer ${o.childEnv.AHI_GATE_TOKEN}` }, body: JSON.stringify({ tool: "Bash", input: { command }, kind: "publish", to: [], where, whole: true }) }).then((r) => r.json() as Promise<{ allow: boolean }>);
const until = async (is: () => unknown) => { for (let i = 0; i < 400; i++) { if (await is()) return; await new Promise((ok) => setTimeout(ok, 5)); } assert.fail("it never came to that"); };
const asked = (command: string) => gate.openFor("omer").find((a) => a.detail === command);
test("whoever waited is gone, the turn is over, or the time is: each ends the wait, and the question stays for him", async (t) => {
  const o = open(), gone = new AbortController();
  direct(o, "gone", gone.signal).catch(() => {});
  await until(() => asked("gone")?.waiting);
  const said = () => { const n = needs.view(omer).open.find((x) => x.id === `ask:${asked("gone")!.id}`)!; return n.conseq; };
  assert.equal(said(), "The work is waiting on your answer.");
  gone.abort();
  await until(() => asked("gone") && !asked("gone")!.waiting);
  assert.equal(said(), "The step is no longer waiting. A yes lets this one thing run once.", "its turn still runs, so the card does not say it is over");
  const gone1 = asked("gone")!.id;
  await gate.decide(omer, gone1, "yes", "finger");
  assert.equal(gate.owed().filter((a) => a.detail === "gone").length, 1, "his yes is taken up by another turn");
  // His yes is good only in the turn that carries it, and there once.
  const late1 = direct(o, "gone");
  await until(() => asked("gone")?.waiting);
  await gate.decide(omer, asked("gone")!.id, "no");
  assert.equal((await late1).allow, false, "the turn that asked does not carry it");
  const o1 = gate.open("omer", "michael", "act", "act", { how: "typed", yes: gone1 });
  assert.equal((await direct(o1, "gone")).allow, true, "the one that does lets it run once");
  o1.close();
  // The hook itself, killed as a program that is stopped is.
  const p = spawn(process.execPath, [resolve("scripts", "ask-start.mjs")], { env: { PATH: process.env.PATH!, ...o.childEnv }, stdio: ["pipe", "ignore", "ignore"] });
  p.stdin.end(JSON.stringify(BRAIN.claude("npm publish").e));
  await until(() => asked("npm publish")?.waiting);
  p.kill("SIGKILL");
  await until(() => asked("npm publish") && !asked("npm publish")!.waiting);
  const closed = direct(o, "closed");
  await until(() => asked("closed")?.waiting);
  o.close();
  assert.equal((await closed).allow, false);
  assert.equal(asked("closed")!.waiting, undefined);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const o2 = open(), late = gate.ask(gate.turnFor(`Bearer ${o2.childEnv.AHI_GATE_TOKEN}`)!, { tool: "Bash", input: { command: "late" }, kind: "publish", to: [] });
  await Promise.resolve();
  assert.equal(asked("late")!.waiting, true);
  t.mock.timers.tick(8 * 60_000);
  assert.equal((await late).allow, false);
  assert.equal(asked("late")!.waiting, undefined);
  for (const c of ["npm publish", "closed", "late"]) await gate.decide(omer, asked(c)!.id, "no");
  o2.close();
});

test("a job that is over is kept for its seven days however many questions follow, and then goes", async () => {
  const o = open(), id = await given(o), file = join(dir, "app", "asks.json"), start = now;
  assert.equal(await ran(o, PUSH), true);
  await clear();
  const fill = async (n: number) => {
    const s = JSON.parse(readFileSync(file, "utf8")), done = s.asks.find((a: any) => !a.job && a.state === "no");
    s.asks.push(...Array.from({ length: 450 }, (_, i) => ({ ...done, id: `ask-y${n}-${i}` })));
    writeFileSync(file, JSON.stringify(s));
    assert.equal(await ran(o, "npm publish"), false);
  };
  await fill(1);
  assert.equal(gate.jobsFor("omer").find((j) => j.id === id)?.uses.length, 1);
  now = start + 7 * DAY + 60_000;
  await fill(2);
  assert.throws(() => gate.mine("omer", id));
  now = start;
  o.close();
});

test("the card holds all of his words, however many", async () => {
  const o = open(), long = `${SAID} ${"And one more thing about it. ".repeat(1_200)}The very end.`;
  thread = [msg({ text: long })];
  assert.equal((await ask(o)).code, 0);
  const n = needs.view(omer).open.find((x) => x.id === `ask:${card()!.id}`)!;
  assert.equal(n.job!.words, long, "the page shows the beginning and says so (needs.tsx)");
  assert.equal(n.payload.at(-1)![1], long);
  await gate.decide(omer, card()!.id, "no");
  thread = [msg()];
  assert.equal((await ask(o)).code, 0);
  await gate.decide(omer, card()!.id, "no");
  o.close();
});

test("the go-ahead is spoken of only where it can be given: not in Ask first or Only look", () => {
  const why = (perm: "look" | "ask" | "act") => whyAsk(perm, { tool: "Bash", input: {}, kind: "publish", to: [] });
  assert.match(why("act"), /go-ahead/);
  for (const p of ["ask", "look"] as const) assert.equal(why(p), "It puts something in public, so it always asks.");
});

/** The gateway started again: nothing but what is on the disk. */
const fresh = () => new AskGate({ notify: () => {}, push: () => {}, resume: () => {}, user: () => null, passkeys, setting: () => ({ perm: "act", runtime: "claude" }), wrote: async () => false, url: () => url, now: () => now } as any);
async function letsIt(g: InstanceType<typeof AskGate>): Promise<boolean> {
  const o = g.open("omer", "michael", "act", "act", { how: "typed" }), r = g.ask(g.turnFor(`Bearer ${o.childEnv.AHI_GATE_TOKEN}`)!, { tool: "Bash", input: { command: PUSH }, kind: "publish", to: [], where: ["github:owner/app"] });
  const q = g.openFor("omer").find((a) => a.waiting);
  if (q) await g.decide(omer, q.id, "no");
  o.close();
  return (await r).allow;
}
test("after a restart it goes by what is written down: it runs before its end, and not after it or after he took it back", async () => {
  const o = open(), start = now, first = await given(o, { days: "1" });
  now = start + DAY - 1_000;
  assert.equal(await letsIt(fresh()), true);
  now = start + DAY + 1_000;
  assert.equal(await letsIt(fresh()), false);
  now = start;
  assert.equal(await letsIt(fresh()), true);
  await post(omer, "/app/needs/job-end", { id: first });
  assert.equal(await letsIt(fresh()), false);
  o.close();
});

test("many at once: no more than a hundred, and none after he took it back", async () => {
  const o = open(), id = await given(o), file = join(dir, "app", "asks.json"), s = JSON.parse(readFileSync(file, "utf8"));
  s.asks.find((a: any) => a.id === id).job.uses = Array.from({ length: 95 }, () => ({ at: at(0), title: "t", detail: "d" }));
  writeFileSync(file, JSON.stringify(s));
  const settle = async (all: Array<Promise<{ allow: boolean }>>, n: number) => {
    await until(() => gate.openFor("omer").filter((a) => a.waiting).length === n);
    for (const a of gate.openFor("omer")) await gate.decide(omer, a.id, "no");
    return (await Promise.all(all)).filter((r) => r.allow).length;
  };
  assert.equal(await settle(Array.from({ length: 12 }, (_, i) => direct(o, `limit ${i}`)), 7), 5);
  assert.equal(gate.jobsFor("omer")[0].uses.length, 100);
  const again = await given(o), all = Array.from({ length: 6 }, (_, i) => direct(o, `before ${i}`)), end = post(omer, "/app/needs/job-end", { id: again });
  let yes = 0, over = 0;
  const seen = all.map((p) => p.then((r) => (over++, (yes += +r.allow))));
  assert.equal((await end).status, 200);
  const late = Array.from({ length: 6 }, (_, i) => direct(o, `after ${i}`));
  await until(() => over + gate.openFor("omer").filter((a) => a.waiting).length === 12);
  for (const a of gate.openFor("omer")) await gate.decide(omer, a.id, "no");
  await Promise.all(seen);
  assert.deepEqual((await Promise.all(late)).map((r) => r.allow), Array(6).fill(false), "after the take-back");
  assert.equal(gate.jobsFor("omer").find((j) => j.id === again)!.uses.length, yes, "every one that ran is written down");
  o.close();
});

test("a go-ahead stands whether or not a turn was told of it: a restart or a day gone by asks nobody again, and an update leaves older files as they are", async () => {
  const o = open(), id = await given(o);
  assert.equal(gate.owed().some((a) => a.id === id), true, "somebody is to be told");
  gate.give([id]), gate.askAgain(id, "it may have run");
  assert.deepEqual([gate.mine("omer", id).state, gate.owed().some((a) => a.id === id)], ["yes", false], "his answer is not taken from him");
  assert.equal(await ran(o, PUSH), true);
  await clear(), o.close();
  // A file as 0.2.7 wrote it: no jobs, no reasons, and a question with none of the newer marks.
  const file = join(dir, "app", "asks.json"), had = readFileSync(file, "utf8");
  writeFileSync(file, JSON.stringify({ asks: [{ id: "ask-old", userId: "omer", bot: "michael", kind: "money", tool: "Bash", title: "pay", detail: "pay", to: [], key: "k", at: at(DAY), state: "open" }], known: { omer: ["a@b.co"] } }));
  const v = needs.view(omer);
  assert.deepEqual([v.jobs, v.open.map((n) => n.id)], [[], ["ask:ask-old"]]);
  assert.match(v.open[0].body, /always asks/);
  await assert.rejects(gate.decide(omer, "ask-old", "yes"), /./, "money from before takes the fingerprint too");
  await gate.decide(omer, "ask-old", "no");
  writeFileSync(file, had);
});
