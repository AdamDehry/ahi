/**
 * The record of a finished call, kept on this device until the gateway says it has it. A call often ends because
 * the connection did, so sending once is not enough: it goes again on the next connection, and again when no
 * answer comes. The gateway knows a call by its id, so the same record twice is one card.
 *
 * It belongs to who made the call, and is sent only while they are signed in. However long that takes, it stays
 * until the gateway answers for it.
 */
import { getState } from "../store";
import { sendVoiceControl } from "./voicebus";

export type Kept = "saved" | "refused" | "waiting";
interface Entry { id: string; bot: string; userId: string; at: number; record: Record<string, unknown> }
const KEY = "ahi.calls.unsaved";
const SOON_MS = 4_000, AGAIN_MS = 8_000, LONGEST_MS = 5 * 60_000;
/** What this device would not write down lives here, for as long as the app is open. */
const memory = new Map<string, Entry>();
const waiting = new Map<string, (k: Kept) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let pause = AGAIN_MS;
let late: (k: Exclude<Kept, "waiting">, bot: string) => void = () => {};
/** Told about a record that was settled after its call had already said it was waiting. */
export const onLateCall = (fn: typeof late) => void (late = fn);

function onDevice(): Entry[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((e) => e && typeof e.id === "string") : [];
  } catch {
    return [];
  }
}
/** Always from what is there now: another tab may have added one since. */
function write(change: (list: Entry[]) => Entry[]): boolean {
  try {
    const next = change(onDevice());
    if (next.length) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}
const mine = () => [...onDevice(), ...memory.values()].filter((e) => e.userId === getState().user?.userId);

/** Send what waits. Safe to call at any time, as often as anyone likes. */
export function flushCalls(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const list = mine();
  if (!list.length) return void (pause = AGAIN_MS);
  if (getState().connection !== "open") return; // the next connection calls this again
  for (const e of list) sendVoiceControl({ type: "voice-session-record", bot: e.bot, voiceStreamId: e.id, record: e.record });
  timer = setTimeout(flushCalls, pause);
  pause = Math.min(pause * 2, LONGEST_MS);
}
/** Keep a call's record and send it. Answers what became of it within a few seconds, and whether it would outlive the app. */
export function keepCall(id: string, bot: string, record: Record<string, unknown>): { kept: boolean; soon: Promise<Kept> } {
  const userId = getState().user?.userId;
  if (!userId) return { kept: false, soon: Promise.resolve("refused") };
  const e: Entry = { id, bot, userId, at: Date.now(), record }, kept = write((l) => [...l.filter((x) => x.id !== id), e]);
  if (!kept) memory.set(id, e);
  const soon = new Promise<Kept>((done) => {
    const t = setTimeout(() => (waiting.delete(id), done("waiting")), SOON_MS);
    waiting.set(id, (k) => (clearTimeout(t), waiting.delete(id), done(k)));
  });
  pause = AGAIN_MS;
  flushCalls();
  return { kept, soon };
}
/** The gateway's answer (gatewayLink.ts). Not a listener on the voice bus: that one counts as a call being up. */
export function callAnswered(ev: { type: string; voiceStreamId?: string }): void {
  const how = ev.type === "voice-record-saved" ? "saved" : ev.type === "voice-record-refused" ? "refused" : null, id = ev.voiceStreamId;
  if (!how || !id) return;
  const was = mine().find((e) => e.id === id);
  if (!was) return;
  memory.delete(id);
  write((l) => l.filter((e) => e.id !== id));
  const tell = waiting.get(id);
  if (tell) tell(how);
  else late(how, was.bot);
}
