/** What he wrote or said to an agent himself, by the gateway's own record: what a go-ahead has to be traced to (go-ahead.ts). */
import type { CallRecordLine } from "../voice/call-checkpoint.js";
import type { MessageEvent } from "../websocket.js";
import { WORDS_MS, type HisWords } from "./go-ahead.js";

/**
 * Did he write this himself, as far as the gateway knows? A speaker in a room hears whoever is there; the older test page
 * and the app's own "Yes, go ahead: …" are not his words; a file sent without any goes by its name. A note from a
 * computer's talk key is his: only a computer he let in has one.
 */
export function wroteIt(m: MessageEvent): boolean {
  if (m.direction !== "in" || !m.text.trim() || m.meta?.voiceSession || m.meta?.talk) return false;
  if (/^\[[^\]]*\]$/.test(m.text.trim()) || m.text === m.media?.originalName) return false;
  if (m.source === "app") return !!(m.meta?.clientMessageId || (m.meta as { fromCall?: string } | undefined)?.fromCall);
  return m.source === "telegram" || m.source === "glasses";
}

/**
 * All of it from the last two weeks, for one agent: his messages, and his lines on the app's calls. Not the phone's:
 * the other side of one of those can be anybody. `whole`: a call's own file, where the card holds only its end.
 */
export function recordedWords(thread: MessageEvent[], whole: (id: string) => CallRecordLine[] | null, live: CallRecordLine[], now: number): HisWords[] {
  const out: HisWords[] = [];
  const spoken = (lines: CallRecordLine[], at: string) => {
    for (const l of lines) if (l.role === "user" && l.text.trim() && !l.text.startsWith("(dropped in)")) out.push({ text: l.text, at: l.at ? new Date(l.at).toISOString() : at, how: "said" });
  };
  for (const m of thread) {
    if (now - Date.parse(m.timestamp) >= WORDS_MS) continue;
    const call = m.meta?.voiceSession;
    if (wroteIt(m)) out.push({ text: m.text, at: m.timestamp, how: "wrote" });
    else if (call && !call.channel) spoken((call.recordId && whole(call.recordId)) || call.transcript, m.timestamp);
  }
  spoken(live, new Date(now).toISOString());
  return out;
}
