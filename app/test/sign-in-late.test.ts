/** "Who is signed in?" was asked, a code or a token signed this device in, and only then the old answer came: nobody. It is not signed out. */
import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("data:text/javascript," + encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }'));
const mem = new Map<string, string>(), g = globalThis as Record<string, unknown>, on = { addEventListener() {}, removeEventListener() {} };
g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
g.document ??= { visibilityState: "visible", documentElement: { dataset: {}, style: {} }, querySelector: () => null, ...on };
g.window ??= { matchMedia: () => ({ matches: false, ...on }), location: { protocol: "https:", host: "app.test", hash: "", search: "" }, history: { state: null }, ...on };
g.navigator ??= { userAgent: "", platform: "", maxTouchPoints: 0, onLine: true, language: "en" };
Object.assign(g, on, { innerWidth: 400, innerHeight: 800, matchMedia: (g.window as { matchMedia: unknown }).matchMedia, history: { state: null, replaceState() {}, pushState() {} }, requestAnimationFrame: (f: () => void) => setTimeout(f, 0) });
g.location ??= (g.window as { location: unknown }).location;

const { actions, getState } = await import("../web/src/store.js");
const { checkSession, stillSignedIn } = await import("../web/src/lib/session.js"), { markOut, outDone } = await import("../web/src/lib/signed-out.js");
const { recheckSession } = await import("../web/src/lib/outbox.js");
const omer = { userId: "omer", name: "Omer", agents: [], admin: true } as never;
/** Answers when told to. */
const asked: Array<(status: number) => void> = [];
g.fetch = (url: string) => new Promise((ok) => (url === "/ui/session" ? asked.push((status) => ok(new Response("{}", { status }))) : ok(new Response("{}"))));
const settle = () => new Promise((r) => setTimeout(r, 20));

for (const [name, ask] of Object.entries({ "as the app opens": checkSession, "after a refused send": recheckSession, "after the line dropped": stillSignedIn })) {
  test(`${name}: an answer from before a sign-in does not end it, and one from after it does`, async () => {
    actions.loggedOut();
    void ask();
    await settle();
    actions.loggedIn(omer);
    asked.pop()!(401);
    await settle();
    assert.equal(getState().user?.userId, "omer");
    void ask();
    await settle();
    asked.pop()!(401);
    await settle();
    assert.equal(getState().user, null, "signed out elsewhere: this one counts");
  });
}

test("after the line dropped: an answer from before a sign-out that another tab made is about before, and changes nothing here", async () => {
  actions.loggedIn(omer);
  void stillSignedIn();
  await settle();
  (markOut(), outDone());
  asked.pop()!(401);
  await settle();
  assert.equal(getState().user?.userId, "omer");
});
