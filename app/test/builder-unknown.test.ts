/** A build that does not say who makes it, and a file in a folder on Windows: nothing is made up, and the file is found. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "builder-"));
process.env.AHI_GATEWAY_STATE_DIR = join(dir, "state");
const { Today } = await import("../src/app-next/today.js");
const { docPath, resolveDoc } = await import("../src/doc-tree.js");

test("a build without a builder has no name on it, and a routine has the agent it runs as", () => {
  const at = new Date().toISOString();
  const today = new Today({
    instances: [], calendar: null, runs: () => [{ id: "b1", name: "desk", agent: "", state: "running" }] as never, needs: () => ({ open: [], done: [] }) as never, mayBuilds: () => true, mayCalendar: () => false, lead: () => "nora",
    timeline: { builds: () => [{ build: "b1", updated: at }], read: () => [{ type: "record", ts: at, record: { kind: "progress", at, finished: "The desk opens." } }] } as never,
    routines: () => [{ id: "r1", title: "Morning", next: null, last: { at, ok: true, said: "All clear" } }],
  });
  const done = (today as any).done({ userId: "omer", agents: ["nora"] }) as Array<{ id: string; who: string }>;
  assert.deepEqual(done.map((d) => [d.id.split("@")[0], d.who]).sort(), [["b1", ""], ["r1", "nora"]]);
});

test("a file in a folder is written with / on every computer, so the tree finds it", () => {
  const rel = docPath("C:\\Users\\dana\\AHI", "C:\\Users\\dana\\AHI\\Work\\Offers\\may.md", win32);
  assert.equal(rel, "Work/Offers/may.md");
  mkdirSync(join(dir, "Work", "Offers"), { recursive: true });
  writeFileSync(join(dir, "Work", "Offers", "may.md"), "x");
  assert.equal(resolveDoc(dir, rel, "file", true), join(dir, "Work", "Offers", "may.md"));
});
