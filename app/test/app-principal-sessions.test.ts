/* ============================================================
   app-principal-sessions.test.ts — the  peer review, B6.

   Users without a Telegram id all ran app turns as chat 0, so the model
   resumed ONE shared `bot:0` session for every app-only principal: the
   second account could be answered from the first one's private turns.
   Now each app-only principal has a stable chat of its own; users WITH a
   Telegram id (all three live users) keep exactly the key they had.

   The integration half drives the real invokeAgent in a throwaway sandbox
   (no production state) with a fake `claude` that records what it resumed.
   ============================================================ */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { after, describe, it } from "node:test";

import { appChatId } from "../src/dashboard.ts";
import { appPrincipalChatId, isAppPrincipalChatId, SessionMap } from "../src/session-map.ts";
import { voiceScopedChatId } from "../src/voice/session-scope.ts";
import { GATEWAY_ROOT, Sandbox } from "./helpers/temporal-sandbox.ts";

const boxes: Sandbox[] = [];
after(() => boxes.forEach((b) => b.cleanup()));

describe("B6 — every app-only principal has a conversation of its own", () => {
  it("review repro: two app-only accounts (admin and not) no longer share chat 0", () => {
    const admin = appChatId({ telegramChatId: null, userId: "synth-admin" });
    const member = appChatId({ telegramChatId: null, userId: "synth-member" });
    assert.notEqual(admin, 0);
    assert.notEqual(member, 0);
    assert.notEqual(admin, member);
    assert.equal(appChatId({ telegramChatId: null, userId: "synth-member" }), member, "stable across turns and restarts");
  });

  it("review control: a real Telegram id is used exactly as before", () => {
    assert.equal(appChatId({ telegramChatId: 6541121975, userId: "omer" }), 6541121975);
    assert.equal(appChatId({ telegramChatId: 222, userId: "robin" }), 222);
  });

  it("the app band can never be a Telegram chat or a voice call's chat", () => {
    const id = appPrincipalChatId("synth-member");
    assert.ok(Number.isSafeInteger(id));
    assert.ok(Math.abs(id) > 2 ** 52, "past Telegram's 52-bit id space");
    assert.ok(isAppPrincipalChatId(id));
    assert.ok(!isAppPrincipalChatId(-1001234567890), "a Telegram supergroup is not ours");
    assert.ok(!isAppPrincipalChatId(voiceScopedChatId("omer", "vs-1")));
    assert.ok(!isAppPrincipalChatId(6541121975));
  });

  it("an app principal's session is never restored as the Telegram forwarding chat", () => {
    const sb = new Sandbox();
    boxes.push(sb);
    const m = new SessionMap(resolve(sb.state, "sessions"));
    m.set(222, "miriam", "tg-session");
    m.set(appPrincipalChatId("synth-member"), "miriam", "app-session"); // newer
    assert.equal(m.getLatest("miriam")?.chatId, 222);
  });

  it("integration: through the real invokeAgent, the second app-only account does not resume the first's session (nor legacy chat 0)", () => {
    const sb = new Sandbox();
    boxes.push(sb);
    const sessions = resolve(sb.state, "sessions");
    mkdirSync(sessions, { recursive: true });
    // A legacy shared session from before this fix.
    writeFileSync(
      resolve(sessions, "sessions.json"),
      JSON.stringify({ "miriam:0": { chatId: 0, claudeSessionId: "legacy-shared-zero", botName: "miriam", lastActive: "2026-10-13T00:00:00Z" } }),
    );
    const run = (userId: string) => {
      const chatId = appChatId({ telegramChatId: null, userId });
      const res = spawnSync(process.execPath, ["--import", "tsx", resolve(GATEWAY_ROOT, "test/helpers/invoke-driver.mts"), String(chatId), "miriam"], {
        cwd: GATEWAY_ROOT,
        env: sb.env({ AHI_CLAUDE_BIN: resolve(GATEWAY_ROOT, "test/helpers/fake-claude-resume.mjs"), AHI_AGENT: undefined, AHI_USER_ID: undefined }),
        encoding: "utf-8",
        timeout: 60_000,
      });
      assert.equal(res.status, 0, res.stderr.slice(-800));
    };
    run("synth-a"); // A's first private turn
    run("synth-a"); // A again: resumes A's own session
    run("synth-b"); // B: must start fresh
    const calls = readFileSync(resolve(sb.state, "fake-claude-resume.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(calls.length, 3);
    assert.equal(calls[0].resumed, null, "A's first turn did not resume the legacy shared session");
    assert.equal(calls[1].resumed, calls[0].sessionId, "A keeps her own conversation");
    assert.equal(calls[2].resumed, null, "B resumed someone else's conversation");
  });
});
