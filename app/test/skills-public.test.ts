/**
 * The skills that ship are exported from the maker's own shelf. This knows the SHAPES a working note leaves behind (a
 * ruling with its date, a ticket, what was left on an account, whose machine it ran on), so an export that brings one
 * back fails here and not in somebody's download.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), "../../skills");
const SHAPES: Array<[string, RegExp]> = [
  ["a ticket or a ruling by number", /\b(?:H-\d{3}|[FRG]-\d{1,3}(?:\([a-z]\)|\b(?!x)))/],
  ["a ruling with its day", /\((?:the )?owner,? \d{1,2}\/\d{1,2}|\bowner'?s (?:standing )?ruling\b/i],
  ["a day with no year in brackets", /\((?:[^()\n]{0,60}, )?(?:0?[1-9]|1[0-2])\/(?:1[3-9]|2\d|3[01]|0[1-9])\)/],
  ["what was left on an account", /\b[\d,.]+ credits (?:at start|left|remaining)\b/i],
  ["whose account or machine it was", /\b(?:on|to) (?:the owner's|his|her) (?:account|Mac|WhatsApp)\b/],
  ["what somebody in particular runs", /\bthe (?:user|owner)(?:'s|’s) (?:[\w-]+ )?(?:CRM|dealership|company)\b|\bbusiness[- ]crm\b/i],
  ["a build by its working name", /\bbuild `[a-z0-9-]+`/],
];
function* files(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) e.isDirectory() ? yield* files(join(dir, e.name)) : /\.(md|py|sh|m?js|ts|ya?ml|json|txt)$/.test(e.name) && (yield join(dir, e.name));
}

test("each shape is seen where it stands, and an ordinary line is not", () => {
  const hit = (s: string) => SHAPES.filter(([, re]) => re.test(s)).map(([what]) => what);
  for (const s of ["see F-9(b)", "over H-037", "(owner, 1/15, final word)", "The owner's ruling: no", "prices (measured, 1/28)", "1,000.50 credits at start", "Resolve on the owner's Mac", "build `some-thing`", "Pull it from the user's CRM", "the owner’s own company"]) assert.equal(hit(s).length >= 1, true, s);
  for (const s of ["(1/2) and (2/2)", "a front 3/4 view", "asks the owner first", "the user's own words", "a small company", "7 credits a second", "npm run build", "P-256"]) assert.deepEqual(hit(s), [], s);
});
test("no skill that ships carries one", () => {
  const found: string[] = [];
  for (const f of files(SKILLS)) readFileSync(f, "utf8").split("\n").forEach((line, i) => SHAPES.forEach(([what, re]) => re.test(line) && found.push(`${relative(SKILLS, f)}:${i + 1} ${what}: ${line.trim().slice(0, 120)}`)));
  assert.deepEqual(found, []);
});
