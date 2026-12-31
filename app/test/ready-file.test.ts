/** A file made ready for Share is there for one more tap on the same thing, and never the old copy of one that changed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ReadyFile } from "../web/src/next/ready";

const f = new File(["the first draft"], "offers.md");
test("the one more tap gets it at once, with nothing asked of the server, and once only", () => {
  const r = new ReadyFile(), win = {};
  r.keep(win, "work/offers.md", "2027-01-02T10:00:00.000Z", f);
  assert.deepEqual(r.take(win, "work/offers.md"), { file: f, version: "2027-01-02T10:00:00.000Z" });
  assert.equal(r.take(win, "work/offers.md"), null);
  r.keep(win, "work/offers.md", "9-9-15-7", f, "10-10-15-7");
  assert.equal(r.take(win, "work/offers.md", "10-10-15-7")?.file, f, "the page still shows the one before");
});
test("not where the page shows a newer one, for another file, in a window opened again, after a minute, or once it was let go of", () => {
  let t = 0;
  const r = new ReadyFile(() => t), win = {}, at = "2027-01-02T10:00:00.000Z", keep = () => r.keep(win, "a.md", at, f);
  keep(); assert.equal(r.take(win, "a.md", "2027-01-02T10:00:01.000Z"), null, "it was changed since");
  keep(); assert.equal(r.take(win, "a.md", "2027-01-02T09:00:00.000Z"), null, "or an older one was put in its place, with an earlier time on it");
  assert.equal(r.take(win, "a.md", at), null, "and the old copy is gone");
  keep(); assert.equal(r.take(win, "b.md"), null);
  keep(); assert.equal(r.take({}, "a.md"), null, "closed and opened again");
  keep(); t = 60_001; assert.equal(r.take(win, "a.md"), null);
  t = 0; keep(); r.clear(); assert.equal(r.take(win, "a.md"), null);
  r.keep(null, "a.md", at, f); assert.equal(r.take(null, "a.md"), null, "with no window open it is not kept");
});
test("refused twice, then shared: it is kept again with the version it has", () => {
  const r = new ReadyFile(), win = {}, at = "2027-01-02T10:00:00.000Z";
  r.keep(win, "a.md", at, f);
  for (let n = 0; n < 2; n++) { const k = r.take(win, "a.md", at)!; assert.equal(k.file, f); r.keep(win, "a.md", k.version, k.file); }
  assert.equal(r.take(win, "a.md", at)?.file, f);
});
