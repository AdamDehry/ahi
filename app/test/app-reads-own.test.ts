/** Classic's reads of a conversation say who the page believes is signed in, so a cookie changed in another tab brings nothing of theirs. */
import { strict as assert } from "node:assert";
import { test } from "node:test";

const mem = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { get length() { return mem.size; }, key: (i: number) => [...mem.keys()][i] ?? null, getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) },
  window: { addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true },
});
const OWNER = { userId: "omer", name: "Omer", admin: true, agents: ["michael"] };

test("reads say who they are for; when somebody else is signed in by now nothing is taken in and it is asked who", async () => {
  const { ensureLoaded, fetchPanelPage } = await import("../web/src/lib/mediaPanel.ts"), { fetchMessages } = await import("../web/src/lib/api.ts"), store = await import("../web/src/store.ts"), was = globalThis.fetch;
  store.actions.sessionResolved(OWNER as never);
  const said: string[] = [];
  let as = "omer";
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const who = (init?.headers as Record<string, string> | undefined)?.["X-AHI-As"];
    said.push(`${String(url).split("?")[0]} ${who ?? "-"}`);
    if (String(url) === "/ui/session") return Response.json({ user: { ...OWNER, userId: as, name: as } });
    if (who && who !== as) return Response.json({ error: "someone else" }, { status: 412 });
    return Response.json([{ type: "message", bot: "michael", direction: "in", contentType: "text", text: `private to ${as}`, timestamp: "2026-01-01T00:00:00.000Z", chatId: 0, userId: as, senderName: as, meta: { messageId: "m-1" } }]);
  }) as typeof fetch;
  try {
    as = "noa";
    assert.equal(await ensureLoaded("michael", "older"), null);
    assert.equal(JSON.stringify(store.getState().threads).includes("private to noa"), false, "hers in his page");
    assert.deepEqual(said.slice(0, 2), ["/ui/messages omer", "/ui/session -"]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(store.getState().user?.userId, "noa", "it asked who is signed in");
    store.actions.sessionResolved(OWNER as never);
    assert.equal(await fetchMessages("michael"), null);
    await assert.rejects(fetchPanelPage("files", "all", null));
    assert.deepEqual(said.filter((x) => /media|messages/.test(x)).slice(1), ["/ui/messages omer", "/app/media omer"]);
    as = "omer";
    store.actions.sessionResolved(OWNER as never);
    assert.equal((await fetchMessages("michael"))!.length, 1, "as himself he gets his own");
  } finally {
    globalThis.fetch = was;
  }
});

test("a person whose name is in Hebrew can use the app: the name goes in a header a browser accepts, and the server knows it", async () => {
  const { fetchAs } = await import("../web/src/lib/as.ts"), store = await import("../web/src/store.ts"), { decoded, sentAs } = await import("../src/dashboard.ts");
  store.actions.sessionResolved({ ...OWNER, userId: "דנה", name: "דנה" } as never);
  let said = "";
  await fetchAs("/app/setup", {}, (async (_url: string, init?: RequestInit) => {
    said = new Headers(init?.headers).get("x-ahi-as")!; // throws where a browser would
    return Response.json({});
  }) as typeof fetch);
  const is = (userId: string, as: string) => sentAs({ userId }, as) || sentAs({ userId }, decoded(as));
  assert.equal(is("דנה", said), true);
  assert.equal(is("נעה", said), false, "and nobody else");
  for (const old of ["omer", "jo ann", "50% dana", "josé"]) assert.equal(is(old, old), true, `an app from before still says ${old}`);
});
