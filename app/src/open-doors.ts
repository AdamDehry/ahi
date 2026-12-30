/** The few addresses this server answers outside the app's own sign-in: what each says, and to whom. */
import type { Context } from "hono";
import type { BotInstance } from "./telegram.js";
import { userCanAccessAgent, type UserConfig } from "./users.js";

/** Set by every web server or tunnel that hands a request on. */
const HANDED_ON = ["cf-connecting-ip", "forwarded", "via", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"];
/** From a program on this same computer, straight to this server. What came in through a web server is from anywhere, though its last step is from here too. */
export function fromHere(c: Context): boolean {
  const from = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? "";
  return /^(?:::ffff:)?127\.|^::1$/.test(from) && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(c.req.header("host") ?? "") && !HANDED_ON.some((h) => c.req.header(h) !== undefined);
}

type Health = { ok: boolean; status: string; version: string | null; waiting?: boolean; home: string | null; calls: number };
/** Anybody: that it runs, and which release. AHI Setup on this computer: also which home it serves, whether a call is on, and the proof it asks for. All of it is for an admin. */
export function healthFor<H extends Health>(c: Context, user: UserConfig | null, all: () => H, proof: () => string | null): object {
  const h = all(), { ok, status, version, waiting, home, calls } = h, here = fromHere(c), p = here || user?.admin ? proof() : null;
  if (user?.admin) return { ...h, ...(p ? { proof: p } : {}) };
  return { ok, status, version, ...(waiting ? { waiting } : {}), ...(here ? { home, calls, ...(p ? { proof: p } : {}) } : {}) };
}

/** A recording from a phone's own shortcut (base64), sent on to the Telegram chat of whoever is signed in. */
export async function voiceUpload(c: Context, user: UserConfig | null, instances: BotInstance[]): Promise<Response> {
  if (!user) return c.json({ error: "Unauthorized" }, 401);
  if (c.req.header("sec-fetch-site") === "cross-site") return c.json({ error: "Not from another site" }, 403);
  const botName = c.req.query("bot"), asked = c.req.query("chat_id");
  if (!botName) return c.json({ error: "Missing bot query param" }, 400);
  if (!user.telegramChatId || (asked && asked !== String(user.telegramChatId))) return c.json({ error: "That is not your Telegram chat" }, 403);
  const instance = userCanAccessAgent(user, botName) ? instances.find((i) => i.config.name === botName) : undefined;
  if (!instance) return c.json({ error: `Unknown bot: ${botName}` }, 404);
  try {
    const b64 = await c.req.text();
    if (!b64 || b64.length < 100) return c.json({ error: "Body too short — expected base64 audio" }, 400);
    const form = new FormData();
    form.append("chat_id", String(user.telegramChatId));
    form.append("voice", new Blob([Buffer.from(b64.trim(), "base64")], { type: "audio/ogg" }), "wake_audio.3gpp");
    const res = await fetch(`https://api.telegram.org/bot${instance.config.token}/sendVoice`, { method: "POST", body: form });
    const result = (await res.json()) as { ok?: boolean; result?: { message_id?: number } };
    if (!result.ok) {
      console.error("[voice-upload] Telegram error:", result);
      return c.json({ error: "Telegram rejected the upload" }, 502);
    }
    console.log(`[voice-upload] Sent wake audio to ${botName}`);
    return c.json({ ok: true, message_id: result.result?.message_id });
  } catch (err) {
    console.error("[voice-upload] Error:", (err as Error).message);
    return c.json({ error: "Internal error" }, 500);
  }
}
