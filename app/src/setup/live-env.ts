/**
 * A voice key saved or taken out in AHI Setup reaches the running server at once: Setup, its parent process, sends the
 * settings over their private channel and they apply to the next word spoken. No restart, no call or answer cut off.
 */
import type { BotConfig, GatewayConfig } from "../config.js";

/** Only what Setup manages for voice. Everything else is read once, when the server starts. */
const LIVE_SETTING = /^(OPENAI_API_KEY|CARTESIA_API_KEY|ELEVENLABS_API_KEY|GEMINI_API_KEY|VOICE_STT_PROVIDER|VOICE_MODE_ENABLED|[A-Z]+_TTS_PROVIDER)$/;

export interface LiveEnvDeps {
  bots: BotConfig[];
  loadConfig(): GatewayConfig;
  applySavedSettings(bots: BotConfig[]): void;
  setVoiceSttProvider(bot: string, provider: BotConfig["voiceSttProvider"]): void;
}

/** env: name → value, null = no longer set. Returns the names applied (never a value). */
export function applyLiveEnv(env: unknown, d: LiveEnvDeps): string[] {
  if (!env || typeof env !== "object") return [];
  const names: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!LIVE_SETTING.test(name) || (value !== null && typeof value !== "string")) continue;
    if (value) process.env[name] = value;
    else delete process.env[name];
    names.push(name);
  }
  if (!names.length) return names;
  const fresh = d.loadConfig().bots;
  d.applySavedSettings(fresh); // a voice picked in AHI's own Settings still wins
  for (const bot of d.bots) {
    const now = fresh.find((b) => b.name === bot.name);
    if (!now) continue;
    bot.ttsProvider = now.ttsProvider;
    bot.voiceSttProvider = now.voiceSttProvider;
    bot.voiceModeEnabled = now.voiceModeEnabled;
    d.setVoiceSttProvider(bot.name, now.voiceSttProvider);
  }
  return names;
}
