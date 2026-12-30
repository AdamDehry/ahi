#!/usr/bin/env node
// Stand-in for `claude` that answers the way a real turn streams: words one at a time, a tool call in the
// middle, each finished assistant message arriving once more whole (the stream's known habit) and the
// first of them arriving a second time under the same id with one more text block and one more tool call
// than it had the first time, then the result. The result is the LAST
// message only, as the real one's is. FAKE_STREAM_GAP_MS = the pause between words (default 60).
const gap = Number(process.env.FAKE_STREAM_GAP_MS || 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let prompt = "";
process.stdin.setEncoding("utf-8");
process.stdin.on("data", (c) => (prompt += c));
process.stdin.on("end", async () => {
  if (!prompt.trim()) {
    out({ type: "result", subtype: "success", result: "ok", session_id: "fake-stream", total_cost_usd: 0, duration_ms: 1, usage: {} });
    process.exit(0);
  }
  const first = "Let me look at that for you now.";
  const second = "Here is the answer, in a few plain words.";
  for (const [i, w] of first.split(" ").entries()) {
    // No block index on the pieces: the case in which the whole message used to come through twice.
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: (i ? " " : "") + w } } });
    await sleep(gap);
  }
  const firstMessage = { type: "assistant", uuid: "11111111-aaaa-4aaa-8aaa-000000000001", message: { content: [{ type: "text", text: first }, { type: "tool_use", name: "Read" }] } };
  out(firstMessage);
  out({ ...firstMessage, message: { content: [...firstMessage.message.content, { type: "text", text: " Noted." }, { type: "tool_use", name: "Grep" }] } });
  await sleep(gap);
  for (const [i, w] of second.split(" ").entries()) {
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: (i ? " " : "") + w } } });
    await sleep(gap);
  }
  out({ type: "assistant", uuid: "11111111-aaaa-4aaa-8aaa-000000000002", message: { content: [{ type: "text", text: second }] } });
  out({ type: "result", subtype: "success", result: second, session_id: "fake-stream", total_cost_usd: 0, duration_ms: 5, usage: {} });
  process.exit(0);
});
process.on("SIGTERM", () => process.exit(143));
