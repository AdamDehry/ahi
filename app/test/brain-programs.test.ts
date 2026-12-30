/** Where a brain's program is looked for, and which brain a routine asks: by what works here. */
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "brain-programs-")), sys = join(dir, "sys"), own = join(dir, "ai/tools/node_modules/@openai/codex"), home = join(dir, "ai/providers/codex");
for (const d of [sys, home]) mkdirSync(d, { recursive: true });
for (const k of ["AHI_CODEX_BIN", "AHI_CLAUDE_BIN", "GEMINI_API_KEY"]) delete process.env[k];
Object.assign(process.env, { AHI_AI_ROOT: join(dir, "ai"), AHI_GATEWAY_STATE_DIR: join(dir, "state"), PATH: sys });
const program = (file: string) => (writeFileSync(file, `#!/bin/sh\n[ "$1" = login ] && [ "$HOME" = "${home}" ]\n`), chmodSync(file, 0o755), file);
const { Brains, brainProgram, claudeWorks } = await import("../src/setup/brains.js");

test("a home with no Codex of its own uses the one this computer has, as Setup did, with AHI's own sign-in", { skip: process.platform === "win32" }, async () => {
  assert.equal(brainProgram("codex"), null);
  const mine = program(join(sys, "codex")); assert.deepEqual(brainProgram("codex"), { command: mine, prefix: [] });
  const b = new Brains({ stateFile: join(dir, "seen.json") }); await b.refresh();
  assert.deepEqual(b.list().map((x) => [x.id, x.state]), [["claude", "off"], ["codex", "ready"], ["gemini", "off"]]);
  assert.equal(claudeWorks(b), false, "a routine goes to Codex");
});

test("the program Setup tried is found although this server's PATH is another; a copy inside AHI comes before both; one that is gone is passed over", { skip: process.platform === "win32" }, () => {
  rmSync(join(sys, "codex")); const named = program(join(dir, "elsewhere")); process.env.AHI_CODEX_BIN = named;
  assert.equal(brainProgram("codex")!.command, named);
  mkdirSync(own, { recursive: true }); writeFileSync(join(own, "package.json"), JSON.stringify({ bin: { codex: "codex.js" } }));
  assert.equal(brainProgram("codex")!.command, named, "a copy that is only half there is none");
  writeFileSync(join(own, "codex.js"), ""); assert.deepEqual(brainProgram("codex"), { command: process.execPath, prefix: [join(own, "codex.js")] });
  rmSync(own, { recursive: true }); rmSync(named); assert.equal(brainProgram("codex"), null);
});

test("a routine asks Claude when it works, or when nothing else does", () => {
  const at = (claude: string, codex: string, known = true) => claudeWorks({ known, list: () => [{ id: "claude", state: claude, runs: true }, { id: "codex", state: codex, runs: true }] } as never);
  assert.deepEqual([at("ready", "ready"), at("ready", "off"), at("attention", "off"), at("attention", "ready"), at("off", "ready"), at("off", "off"), at("off", "off", false)], [true, true, true, false, false, false, true]);
});
