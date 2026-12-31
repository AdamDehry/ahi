/**
 * What is really set up here (src/setup/): the brains asked with their own programs, every part's state for this
 * person, GET /app/setup, and a signed-out Claude: said plainly in the chat and shown in every menu, then cleared by
 * itself once it works again.
 */
import { strict as assert } from "node:assert";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { Hono } from "hono";

const dir = mkdtempSync(join(tmpdir(), "ahi-setup-"));
const root = join(dir, "AHI_OS");
const BRAIN = join(dir, "claude.mjs"); // signed in or out by a file next to it; "refuse" = says signed in, turns fail
writeFileSync(BRAIN, `import { existsSync } from "node:fs";
const a = process.argv.slice(2), has = (f) => existsSync(${JSON.stringify(dir)} + "/" + f);
if (a[0] === "auth") { console.log(JSON.stringify(has("out") ? { loggedIn: false } : { loggedIn: true, authMethod: has("key") ? "api_key" : "claude.ai" })); process.exit(has("out") ? 1 : 0); }
if (a[0] === "--version") { console.log("2.9.0"); process.exit(0); }
process.stdin.resume(); process.stdin.on("end", () => {
  const say = (o) => console.log(JSON.stringify({ session_id: "s-1", ...o }));
  if (has("out") || has("refuse")) { say({ type: "assistant", message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] }, error: "authentication_failed" }); say({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login", total_cost_usd: 0 }); process.exitCode = 1; return; }
  say({ type: "result", subtype: "success", is_error: false, result: "hello " + a[a.indexOf("--max-budget-usd") + 1], total_cost_usd: 0.001, usage: {} });
});`);
Object.assign(process.env, {
  AHI_AI_ROOT: root, AHI_GATEWAY_STATE_DIR: join(root, "state"), AHI_GATEWAY_BUSINESS_DIR: join(root, "state/business"), AHI_CLAUDE_SETTINGS: join(root, "state/claude-settings.json"),
  AHI_USERS_FILE: join(root, "state/users.json"), AHI_CLAUDE_BIN: BRAIN, HOME: join(root, "providers/claude"), AHI_APP_URL: "https://ahi.example.org", AHI_WORK_ROOT: dir, VAULT_KEY_FILE: join(dir, "no.key"),
});
for (const k of ["OPENAI_API_KEY", "CARTESIA_API_KEY", "ELEVENLABS_API_KEY", "GEMINI_API_KEY", "GOOGLE_TTS_API_KEY", "ANTHROPIC_API_KEY", "VAPID_PUBLIC_KEY", "VOICE_MODE_ENABLED", "VOICE_STT_PROVIDER", "SCHEDULE_DIR", "VAULT_OWNERS"]) delete process.env[k];
for (const k of Object.keys(process.env)) if (/_(BOT_TOKEN|VOICE_MODE_ENABLED|TTS_PROVIDER|VOICE_STT_PROVIDER|MAX_BUDGET_USD.*)$|^BOT_MAX_BUDGET/.test(k)) delete process.env[k];
mkdirSync(join(root, "state"), { recursive: true });
mkdirSync(join(root, "providers/claude/.claude"), { recursive: true });
const USERS = [
  { token: "o".repeat(64), name: "Dana", timezone: "UTC", agents: ["michael", "zali"], admin: true },
  { token: "m".repeat(64), name: "Noa", timezone: "UTC", agents: ["michael"], admin: false },
  { token: "a".repeat(64), name: "Tal", timezone: "UTC", agents: ["michael"], admin: true }, // an admin, and not the owner
];
writeFileSync(process.env.AHI_USERS_FILE!, JSON.stringify(USERS));

const { Brains, installBrains, isSignedOutError, pickBrain } = await import("../src/setup/brains.js");
const { installSetup, partsFor, setupFor } = await import("../src/setup/index.js");
const { applyLiveEnv } = await import("../src/setup/live-env.js");
const { invokeAgent, systemPromptArgs } = await import("../src/claude-invoke.js");
const { loadConfig } = await import("../src/config.js");
const { SessionMap } = await import("../src/session-map.js");
const { loadUsers, lookupByToken } = await import("../src/users.js");
const { setUserLanguage } = await import("../src/ui-prefs.js");
const { pushConfigured, vapidPublicKey } = await import("../src/push.js");

const flag = (name: string, on: boolean) => (on ? writeFileSync(join(dir, name), "") : rmSync(join(dir, name), { force: true }));
const until = async (what: string, ok: () => boolean) => { for (let i = 0; i < 200; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never: ${what}`); };
after(() => { installBrains().close(); rmSync(dir, { recursive: true, force: true }); });

const config = loadConfig();
const told: Array<Record<string, unknown>> = [];
const opened: string[] = [];
const mailboxes: Record<string, Array<{ id: string; email: string }>> = {};
let google = false;
const deps = {
  brains: installBrains(), bots: () => config.bots, version: "9.9.9",
  mail: { configured: () => google, accounts: (u: string) => mailboxes[u] ?? [] },
  vault: { locked: () => false, banks: () => false },
  has: { review: true, phone: false, search: () => false, studio: () => false, push: pushConfigured },
  openSetup: (s: string) => void opened.push(s),
};
const app = new Hono();
const setup = installSetup(app, { ...deps, resolveUser: (c) => lookupByToken(c.req.header("x-ahi-token")), users: loadUsers, tell: (e) => void told.push(e) });
after(() => setup.stop());
const as = (i: number, path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { "x-ahi-token": USERS[i].token, "Content-Type": "application/json" } });
const get = async (i = 0) => (await (await as(i, "/app/setup")).json()) as any;
const claude = () => installBrains().list()[0];

describe("the brains, asked with their own programs", () => {
  const answers: Record<string, { code: number | null; out: string }> = {};
  let there = new Set<string>();
  const make = (name: string) => new Brains({ stateFile: join(dir, `${name}.json`), program: (id) => (there.has(id) ? { command: id, prefix: [] } : null), ask: async (command) => answers[command] });
  const states = (b: InstanceType<typeof Brains>) => Object.fromEntries(b.list().map((x) => [x.id, `${x.state}:${x.why}`]));

  it("linked, never linked, linked and then signed out, and no answer at all", async () => {
    const b = make("one");
    there = new Set(["claude", "codex"]);
    answers.claude = { code: 0, out: '{"loggedIn":true,"authMethod":"claude.ai"}' };
    answers.codex = { code: 1, out: "Not logged in" };
    await b.refresh();
    assert.deepEqual(states(b), { claude: "ready:null", codex: "off:not-linked", gemini: "off:not-installed" });
    assert.equal(b.list()[0].plan, true);
    answers.codex = { code: 0, out: "Logged in" };
    await b.refresh();
    assert.equal(states(b).codex, "ready:null");
    answers.codex = { code: 1, out: "" };
    await b.refresh();
    assert.equal(states(b).codex, "attention:signed-out", "it was linked: that is worth saying");
    answers.claude = { code: null, out: "" };
    await b.refresh();
    assert.equal(states(b).claude, "ready:null", "no answer is not a sign-out");
    there = new Set(["codex"]);
    await b.refresh();
    assert.equal(states(b).claude, "attention:not-installed");
  });

  it("two linked at the same moment are both remembered", async () => {
    const b = make("two"), signIn = join(root, "providers/gemini/.gemini/oauth_creds.json");
    there = new Set(["codex", "gemini"]);
    answers.codex = { code: 0, out: "" };
    mkdirSync(join(signIn, ".."), { recursive: true }); writeFileSync(signIn, "{}");
    await b.refresh();
    answers.codex = { code: 1, out: "" }; rmSync(signIn);
    await b.refresh();
    assert.deepEqual([states(b).codex, states(b).gemini], ["attention:signed-out", "attention:signed-out"]);
  });

  it("a refusal while a slower brain is still being asked is not undone by the older answer", async () => {
    let codex: (a: { code: number; out: string }) => void = () => {};
    const b = new Brains({ stateFile: join(dir, "slow.json"), program: (id) => (id === "gemini" ? null : { command: id, prefix: [] }), ask: (c) => (c === "claude" ? Promise.resolve({ code: 0, out: '{"loggedIn":true}' }) : new Promise((r) => { codex = r; })) });
    const looking = b.refresh();
    await new Promise((r) => setTimeout(r, 20));
    b.turnSignedOut();
    codex({ code: 0, out: "" });
    await looking;
    assert.equal(states(b).claude, "attention:signed-out");
  });

  it("a brain that is linked and cannot run here is never picked; a signed-out one falls back; the choice stands when nothing else works", () => {
    const b = (id: string, state: string, runs = true) => ({ id, label: id, state, why: null, runs, plan: null }) as never;
    assert.deepEqual(pickBrain("codex", [b("claude", "ready"), b("codex", "ready", false)]), { id: "claude", changed: true });
    assert.deepEqual(pickBrain("claude", [b("claude", "attention"), b("codex", "ready")]), { id: "codex", changed: true });
    assert.deepEqual(pickBrain("claude", [b("claude", "attention"), b("codex", "attention")]), { id: "claude", changed: false });
    assert.deepEqual(pickBrain("codex", [b("claude", "ready"), b("codex", "off")], false), { id: "codex", changed: false }, "before the first look nothing is changed");
  });

  it("only a sign-in failure reads as one", () => {
    for (const yes of ["claude result error: Not logged in · Please run /login", "OAuth token revoked · Please run /login", "Failed to authenticate. API Error: 401", "x | api_error_status=401 | y"]) assert.ok(isSignedOutError(yes), yes);
    for (const no of ["claude exited with code 1: mcp server: authentication_failed", "api_error_status=529", "claude timed out", "invalid api key for the maps server"]) assert.ok(!isSignedOutError(no), no);
  });
});

describe("GET /app/setup", () => {
  beforeEach(async () => { for (const f of ["out", "refuse", "key"]) flag(f, false); installBrains().turnWorked(); await installBrains().refresh(); });

  it("Claude only, nothing else linked: every menu holds only what works", async () => {
    const s = await get();
    assert.deepEqual(s.brains.map((b: any) => [b.id, b.ready, b.models.length > 0]), [["claude", true, true]]);
    assert.deepEqual(s.links.brains.map((b: any) => [b.id, b.state]), [["claude", "ready"], ["codex", "off"], ["gemini", "off"]], "Settings is where the others are linked");
    assert.deepEqual(Object.keys(s.can).filter((k) => s.can[k]).sort(), ["allFiles", "files", "fingerprint", "money", "push", "review", "vault"]);
    assert.deepEqual(s.agents.map((a: any) => a.id), ["michael", "zali"]);
    assert.deepEqual([s.install.kind, s.install.version, s.user.owner, s.lead], ["desktop", "9.9.9", true, "michael"]);
  });

  it("a person who is not the owner sees their own agent and nothing of the owner's", async () => {
    const s = await get(1);
    assert.deepEqual(s.agents.map((a: any) => a.id), ["michael"]);
    assert.equal(s.links, null);
    for (const k of ["money", "banks", "review", "builds", "allFiles", "calendar"]) assert.equal(s.can[k], false, k);
    assert.equal((await as(1, "/app/setup/check", { method: "POST" })).status, 403);
    assert.equal((await as(1, "/app/setup/open", { method: "POST", body: '{"screen":"voice"}' })).status, 403);
    assert.equal((await app.request("/app/setup")).status, 401);
  });

  it("another admin is not the owner: no links, no Setup window, no vault; the pages every admin has stay", async () => {
    const s = await get(2);
    assert.deepEqual([s.user.admin, s.user.owner, s.links], [true, false, null]);
    assert.deepEqual([s.can.vault, s.can.money, s.can.review], [false, true, true]);
    const before = opened.length;
    for (const path of ["check", "open"]) assert.equal((await as(2, `/app/setup/${path}`, { method: "POST", body: '{"screen":"voice"}' })).status, 403);
    assert.equal(opened.length, before);
  });

  it("the calendar is there when its own reader finds the owner's week, wherever that is, and not for any file", async () => {
    const usual = join(root, "mission-control/schedule"), own = join(dir, "my-week"), example = new URL("../config/schedule/week.json", import.meta.url);
    const calendar = () => partsFor(deps, loadUsers()[0]).calendar.state;
    mkdirSync(usual, { recursive: true }); mkdirSync(own);
    writeFileSync(join(usual, "notes.txt"), "not a week");
    assert.equal(calendar(), "off");
    copyFileSync(example, join(own, "week.json"));
    process.env.SCHEDULE_DIR = own;
    assert.equal(calendar(), "ready");
    delete process.env.SCHEDULE_DIR;
    writeFileSync(join(usual, "week.json"), "{ half a");
    assert.equal(calendar(), "ready", "a week with a mistake in it: the calendar page says what is wrong");
    rmSync(usual, { recursive: true });
  });

  it("a brain nobody has looked at yet is not offered as working", () => {
    const s = setupFor({ ...deps, brains: new Brains({ stateFile: join(dir, "new.json") }) } as never, loadUsers()[0]);
    assert.deepEqual([s.brains, s.links!.brains[0].why], [[], "not-checked"]);
  });

  it("no secret and no path is in the answer", async () => {
    process.env.OPENAI_API_KEY = "made-up-value-123456";
    const text = JSON.stringify(await get());
    delete process.env.OPENAI_API_KEY;
    assert.doesNotMatch(text, /made-up-value|ooooo|mmmmm/);
    assert.ok(!text.includes(dir));
  });

  it("a mailbox shows once it is connected, and the open app is told", async () => {
    const mail = () => partsFor(deps, loadUsers()[0]).mail;
    assert.deepEqual(mail(), { state: "unavailable", why: "needs-client" });
    google = true;
    assert.deepEqual(mail(), { state: "off", why: "not-linked" });
    setup.tellChanges(); told.length = 0;
    mailboxes.dana = [{ id: "1", email: "dana@example.org" }];
    setup.tellChanges();
    assert.deepEqual(told, [{ type: "app-update", what: "setup", userId: "dana" }], "only the person it is about");
    assert.deepEqual((await get()).mail, [{ id: "1", email: "dana@example.org" }]);
    google = false;
    assert.deepEqual(mail(), { state: "unavailable", why: "needs-client" }, "a mailbox that cannot be opened any more is not offered");
    google = true;
    assert.deepEqual(partsFor({ ...deps, vault: { ...deps.vault, locked: () => true } }, loadUsers()[0]).mail, { state: "unavailable", why: "needs-key" });
    delete mailboxes.dana; google = false;
  });

  it("a voice key saved in Setup works at once, and taken out it is gone", async () => {
    const live = (env: unknown) => applyLiveEnv(env, { bots: config.bots, loadConfig, applySavedSettings: () => {}, setVoiceSttProvider: () => {} });
    assert.equal((await get()).can.calls, false);
    const names = live({ OPENAI_API_KEY: "made-up", MICHAEL_TTS_PROVIDER: "openai", VOICE_STT_PROVIDER: "openai", VOICE_MODE_ENABLED: "true", PATH: "/evil", AHI_USERS_FILE: "/evil", GATEWAY_PORT: "1" });
    assert.deepEqual(names, ["OPENAI_API_KEY", "MICHAEL_TTS_PROVIDER", "VOICE_STT_PROVIDER", "VOICE_MODE_ENABLED"], "voice settings and nothing else");
    assert.notEqual(process.env.PATH, "/evil");
    let s = await get();
    assert.deepEqual([s.can.calls, s.can.speak, s.can.listen, s.links.voices[0].state], [true, true, true, "ready"]);
    live({ OPENAI_API_KEY: null, VOICE_MODE_ENABLED: null, VOICE_STT_PROVIDER: null, MICHAEL_TTS_PROVIDER: null });
    s = await get();
    assert.deepEqual([s.can.calls, s.can.speak], [false, false]);
    assert.equal(config.bots[0].voiceModeEnabled, false);
  });

  it("the owner opens a screen of AHI Setup from Settings; only its real screens", async () => {
    assert.equal((await as(0, "/app/setup/open", { method: "POST", body: '{"screen":"voice"}' })).status, 200);
    assert.equal((await as(0, "/app/setup/open", { method: "POST", body: '{"screen":"../x"}' })).status, 400);
    assert.equal((await as(0, "/app/setup/open", { method: "POST", body: '{"screen":"talk"}' })).status, 200);
    assert.deepEqual(opened, ["voice", "talk"]);
  });

  it("this install makes its own alert keys once", () => {
    const key = vapidPublicKey();
    assert.ok(key);
    assert.equal(JSON.parse(readFileSync(join(root, "state/push-keys.json"), "utf8")).publicKey, key);
  });
});

describe("a turn on Claude", () => {
  const sessionMap = new SessionMap(join(dir, "sessions"));
  const turn = async () => (await invokeAgent({ botName: "michael", chatId: 0, principalUserId: "dana", message: "hi", sessionMap, config, model: "claude-haiku-4-5" })).response;

  it("signed out: said plainly, in the person's language, and in every menu; the next good turn clears it", async () => {
    flag("refuse", true); // the program still says "signed in": the sign-in was withdrawn elsewhere
    await installBrains().refresh();
    assert.equal(claude().state, "ready");
    told.length = 0;
    assert.match(await turn(), /Claude is signed out here.*AHI Setup/);
    assert.deepEqual([claude().state, claude().why], ["attention", "signed-out"]);
    assert.ok(told.some((e) => e.what === "setup"));
    const s = await get();
    assert.deepEqual([s.brains[0].id, s.brains[0].ready, s.brains[0].why], ["claude", false, "signed-out"], "still listed, and marked");
    await installBrains().refresh();
    assert.equal(claude().state, "attention", "the program's word alone does not clear it");
    setUserLanguage("dana", "he");
    assert.match(await turn(), /נותק/);
    setUserLanguage("dana", "en");
    flag("refuse", false);
    assert.match(await turn(), /^hello/);
    await until("ready again", () => claude().state === "ready");
  });

  it("a new sign-in is noticed by itself", async () => {
    flag("out", true);
    await installBrains().refresh();
    assert.equal(claude().state, "attention");
    flag("out", false);
    writeFileSync(join(root, "providers/claude/.claude/.credentials.json"), "{}"); // what a sign-in leaves
    await until("noticed", () => claude().state === "ready");
  });

  it("the cost ceiling: a runaway stop on a plan, a spending limit on a key, the owner's own figure over both", async () => {
    for (const f of ["out", "refuse"]) flag(f, false);
    await installBrains().refresh();
    assert.equal(await turn(), "hello 10.00");
    flag("key", true);
    await installBrains().refresh();
    assert.equal(await turn(), "hello 1.50");
    process.env.BOT_MAX_BUDGET_USD_MICHAEL = "7";
    assert.equal(await turn(), "hello 7.00");
    delete process.env.BOT_MAX_BUDGET_USD_MICHAEL;
  });

  it("on Windows, or when it is very long, the system prompt goes in a private file", () => {
    const files = { path: null, prompt: null as string | null };
    assert.deepEqual(systemPromptArgs("short", "a", files, "linux"), ["--system-prompt", "short"]);
    const [name, path] = systemPromptArgs("short", "a", files, "win32");
    assert.equal(name, "--system-prompt-file");
    assert.equal(readFileSync(path, "utf8"), "short");
    assert.equal(systemPromptArgs("x".repeat(50_000), "b", files, "linux")[0], "--system-prompt-file");
    assert.ok(existsSync(files.prompt!));
  });
});
