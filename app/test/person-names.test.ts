/** Two people never share a folder or a file, whatever their names; a home from before keeps what it has; a stranger's message is nobody's. */
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "ahi-names-"));
let n = 0;
/** A home of its own, as this version, or the one before it, left it. */
function home(files: Record<string, string> = {}): string {
  const root = join(dir, String(++n));
  Object.assign(process.env, { AHI_GATEWAY_STATE_DIR: join(root, "state"), AHI_GATEWAY_BUSINESS_DIR: join(root, "business") });
  mkdirSync(join(root, "state"), { recursive: true });
  for (const [f, text] of Object.entries(files)) (mkdirSync(join(root, f, ".."), { recursive: true }), writeFileSync(join(root, f), text));
  return root;
}
home();
const { NOBODY, isPerson, keepPersonNames, personName, plainFolder, plainName, settlePersonNames } = await import("../src/person-names.js");
const { multiUserPaths } = await import("../src/multi-user-paths.js");
const { contentDisposition } = await import("../src/media-store.js");
afterEach(() => settlePersonNames([]));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const KINDS = ["folder", "push", "mail"] as const, unique = (ids: string[]) => KINDS.forEach((k) => assert.equal(new Set(ids.map((i) => personName(i, k).toLowerCase())).size, ids.length, `${k}: ${ids.map((i) => personName(i, k))}`));

describe("each person's own files", () => {
  it("nothing is written before this server may open the home, and then who has which name is kept", () => {
    const root = home({ "business/unknown/x": "" }), list = join(root, "state/person-names.json");
    settlePersonNames(["דנה"]);
    assert.deepEqual([personName("דנה"), existsSync(list)], ["unknown", false]);
    keepPersonNames();
    assert.equal(JSON.parse(readFileSync(list, "utf8")).names["דנה"].folder, "unknown");
    settlePersonNames(["דנה", "נעה"]);
    assert.ok(JSON.parse(readFileSync(list, "utf8")).names["נעה"].folder, "a later one as they come");
  });
  it("two names that were one folder are two, in every kind of file, and names in Hebrew are not one another", () => {
    home();
    const ids = ["jo ann", "jo-ann", "jo_ann", "jo.ann", "דנה", "נעה", "דן-1", "unknown", "nobody", "..", ".", "con", "a/b", "a\\b", "_system", NOBODY];
    settlePersonNames(ids.filter((i) => i !== NOBODY));
    unique(ids);
    assert.equal(personName("jo-ann"), "jo-ann", "a name that is a file name is used as it is");
    for (const i of ids) assert.match(personName(i), /^[a-z0-9_-][a-z0-9._-]*$/, `${i} stays inside the folder`);
  });
  it("a made name that is somebody's real one is made again, whoever comes first", () => {
    home();
    settlePersonNames(["jo ann"]);
    const made = personName("jo ann");
    home();
    settlePersonNames(["jo ann", made]);
    assert.equal(personName(made), made);
    unique(["jo ann", made]);
    home();
    settlePersonNames(["jo ann"]);
    settlePersonNames(["jo ann", made]);
    assert.equal(personName("jo ann"), made, "what is given stays");
    unique(["jo ann", made]);
    assert.notEqual(plainFolder("jo ann"), plainFolder(made));
  });
  it("Sam R. finds the conversation, its archive and the notes a home from 0.2.7 has under that name", async () => {
    const line = (text: string) => ({ type: "message", bot: "michael", direction: "in", contentType: "text", text, timestamp: "2026-11-01T10:00:00.000Z", chatId: 0, userId: "sam r.", meta: { messageId: text } });
    // What 0.2.7 wrote: the folder by its rule (safeSegment), the files under the id itself.
    const { safeSegment } = await import("../src/multi-user-paths.js"), at = `business/${safeSegment("sam r.", "unknown")}/sessions/messages/michael`;
    const root = home({ [`${at}/sam r..json`]: JSON.stringify([line("new")]), [`${at}/sam r..archive.jsonl`]: `${JSON.stringify(line("old"))}\n` });
    settlePersonNames(["sam r.", "sam r"], true);
    const store = await import("../src/message-store.js");
    assert.deepEqual(store.getFullThreadForUser("michael", "sam r.").map((m) => m.text), ["old", "new"]);
    assert.deepEqual(store.getFullThreadForUser("michael", "sam r"), []);
    assert.equal(plainName("sam r."), "sam r.");
    assert.equal(plainFolder("sam r.", false), "sam r.");
    assert.notEqual(plainFolder("sam r.", true), "sam r.", "Windows would open Sam R's");
    assert.ok(existsSync(root));
  });
  it("on Windows a folder of notes stays with whoever has it, also when somebody comes whose name it is there", () => {
    const w = (id: string) => plainFolder(id, true), same = (a: string, b: string) => a.replace(/[. ]+$/, "") === b.replace(/[. ]+$/, ""), root = home();
    keepPersonNames();
    settlePersonNames(["sam r.", "jo."], true);
    assert.deepEqual([w("sam r."), w("jo.")], ["sam r.", "jo."], "nobody else has it there");
    settlePersonNames(["sam r", "sam r.", "jo", "jo.", "sam r.."], true);
    assert.deepEqual([w("sam r."), w("jo.")], ["sam r.", "jo."], "it stays theirs");
    const all = ["sam r", "sam r.", "jo", "jo.", "sam r.."];
    all.forEach((a, i) => all.slice(i + 1).forEach((b) => assert.ok(!same(w(a), w(b)), `${a} and ${b}`)));
    assert.equal(JSON.parse(readFileSync(join(root, "state/person-names.json"), "utf8")).names["sam r."].notes, "sam r.", "kept for the next start");
    settlePersonNames(["jo"], true);
    assert.ok(!same(w("jo"), "jo."), "somebody left; what they had is not handed on");
    home();
    settlePersonNames(["jo.", "jo"], true);
    assert.equal(w("jo"), "jo", "both here from the start: the one it is called after has it");
    assert.ok(!same(w("jo."), "jo"));
  });
  it("a home from before whose owner has a Hebrew name keeps its folder, its alerts and its mail; the next person gets their own", () => {
    const root = home({ "business/unknown/sessions/messages/michael/דנה.json": "[]", "state/push/---.json": "{}", "state/gmail/___.json": "[]" });
    settlePersonNames(["דנה"]);
    assert.equal(multiUserPaths("דנה").businessRoot, join(root, "business", "unknown"));
    assert.deepEqual(KINDS.map((k) => personName("דנה", k)), ["unknown", "---", "___"]);
    settlePersonNames(["דנה", "נעה", "unknown"]);
    unique(["דנה", "נעה", "unknown", NOBODY]);
    assert.equal(personName("דנה"), "unknown", "still theirs");
    assert.equal(existsSync(join(root, "business", personName("נעה"))), false, "the second starts empty");
    settlePersonNames(["נעה"]); // somebody left; what they had is not handed on
    settlePersonNames(["נעה", "תמר"]);
    unique(["נעה", "תמר", "דנה"]);
  });
  it("the owner comes before others for an old shared name, and whoever has it as their real name before both", () => {
    home({ "business/unknown/x": "", "business/jo-ann/x": "" });
    settlePersonNames(["דנה", "jo ann", "jo-ann", "נעה"]);
    assert.deepEqual(["דנה", "jo-ann"].map((i) => personName(i)), ["unknown", "jo-ann"]);
    unique(["דנה", "jo ann", "jo-ann", "נעה"]);
  });
  it("somebody who comes later under the name another person's files have does not get them", () => {
    home({ "business/jo-ann/x": "", "state/gmail/jo_ann.json": "[]" });
    settlePersonNames(["jo ann"]);
    assert.deepEqual([personName("jo ann"), personName("jo ann", "mail")], ["jo-ann", "jo_ann"]);
    settlePersonNames(["jo ann", "jo-ann", "jo_ann"]);
    unique(["jo ann", "jo-ann", "jo_ann"]);
  });
  it("a list of names that cannot be read stops the start: a guess could give one person another's files", () => {
    const root = home({ "state/person-names.json": "{" });
    assert.throws(() => settlePersonNames(["דנה"]));
    assert.equal(readFileSync(join(root, "state/person-names.json"), "utf8"), "{");
    home();
  });
});

describe("a person called Unknown", () => {
  it("is a person: only what nobody here wrote is everybody's", () => {
    home();
    assert.equal(isPerson("unknown"), false, "in a file from before, where nobody has that name");
    settlePersonNames(["omer", "unknown"]);
    assert.deepEqual([isPerson("unknown"), isPerson(NOBODY), isPerson(null), isPerson("omer")], [true, false, false, true]);
    assert.notEqual(personName("unknown"), personName(NOBODY));
  });
});
it("a file name in Hebrew can be sent", () => assert.doesNotThrow(() => new Headers({ "Content-Disposition": contentDisposition("attachment", "חשבון דנה.pdf") })));

describe("what a person with a name in Hebrew can do", () => {
  it("marks a run as read, is sent a file, and owns what waits for them", async () => {
    home();
    settlePersonNames(["דנה", "נעה"]);
    const { ReadState } = await import("../src/schedule/read-state.js"), { checkRecipient } = await import("../src/chat-files/service.js");
    const read = new ReadState(join(dir, "reads"));
    assert.equal(read.mark("דנה", ["run-1"]), 1);
    assert.deepEqual([read.read("דנה").has("run-1"), read.read("נעה").has("run-1")], [true, false]);
    const dana = { userId: "דנה", name: "דנה", agents: ["michael"] } as never;
    assert.equal(checkRecipient({ user: (id: string) => (id === "דנה" ? dana : null), bots: () => ["michael"] } as never, "דנה", "michael").ok, true);
  });
});
