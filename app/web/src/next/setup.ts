/** What is really set up on this gateway, for this person (GET /app/setup). Menus are drawn from it, never from a list here. */
import type { Setup } from "../../../src/app-next/shapes";
import { flushOutbox, sendsWaitFor } from "../lib/outbox";
import { drainVoiceOutbox } from "../lib/voice-outbox";
import { getState } from "../store";
import { S, act, onUserLeaves, toast } from "./core";
import { era, get, put, use } from "./net";
import { tr } from "./tr";

export type { Setup };
export type Agent = Setup["agents"][number];
export type Can = keyof Setup["can"];
/** The last answer is kept on the device, so the app opens with its own names and faces before the gateway answers. */
const KEY = "ahi-next-setup";
let kept: Setup | null | undefined;
let keptAt = 0;
export function setup(): Setup | null {
  const r = use<Setup>("/app/setup");
  if (r.data) {
    if (!keptAt) setTimeout(settle); // the first answer of this start: what was left open last time is looked at
    if (r.at !== keptAt) {
      keptAt = r.at;
      kept = r.data;
      try {
        localStorage.setItem(KEY, JSON.stringify(r.data));
      } catch {
        /* no room: it is asked for again next time */
      }
    }
    return r.data;
  }
  if (kept === undefined) {
    try {
      kept = JSON.parse(localStorage.getItem(KEY) ?? "null");
    } catch {
      kept = null;
    }
  }
  return kept ?? null;
}
onUserLeaves(() => {
  lines.clear();
  kept = null;
  keptAt = 0;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing kept */
  }
});
export const can = (what: Can) => !!setup()?.can[what];
export const agents = () => setup()?.agents ?? [];
/** The agent the app opens on. Before the server said so, the first of this person's. */
export const lead = () => setup()?.lead ?? getState().user?.agents[0] ?? "michael";
const spare = (id: string) => ({ id, name: id === "me" ? tr("You") : id ? id[0].toUpperCase() + id.slice(1) : tr("Someone"), role: "", blurb: "", hue: "#5b5f97" }) as unknown as Agent;
export const agent = (id: string): Agent => agents().find((a) => a.id === id) ?? spare(id);
export const putAgent = (id: string, change: Partial<Agent>) => put<Setup>("/app/setup", (s) => ({ ...s, agents: s.agents.map((a) => (a.id === id ? { ...a, ...change } : a)) }));

/* ── What he just chose, on its way ── */
type Field = "brain" | keyof NonNullable<Agent["session"]>;
interface Line { seq: number; last: Partial<Record<Field, number>>; sure: Partial<Record<Field, Partial<Agent>>>; tail: Promise<void>; open: number }
const lines = new Map<string, Line>();
sendsWaitFor((bot) => lines.has(bot) || !!unset(bot));
const WAIT_MS = 15_000;
const valueOf = (a: Partial<Agent> | undefined, f: Field): string => String((f === "brain" ? a?.value : a?.session?.[f]) ?? "");
/**
 * What he chose and what is not known to be in force, on this device under his name: written before the gateway is
 * asked, gone once it says yes. Until then nothing of his leaves for that agent, after a restart of the app either,
 * unless he says it may go as things are.
 */
type Wishes = Record<string, Partial<Record<Field, string>>>;
const wishKey = (who: string) => `ahi-next-wish:${who}`, me = () => getState().user?.userId ?? "", held = new Map<string, Wishes>();
function wishes(who = me()): Wishes {
  if (!held.has(who)) {
    let was: Wishes = {};
    try {
      was = JSON.parse(localStorage.getItem(wishKey(who)) ?? "{}");
    } catch {
      /* none kept */
    }
    held.set(who, was);
  }
  return held.get(who)!;
}
/** The choices for one agent that are not known to be in force. */
const openOf = (bot: string, who = me()) => Object.entries(wishes(who)[bot] ?? {}) as Array<[Field, string]>;
function wish(who: string, bot: string, field: Field | null, v?: string): void {
  const all = wishes(who), of = { ...all[bot] };
  if (field && v !== undefined) of[field] = v;
  else if (field) delete of[field];
  if (field && Object.keys(of).length) all[bot] = of;
  else delete all[bot];
  try {
    if (Object.keys(all).length) localStorage.setItem(wishKey(who), JSON.stringify(all));
    else localStorage.removeItem(wishKey(who));
  } catch {
    /* no room: it holds until the app is closed */
  }
}
window.addEventListener("storage", (e) => {
  if (e.key === wishKey(me())) held.delete(me()), sendWaiting();
});
/** What came up for sending while something was being set goes now. */
const sendWaiting = () => void setTimeout(() => (flushOutbox(), void drainVoiceOutbox()));
/** The answer to a choice can be lost while the choice took: what the gateway says is in force counts. */
async function settle(): Promise<void> {
  const mine = era(), who = me(), open = Object.keys(wishes(who)).filter((b) => !lines.has(b));
  if (!open.length) return;
  const now = await get<Setup>("/app/setup").catch(() => null);
  if (!now || mine !== era()) return;
  for (const b of open) for (const [f, v] of openOf(b, who)) if (!lines.has(b) && valueOf(now.agents.find((a) => a.id === b), f) === v) wish(who, b, f);
  sendWaiting();
}
/** The choice for this agent that did not go through, in words; null when there is none. */
export function unset(bot: string): string | null {
  const [f, v] = (lines.has(bot) ? undefined : openOf(bot)[0]) ?? [];
  if (!f) return null;
  const s = setup(), a = agent(bot), of = (id: string) => (f === "brain" ? s?.brains.flatMap((b) => b.models).find((m) => m.value === id)?.label : s?.[({ perm: "perms", effort: "efforts", speed: "speeds", where: "places" } as const)[f as "perm"]].find((c) => c.id === id)?.label) ?? id;
  return tr("“{0}” did not go through. {1} is still on “{2}”", of(v!), a.name, of(valueOf(a, f)));
}
/** He says it may go with what is in force now; `only`: he picked what is in force for that one, and the rest still holds. */
export function asItIs(bot: string, only: Field | null = null): void {
  // One that is being set right now is not his to let go of: it has its answer in a moment.
  if (lines.has(bot)) return;
  wish(me(), bot, only);
  sendWaiting();
}
act["wish-drop"] = (d) => asItIs(d.x);
act["wish-again"] = (d) => Promise.all(openOf(d.x).map(([f, v]) => (f === "brain" ? act["pick-model"]({ k: d.x, x: v }) : act.ses({ id: d.x, x: f, k: v }))));
const read = (a: Agent, f: Field): Partial<Agent> => (f === "brain" ? { value: a.value, brain: a.brain, modelLabel: a.modelLabel } : { session: { ...a.session, [f]: a.session?.[f] } as Agent["session"] });
const show = (bot: string, f: Field, v: Partial<Agent>) => putAgent(bot, f === "brain" ? v : { session: { ...agent(bot).session, [f]: v.session?.[f] } as Agent["session"] });
/**
 * One choice for a conversation: shown at once, put in force on the gateway in the order he made them. When the
 * gateway refuses one, only that choice goes back, to what was last in force, and what waits to be sent keeps
 * waiting. One that still waits when somebody else is signed in was his, and is never made.
 */
export function change(bot: string, field: Field, to: Partial<Agent>, go: () => Promise<unknown>): Promise<void> {
  const l = lines.get(bot) ?? { seq: 0, last: {}, sure: {}, tail: Promise.resolve(), open: 0 }, n = ++l.seq, mine = era(), who = me();
  lines.set(bot, l);
  wish(who, bot, field, valueOf(to, field));
  l.last[field] = n;
  l.sure[field] ??= read(agent(bot), field);
  l.open++;
  show(bot, field, to);
  const done = l.tail.then(() => (mine === era() ? go().then(() => true) : false)).then(
    (made) => {
      l.sure[field] = to;
      if (made && l.last[field] === n) wish(who, bot, field);
    },
    (e) => {
      if (mine !== era()) return;
      if (l.last[field] === n && lines.get(bot) === l) show(bot, field, l.sure[field]!);
      throw e;
    },
  );
  l.tail = l.tail.then(() => done.catch(() => {})).then(async () => {
    if (--l.open || lines.get(bot) !== l) return;
    lines.delete(bot);
    if (!unset(bot)) return sendWaiting();
    await settle();
    const why = mine === era() && unset(bot), { outbox, voiceOutbox } = getState();
    // On the message itself it says so already, when that is on the screen.
    const seen = [...document.querySelectorAll<HTMLElement>("[data-a=wish-drop]")].some((e) => e.dataset.x === bot && e.offsetParent);
    if (why && !seen && [...outbox, ...voiceOutbox].some((e) => e.bot === bot)) toast(tr("{0}. What you wrote waits in that conversation.", why));
  });
  return done;
}
/** The other way to write one: `{ perm: "ask" }` as a change to an agent. */
export const sessionPart = (field: Exclude<Field, "brain">, v: string) => ({ session: { [field]: v } as unknown as Agent["session"] });
const going = new Set<string>();
/** While the first press is on its way a second one does nothing. */
export async function once<T>(key: string, fn: () => T | Promise<T>): Promise<T | null> {
  if (going.has(key)) return null;
  going.add(key);
  try {
    return await fn();
  } finally {
    going.delete(key);
  }
}
/** The offer to send it anyway, for each agent. */
const offered = new Map<string, typeof S.toast>();
/**
 * Sends something to an agent once everything he chose for that conversation is in force: it never runs with
 * the permission or the model from before. With nothing on its way it runs at once. When a choice did not go
 * through nothing is sent and what he wrote or said stays where it is; he is told, and "Send anyway" sends exactly
 * what he pressed Send on. `key`: one press at a time, from the first until it went or was refused, and Send anyway
 * is a press like any other.
 */
export const whenReady = <T>(key: string, bot: string, go: () => T): Promise<T | null> => once(key, () => ready(bot, go, () => whenReady(key, bot, go)));
/** The same without the lock, for a recording, which has its own. `again`: what Send anyway does. */
export function ready<T>(bot: string, go: () => T, again: () => unknown): T | Promise<T | null> {
  const l = lines.get(bot), mine = era();
  if (!l && unset(bot)) {
    toast(tr("Not sent: {0}. What you wrote is still here.", unset(bot)), () => (mine === era() ? (asItIs(bot), again()) : undefined), tr("Send anyway"));
    offered.set(bot, S.toast);
    return Promise.resolve(null);
  }
  if (!l) {
    // It went, or something after it did: the offer to send it is over.
    if (S.toast && S.toast === offered.get(bot)) S.toast = null;
    return go();
  }
  const slow = setTimeout(() => toast(tr("One moment: your last choice is being set first.")), 900);
  return Promise.race([l.tail.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), WAIT_MS))]).then((ok) => {
    clearTimeout(slow);
    if (mine !== era()) return null;
    if (ok) return ready(bot, go, again);
    toast(tr("Not sent: your last choice for {0} is still being set. What you wrote is still here.", agent(bot).name));
    return null;
  });
}
