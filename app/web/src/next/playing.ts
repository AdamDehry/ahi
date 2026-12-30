/** What is being heard: a voice note, or a message read aloud. One at a time, whatever screen he is on. */
import { pauseVoice, playVoice, seekVoice, setActiveRate, subscribeVoice, voiceCurrentId, voicePlaying, voiceProgress } from "../lib/nowplaying";
import { mediaUrl } from "../lib/mediaFormat";
import type { MediaRef } from "../lib/types";
import { S, act, level, onUserLeaves, render, toast } from "./core";
import { era, post } from "./net";
import { findMsg } from "./message";
import { tr } from "./tr";

export interface Playing { media: string; msg: string; bot: string; from: string; dur: number; read?: boolean; paused: boolean }
let now: Playing | null = null;
/** A message whose voice is being made. */
let making = "";
export const playing = () => now;
export const makingVoice = () => making;
export const played = () => (now ? voiceProgress(now.media) * now.dur : 0);

const SPEEDS = [1, 1.5, 2];
export const speed = () => {
  const v = Number(localStorage.getItem("ahi-voice-speed"));
  return SPEEDS.includes(v) ? v : 1;
};
const HEARD = "ahi-next-heard";
/** A list of ids kept on this device. One that cannot be read is an empty one: it must never keep the app from opening. */
function keptIds(key: string): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
const heard = keptIds(HEARD);
export const isHeard = (id: string) => heard.has(id);
function markHeard(id: string): void {
  if (heard.has(id)) return;
  heard.add(id);
  try {
    localStorage.setItem(HEARD, JSON.stringify([...heard].slice(-300)));
  } catch {
    /* only the small dot is lost */
  }
}
/** The notes whose words he opened. They are closed until he opens them, and stay as he left them. */
const WORDS = "ahi-next-words";
const wordsOpen = keptIds(WORDS);
export const showsWords = (id: string): boolean => S.sub[`tr-${id}`] ?? wordsOpen.has(id);
act.words = (d) => {
  const open = !showsWords(d.x);
  S.sub[`tr-${d.x}`] = open;
  open ? wordsOpen.add(d.x) : wordsOpen.delete(d.x);
  try {
    localStorage.setItem(WORDS, JSON.stringify([...wordsOpen].slice(-300)));
  } catch {
    /* kept until the app closes */
  }
};
onUserLeaves(() => {
  heard.clear();
  wordsOpen.clear();
  localStorage.removeItem(WORDS);
  ready.clear();
  localStorage.removeItem(HEARD);
  making = "";
  stop();
});

let wasOn = false;
subscribeVoice(() => {
  if (!now || voiceCurrentId() !== now.media) return;
  const on = voicePlaying(now.media);
  if (on !== wasOn) {
    wasOn = on;
    // Off with nothing played = it reached its end (the player goes back to the start).
    if (!on && voiceProgress(now.media) === 0) now = null;
    else now.paused = !on;
    level(on ? 0.45 : 0);
    render();
  }
});
export function play(p: Omit<Playing, "paused">, at?: number): void {
  if (now?.media === p.media && !now.paused && at === undefined) return void pauseVoice();
  if (now?.media !== p.media) wasOn = false;
  now = { ...p, paused: false };
  markHeard(p.msg);
  playVoice(p.media, mediaUrl(p.media), speed());
  if (at !== undefined) seekVoice(p.media, at, p.dur);
  render();
}
export function stop(): void {
  pauseVoice();
  now = null;
  level(0);
  render();
}
act["vn-stop"] = stop;
act["vn-toggle"] = () => void (now && play(now));
act["vn-speed"] = () => {
  const next = SPEEDS[(SPEEDS.indexOf(speed()) + 1) % SPEEDS.length];
  localStorage.setItem("ahi-voice-speed", String(next));
  setActiveRate(next);
};
/** Read a message aloud in its agent's own voice. The sound is made once and kept, so the second time is at once. */
const ready = new Map<string, MediaRef>();
async function readAloud(bot: string, id: string): Promise<void> {
  if (now?.read && now.msg === id) return stop();
  if (making) return;
  const start = (media: MediaRef) => play({ media: media.id, msg: id, bot, from: bot, dur: media.durationSec ?? 1, read: true });
  const have = ready.get(id);
  if (have) return start(have);
  const mine = era();
  making = id;
  render();
  try {
    const { media } = await post<{ media: MediaRef }>("/app/messages/read", { bot, id });
    if (mine !== era()) return;
    ready.set(id, media);
    if (making !== id) return;
    start(media);
    // An iPhone starts sound only straight from a tap; if making the voice took too long, the next tap plays at once.
    setTimeout(() => {
      if (now?.media !== media.id || voicePlaying(media.id) || voiceProgress(media.id) > 0) return;
      now = null;
      toast(tr("The voice is ready. Tap Listen to hear it."));
      render();
    }, 1200);
  } catch (e) {
    if (mine === era()) toast((e as Error).message);
  } finally {
    if (mine === era()) making = "";
    render();
  }
}
act.read = (d) => {
  S.sheet = S.menu = null;
  void readAloud(findMsg(d.x)?.bot ?? S.chat, d.x);
};
