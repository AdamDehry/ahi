/** What stands in a message box is kept per person and agent, and a tab writes only what it changed itself. */
import { strict as assert } from "node:assert";
import { it } from "node:test";

const m = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } },
});
type Cache = typeof import("../web/src/lib/cache.js");
const tab = async () => (await import("../web/src/lib/cache.js")) as Cache;
const user = { userId: "דנה", name: "דנה", agents: ["michael", "avi"] } as never;
const at = (drafts: Record<string, string>, more = {}) => ({ user, threads: {}, activeBot: "michael", drafts, ...more });

it("an older install's drafts are still there, and get a record of their own", async () => {
  m.set("ahi-web-snapshot-v1", JSON.stringify(at({ michael: "from before" })));
  const a = await tab(), had = a.loadSnapshot()!;
  assert.equal(had.drafts!.michael, "from before");
  a.saveSnapshot(at(had.drafts!) as never);
  a.draftsOnlyHere();
  assert.match(m.get("ahi-draft-v1:דנה:michael")!, /from before/);
  assert.equal(JSON.parse(m.get("ahi-web-snapshot-v1")!).drafts.michael, "from before", "for a version before this one");
  m.clear();
});

it("a second tab that changes something else does not write its own empty box over a draft", async () => {
  type Store = typeof import("../web/src/lib/draft-store.js");
  const page = async (n: number) => (await import(`../web/src/lib/draft-store.js?page=${n}`)) as Store, a = await page(1), b = await page(2);
  a.openDrafts("דנה"), b.openDrafts("דנה");
  a.writeDrafts("דנה", { drafts: { michael: "a long letter" } });
  b.writeDrafts("דנה", { drafts: { michael: "", avi: "other words" } });
  assert.deepEqual((await page(3)).openDrafts("דנה").drafts, { michael: "a long letter", avi: "other words" });
  a.writeDrafts("דנה", { drafts: { michael: "" } });
  assert.deepEqual((await page(4)).openDrafts("דנה").drafts, { avi: "other words" }, "sent or emptied by the tab that wrote it: gone");
});

it("what the next message is about stays with its draft, and nobody else on this device gets either", async () => {
  m.clear();
  const a = await tab(), about = { kind: "task", id: "t1", title: "The roof" };
  a.saveSnapshot(at({ michael: "yes to this" }, { abouts: { michael: about }, answerLinks: { michael: [{ build: "b", record: "r", quote: "> q" }] } }) as never);
  a.draftsOnlyHere();
  const { openDrafts } = await import("../web/src/lib/draft-store.js");
  assert.deepEqual(openDrafts("דנה"), { drafts: { michael: "yes to this" }, answerLinks: { michael: [{ build: "b", record: "r", quote: "> q" }] }, abouts: { michael: about } });
  assert.deepEqual(openDrafts("דן").drafts, {});
  (await import("../web/src/lib/signed-out.js")).nobodyHere(); // as session.ts says before it
  a.saveSnapshot({ user: null, threads: {}, activeBot: null, drafts: {} } as never);
  assert.equal(m.size, 0, "signed out: nothing of it stays");
});
