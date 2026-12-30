/** A Telegram message whose thread cannot be read: he is told, never left without a word. */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";

const SANDBOX = mkdtempSync(join(tmpdir(), "ahi-telegram-unreadable-"));
process.env.AHI_GATEWAY_STATE_DIR = join(SANDBOX, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(SANDBOX, "business");
process.env.AHI_USERS_FILE = join(SANDBOX, "users.json");
process.env.AHI_TURN_LOG_DIR = join(SANDBOX, "logs");
process.env.AHI_CLAUDE_BIN = resolve(import.meta.dirname, "helpers/fake-claude.mjs");
process.env.HOME = SANDBOX;
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([{ token: "test-owner-token-not-a-real-credential-0001", name: "Omer", telegramChatId: 7, agents: ["michael"], admin: true }]));

const { createBot } = await import("../src/telegram.js");
const { multiUserPaths } = await import("../src/multi-user-paths.js");

it("typed on Telegram while his thread cannot be read: he is told to send it again", async () => {
  mkdirSync(join(multiUserPaths("omer").messageThreadsDir, "michael", "omer.json"), { recursive: true }); // a folder: reading it fails
  const { bot } = createBot({ name: "michael", token: "1:test-not-a-token", model: "claude-test-model" } as never, { sessionDir: join(SANDBOX, "state", "sessions"), userIdentityMap: {} } as never);
  const said: string[] = [];
  bot.botInfo = { id: 1, is_bot: true, first_name: "Michael", username: "michael_test_bot" } as never;
  bot.api.config.use((async (_prev: unknown, method: string, payload: { text?: string }) => {
    if (method === "sendMessage") said.push(payload.text!);
    return { ok: true, result: true };
  }) as never);
  await bot.handleUpdate({ update_id: 1, message: { message_id: 1, date: 1, text: "Are you there?", chat: { id: 7, type: "private", first_name: "Omer" }, from: { id: 7, is_bot: false, first_name: "Omer" } } } as never).catch(() => {}); // bot.catch logs it
  assert.deepEqual(said, ["Something went wrong. Try again in a moment."]);
});
