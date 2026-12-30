/** The line a brain ends with to ask for a yes to its whole job is for the app: it is never shown and never said, however it arrives. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCliTurn } from "../src/runtimes/cli-turn.js";

/** A program that writes these pieces; `whole` ones are messages of their own. */
async function said(pieces: string[], delta = true): Promise<{ shown: string; end: string | undefined; text: string }> {
  const lines = [...pieces.map((t) => JSON.stringify({ t })), JSON.stringify({ done: 1 })], events: Array<{ type: string; chunk?: string; finalText?: string }> = [];
  const adapter = {
    id: "codex", bin: () => ({ command: process.execPath, prefix: [] }), args: () => ["-e", `for (const l of ${JSON.stringify(lines)}) console.log(l)`], extraEnv: () => ({}),
    parse: (e: { t?: string; done?: 1 }) => (e.done ? [{ kind: "done", ok: true }] : [{ kind: "text", text: e.t, delta }]),
  };
  const r = await runCliTurn({ adapter, turn: { prompt: "", toolMode: "read", addDirs: [], images: [] }, turnEnv: {}, streamId: "s", botName: "michael", emit: (e: never) => events.push(e), ceilingSec: 20, deadlineAt: Date.now() + 20_000, tokenCeiling: 1e9 } as never);
  return { shown: events.filter((e) => e.type === "stream-chunk").map((e) => e.chunk).join(""), end: events.find((e) => e.type === "stream-end")?.finalText, text: r.text };
}
test("the line to the app is not in what is shown or said, and the app still gets it", async () => {
  const line = "[[needs_yes: Rename the file]]";
  for (const [pieces, delta] of [[[`I would rename it.\n${line}`], false], [["I would rename it.", "\n[", "[needs", "_yes: Rename", " the file]", "]"], true], [["I would rename it.\n\n", line, "\n"], true]] as const) {
    const r = await said([...pieces], delta);
    assert.equal(r.shown.trim(), "I would rename it.", JSON.stringify(pieces));
    assert.equal(r.end, "I would rename it.");
    assert.match(r.text, /\[\[needs_yes: Rename the file\]\]$/);
  }
});
test("anything else in brackets is shown, also at the very end", async () => {
  for (const t of ["See [1] and [[this]].", "It ends with [", "A list: [[need", "[[needs_yes: x]] and more words after it"]) assert.equal((await said([...t], true)).shown, t);
});
