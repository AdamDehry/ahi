/** The new app's Hebrew (web/src/next/he.ts): every sentence in the code has one, and nothing that goes in between is lost. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const NEXT = resolve(import.meta.dirname, "../web/src/next"), ROOT = resolve(import.meta.dirname, "../..");
const files = readdirSync(NEXT).filter((f) => /\.tsx?$/.test(f) && !/^(he|tr)\./.test(f));
const code = files.map((f) => readFileSync(join(NEXT, f), "utf8")).join("\n");
const he = readFileSync(join(NEXT, "he.ts"), "utf8");
const words = Function(`return ${he.slice(he.indexOf("useWords(") + 9, he.lastIndexOf(")"))}`)() as { say: Record<string, string>; count: Record<string, string[]> };
const holes = (s: string) => (s.match(/\{\d\}/g) ?? []).sort().join();

test("every sentence on screen has its Hebrew", () => {
  const said = [...code.matchAll(/\btrx?\(\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]) as string);
  assert.ok(said.length > 1500, `${said.length} found`);
  assert.deepEqual([...new Set(said)].filter((s) => !(s in words.say)), []);
  const counted = [...code.matchAll(/\bcount\([^"\n]*?, "([a-z ]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(counted)].filter((s) => !(s in words.count)), []);
});

/** The server's own sentences reach the page whole, and are known there by the words around a name or a number (tr.ts, `said`). */
test("what the server asks him, and what it says about his money, has its Hebrew", async () => {
  const { said, useWords } = await import("../web/src/next/tr.js"), src = (f: string) => readFileSync(join(ROOT, "app/src", f), "utf8");
  useWords(words);
  const whys = [...(src("browser/risk.ts") + src("browser/host.ts") + src("app-next/panel-live.ts")).matchAll(/\bwhy: (?:"([^"]+)"|`([^`]+)`)/g)].map((m) => m[1] ?? m[2].replace(/\$\{[^}]*\}/g, "a.example"));
  assert.ok(whys.length > 15, `${whys.length} found`);
  const all = [...whys,
    "On a.example: let the page send one thing to a.example", "On a.example: let the page send 3 things to a.example, b.example", "On a.example: leave this page for another", "On a.example: press “Go on”",
    "At most 10 files go on one message.", "Nothing to send.", "This money book was started by somebody else here. It was not opened.", "No starting sheet is set up for you on this server.",
    "A Bank is on your Experian report", "Balance $1,200 as of 2026-01-05. It was not here, so it was added as yours. Open it to say whose it is.", "Balance $1,200 as of 2026-01-05. It looks the same as A Bank, so it is in no total until you say if it is.",
    "A Bank 0000 moved up $100", "A Bank 0000 moved down $100", "Was $100 as of 2026-01-05, now $200 as of 2026-02-05 (100%). Owner: you.", "A Bank 0000 is 40 days old", "Source bank; freshness window 30 days.", "A Bank did not refresh"];
  assert.deepEqual(all.filter((t) => !/[\u0590-\u05ff]/.test(said(t))), []);
});

test("what goes in between is in both, and the Hebrew is Hebrew", () => {
  assert.deepEqual(Object.entries(words.say).filter(([en, h]) => holes(en) !== holes(h)).map(([en]) => en), []);
  const same = new Set(["Gmail", "Google", "WhatsApp Business", "Ctrl", "Face ID", "Touch ID", "Windows Hello", "ahi", "Android", "Mac", "Windows", "{0} MB", "{0} KB"]);
  assert.deepEqual(Object.entries(words.say).filter(([en, h]) => !/[\u0590-\u05ff]/.test(h) && !same.has(en)).map(([en]) => en), []);
  for (const [k, v] of Object.entries(words.count)) assert.ok(v.length === 2 && v[1].includes("{n}"), k);
});

test("the step check runs when it is started through a linked folder too", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-link-"));
  symlinkSync(join(ROOT, "app/scripts"), join(dir, "scripts"), process.platform === "win32" ? "junction" : "dir");
  const run = spawnSync(process.execPath, [join(dir, "scripts/ask-start.mjs")], {
    env: { PATH: process.env.PATH!, AHI_GATE_MODE: "look", AHI_GATE_URL: "http://127.0.0.1:9/", AHI_GATE_TOKEN: "x" },
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: "a", content: "b" } }), encoding: "utf8",
  });
  assert.match(run.stdout, /deny/, "a check that says nothing lets the step run");
});

test("the server knows the answered record by the words the script writes", async () => {
  const { ANSWERED_FINISHED } = await import("../src/foreman-messages/answer.js");
  assert.ok(readFileSync(join(ROOT, "foreman/bin/build_answered.sh"), "utf8").includes(`--finished "${ANSWERED_FINISHED}"`));
});
