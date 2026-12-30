// The costs list: an empty or broken file never takes the place of a full one, and there is a copy for each day.
import { after, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "costs-")), FILE = join(root, "config", "costs.json"), COPIES = join(root, "state", "costs-copies");
process.env.OPERATING_COSTS_PATH = FILE;
process.env.AHI_GATEWAY_STATE_DIR = join(root, "state");
const { addPersonalEntry, backupCosts, costsFromCopy, deletePersonalEntry, getEntries, loadCosts, updatePersonalEntry } = await import("../src/operating-costs.js");
const entry = (n: number) => ({ id: `e${n}`, service: `S${n}`, bucket: "personal", category: "Other", used_for: null, cost_type: "fixed", monthly_cost_fixed: n, monthly_cost_estimate: null, billing_url: null, notes: null, active: true });
const put = (n: number) => writeFileSync(FILE, JSON.stringify({ schema_version: 1, updated: "2026-07-01", entries: Array.from({ length: n }, (_, i) => entry(i)) }));
describe("operating costs", () => {
  beforeEach(() => { rmSync(root, { recursive: true, force: true }); mkdirSync(join(root, "config"), { recursive: true }); mkdirSync(join(root, "state")); });
  after(() => rmSync(root, { recursive: true, force: true }));
  it("reading a missing file writes nothing (this once emptied it)", () => {
    assert.deepEqual(getEntries(), []);
    assert.equal(existsSync(FILE), false);
  });
  it("one copy a day, never of an empty or broken list; the oldest go", () => {
    put(30);
    assert.equal(backupCosts(), true);
    assert.equal(backupCosts(), false, "today has one");
    put(0);
    assert.equal(backupCosts(new Date("2030-01-01")), false);
    writeFileSync(FILE, "{");
    assert.equal(backupCosts(new Date("2030-01-01")), false);
    put(3);
    for (let i = 0; i < 95; i++) backupCosts(new Date(Date.UTC(2030, 0, 1 + i)));
    assert.equal(readdirSync(COPIES).length, 90);
  });
  it("gone or broken: the copy is what he sees, and a change goes onto the copy, with the broken file put aside", () => {
    put(30);
    backupCosts();
    rmSync(FILE);
    assert.equal(getEntries().length, 30);
    writeFileSync(FILE, "{ broken");
    assert.equal(loadCosts().entries.length, 30);
    assert.equal(addPersonalEntry({ service: "New", category: "Other" }).ok, true);
    assert.equal(JSON.parse(readFileSync(FILE, "utf8")).entries.length, 31);
    const aside = readdirSync(join(root, "config")).find((f) => f.includes(".unreadable-"))!;
    assert.equal(readFileSync(join(root, "config", aside), "utf8"), "{ broken");
  });
  it("a list that went on from a copy says so: which day's, and that the damaged one is kept; for two weeks", () => {
    put(3);
    assert.equal(costsFromCopy(), null);
    backupCosts(new Date("2031-05-04T10:00:00Z"));
    for (const [bad, kept] of [['{"entries":[null]}', true], [null, false], ["", true]] as const) {
      if (bad !== null) writeFileSync(FILE, bad);
      else rmSync(FILE);
      assert.deepEqual([costsFromCopy()?.day, costsFromCopy()?.kept], ["2031-05-04", kept], "before anything is changed");
      assert.equal(addPersonalEntry({ service: "New", category: "Other" }).ok, true);
      assert.deepEqual([costsFromCopy()?.day, costsFromCopy()?.kept], ["2031-05-04", kept], "and after");
      assert.equal(updatePersonalEntry("e1", { monthly_cost_fixed: 9 }).ok, true);
      assert.ok(costsFromCopy());
      assert.equal(costsFromCopy(Date.now() + 15 * 86_400_000), null);
    }
  });
  it("ordinary changes work, down to the last entry", () => {
    put(2);
    assert.equal(updatePersonalEntry("e1", { monthly_cost_fixed: 9 }).ok, true);
    assert.equal(deletePersonalEntry("e0").ok, true);
    assert.equal(deletePersonalEntry("e1").ok, true);
    assert.deepEqual(getEntries(), []);
  });
  it("empty although a full copy is there: the copy is shown, and a change goes onto it; emptied by him, it stays empty", () => {
    put(30);
    backupCosts();
    put(0);
    assert.equal(getEntries().length, 30, "an empty list nobody emptied is one that got lost");
    assert.equal(updatePersonalEntry("e1", { monthly_cost_fixed: 9 }).ok, true);
    assert.equal(JSON.parse(readFileSync(FILE, "utf8")).entries.length, 30);
    for (let i = 0; i < 30; i++) assert.equal(deletePersonalEntry(`e${i}`).ok, true);
    assert.deepEqual([getEntries().length, loadCosts().entries.length], [0, 0], "he emptied it");
    assert.equal(addPersonalEntry({ service: "New", category: "Other" }).ok, true);
    assert.equal(getEntries().length, 1);
    assert.equal(JSON.parse(readFileSync(FILE, "utf8")).emptied, undefined, "the mark is for that one time");
  });
});
