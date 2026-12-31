/**
 * Turn resume — production wiring. The pure logic is turn-resume.ts (tested
 * with injected deps); this file binds it to the gateway's real reply paths so
 * a resumed turn lands exactly where the original reply would have:
 *   app        → the app thread (as /app/send does)
 *   app-reply  → the dashboard reply path (voice-aware, Telegram copy)
 *   ui-send    → the app thread + Telegram copy (as /ui/send does)
 *   telegram   → Telegram + the app thread (text; see REPORT.md)
 * App-surface resumes run through the same per-user lane as new app messages,
 * so they serialize with anything the owner sends meanwhile and Stop still works.
 *
 * installTurnResume() never throws: if it cannot start, the gateway boots
 * without it and the markers simply wait for the next boot.
 */
import { broadcast, broadcastEvent, type MessageEvent } from "./websocket.js";
import { lookupByUserId, type UserConfig } from "./users.js";
import { invokeAgent } from "./claude-invoke.js";
import { ConcurrencyCapError, withBotSlot } from "./concurrency.js";
import { isManualTurnCancel, runDashboardTurn } from "./dashboard-turns.js";
import { broadcastDashboardAgentReply, talkTurnOver } from "./dashboard.js";
import { findMessageById, StoreUnreadable } from "./message-store.js";
import { restrictionAt } from "./review/sacred-time.js";
import { scheduleConfigFromEnv } from "./review/schedule.js";
import { isShuttingDown, turnJournal, turnResumeEnabled, type InflightTurn } from "./turn-journal.js";
import { TransientResumeError, TurnResumer } from "./turn-resume.js";
import type { GatewayConfig } from "./config.js";
import { deliverSentinelFiles, type BotInstance } from "./telegram.js";
import { takeSentinelFiles } from "./chat-files/sentinel.js";
import type { LineOpts } from "./reply-lines.js";
import { sourceContext } from "./app-next/sources.js";
import { planTurn, type TurnPlan } from "./app-next/turn.js";

const TELEGRAM_CHUNK = 4000;

function chunks(text: string, size = TELEGRAM_CHUNK): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length ? out : [text];
}

function sourceFor(m: InflightTurn): MessageEvent["source"] {
  return m.surface === "telegram" ? "telegram" : m.surface === "ui-send" ? "ui-send" : "app";
}

const outRecord = (m: InflightTurn, text: string): MessageEvent => ({
  type: "message",
  bot: m.bot,
  direction: "out",
  contentType: "text",
  text,
  timestamp: new Date().toISOString(),
  chatId: m.chatId,
  userId: m.userId,
  senderName: lookupByUserId(m.userId)?.name ?? m.userId,
  source: sourceFor(m),
});

/** Puts a text in the thread, and on Telegram where the first reply would have gone there too. */
async function land(m: InflightTurn, text: string, { bot }: BotInstance): Promise<void> {
  broadcast(outRecord(m, text));
  const target = m.surface === "telegram" ? m.chatId : m.surface === "ui-send" ? lookupByUserId(m.userId)?.telegramChatId : null;
  if (target) await tell(target, text, bot);
}
async function tell(target: number, text: string, bot: BotInstance["bot"]): Promise<void> {
  try {
    for (const part of chunks(text)) await bot.api.sendMessage(target, part);
  } catch (e) {
    console.warn(`[turn-resume] Telegram copy failed: ${(e as Error).message}`);
  }
}

/** A reply that was taken up again lands as the first one would have: its lines are taken out and held to what its turn was allowed (reply-lines.ts). Gives what is shown, or null where it was only such lines. */
export async function landReply(m: InflightTurn, response: string, may: LineOpts["may"], instance: BotInstance, user: UserConfig | null, replyTo?: MessageEvent): Promise<string | null> {
  if (m.surface === "app-reply") {
    if (!user) throw new Error(`unknown user ${m.userId}`);
    return (await broadcastDashboardAgentReply({ instance, botName: m.bot, response, inputWasVoice: m.inputWasVoice, user, chatId: m.chatId, source: "app", may, replyTo }))?.text ?? null;
  }
  const shown = takeSentinelFiles(response, { userId: m.userId, admin: user?.admin, bot: m.bot, may });
  let unsent: string | null = null;
  if (m.surface === "telegram") {
    const { api } = instance.bot;
    ({ unsent } = await deliverSentinelFiles({ replyWithChatAction: (a) => api.sendChatAction(m.chatId, a), replyWithPhoto: (f) => api.sendPhoto(m.chatId, f), replyWithDocument: (f) => api.sendDocument(m.chatId, f) }, m.bot, response));
  }
  const only = !shown.trim() && !!response.trim();
  if (!only) await land(m, shown, instance);
  if (unsent) await tell(m.chatId, unsent, instance.bot);
  return only ? null : shown;
}

export function installTurnResume(instances: BotInstance[], config: GatewayConfig): TurnResumer | null {
  if (!turnResumeEnabled()) {
    console.log("[turn-resume] off (TURN_RESUME=false)");
    return null;
  }
  try {
    const place = scheduleConfigFromEnv().place;
    const instanceFor = (bot: string): BotInstance => {
      const i = instances.find((x) => x.config.name === bot);
      if (!i) throw new Error(`unknown bot ${bot}`);
      return i;
    };

    /** The message this turn answers, live or archived. While that cannot be looked up, the turn waits. */
    const noteOf = (m: InflightTurn): MessageEvent | undefined => {
      try {
        return (m.messageId && findMessageById(m.bot, m.userId, m.messageId)) || undefined;
      } catch (err) {
        if (err instanceof StoreUnreadable) throw new TransientResumeError(err.message);
        throw err;
      }
    };

    const resumer = new TurnResumer({
      journal: turnJournal(),
      restriction: (at) => {
        const r = restrictionAt(at, place);
        return { restricted: r.restricted, reason: r.restricted ? `${r.reason} — waits for nightfall` : null, until: r.until ?? null };
      },
      timeZone: (userId) => lookupByUserId(userId)?.timezone ?? null,
      userName: (userId) => lookupByUserId(userId)?.name ?? userId,
      run: async (m, prompt) => {
        const instance = instanceFor(m.bot);
        const user = lookupByUserId(m.userId);
        // Before the turn runs: without it an answer meant for a computer's talk key would go everywhere.
        const replyTo = m.surface === "app-reply" ? noteOf(m) : undefined;
        // An app turn comes back in the mode it is set to now, with what it was about read again.
        const plan: TurnPlan | null = user ? planTurn(user, m.bot, m.surface === "telegram" ? { aside: { call: null } } : { approved: m.approved, yes: m.yes }) : null;
        const about = user && m.about ? await sourceContext(user, m.bot, m.about) : "";
        const invoke = (abortSignal?: AbortSignal) =>
          invokeAgent({
            ...plan?.options,
            ...(m.note ? { extraSystemHint: [m.note, plan?.options.extraSystemHint].filter(Boolean).join("\n\n") } : {}),
            chatId: m.chatId,
            botName: m.bot,
            message: about + prompt,
            sessionMap: instance.sessionMap,
            config,
            model: instance.config.model,
            abortSignal,
            onStreamEvent: (e) => broadcastEvent({ ...e, userId: m.userId, senderName: user?.name ?? m.userId }),
            thread: { userId: m.userId, excludeMessageId: m.messageId, alwaysTail: true },
          });

        let response: string;
        try {
          response =
            m.surface === "telegram"
              ? (await withBotSlot(m.bot, () => invoke())).response
              : (await runDashboardTurn(m.userId, m.bot, (signal) => invoke(signal))).response;
        } catch (err) {
          if (err instanceof ConcurrencyCapError) throw new TransientResumeError(err.message);
          if (m.surface !== "telegram" && isManualTurnCancel(err)) return "cancelled";
          throw err;
        } finally {
          plan?.close();
        }
        if (plan) response = plan.finish(response);
        // A second restart mid-resume: the turn died with the process — leave
        // the marker for the next boot rather than deliver a cut-short line.
        if (isShuttingDown()) throw new Error("gateway shutting down");

        await landReply(m, response, plan?.may, instance, user, replyTo);
        if (replyTo) talkTurnOver(m.userId, m.bot, replyTo.meta?.clientMessageId);
        return "delivered";
      },
      notice: (m, text) => land(m, text, instanceFor(m.bot)),
    });
    console.log(`[turn-resume] up — markers ${turnJournal().root}`);
    return resumer;
  } catch (err) {
    console.error("[turn-resume] FAILED to start — interrupted turns wait for the next boot:", err);
    return null;
  }
}
