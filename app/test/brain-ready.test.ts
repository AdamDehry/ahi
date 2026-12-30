/** What the menus show as signed in can be picked: a brain is ready when its own program says so, also where its sign-in is not a file. */
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "ahi-ready-")), out = join(dir, "out"), codex = join(dir, "codex.mjs");
writeFileSync(codex, `#!/usr/bin/env node\nimport { existsSync } from "node:fs";\nprocess.exit(process.argv[2] === "login" && existsSync(${JSON.stringify(out)}) ? 1 : 0);\n`);
chmodSync(codex, 0o755);
mkdirSync(join(dir, "home"));
Object.assign(process.env, { HOME: join(dir, "home"), CODEX_HOME: join(dir, "home"), AHI_GATEWAY_STATE_DIR: join(dir, "state"), AHI_CODEX_BIN: codex, AHI_CLAUDE_BIN: codex });
const { installBrains } = await import("../src/setup/brains.js"), { runtimeReady } = await import("../src/runtimes/route.js");
after(() => { installBrains().close(); rmSync(dir, { recursive: true, force: true }); });

it("Codex can be picked when its own program says it is signed in, with no sign-in file, and not once it says it is out", async () => {
  await installBrains().refresh();
  assert.equal(installBrains().list().find((b) => b.id === "codex")?.state, "ready");
  assert.deepEqual(runtimeReady("codex"), { ok: true });
  writeFileSync(out, "");
  await installBrains().refresh();
  assert.deepEqual(runtimeReady("codex"), { ok: false, why: "isn't signed in" });
});
