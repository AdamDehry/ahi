/** A message deleted on one device is gone on the one that was away: at the next connection, also when it was the only one. */
import { strict as assert } from "node:assert";
import { beforeEach, it } from "node:test";

Object.assign(globalThis, { localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
const store = await import("../web/src/store.js"), { actions, getState } = store;
const { deepen, takeDeleted } = await import("../web/src/lib/useGateway.js");
const msg = (id: string, bot = "michael", at = id) => ({ type: "message", bot, direction: "out", contentType: "text", text: `Text ${id}`, timestamp: `2026-12-28T10:00:${at.padStart(2, "0")}.000Z`, chatId: 0, userId: "omer", senderName: "Michael", source: "app", meta: { messageId: `m${id}` } }) as never;
const ids = (bot = "michael") => (getState().threads[bot] ?? []).map((m) => m.meta?.messageId ?? m.text);
const says = (messages: unknown[], since?: string) => store.handleServerEvent({ type: "history", messages, ...(since === undefined ? {} : { since }) } as never);
let answers: Record<string, unknown> = {};
Object.assign(globalThis, { fetch: async (u: string) => { const hit = Object.entries(answers).find(([p]) => String(u).startsWith(p)); return hit ? new Response(JSON.stringify(hit[1])) : new Response("{}", { status: 503 }); } });
const omer = { userId: "omer", name: "Omer", agents: ["michael", "avi"] } as never;
beforeEach(() => { answers = {}; actions.loggedOut(); actions.loggedIn(omer); });

it("the only message of a conversation: the server has none, so this device keeps none", () => {
  actions.mergeMessages([msg("1")]);
  says([], "");
  assert.deepEqual(ids(), []);
});
it("a server that could not read says nothing, and nothing goes", async () => {
  actions.mergeMessages([msg("1")]);
  says([]);
  await deepen("michael");
  await takeDeleted();
  assert.deepEqual(ids(), ["m1"]);
});
it("the last hundred of all conversations: what is missing after their first moment is gone, what is older stays", () => {
  actions.mergeMessages([msg("1"), msg("5"), msg("6", "avi")]);
  says([msg("4", "avi"), msg("7", "avi")], "2026-12-28T10:00:04.000Z");
  assert.deepEqual([ids(), ids("avi")], [["m1"], ["m4", "m7"]]);
});
it("opened: older than the last hundred, and what comes in while it is asked stays", async () => {
  actions.mergeMessages([msg("1"), msg("2"), msg("3")]);
  answers["/ui/messages"] = [msg("1"), msg("3")];
  const asked = deepen("michael");
  actions.mergeMessages([msg("9")]);
  await asked;
  assert.deepEqual(ids(), ["m1", "m3", "m9"]);
});
it("deleted on another device: its list is taken at each connection", async () => {
  actions.mergeMessages([msg("1"), msg("2")]);
  answers["/app/messages/gone"] = { gone: [{ bot: "michael", id: "m1" }] };
  await takeDeleted();
  assert.deepEqual(ids(), ["m2"]);
});
it("what he has not sent yet is never taken for deleted", () => {
  actions.enqueueSend("michael", "On its way", omer);
  says([], "");
  assert.deepEqual(ids(), ["On its way"]);
});
