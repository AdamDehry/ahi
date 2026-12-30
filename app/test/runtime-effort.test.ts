/** The effort choice: only levels a model takes, what he picks is what is launched, and the default is read, not guessed. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "effort-")), state = join(dir, "state");
// Not the sync one: a list of models may still be on its way into the folder, and only gets there while this waits.
after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
Object.assign(process.env, { HOME: dir, AHI_GATEWAY_STATE_DIR: state, CLAUDE_CONFIG_DIR: join(dir, "claude"), CODEX_HOME: join(dir, "codex"), AHI_USERS_FILE: join(dir, "users.json"), GEMINI_API_KEY: "made-up", AHI_CODEX_BIN: "/bin/false", AHI_GEMINI_BIN: "/bin/false", AHI_CLAUDE_BIN: join(dir, "claude-bin") });
delete process.env.CLAUDE_CODE_EFFORT_LEVEL;
const json = (p: string, v: unknown) => (mkdirSync(join(p, ".."), { recursive: true }), writeFileSync(p, JSON.stringify(v)));
json(process.env.AHI_USERS_FILE!, [{ token: "omer-token-000000000000", name: "Omer", telegramChatId: null, agents: ["avi"], admin: true }, { token: "dina-token-000000000000", name: "Dina", telegramChatId: null, agents: ["avi"], admin: false }]);
const five = ["low", "medium", "high", "xhigh", "max"];
json(join(dir, "claude/cache/model-catalog/a-cc.json"), { fetchedAt: 1, catalog: { config: { models: [
  { id: "claude-opus-5-6", name: "Opus 5.6", runtime: { effort_levels: five } },
  { id: "claude-opus-4-6", name: "Opus 4.6", runtime: { effort_levels: ["low", "medium", "high", "max"] } },
  { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", runtime: {} },
] } } });
const levels = (l: string[]) => l.map((effort) => ({ effort }));
json(join(dir, "codex/models_cache.json"), { models: [
  { slug: "gpt-6.3-astra", display_name: "GPT-6.3-Astra", visibility: "list", priority: 1, default_reasoning_level: "high", supported_reasoning_levels: levels([...five, "ultra", "persistent"]), service_tiers: [{ id: "priority", name: "Fast", description: "2x speed, increased usage" }] },
  { slug: "gpt-6-plain", display_name: "GPT-6-Plain", visibility: "list", priority: 2, default_reasoning_level: "low", supported_reasoning_levels: levels(["low", "medium"]) },
] });
const config = join(dir, "codex/config.toml");
writeFileSync(config, 'model_reasoning_effort = "medium"\nservice_tier = "priority"\n[x]\nservice_tier = "flex"\n');
writeFileSync(process.env.AHI_CLAUDE_BIN!, `#!${process.execPath}\nrequire("fs").appendFileSync(${JSON.stringify(join(dir, "asked"))}, process.argv.slice(2).join(" ") + "\\n");\nconst m = process.argv[process.argv.indexOf("--model") + 1];\nconsole.log(JSON.stringify({ result: m.includes("5-6") ? "Effort level: auto (currently medium)" : "Current effort level: xhigh (Deeper)" }));\n`);
chmodSync(process.env.AHI_CLAUDE_BIN!, 0o755);

const { Hono } = await import("hono");
const { loadUsers } = await import("../src/users.js");
const { codexAdapter, geminiAdapter } = await import("../src/runtimes/adapters.js");
const { codexModels, refreshGeminiModels, geminiModels, resetCatalogCachesForTests } = await import("../src/runtimes/catalog.js");
const { effortFor, effortNote, fastFor, forOthers, levelsFor, onEffortKnown, ownLevel, ownSpeed } = await import("../src/runtimes/effort.js");
const { hookCommand } = await import("../src/runtimes/hooked.js");
const { chatKey, setChatBrain } = await import("../src/runtimes/prefs.js");
const { routeTurn } = await import("../src/runtimes/route.js");
const { router } = await import("../src/app-next/kit.js");
const { sessionRoutes } = await import("../src/app-next/session.js");
const { forApp } = await import("../src/app-next/setup.js");
const { AskGate } = await import("../src/app-next/gate.js");
const { heldTurn, planTurn } = await import("../src/app-next/turn.js");
// No turn starts without the check in front of it.
(await import("./helpers/check.js")).withCheck();

/** Google as it answered: a level a model lacks is a 400, a level word it knows but does not offer is a 200. */
const TAKES: Record<string, string[]> = { "gemini-4-neon": ["LOW", "MEDIUM", "HIGH", "XHIGH"], "gemini-4-carbon": ["LOW", "MEDIUM", "HIGH"] };
let asks = 0, busy = false, silent = "", missing = "", list: "answers" | "busy" | "times out" = "answers";
const google = (async (url: string, init?: { body?: string }) => {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  if (!url.includes(":generateContent") && list === "times out") throw new DOMException("timed out", "TimeoutError");
  if (!url.includes(":generateContent")) return list === "busy" ? reply(429, {}) : reply(200, { models: [...Object.keys(TAKES), "gemini-9-gone"].map((id) => ({ name: `models/${id}`, displayName: id, thinking: true, supportedGenerationMethods: ["generateContent"] })) });
  asks++;
  const id = /models\/([^:]+):/.exec(url)![1], level = JSON.parse(init!.body!).generationConfig.thinkingConfig.thinkingLevel;
  if (busy || id === silent || `${id}:${level}` === silent) return reply(429, { error: { message: "slow down" } });
  if (!TAKES[id] || `${id}:${level}` === missing) return reply(404, { error: { message: "no longer available" } });
  return level === "MAX" || TAKES[id].includes(level) ? reply(200, { modelVersion: id }) : reply(400, { error: { message: `Thinking level ${level} is not supported for this model.` } });
}) as unknown as typeof fetch;

const turn = (more: object) => ({ model: "m", systemPrompt: null, prompt: "hi", resumeId: null, toolMode: "full" as const, addDirs: [], images: [], ephemeral: false, ...more });
const app = new Hono(), [omer, dina] = loadUsers();
let who = omer;
const on = router(app, () => who);
const instances = [{ config: { name: "avi", model: "claude-opus-5-6", voiceModeEnabled: true, voiceModeEffort: "low" } }] as any;
const base = () => ({ user: { id: who.userId, name: who.name, admin: who.admin }, agents: [{ id: "avi" }], brains: ["claude", "codex", "gemini"].map((id) => ({ id, label: id, models: [] })), can: {}, lead: "avi" }) as any;
sessionRoutes(on, () => {}, () => {}, () => ["avi"]);
const call = async (method: string, path: string, body?: unknown) => { const r = await app.request(path, { method, headers: { "x-ahi-review": "1", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: (await r.json()) as any }; };
const me = async () => forApp({ instances, can: {} }, who, base()).agents[0] as any;
const think = (runtime: "claude" | "codex" | "gemini", model: string) => setChatBrain(chatKey("avi", omer.userId, 0), { runtime, model });
const until = async (fn: () => unknown) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(fn(), "never happened"); };

test("levels come from each provider; what is not a thinking level, or is not taken, is not offered", async () => {
  assert.deepEqual(levelsFor({ runtime: "claude" }, "claude-opus-5-6"), five);
  assert.deepEqual(levelsFor({ runtime: "claude", model: "claude-opus-5-6[1m]" }), five);
  assert.deepEqual(levelsFor({ runtime: "claude", model: "claude-opus-4-6" }), ["low", "medium", "high", "max"]);
  assert.deepEqual(levelsFor({ runtime: "claude", model: "claude-haiku-4-5-20251001" }), []);
  assert.deepEqual(levelsFor({ runtime: "codex", model: "gpt-6.3-astra" }), five, "ultra and persistent are ways of working: Codex sends them as xhigh and off");
  busy = true;
  await refreshGeminiModels(google);
  assert.deepEqual(levelsFor({ runtime: "gemini", model: "gemini-4-neon" }), [], "Google could not say: nothing is claimed");
  busy = false;
  silent = "gemini-4-carbon";
  await refreshGeminiModels(google);
  assert.deepEqual(levelsFor({ runtime: "gemini", model: "auto" }), ["low"], "one it may pick has not answered: only the level every Gemini model has");
  assert.equal(effortFor({ runtime: "gemini", model: "auto" }, "xhigh"), "low");
  silent = "";
  await refreshGeminiModels(google);
  assert.deepEqual(levelsFor({ runtime: "gemini", model: "gemini-4-neon" }), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(levelsFor({ runtime: "gemini", model: "gemini-4-carbon" }), ["low", "medium", "high"]);
  assert.deepEqual(levelsFor({ runtime: "gemini", model: "gemini-9-gone" }), []);
  assert.deepEqual(levelsFor({ runtime: "gemini", model: "auto" }), ["low", "medium", "high"], "it may pick any of them: only what all of them take");
  const before = asks;
  await refreshGeminiModels(google);
  assert.equal(asks, before, "asked once per model, not at every refresh");
  resetCatalogCachesForTests();
  assert.deepEqual(geminiModels().models.find((m) => m.value === "gemini:gemini-4-neon")?.efforts, ["low", "medium", "high", "xhigh"], "kept over a restart");
});

/** A gateway that starts with this list on disk, in the shape an earlier version wrote. */
const oldFile = (models: object[]) => (json(join(state, "runtime-models-gemini.json"), { models, fetchedAt: new Date().toISOString() }), resetCatalogCachesForTests());
const auto = { runtime: "gemini", model: "auto" } as const, latest = { runtime: "gemini", model: "gemini-pro-latest" } as const, real = globalThis.fetch;

test("a moving name that does not answer at a refresh is not trusted for what it took before", async () => {
  const carbon = TAKES["gemini-4-carbon"];
  delete TAKES["gemini-4-carbon"];
  TAKES["gemini-pro-latest"] = ["LOW", "MEDIUM", "HIGH", "XHIGH"];
  try {
    await refreshGeminiModels(google);
    assert.ok(levelsFor(auto).includes("xhigh") && levelsFor(latest).includes("xhigh"));
    silent = "gemini-pro-latest";
    await refreshGeminiModels(google);
    assert.deepEqual(levelsFor(auto), ["low"]);
    assert.deepEqual(["xhigh", "high", "low"].map((l) => effortFor(auto, l)), ["low", "low", "low"]);
    assert.deepEqual(["xhigh", "high", "low"].map((l) => effortFor(latest, l)), [undefined, undefined, "low"], "Low is the only one it is sent");
    assert.ok(levelsFor({ runtime: "gemini", model: "gemini-4-neon" }).includes("xhigh"), "a name that stays put keeps what it said");
    silent = "";
    await refreshGeminiModels(google);
    assert.ok(levelsFor(auto).includes("xhigh"), "back when it answers");
  } finally {
    silent = "";
    delete TAKES["gemini-pro-latest"];
    TAKES["gemini-4-carbon"] = carbon;
    resetCatalogCachesForTests();
    await refreshGeminiModels(google);
  }
});

test("a list Google does not give is no answer either: moving names lose their higher levels, the others keep theirs", async () => {
  const carbon = TAKES["gemini-4-carbon"], neon = { runtime: "gemini", model: "gemini-4-neon" } as const;
  delete TAKES["gemini-4-carbon"];
  TAKES["gemini-pro-latest"] = ["LOW", "MEDIUM", "HIGH", "XHIGH"];
  try {
    for (const how of ["busy", "times out"] as const) {
      list = "answers";
      await refreshGeminiModels(google);
      assert.ok(levelsFor(auto).includes("xhigh") && levelsFor(latest).includes("xhigh"));
      list = how;
      await refreshGeminiModels(google);
      const now = () => [levelsFor(auto), effortFor(auto, "xhigh"), levelsFor(latest), effortFor(latest, "xhigh"), effortFor(latest, "low"), effortFor(neon, "xhigh")];
      assert.deepEqual(now(), [["low"], "low", [], undefined, "low", "xhigh"], how);
      resetCatalogCachesForTests();
      assert.deepEqual(now(), [["low"], "low", [], undefined, "low", "xhigh"], `${how}, after a restart`);
    }
  } finally {
    list = "answers";
    delete TAKES["gemini-pro-latest"];
    TAKES["gemini-4-carbon"] = carbon;
    resetCatalogCachesForTests();
    await refreshGeminiModels(google);
  }
});

test("each level's answer counts by itself: a refusal stays when another level could not be asked, and only what is missing is asked again", async () => {
  try {
    for (const id of ["gemini-pro-latest", "gemini-8-deep"]) {
      const b = { runtime: "gemini", model: id } as const;
      TAKES[id] = ["MEDIUM", "HIGH"];
      silent = `${id}:HIGH`;
      await refreshGeminiModels(google);
      assert.deepEqual([levelsFor(auto), effortFor(auto, "low"), effortFor(b, "low"), effortFor(b, "high")], [["medium"], "medium", "medium", "medium"], id);
      silent = "";
      const before = asks;
      await refreshGeminiModels(google);
      assert.deepEqual([levelsFor(b), levelsFor(auto), asks - before], [["medium", "high"], ["medium", "high"], id.endsWith("-latest") ? 4 : 1], id);
      silent = id;
      await refreshGeminiModels(google);
      if (id.endsWith("-latest")) assert.deepEqual([levelsFor(auto), effortFor(auto, "low"), effortFor(b, "low")], [[], undefined, undefined], "no answer does not take back a refusal");
      silent = "";
      delete TAKES[id];
      resetCatalogCachesForTests();
      rmSync(join(state, "runtime-models-gemini.json"));
    }
  } finally {
    silent = "";
    for (const id of ["gemini-pro-latest", "gemini-8-deep"]) delete TAKES[id];
    resetCatalogCachesForTests();
    await refreshGeminiModels(google);
  }
});

test("a gap in what is known never turns a pick into a costlier one, for the owner either, and the note says what happens", async () => {
  const b = { runtime: "gemini", model: "gemini-8-deep" } as const;
  try {
    geminiModels();
    json(join(state, "runtime-models-gemini.json"), { models: [{ value: "gemini:gemini-8-deep", label: "Deep", efforts: ["xhigh"] }], fetchedAt: new Date().toISOString(), shape: 3 });
    resetCatalogCachesForTests();
    assert.deepEqual(["xhigh", "max", "high"].map((l) => effortFor(b, forOthers({ effort: l }).effort)), [undefined, undefined, undefined], "somebody else");
    assert.deepEqual(["low", "medium", "high", "xhigh", "max"].map((l) => effortFor(b, l)), ["low", undefined, undefined, "xhigh", "xhigh"], "Omer");
    assert.equal(effortNote(b, "high"), "Deep does not offer High here, so it decides by itself how hard to think.");
    assert.equal(effortNote(b, "xhigh"), "");
    assert.deepEqual(levelsFor({ runtime: "gemini", model: "gemini-8-deep" }), ["xhigh"]);
  } finally {
    rmSync(join(state, "runtime-models-gemini.json"));
    resetCatalogCachesForTests();
    await refreshGeminiModels(google);
  }
});

test("a model is gone only when all four levels were asked and all four were not found; one such answer is not known", async () => {
  const b = { runtime: "gemini", model: "gemini-8-deep" } as const, isGone = () => !!geminiModels().models.find((m) => m.value === "gemini:gemini-8-deep")?.gone;
  TAKES["gemini-8-deep"] = ["LOW", "MEDIUM", "HIGH"];
  try {
    silent = "gemini-8-deep:HIGH";
    await refreshGeminiModels(google);
    silent = "";
    missing = "gemini-8-deep:HIGH";
    await refreshGeminiModels(google);
    assert.deepEqual([levelsFor(b), isGone()], [["low", "medium"], false]);
    missing = "";
    await refreshGeminiModels(google);
    assert.deepEqual([levelsFor(b), isGone()], [["low", "medium", "high"], false], "asked again, and there it is");
    assert.equal(geminiModels().models.find((m) => m.value === "gemini:gemini-9-gone")?.gone, true, "all four");
  } finally {
    silent = missing = "";
    delete TAKES["gemini-8-deep"];
    rmSync(join(state, "runtime-models-gemini.json"));
    resetCatalogCachesForTests();
    await refreshGeminiModels(google);
  }
});

test("Auto never sends Low when a model it may pick is known to refuse it, and the menu says the same", async () => {
  TAKES["gemini-8-deep"] = ["MEDIUM", "HIGH"];
  try {
    await refreshGeminiModels(google);
    assert.deepEqual(levelsFor(auto), ["medium", "high"]);
    assert.equal(effortFor(auto, "low"), "medium", "the lowest all of them take");
    assert.equal(effortFor(auto, "low"), "medium", "a call, which asks for Low");
    rmSync(join(state, "runtime-models-gemini.json"));
    TAKES["gemini-8-deep"] = [];
    resetCatalogCachesForTests();
    await refreshGeminiModels(google);
    assert.deepEqual([levelsFor(auto), effortFor(auto, "low")], [[], undefined], "one that takes no level at all");
  } finally {
    delete TAKES["gemini-8-deep"];
    rmSync(join(state, "runtime-models-gemini.json"));
    resetCatalogCachesForTests();
    await refreshGeminiModels(google);
  }
});

test("a list an earlier version saved: an empty entry takes nothing away from Auto, and is asked again at once", async () => {
  globalThis.fetch = google;
  try {
    oldFile([{ value: "gemini:gemini-4-neon", label: "Neon", efforts: ["low", "medium", "high", "xhigh"] }, { value: "gemini:gemini-4-carbon", label: "Carbon", efforts: ["low", "medium", "high"] }, { value: "gemini:gemini-9-gone", label: "Gone", efforts: [] }]);
    assert.deepEqual(levelsFor(auto), ["low"], "not known yet, so Low alone, but never nothing");
    await until(() => levelsFor(auto).length === 3);
    assert.equal(geminiModels().models.find((m) => m.value === "gemini:gemini-9-gone")?.gone, true);
    oldFile([{ value: "gemini:gemini-4-neon", label: "Neon" }]);
    geminiModels();
    await until(() => levelsFor({ runtime: "gemini", model: "gemini-4-neon" }).length === 4);
  } finally {
    globalThis.fetch = real;
  }
});

test("Codex: the exact arguments for each level and speed; nothing picked adds none", () => {
  const plain = codexAdapter.args(turn({}));
  assert.ok(!plain.some((x) => /model_reasoning_effort|service_tier/.test(x)));
  for (const l of five) { const a = codexAdapter.args(turn({ effort: l })); assert.equal(a[a.indexOf(`model_reasoning_effort="${l}"`) - 1], "-c"); }
  assert.ok(codexAdapter.args(turn({ speed: "fast" })).includes('service_tier="fast"'));
  assert.ok(codexAdapter.args(turn({ speed: "standard" })).includes('service_tier="default"'));
  const held = codexAdapter.args(turn({ effort: "max", speed: "standard", hook: { command: hookCommand() } })), last = (k: string) => held.filter((x) => x.startsWith(`${k}=`)).pop();
  assert.equal(last("model_reasoning_effort"), 'model_reasoning_effort="max"', "his pick comes after what the settings file said");
  assert.equal(last("service_tier"), 'service_tier="default"');
});

test("Gemini: the level is in the home that launch is given, one home per level, with the check still in it", () => {
  const settings = (t: object) => { const h = geminiAdapter.extraEnv(turn(t)).GEMINI_CLI_HOME; return { h, s: h !== dir && JSON.parse(readFileSync(join(h, ".gemini/settings.json"), "utf8")) }; };
  assert.equal(settings({}).h, dir, "nothing picked, no check: the home Gemini signed in from");
  const hook = { command: hookCommand() }, plain = settings({ hook });
  assert.equal(plain.s.modelConfigs, undefined, "nothing picked: today's settings");
  const homes = new Set([plain.h]);
  for (const l of ["low", "medium", "high", "xhigh"]) for (const h of [hook, undefined]) {
    const { h: home, s } = settings({ effort: l, hook: h });
    homes.add(home);
    assert.deepEqual(s.modelConfigs.customOverrides, [{ match: { isChatModel: true }, modelConfig: { generateContentConfig: { thinkingConfig: { thinkingLevel: l.toUpperCase() } } } }]);
    assert.equal(s.hooks?.BeforeTool[0].hooks[0].command, h?.command);
  }
  assert.equal(homes.size, 9, "two turns at once never share a settings file that differs");
});

test("Gemini: two turns at once, one that may only look and one that may act, each keep their own rule", () => {
  const gate = new AskGate({ url: () => "http://127.0.0.1:1/gate", notify: () => {}, wrote: async () => false } as any);
  for (const effort of [undefined, "high"]) {
    const look = gate.open(omer.userId, "avi", "look"), act = gate.open(omer.userId, "avi", "act"), homes = [look, act].map((g) => geminiAdapter.extraEnv(turn({ effort, hook: { command: g.hook } })).GEMINI_CLI_HOME);
    // Both programs read their settings only now, after both were written.
    const rules = homes.map((h) => JSON.parse(readFileSync(join(h, ".gemini/settings.json"), "utf8")).hooks.BeforeTool[0].hooks[0].command);
    assert.deepEqual(rules, [look.hook, act.hook], `at ${effort}`);
    assert.match(rules[0], / boxed \|\|/);
    assert.match(rules[1], / act \|\|/);
    assert.equal(geminiAdapter.extraEnv(turn({ effort, hook: { command: look.hook } })).GEMINI_CLI_HOME, homes[0], "the same turn again makes no new home");
  }
  assert.ok(readdirSync(join(state, "app")).filter((x) => x.startsWith("gemini-home")).length <= 20, "three kinds of check and none, at four levels and none");
});

test("Gemini signed in without a key: no level is offered or sent", () => {
  const neon = { runtime: "gemini", model: "gemini-4-neon" } as const, key = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    assert.deepEqual([levelsFor(neon), effortFor(neon, "high"), effortFor(neon, "low"), levelsFor({ ...neon, model: "auto" }), ownLevel(neon)], [[], undefined, undefined, [], null]);
    assert.equal(geminiAdapter.extraEnv(turn({ effort: "high" })).GEMINI_CLI_HOME, dir, "it stays in the home it signed in from");
  } finally {
    process.env.GEMINI_API_KEY = key;
  }
});

test("a level the model lacks runs at the nearest one below, and he is told", () => {
  const carbon = { runtime: "gemini", model: "gemini-4-carbon" } as const, haiku = { runtime: "claude", model: "claude-haiku-4-5-20251001" } as const, opus46 = { runtime: "claude", model: "claude-opus-4-6" } as const;
  assert.equal(effortFor(carbon, "xhigh"), "high");
  assert.equal(effortFor(carbon, "medium"), "medium");
  assert.equal(effortFor(opus46, "xhigh"), "high");
  assert.equal(effortFor(haiku, "high"), undefined);
  assert.equal(effortFor(carbon, undefined), undefined);
  assert.equal(effortFor({ runtime: "codex", model: "gpt-not-listed" }, "low"), "low", "a model this server knows nothing of gets what was asked, as today");
  assert.equal(effortFor({ runtime: "gemini", model: "gemini-not-listed" }, "high"), undefined, "Google refuses the whole turn for a wrong level");
  assert.equal(effortFor({ runtime: "gemini", model: "gemini-not-listed" }, "low"), "low", "every Gemini model has Low");
  assert.equal(effortFor({ runtime: "gemini", model: "gemini-9-gone" }, "low"), undefined, "Google said it takes none");
  assert.match(effortNote(carbon, "xhigh"), /Extra high.*runs at High/);
  assert.match(effortNote(haiku, "high"), /no effort setting/);
  assert.equal(effortNote(carbon, "low"), "");
  assert.equal(effortNote(carbon, undefined), "");
});

test("the default is what the program itself says, asked again when its settings change", async () => {
  const opus = { runtime: "claude", model: "claude-opus-5-6" } as const, old = { runtime: "claude", model: "claude-opus-4-6" } as const;
  let told = 0;
  onEffortKnown(() => told++);
  assert.equal(ownLevel(opus), null, "not known yet, so nothing is claimed");
  await until(() => ownLevel(opus));
  assert.equal(ownLevel(opus), "medium");
  assert.equal(told, 1);
  ownLevel(old);
  await until(() => ownLevel(old));
  assert.equal(ownLevel(old), "high", "it says extra high, which this model runs at high");
  const count = () => readFileSync(join(dir, "asked"), "utf8").trim().split("\n");
  assert.equal(count().length, 2, "asked once each");
  assert.match(count()[0], /^-p \/effort status --model claude-opus-5-6 /);
  json(join(dir, "claude/settings.json"), {});
  ownLevel(opus);
  await until(() => count().length === 3);
  const astra = { runtime: "codex", model: "gpt-6.3-astra" } as const;
  assert.equal(ownLevel(astra), "medium", "from its settings file");
  assert.equal(ownSpeed(), "fast");
  writeFileSync(config, "\n");
  assert.equal(ownLevel(astra), "high", "none there: the model's own");
  assert.equal(ownSpeed(), "standard");
  assert.match(fastFor(astra)!, /2 times.*Uses the plan faster/);
  assert.equal(fastFor({ runtime: "codex", model: "gpt-6-plain" }), null);
  assert.equal(fastFor(opus), null);
});

test("a conversation saved as Fast stays at low and shows it; a new pick is what the turn is given; calls keep their own", async () => {
  json(join(state, "app/chat-choices.json"), { [chatKey("avi", omer.userId, 0)]: { speed: "fast" } });
  assert.equal(planTurn(omer, "avi").options.effort, "low");
  assert.equal((await me()).session.effort, "low");
  for (const l of five) {
    assert.equal((await call("POST", "/app/session", { bot: "avi", effort: l })).body.effort, l);
    assert.equal(planTurn(omer, "avi").options.effort, l);
  }
  assert.equal((await call("POST", "/app/session", { bot: "avi", effort: "ultra" })).status, 400);
  assert.equal(planTurn(omer, "avi").options.speed, undefined);
  await call("POST", "/app/session", { bot: "avi", speed: "standard" });
  assert.equal(planTurn(omer, "avi").options.speed, "standard");
  await heldTurn(omer, "avi", undefined, async (o) => (assert.deepEqual([o.effort, o.speed], [undefined, undefined], "a call"), { response: "" }));
  await call("POST", "/app/session", { bot: "avi", effort: "low" });
  const kept = () => JSON.parse(readFileSync(join(state, "app/chat-choices.json"), "utf8"))[chatKey("avi", omer.userId, 0)];
  assert.equal(kept().speed, "fast", "the version before this one reads low as Fast");
  await call("POST", "/app/session", { bot: "avi", effort: "standard" });
  assert.equal(kept().speed, "standard");
  assert.equal(planTurn(omer, "avi").options.effort, undefined, "back to today's turn");
});

test("the menu: levels of the model in use, the default by name, and nothing where there is nothing", async () => {
  think("claude", "claude-opus-5-6");
  await until(() => ownLevel({ runtime: "claude", model: "claude-opus-5-6" }));
  let a = await me();
  assert.deepEqual(a.effort, { levels: five, own: "medium", runs: "medium", note: "", calls: "low" });
  assert.equal(a.fast, null, "Claude's fast mode is paid beside the plan, so it is not offered");
  await call("POST", "/app/session", { bot: "avi", effort: "xhigh" });
  think("claude", "claude-opus-4-6");
  a = await me();
  assert.deepEqual([a.effort.levels, a.effort.runs, a.session.effort], [["low", "medium", "high", "max"], "high", "xhigh"]);
  assert.match(a.effort.note, /runs at High/);
  think("claude", "claude-haiku-4-5-20251001");
  assert.deepEqual((await me()).effort.levels, []);
  think("codex", "gpt-6.3-astra");
  a = await me();
  assert.equal(a.effort.runs, "xhigh", "his pick is back where the model has it");
  assert.match(a.fast, /2 times/);
  const s = forApp({ instances, can: {} }, who, base()) as any;
  assert.deepEqual(s.efforts.map((e: any) => e.label), ["Standard", "Low", "Medium", "High", "Extra high", "Max"]);
});

test("somebody else: up to High, no faster lane, held where it is saved, in the menu and at the turn", async () => {
  who = dina;
  try {
    think("claude", "claude-opus-5-6");
    setChatBrain(chatKey("avi", dina.userId, 0), { runtime: "codex", model: "gpt-6.3-astra" });
    for (const body of [{ effort: "xhigh" }, { effort: "max" }, { speed: "fast" }]) assert.equal((await call("POST", "/app/session", { bot: "avi", ...body })).status, 403, JSON.stringify(body));
    for (const effort of ["standard", "low", "medium", "high"]) assert.equal((await call("POST", "/app/session", { bot: "avi", effort })).body.effort, effort);
    const a = await me();
    assert.deepEqual([a.effort.levels, a.fast], [["low", "medium", "high"], null]);
    // Kept from a time when they could: the turn is still held.
    json(join(state, "app/chat-choices.json"), { [chatKey("avi", dina.userId, 0)]: { effort: "max", lane: "fast" } });
    const { options } = planTurn(dina, "avi");
    assert.deepEqual([options.effort, options.speed], ["high", "standard"]);
    assert.deepEqual([(await me()).session.effort, (await me()).session.speed], ["high", "standard"]);
  } finally {
    who = omer;
  }
  assert.equal((await call("POST", "/app/session", { bot: "avi", effort: "max", speed: "fast" })).status, 200, "the owner may");
});

test("the menu's line about calls says what a call really runs at", async () => {
  for (const [runtime, model, says] of [["claude", "claude-opus-5-6", "low"], ["claude", "claude-haiku-4-5-20251001", null], ["codex", "gpt-6-plain", "low"]] as const) {
    think(runtime, model);
    assert.equal((await me()).effort.calls, says, model);
  }
});

test("a switch said or typed in the chat says so too when his level is not there", () => {
  const go = (message: string, effort?: string) => routeTurn({ botName: "avi", chatId: 0, message, principal: omer.userId, canSwitch: true, claudeModel: "claude-opus-5-6", effort }).reply!;
  assert.match(go("/brain claude haiku 4.5", "xhigh"), /no effort setting/);
  assert.doesNotMatch(go("/brain claude haiku 4.5"), /effort/);
  assert.doesNotMatch(go("/brain claude opus 5.6", "xhigh"), /effort|runs at/);
  assert.ok(codexModels().models.length);
});
