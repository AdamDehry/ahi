/* A desktop owner's chat must auto-clear (one agent's session reached
   80 MB and another's 47 MB). App chat ids are negative, around -2^52, and the voice
   check read every negative id as a live call, so the clear never fired; Zali and
   Avi had no ceiling at all. */
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { appPrincipalChatId, isAppPrincipalChatId } from "../src/session-map.js";
import { isVoiceScopedChatId, voiceScopedChatId } from "../src/voice/session-scope.js";
import { sessionResetAfterTurn } from "../src/claude-invoke.js";

const OVER = 800_000; // summed cache reads past the 750K default ceiling
const APP_CHAT = appPrincipalChatId("dana");
const VOICE_CHAT = voiceScopedChatId("dana", "call-1");

test("only the voice band reads as a call", () => {
  assert.equal(isVoiceScopedChatId(VOICE_CHAT), true);
  assert.equal(isVoiceScopedChatId(-(2 ** 51 + 1)), true);
  assert.equal(isVoiceScopedChatId(-(2 ** 51 + 2_000_000_000)), true);
  assert.equal(isVoiceScopedChatId(-(2 ** 51)), false);
  assert.equal(isVoiceScopedChatId(-(2 ** 51 + 2_000_000_001)), false);
  assert.equal(isVoiceScopedChatId(APP_CHAT), false);
  assert.equal(isVoiceScopedChatId(-4503600000000001), false, "an app chat id");
  assert.equal(isVoiceScopedChatId(-1001234567890), false, "a Telegram supergroup");
  assert.equal(isVoiceScopedChatId(-123456789), false, "a Telegram basic group");
  assert.equal(isVoiceScopedChatId(0), false);
  assert.equal(isVoiceScopedChatId(42), false);
});

test("every call id lands in the band, apart from app chats", () => {
  for (let i = 0; i < 1000; i++) {
    const id = voiceScopedChatId(`user-${i}`, `call-${i}`);
    assert.equal(isVoiceScopedChatId(id), true, String(id));
    assert.ok(Number.isSafeInteger(id) && !isAppPrincipalChatId(id), String(id));
  }
});

test("an app chat over the ceiling is cleared, for every agent", () => {
  for (const botName of ["michael", "miriam", "avi", "zali"]) {
    assert.equal(sessionResetAfterTurn({ botName, chatId: APP_CHAT, cacheRead: OVER }), "clear", botName);
    assert.equal(sessionResetAfterTurn({ botName, chatId: -1001234567890, cacheRead: OVER }), "clear", botName);
    assert.equal(sessionResetAfterTurn({ botName, chatId: -123456789, cacheRead: OVER }), "clear", botName);
    assert.equal(sessionResetAfterTurn({ botName, chatId: APP_CHAT, cacheRead: 100_000 }), "keep", botName);
  }
});

test("a live call keeps its session; an ephemeral turn has none to clear", () => {
  assert.equal(sessionResetAfterTurn({ botName: "michael", chatId: VOICE_CHAT, cacheRead: OVER }), "keep-voice-call");
  assert.equal(sessionResetAfterTurn({ botName: "zali", chatId: APP_CHAT, cacheRead: OVER, ephemeral: true }), "keep");
});

test("a per-agent setting still overrides the default ceiling", (t) => {
  process.env.BOT_MAX_CACHE_READ_TOKENS_ZALI = "2000000";
  t.after(() => delete process.env.BOT_MAX_CACHE_READ_TOKENS_ZALI);
  assert.equal(sessionResetAfterTurn({ botName: "zali", chatId: APP_CHAT, cacheRead: OVER }), "keep");
  assert.equal(sessionResetAfterTurn({ botName: "avi", chatId: APP_CHAT, cacheRead: OVER }), "clear");
});

test("agents share one session map, so one agent's save never undoes another's", async () => {
  const { mkdtempSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { sharedSessionMap } = await import("../src/session-map.js");
  const dir = mkdtempSync(join(tmpdir(), "ahi-sessions-"));
  const michael = sharedSessionMap(dir);
  const zali = sharedSessionMap(join(dir, "."));
  assert.equal(michael, zali, "one map per sessions file");

  michael.set(APP_CHAT, "michael", "bloated");
  zali.set(APP_CHAT, "zali", "z1");
  michael.delete(APP_CHAT, "michael"); // the auto-clear
  zali.set(APP_CHAT, "zali", "z2"); // Zali's next turn saves afterwards
  const onDisk = JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8"));
  assert.equal(onDisk[`michael:${APP_CHAT}`], undefined, "the cleared session must not come back");
  assert.equal(onDisk[`zali:${APP_CHAT}`].claudeSessionId, "z2");
});
