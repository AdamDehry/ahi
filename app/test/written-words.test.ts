/** Words from a message, a mail or a file are never a control of the app, by a tap or by a key. What the cleaner takes out is proven in a browser; this keeps every way in on the one cleaner and the one rule. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const web = join(import.meta.dirname, "../web/src"), all = readdirSync(web, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => [f, readFileSync(join(web, f), "utf8")] as const);
test("one cleaner, with our own marks, names and fields left out", () => {
  assert.deepEqual(all.filter(([, s]) => /DOMPurify\.sanitize\(/.test(s)).map(([f]) => f), ["lib/markdown.ts"]);
  const s = all.find(([f]) => f === "lib/markdown.ts")![1];
  assert.match(s, /ALLOW_DATA_ATTR: false/);
  for (const a of ["id", "name", "form", "tabindex", "contenteditable"]) assert.ok(s.includes(`"${a}"`), a);
});
test("what a tap or a key runs is asked of one place, which leaves written words out", () => {
  const core = all.find(([f]) => f === "next/core.tsx")![1];
  assert.match(core, /function control\([\s\S]*?closest\("\[data-words\]"\)/);
  for (const [f, s] of all.filter(([f]) => f.startsWith("next/"))) for (const m of s.matchAll(/\brun\((\w+)\.dataset\.(?:a|enter)/g)) assert.match(s.slice(Math.max(0, m.index - 300), m.index), new RegExp(`${m[1]} = [^\\n]*control\\(`), f);
});
