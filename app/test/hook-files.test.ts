/** The check in front of other brains' tools is tried again whenever any file it is made of changes. */
import assert from "node:assert/strict";
import { readFileSync, statSync, utimesSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
process.env.AHI_CODEX_BIN = process.execPath;
const { HOOK_FILES, program } = await import("../src/runtimes/hooked.js");

test("every file the check brings in counts, and a change to any one of them is another check", () => {
  const all = new Set<string>(), add = (f: string) => {
    if (all.has(f)) return;
    all.add(f);
    for (const m of readFileSync(f, "utf8").matchAll(/(?:from|import\()\s*["'](\.[^"']+)["']|new URL\("([^"]+\.mjs)", import\.meta\.url\)/g)) add(resolve(dirname(f), m[1] ?? m[2]));
  };
  add(resolve("scripts/ask-start.mjs"));
  assert.ok(all.size > 1);
  assert.deepEqual([...HOOK_FILES].sort(), [...all].sort());
  for (const f of all) {
    const was = statSync(f), before = program("codex");
    assert.ok(before);
    try {
      utimesSync(f, was.atime, new Date(was.mtimeMs + 5_000));
      assert.notEqual(program("codex"), before, f);
    } finally {
      utimesSync(f, was.atime, was.mtime);
    }
  }
});
