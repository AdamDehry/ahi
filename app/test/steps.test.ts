// How an agent got to its answer: plain lines in order, nothing secret in any of them, and nobody else's.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "steps-"));
process.env.AHI_GATEWAY_STATE_DIR = root;
process.env.CODEX_LIVE_SECRETS_DIR = join(root, "none");
process.env.STEPS_TEST_API_KEY = "a-plain-looking-value";
const { Steps, clean, describeTool, stepRoutes } = await import("../src/app-next/steps.js");
const { followReply, liveRepliesFor } = await import("../src/dashboard-turns.js");

describe("steps", () => {
  after(() => rmSync(root, { recursive: true, force: true }));

  it("a secret does not show, however a command carries it", () => {
    const s = "Zx9-hunter-22";
    for (const c of [
      `PGPASSWORD=${s} psql`, `export DB_PASSWORD='${s} two words'`, `mysql -u root -p${s} shop`, `curl -u omer:${s} https://x.example`, `curl --user "omer:${s}" https://x.example`,
      `sshpass -p ${s} ssh box`, `tool --password ${s}`, `tool --password="${s} more"`, `tool --token=${s}`, `curl -H 'Cookie: session=${s}; b=2' x`, `curl -H "Authorization: Basic ${s}" x`, `curl -H 'X-Api-Key: ${s}'`,
      `curl -d '{"user":"a","password":"${s}"}' x`, `curl 'https://x.example/?api_key=${s}&a=1'`, `git clone https://omer:${s}@git.example/x`, `echo '{"code": "${s}"}'`,
    ]) assert.ok(!clean(c).includes("hunter"), `${c}\n→ ${clean(c)}`);
    assert.ok(!clean("the value a-plain-looking-value was used").includes("plain-looking"), "a value this server holds");
    assert.equal(clean("card 4111 1111 1111 1111, account 123456789012, 078-05-1120").replace(/[^\d]/g, ""), "");
    for (const c of ["ls -la /home/x", "git log --oneline -5", "node --test test/a.test.ts", "grep -p foo", "PASSWORD=$PW run", "python3 -c 'print(1)'"]) assert.equal(clean(c), c, "an ordinary command is left as it is");
  });
  it("a secret met once in a turn is hidden wherever it comes back", () => {
    const steps = new Steps(true);
    steps.took({ kind: "tool", id: "1", name: "mcp__playwright__browser_type", input: { element: "Password", text: "correct horse" } });
    steps.took({ kind: "tool", id: "2", name: "Bash", input: { command: "PGPASSWORD=velvetmoon psql", description: "Try velvetmoon" } });
    steps.took({ kind: "result", id: "2", failed: true, text: "login with velvetmoon was refused; password: tulip77 is old" });
    steps.said("I typed correct horse and it said no.");
    assert.ok(!/velvet|horse|tulip/.test(JSON.stringify(steps.all())), JSON.stringify(steps.all()));
  });
  it("a short one is hidden too, where it stands by itself", () => {
    const steps = new Steps(true);
    steps.took({ kind: "tool", id: "1", name: "mcp__playwright__browser_type", input: { element: "CVV", text: "123" } });
    steps.took({ kind: "tool", id: "2", name: "Bash", input: { command: "pay --pin 77 --on 2026-12-28", description: "Pay 1230 at 10:123" } });
    steps.took({ kind: "result", id: "2", failed: true, text: "cvv '123' refused, pin 77. Order 41123, 2026-12-28" });
    const all = JSON.stringify(steps.all());
    assert.ok(!/\b123\b(?!0)/.test(all.replace("10:123", "")) && !/\b77\b/.test(all), all);
    assert.ok(all.includes("41123") && all.includes("2026-12-28") && all.includes("1230"), all);
  });
  it("what is typed into a page or handed to an app is never described", () => {
    for (const n of ["mcp__playwright__browser_type", "mcp__ahiapp_notion__notion-create-page", "mcp__crm__save_note", "Write", "Edit"])
      assert.ok(!JSON.stringify(describeTool(n, { text: "typed", value: "typed", content: "typed", old_string: "typed", new_string: "typed", title: "typed", file_path: "/a/b.md" })).includes("typed"), n);
    assert.equal(describeTool("mcp__playwright__browser_navigate", { url: "https://www.city.example/x?session=1" }).line, "Opened a page in the browser\u00a0· city.example");
    assert.equal(describeTool("Bash", { command: "ls", description: "List the files" }).line, "Ran a command\u00a0· List the files");
    assert.equal(describeTool("mcp__ahiapp_notion__notion-search", {}).line, "Used Notion\u00a0· search");
  });
  it("remarks and tools in order; a remark ends where the next tool begins; one that failed says so", () => {
    const told: any[] = [], steps = new Steps(true, (s) => told.push({ ...s })), r = followReply("omer", "michael", { messageId: "m", clientMessageId: null }, steps);
    const ev = (e: any) => r.note({ streamId: "s", ...e });
    ev({ type: "stream-start" }); ev({ type: "stream-chunk", chunk: "Checking the permit." }); ev({ type: "stream-tool-use", toolName: "Bash" }); steps.took({ kind: "tool", id: "1", name: "Bash", input: { command: "look" } });
    ev({ type: "stream-tool-use", toolName: "Read" }); steps.took({ kind: "tool", id: "2", name: "Read", input: { file_path: "/x/list.md" } });
    steps.took({ kind: "result", id: "1", failed: true, text: "no such permit" }); steps.took({ kind: "result", id: "2", failed: true, text: "Exit code 1" });
    ev({ type: "stream-chunk", chunk: "The site shows two." }); ev({ type: "stream-tool-use", toolName: "Bash" });
    assert.deepEqual(steps.all().map((s) => [s.n, s.kind, s.line, s.failed]), [[0, "said", "Checking the permit.", undefined], [1, "did", "Ran a command", "no such permit"], [2, "did", "Read a file\u00a0· list.md", undefined], [3, "said", "The site shows two.", undefined]]);
    assert.deepEqual(told.map((s) => s.n), [0, 1, 2, 1, 3]);
    assert.equal(liveRepliesFor("omer")[0].steps.length, 4, "an app that opens in the middle has them");
    r.end();
  });
  it("anyone but the owner reads what was done, not on what", () => {
    const steps = new Steps(false);
    steps.took({ kind: "tool", id: "1", name: "Bash", input: { command: "cat /etc/x", description: "Read x" } });
    steps.took({ kind: "result", id: "1", failed: true, text: "/etc/x: denied" });
    assert.deepEqual(steps.all().map(({ at: _, ...s }) => s), [{ n: 0, kind: "did", line: "Ran a command", failed: true }]);
  });
  it("kept under the person it was for; an answer without a tool keeps nothing", async () => {
    const none = new Steps(true);
    none.said("Only words.");
    assert.equal(none.save("omer"), null);
    const steps = new Steps(true);
    steps.took({ kind: "tool", name: "Bash", input: { command: "ls" } });
    const kept = steps.save("omer")!;
    assert.equal(kept.n, 1);
    let get: any;
    stepRoutes(((_m: string, _p: string, level: string, fn: any) => { assert.equal(level, "user"); get = (userId: string, id: string) => fn({ c: { req: { query: () => id } }, user: { userId } }); }) as any);
    assert.equal(get("omer", kept.id).steps[0].code, "ls");
    assert.throws(() => get("dina", kept.id), /not kept/);
    for (const id of ["../omer/" + kept.id, "", "x"]) assert.throws(() => get("omer", id), /not kept/);
    assert.ok(existsSync(join(root, "app/steps/omer")) && readdirSync(join(root, "app/steps")).length === 1);
  });
  it("two people whose names differ only in a mark never share a folder", () => {
    for (const id of ["a.b", "a_b", "a b"]) {
      const s = new Steps(true);
      s.took({ kind: "tool", name: "Bash", input: { command: id } });
      assert.ok(s.save(id));
    }
    assert.equal(readdirSync(join(root, "app", "steps")).filter((f) => f !== "omer").length, 3);
    assert.ok(existsSync(join(root, "app", "steps", "a_b")), "a plain one is where it was");
  });
});
