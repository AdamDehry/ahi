// Stopped and replaced runs, a brief and the build it became, the groups ideas and routines share, and a routine's card.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { BriefFile } from "../src/review/brief-header.js";
import { builtFrom } from "../src/review/built.js";
import { readBuilds } from "../src/review/ledger.js";
import { deriveWorkTree } from "../src/work-tree/tree.js";

const dir = mkdtempSync(join(tmpdir(), "sorted-"));
process.env.AHI_GATEWAY_STATE_DIR = join(dir, "state");
const { Categories } = await import("../src/app-next/categories.js");
const { readCard, cardWords } = await import("../src/app-next/routine-card.js");
const put = (p: string, v: unknown) => { const f = join(dir, p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v)); return f; };
const run = (id: string, events: Array<[string, string]>, brief?: string) => {
  const ts = Date.UTC(+id.slice(0, 4), +id.slice(4, 6) - 1, +id.slice(6, 8), +id.slice(9, 11)) / 1000;
  put(`builds/${id}/meta.json`, { build_id: id, name: id.slice(16), agent: "zali", created: ts, ...(brief ? { prompt: `Your brief is at /x/foreman/briefs/${brief}.md, read it first.` } : {}) });
  put(`builds/${id}/events.jsonl`, events.map(([type, detail], i) => JSON.stringify({ ts: ts + i * 60, type, detail })).join("\n"));
};
const brief = (stem: string, name = stem.replace(/-\d{8}$/, "")) => ({ path: `/b/${stem}.md`, stem, sha256: stem, mtime: "", title: stem, result: { valid: true, errors: [], header: { name } } }) as unknown as BriefFile;

run("20261005-010000-page-check", [["status:failed", "never launched; workdir claim released"], ["status:abandoned", "ledger hygiene: never launched; superseded by 20261005-020000-page-check (done)"]], "page-check-20261005");
run("20261006-010000-lost", [["status:failed", "never launched; workdir claim released"]], "lost-20261006");
run("20261007-010000-read", [["started", ""], ["status:abandoned", "closed by foreman"]], "read-usage-20261007");
run("20261008-010000-desk", [["started", ""], ["status:done", ""]], "desk-20261008");
run("20261009-010000-desk-r2", [["started", ""], ["status:abandoned", "closed by foreman"]], "desk-20261008");
run("20261010-010000-now", [["started", ""]], "now-20261010");
const runs = readBuilds(join(dir, "builds"), new Date(0), { includeRunning: true });

test("a run that never started and was finished by a later one is done; a stopped one is closed; neither waits", () => {
  const t = deriveWorkTree({ runs, sections: new Map([["20261007-010000-read", "stuck"], ["20261010-010000-now", "moving"]]), registry: { projects: [], routines: [] }, now: new Date("2026-10-11T00:00:00Z") });
  const all = Object.fromEntries(t.projects.flatMap((p) => p.builds).map((l) => [l.id.slice(16), l.state]));
  assert.deepEqual(all, { "page-check": "live", lost: "closed", read: "closed", "desk-r2": "closed", now: "running" });
  assert.deepEqual(t.projects.flatMap((p) => p.whatsLeft).map((l) => l.id), ["20261010-010000-now"]);
});
test("a brief is known by the build it became", () => {
  const board = [{ source: "build", builds: ["20261012-010000-old-one"], closed_at: "2026-10-13T00:00:00Z" }] as never;
  const b = builtFrom(["page-check-20261005", "lost-20261006", "read-usage-20261007", "desk-20261008", "now-20261010", "old-one-20261012", "old-one-20261020", "never-20261001"].map((s) => brief(s)), runs, board);
  const got = Object.fromEntries([...b].map(([p, v]) => [p.slice(3, -3), `${v.state} ${v.build.slice(16)}`]));
  assert.deepEqual(got, { "page-check-20261005": "done page-check", "read-usage-20261007": "stopped read", "desk-20261008": "done desk", "now-20261010": "running now", "old-one-20261012": "done old-one" }, "never launched, never built and written after the old run stay open");
});
test("ideas and routines sort by his choice, the project, then the words; the rest is asked once", async () => {
  let asked = 0;
  const c = new Categories(() => async () => (asked++, "home"), put("categories.json", {
    groups: [{ id: "ahi", name: "AHI system" }, { id: "business", name: "Business" }, { id: "personal", name: "Personal" }],
    categories: [{ id: "ahi", name: "AHI system", group: "ahi", words: ["agents?", "app"] }, { id: "shop", name: "Shop", group: "business", projects: ["shop-site"], words: ["orders?", "listings?"] }, { id: "home", name: "Home", group: "personal", words: ["garden", "house"] }],
  }));
  const at = (title: string, more = {}) => c.sort([{ key: `idea:${title}`, title, ...more }])[0];
  assert.deepEqual([at("Orders on the listing"), at("A garden planner"), at("Talk to the agents from the car app"), at("Anything", { project: "shop-site" })], ["shop", "home", "ahi", "shop"]);
  assert.equal(at("Zebra stripes"), null);
  at("Zebra stripes");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([at("Zebra stripes"), asked], ["home", 1]);
  const own = c.make("The boat", "personal");
  c.put("idea:Zebra stripes", own.id);
  assert.equal(at("Zebra stripes"), own.id);
  assert.equal(c.make("the boat", "personal").id, own.id, "no second one of the same name");
  assert.throws(() => c.make("X", "nowhere"));
  assert.throws(() => c.put("idea:x", "nowhere"));
});
test("nobody's own categories ship: a new install has the three groups and nothing named after a person or a business", () => {
  const c = new Categories(undefined, join(dir, "none.json")).list();
  assert.deepEqual(c.groups.map((g) => g.name), ["AHI system", "Business", "Personal"]);
  assert.deepEqual(c.categories.filter((x) => !x.id.startsWith("own-")).map((x) => x.name), ["AHI system", "Other business", "Other personal"]);
  assert.match(readFileSync(join(process.cwd(), ".gitignore"), "utf8"), /^config\/categories\.json$/m);
});
test("a card is cleaned, its words are readable, and a broken one is plain words", () => {
  const { card, rest } = readCard('```card\n{"headline":"Dry","big":84,"rows":[{"icon":"<b>","text":"Rain","value":"10%"},{"x":1}],"list":["a",{}],"look":"yes","evil":"<script>"}\n```\nMore.');
  assert.deepEqual([card, rest], [{ headline: "Dry", big: "84", rows: [{ icon: "dot", text: "Rain", value: "10%" }], list: ["a"] }, "More."]);
  assert.equal(cardWords(card, rest), "Dry: 84\n- Rain: 10%\n- a\n\nMore.");
  const bad = readCard('```card\n{"headline": "Dry",\n```');
  assert.equal(bad.card, null);
  assert.ok(!/[{}`]/.test(bad.rest) && /Dry/.test(bad.rest));
  assert.deepEqual(readCard("Just words"), { card: null, rest: "Just words" });
});
