/** A yes that goes to the chat, through the app's real chat turn (runAppText): one that broke before it was a turn stays owed, one that ran is over. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "take-up-chat-"));
Object.assign(process.env, {
  HOME: join(dir, "home"), AHI_GATEWAY_STATE_DIR: join(dir, "state"), AHI_GATEWAY_BUSINESS_DIR: join(dir, "business"), AHI_USERS_FILE: join(dir, "users.json"), AHI_TURN_LOG_DIR: join(dir, "logs"),
  AHI_CLAUDE_BIN: resolve(import.meta.dirname, "helpers/fake-claude.mjs"),
  TURN_RESUME_USERS: "somebody-else", // so his turn is one that only this process knows, until the last test
});
for (const d of ["home", "state/sessions"]) mkdirSync(join(dir, d), { recursive: true });
writeFileSync(join(dir, "users.json"), JSON.stringify([{ token: "test-owner-token-not-a-real-credential-0001", name: "Omer", telegramChatId: null, agents: ["michael"], admin: true }]));
after(() => rmSync(dir, { recursive: true, force: true }));

const { runAppText } = await import("../src/dashboard.js");
const { getMessagesForUser } = await import("../src/message-store.js");
const { SessionMap } = await import("../src/session-map.js");
const { lookupByUserId } = await import("../src/users.js");
const { onAnswer } = await import("../src/app-next/sources.js");
const { AskGate } = await import("../src/app-next/gate.js");
const { TakeUp } = await import("../src/app-next/take-up.js");
const { setAskGate } = await import("../src/app-next/turn.js");
const { turnJournal } = await import("../src/turn-journal.js");

test("a chat turn that breaks before it is one leaves the yes owed and its place free, and starts nothing by itself; one that ran is over", async () => {
  const omer = lookupByUserId("omer")!, instance = { config: { name: "michael", model: "claude-opus-5-6" }, sessionMap: new SessionMap(join(dir, "state/sessions")) } as any;
  const turns: Array<Promise<unknown>> = [];
  const gate: InstanceType<typeof AskGate> = new AskGate({
    notify() {}, push() {}, user: () => omer, url: () => "", wrote: async () => false, passkeys: null, setting: () => ({ perm: "act", runtime: "claude" }), resume: () => takeUp.place(),
  });
  const takeUp = new TakeUp({
    gate, call: () => null, say() {}, later() {}, journaled: () => false, failed() {}, tell() {},
    // As app-next/index.ts does it; answering an item is what can break before the turn is one.
    chat: (a, over) => {
      const turn = runAppText({ instance, gatewayConfig: { userIdentityMap: {} } as any, user: omer, text: `Yes, go ahead: ${a.title}`, yes: a.id, about: { kind: "item", action: "reply", id: "x", label: "x" } });
      if (turn.kept) return "kept";
      turns.push(turn.over.then(over));
      return "started";
    },
  });
  setAskGate(gate);
  takeUp.start();
  const sent = () => getMessagesForUser("michael", "omer").filter((m) => m.direction === "in").length;
  const asking = { userId: "omer", bot: "michael", perm: "act" as const, ended: new Set<() => void>() };
  const asked = gate.ask(asking, { tool: "Bash", input: { command: "vercel deploy --prod", description: "Put the site live" }, kind: "publish", to: [] });
  for (const end of asking.ended) end();
  await asked;
  const id = gate.openFor("omer").at(-1)!.id;

  const quiet = console.error;
  console.error = () => {};
  onAnswer(() => { throw new Error("the item is gone"); });
  await gate.decide(omer, id, "yes");
  await Promise.all(turns);
  console.error = quiet;
  assert.deepEqual([turns.length, gate.owed().map((a) => a.id)], [1, [id]], "it stays owed, and nothing started it over");

  onAnswer(null);
  takeUp.place(), takeUp.place();
  assert.equal(turns.length, 2, "the next call that begins or ends, or a restart, gives it out again");
  assert.equal(gate.owed().length, 1, "owed until that turn is over");
  await Promise.all(turns);
  assert.deepEqual([gate.owed(), sent()], [[], 2]);
});

test("a turn that is in the chat's journal is found there by its yes, for as long as it is not over", async () => {
  process.env.TURN_RESUME_USERS = "omer";
  const omer = lookupByUserId("omer")!, instance = { config: { name: "michael", model: "claude-opus-5-6" }, sessionMap: new SessionMap(join(dir, "state/sessions")) } as any;
  const turn = runAppText({ instance, gatewayConfig: { userIdentityMap: {} } as any, user: omer, text: "Yes, go ahead: Put the site live", yes: "ask-1" });
  assert.deepEqual([turn.kept, turnJournal().carries("ask-1"), turnJournal().carries("ask-2")], [true, true, false]);
  await turn.over;
  assert.equal(turnJournal().carries("ask-1"), false);
});
