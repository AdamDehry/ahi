/**
 * Voice calls get their own band of chat ids, far from everything else that is
 * negative: Telegram groups (up to about -2^40) and app chats (-2^52 and below).
 * A bare `< 0` read app chats as a live call forever, so their session was never
 * cleared (855K tokens of context; an 80 MB transcript), and a
 * band at -1 .. -2e9 still caught Telegram basic groups.
 */
const VOICE_BASE = 2 ** 51;
const VOICE_SPAN = 2_000_000_000;
const VOICE_MAX = -(VOICE_BASE + 1);
const VOICE_MIN = -(VOICE_BASE + VOICE_SPAN);

/** Voice-mode turns must never resume the ordinary text-chat Claude session. */
export function voiceScopedChatId(userId: string, voiceStreamId: string): number {
  const key = `${userId}:${voiceStreamId}`;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  // SessionMap only accepts numeric chat ids; the +1 avoids the band's edge.
  return VOICE_MAX - (hash % VOICE_SPAN);
}

export function isVoiceScopedChatId(chatId: number): boolean {
  return Number.isInteger(chatId) && chatId <= VOICE_MAX && chatId >= VOICE_MIN;
}
