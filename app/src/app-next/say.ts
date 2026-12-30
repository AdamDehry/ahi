/** Words in an agent's own voice, made once and kept: a message read aloud, and today's brief. */
import { existsSync } from "node:fs";
import { mediaRef, probeDurationSec, registerMedia, resolveMedia, saveTelegramMediaFile } from "../media-store.js";
import type { BotInstance } from "../telegram.js";
import { formatForVoice } from "../voice-format.js";
import { synthesizeVoiceNotes } from "../voice-out.js";
import { AppError, StateFile } from "./kit.js";

const KEPT = 400;
const made = new StateFile<Record<string, string>>("read-aloud.json", () => ({}));
const making = new Map<string, Promise<unknown>>();

export type Speak = typeof synthesizeVoiceNotes;
/** `key` names the words: the same key is the same recording, and another voice is another one. */
export async function say(o: { instances: BotInstance[]; userId: string; bot: string; key: string; text: string; speak?: Speak }): Promise<ReturnType<typeof mediaRef>> {
  const cfg = o.instances.find((i) => i.config.name === o.bot)?.config, words = formatForVoice(o.text).speakable.trim();
  if (!cfg || !words) throw new AppError(400, "There is nothing to read in that.");
  const key = `${o.userId}/${o.key}/${[cfg.ttsProvider, cfg.voice, cfg.googleVoice, cfg.geminiVoice, cfg.eleven?.voiceId, cfg.cartesia?.voiceId].filter(Boolean).join(".")}`;
  const had = made.read()[key], rec = had ? resolveMedia(o.userId, had) : null;
  if (rec && existsSync(rec.path)) return mediaRef(rec);
  if (!making.has(key)) {
    making.set(
      key,
      (async () => {
        const [note] = await (o.speak ?? synthesizeVoiceNotes)({ text: words, voice: cfg.voice, provider: cfg.ttsProvider, googleVoice: cfg.googleVoice, geminiVoice: cfg.geminiVoice, styleInstructions: cfg.styleInstructions, agentName: o.bot, eleven: cfg.eleven, cartesia: cfg.cartesia }, Infinity);
        const name = `${o.bot}-read-${Date.now()}.ogg`;
        const filePath = await saveTelegramMediaFile(o.userId, name, note.audioBuffer);
        const r = await registerMedia({ userId: o.userId, bot: o.bot, source: "ui-upload", type: "voice", filePath, originalName: name, mime: "audio/ogg", durationSec: Math.round((await probeDurationSec(filePath)) ?? 0) || undefined, transcript: words });
        made.change((all) => {
          all[key] = r.id;
          for (const k of Object.keys(all).slice(0, -KEPT)) delete all[k];
        });
        return mediaRef(r);
      })().finally(() => making.delete(key)),
    );
  }
  try {
    return (await making.get(key)!) as ReturnType<typeof mediaRef>;
  } catch (err) {
    console.warn(`[app] read aloud failed (${o.bot}):`, (err as Error).message);
    throw new AppError(502, "The voice did not answer. Try again in a moment.");
  }
}
