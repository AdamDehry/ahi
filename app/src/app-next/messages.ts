/**
 * What he can do with one message besides answering it: read further back than the app holds, hear it in the
 * agent's voice, delete it (and change his mind), send it on to someone else on the team.
 *
 *   GET  /app/messages?bot=&before=&id=    messages older than that one, newest last
 *   GET  /app/messages/around?bot=&id=     one message with what surrounds it ("Show in the conversation")
 *   POST /app/messages/read  {bot,id}      its words as sound; made once, then kept
 *   POST /app/messages/delete {bot,id}     and /app/messages/restore {bot,id}
 */
import type { BotInstance } from "../telegram.js";
import { getFullThreadForUser, removeMessage, restoreMessage } from "../message-store.js";
import { userCanAccessAgent, type UserConfig } from "../users.js";
import type { MessageEvent } from "../websocket.js";
import { AppError, pastKeeping, StateFile, str, type Route } from "./kit.js";
import { say, type Speak } from "./say.js";

const PAGE = 60;

const deleted = new StateFile<{ list: Array<{ at: string; msg: MessageEvent }> }>("deleted-messages.json", () => ({ list: [] }));
const kept = () => deleted.read().list.filter((x) => !pastKeeping(x.at));
/** The ones past their time leave the disk. */
export function sweepMessages(): void {
  if (deleted.read().list.some((x) => pastKeeping(x.at))) deleted.change((s) => void (s.list = s.list.filter((x) => !pastKeeping(x.at))));
}

export interface MessageDeps {
  instances: BotInstance[];
  /** Tell this person's other open apps that a message went or came back. */
  gone(userId: string, bot: string, id: string): void;
  back(msg: MessageEvent): void;
  /** Tests stand in for the voice. */
  speak?: Speak;
}

export function messageRoutes(on: Route, d: MessageDeps): void {
  const botOf = (user: UserConfig, v: unknown): string => {
    if (typeof v !== "string" || !userCanAccessAgent(user, v)) throw new AppError(404, "That conversation isn't here.");
    return v;
  };
  const find = (user: UserConfig, bot: string, id: string): MessageEvent => {
    const m = getFullThreadForUser(bot, user.userId).find((x) => x.meta?.messageId === id);
    if (!m) throw new AppError(404, "That message is no longer there.");
    return m;
  };

  on("get", "/app/messages", "user", ({ c, user }) => {
    const all = getFullThreadForUser(botOf(user, c.req.query("bot")), user.userId);
    // From one message, by its id: two can carry the same moment. Where that one is gone, by its time.
    const before = c.req.query("before"), id = c.req.query("id"), at = id ? all.findIndex((m) => m.meta?.messageId === id) : -1;
    const older = !before ? all : at >= 0 ? all.slice(0, at) : all.filter((m) => m.timestamp < before || (!!id && m.timestamp === before));
    return { messages: older.slice(-PAGE), more: older.length > PAGE };
  });

  on("get", "/app/messages/around", "user", ({ c, user }) => {
    const all = getFullThreadForUser(botOf(user, c.req.query("bot")), user.userId);
    const i = all.findIndex((m) => m.meta?.messageId === c.req.query("id"));
    if (i < 0) throw new AppError(404, "That message is no longer there.");
    // Everything from there to what the app already has, or a window around it when it is far back.
    return { messages: all.slice(Math.max(0, i - 20), i + 200), more: i > 20 };
  });

  // An app that was away when a message was deleted still holds its copy.
  on("get", "/app/messages/gone", "user", ({ user }) => ({ gone: kept().filter((x) => x.msg.userId === user.userId).map((x) => ({ bot: x.msg.bot, id: x.msg.meta?.messageId })) }));

  on("post", "/app/messages/read", "user", async ({ user, body }) => {
    const bot = botOf(user, body.bot), id = str(body.id, "The message");
    const m = find(user, bot, id);
    return { media: m.media?.type === "voice" ? m.media : await say({ instances: d.instances, userId: user.userId, bot, key: id, text: m.text ?? "", speak: d.speak }) };
  });

  on("post", "/app/messages/delete", "user", ({ user, body }) => {
    const bot = botOf(user, body.bot), id = str(body.id, "The message");
    find(user, bot, id);
    // Written down before it leaves the thread, so a stop in between loses nothing.
    deleted.change((s) => {
      const msg = find(user, bot, id);
      s.list = [...s.list.filter((x) => !pastKeeping(x.at) && x.msg.meta?.messageId !== id), { at: new Date().toISOString(), msg }];
    });
    removeMessage(bot, user.userId, id);
    d.gone(user.userId, bot, id);
  });

  on("post", "/app/messages/restore", "user", ({ user, body }) => {
    const bot = botOf(user, body.bot), id = str(body.id, "The message");
    const hit = kept().find((x) => x.msg.meta?.messageId === id && x.msg.userId === user.userId && x.msg.bot === bot);
    if (!hit) throw new AppError(404, "That message can no longer be brought back.");
    restoreMessage(hit.msg);
    deleted.change((s) => void (s.list = s.list.filter((x) => x.msg.meta?.messageId !== id)));
    d.back(hit.msg);
    return { message: hit.msg };
  });
}
