/**
 * The app reads its menus from GET /app/setup: a part that is not set up is in no menu, a brain that signed out is said on
 * every screen (to everyone, with the way in for the owner only), and Settings is the one place that names an unlinked brain.
 */
import { strict as assert } from "node:assert";
import { register } from "node:module";
import { afterEach, describe, it } from "node:test";

process.env.NODE_ENV = "development";
register("data:text/javascript," + encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }'));
const g = globalThis as Record<string, unknown>;
g.IS_REACT_ACT_ENVIRONMENT = true;
const { act, create, createElement, installReactGlobal } = await import("../web/test-support/renderer.js");
installReactGlobal();
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.document ??= { visibilityState: "visible", querySelector: () => null, addEventListener() {}, removeEventListener() {} };
g.navigator ??= { userAgent: "test" };
g.window ??= { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), location: { protocol: "https:", host: "app.test" }, addEventListener() {}, removeEventListener() {}, history: { state: null } };
/** The server: /app/setup answers `served`, everything else is not there. */
let served: unknown = null;
const posts: string[] = [];
g.fetch = async (url: string, init?: { method?: string; body?: string }) => {
  if (init?.method === "POST") posts.push(`${url} ${init.body ?? ""}`);
  return /^\/app\/setup/.test(String(url)) && served ? new Response(JSON.stringify(served), { status: 200 }) : new Response("{}", { status: 404 });
};

const { __setSetup, isSetUp, loadSetup, mayLink } = await import("../web/src/lib/setup.js");
const { WORLD, canOpen, pageVisible } = await import("../web/src/redesign/nav.js");
const { actions, getState } = await import("../web/src/store.js");
const { default: AttentionBar } = await import("../web/src/components/AttentionBar.js");
const { default: SetupSection } = await import("../web/src/redesign/SetupSection.js");
const { default: SettingsPage, setSettingsSection } = await import("../web/src/redesign/SettingsPage.js");
const { SettingsNav } = await import("../web/src/redesign/Team.js");
const { default: Connections } = await import("../web/src/redesign/Connections.js");

const can = (over: Record<string, boolean> = {}) => ({ mail: false, vault: false, builds: false, review: true, push: false, search: false, files: true, banks: false, fingerprint: false, ...over });
const answer = (over: Record<string, unknown> = {}) => ({
  install: { version: "0.3.0", kind: "desktop", system: "windows" },
  brains: [{ id: "claude", label: "Claude", ready: true, why: null, models: [] }],
  can: can(), parts: { mail: { state: "unavailable", why: "needs-client" } },
  links: { canOpenSetup: true, brains: [{ id: "claude", label: "Claude", state: "ready", why: null, runs: true }, { id: "codex", label: "Codex", state: "off", why: "not-linked", runs: false }], voices: [] },
  ...over,
}) as never;
const signedOut = { brains: [{ id: "claude", label: "Claude", ready: false, why: "signed-out", models: [] }] };
const as = (admin: boolean) => act(async () => actions.loggedIn({ userId: admin ? "owner" : "guest", name: "Dana", admin, agents: ["michael"] } as never));

let root: ReturnType<typeof create> | null = null;
const show = async (node: unknown) => { await act(async () => { root = create(node as never); }); return JSON.stringify(root!.toJSON()); };
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; served = null; posts.length = 0;
  __setSetup(null);
});

describe("menus", () => {
  it("hide what is not set up, and show it the moment it is", async () => {
    __setSetup(answer());
    const menu = () => WORLD.filter((d) => pageVisible(d.page, true)).map((d) => d.page);
    assert.deepEqual(menu(), ["documents", "finances"]);
    assert.equal(canOpen("builds", true), false);
    served = answer({ can: can({ mail: true, vault: true, builds: true }) });
    await loadSetup();
    assert.deepEqual(menu(), ["documents", "finances", "vault", "gmail"]);
    assert.equal(canOpen("builds", true), true);
    assert.equal(canOpen("vault", false), false, "set up is not permission: an owner's page stays the owner's");
  });
  it("before the first answer nothing is hidden; after it, only what the server names; a lost answer changes nothing", async () => {
    assert.equal(isSetUp("mail"), true);
    __setSetup(answer());
    await loadSetup(); // 404
    assert.equal(isSetUp("mail"), false, "what was known stands");
    assert.equal(isSetUp("a-part-this-server-never-heard-of"), false, "an older server's silence is not a yes");
  });
  it("Bank links follow the bank links, not the vault they are kept in", async () => {
    await as(true);
    __setSetup(answer({ can: can({ vault: true, banks: false }) }));
    assert.doesNotMatch(await show(createElement(Connections, {})), /Bank links/);
  });
  it("Settings has no section, and no page behind it, for what does not work here or is not this person's", async () => {
    await as(true); __setSetup(answer()); served = answer();
    const list = () => JSON.stringify(root!.toJSON());
    assert.doesNotMatch(await show(createElement(SettingsNav, {})), /Passkeys/);
    assert.match(list(), /What is set up/);
    await act(async () => { served = answer({ can: can({ fingerprint: true }) }); await loadSetup(); });
    assert.match(list(), /Passkeys/);
    await act(async () => { served = answer({ links: null }); await loadSetup(); }); // another admin: not this AHI's owner
    assert.doesNotMatch(list(), /What is set up|Passkeys/);
    await act(async () => root!.unmount());
    setSettingsSection("passkeys");
    assert.doesNotMatch(await show(createElement(SettingsPage, {})), /passkey/i);
    await act(async () => root!.unmount());
    setSettingsSection("notifications");
    const alerts = await show(createElement(SettingsPage, {}));
    assert.doesNotMatch(alerts, /This device/); assert.match(alerts, /Alerts inside AHI|In-app/i, "the alerts inside the app work without push");
    setSettingsSection("appearance");
  });
  it("Connections → Your apps lists only what works here", async () => {
    await as(true);
    __setSetup(answer()); served = answer();
    const none = await show(createElement(Connections, {}));
    assert.doesNotMatch(none, /Bank links|Notifications|Web and image search/);
    assert.match(none, /Workspace folders/);
    await act(async () => { served = answer({ can: can({ banks: true, search: true }) }); await loadSetup(); });
    const some = JSON.stringify(root!.toJSON());
    assert.match(some, /Bank links/); assert.match(some, /Web and image search/); assert.doesNotMatch(some, /"Notifications"/);
  });
});

describe("who is signed in", () => {
  it("the owner's answer goes with the owner, also one that was still on its way", async () => {
    await as(true);
    served = answer({ mail: [{ id: "1", email: "dana@example.org" }] });
    const slow = loadSetup(); // asked as the owner…
    await act(async () => actions.loggedOut());
    await slow; // …answered after they left
    assert.equal(mayLink(), false);
    await act(async () => { served = answer(); await loadSetup(); });
    assert.equal(mayLink(), true);
    await as(false);
    served = null; await loadSetup(); // the member's own question fails: the owner's answer must not be there instead
    assert.equal(mayLink(), false);
  });
  it("a slow answer never undoes a newer one", async () => {
    await as(true);
    const real = g.fetch; let late: (r: Response) => void = () => {};
    g.fetch = () => new Promise<Response>((r) => { late = r; });
    const first = loadSetup();
    g.fetch = real; served = answer({ can: can({ mail: true }) });
    await loadSetup();
    late(new Response(JSON.stringify(answer()), { status: 200 }));
    await first;
    assert.equal(isSetUp("mail"), true);
  });
});

describe("a brain that signed out", () => {
  it("is said to the owner with the way in, which opens Settings", async () => {
    await as(true); __setSetup(answer(signedOut));
    assert.match(await show(createElement(AttentionBar, {})), /Claude is signed out/);
    assert.equal(root!.root.findAll((n) => n.props.className === "attn-x").length, 0, "it cannot be waved away");
    await act(async () => root!.root.findAll((n) => n.props.className === "attn-main")[0].props.onClick());
    assert.equal(getState().settingsOpen, true);
    await act(async () => actions.toggleSettings(false));
  });
  it("is said to a member too, who gets no button that does nothing", async () => {
    await as(false); __setSetup(answer({ ...signedOut, links: null }));
    const bar = await show(createElement(AttentionBar, {}));
    assert.match(bar, /Claude is signed out/); assert.doesNotMatch(bar, /Sign in/);
  });
  it("nothing is said while it works, or before the server has answered", async () => {
    await as(true);
    assert.equal(await show(createElement(AttentionBar, {})), "null");
    await act(async () => { served = answer(); await loadSetup(); });
    assert.equal(JSON.stringify(root!.toJSON()), "null");
  });
});

describe("Settings → What is set up", () => {
  it("names the unlinked brain and opens AHI Setup on its page", async () => {
    await as(true); __setSetup(answer()); served = answer();
    const said: string[] = [];
    assert.match(await show(createElement(SetupSection, { onSaved: (s?: string) => said.push(s ?? "") })), /Codex.*Not connected/);
    await act(async () => root!.root.findAll((n) => n.props["aria-label"] === "Codex: open AHI Setup")[0].props.onClick());
    assert.deepEqual(posts, ['/app/setup/open {"screen":"models"}']);
    assert.equal(said.length, 1);
  });
  it("on a server there is no window to open, so it says where to go instead", async () => {
    const a = answer({ install: { version: "0.3.0", kind: "server", system: "linux" }, links: { canOpenSetup: false, brains: [], voices: [{ id: "openai", label: "OpenAI", speaks: true, listens: true, state: "off" }] } });
    await as(true); __setSetup(a); served = a;
    const page = await show(createElement(SetupSection, { onSaved() {} }));
    assert.match(page, /open AHI Setup on the server/); assert.doesNotMatch(page, /"Link"/);
  });
});
