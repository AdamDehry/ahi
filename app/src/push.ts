/**
 * push.ts — Web Push for the PWA (Step 8).
 *
 * WHY: the only reason the owner knew a message arrived was Telegram's
 * notification. For the app to stand on its own ("kill Telegram" track),
 * the installed PWA must notify on new agent messages even when closed —
 * Web Push (service worker + Push API + VAPID). iOS supports this for
 * installed-to-home-screen PWAs (16.4+).
 *
 * Design:
 * - VAPID keys live in the gateway .env (VAPID_PUBLIC_KEY /
 *   VAPID_PRIVATE_KEY / VAPID_SUBJECT), or an installed AHI makes its own
 *   once (state/push-keys.json). Missing keys = push disabled, loudly
 *   logged once, everything else keeps working.
 * - Per-user file store at ~/ai/state/push/<userId>.json holding the
 *   user's device subscriptions AND their notification settings
 *   (per-agent on/off, sound, vibration, quiet hours). Settings are
 *   enforced SERVER-SIDE at send time — a muted agent or quiet hours
 *   means no push is sent at all (no silent-push strikes on iOS).
 * - OS notification settings are respected by construction: we emit
 *   plain notifications (no priority/interruption overrides); the
 *   in-app sound/vibration toggles only ever REDUCE what the OS would
 *   do (silent flag / empty vibration pattern).
 * - Dead subscriptions (404/410 from the push service) are pruned on
 *   send.
 */
import { isMaps, isRecords, readState, shaped, showState } from "./state-read.js";
import { noSums } from "./no-sums.js";
import webpush from "web-push";
import { randomUUID } from "crypto";
import { chmodSync, existsSync, readFileSync } from "fs";
import { resolve } from "path";
import type { MessageEvent } from "./websocket.js";
import { atomicWriteFile, atomicWriteJson, gatewayStateRoot } from "./multi-user-paths.js";
import { APP_URL } from "./app-url.js";
import { restrictionAt } from "./review/sacred-time.js";
import { defaultSources, mergeSources, sourceAllows, type SourcePrefs } from "./push-sources.js";
import { personName, isPerson } from "./person-names.js";
import { isOut } from "./devices.js";

// Each <userId>.json is rewritten whole (subscriptions + settings), and dead
// subscriptions are pruned on send — so a second gateway sharing this would
// drop devices production had just registered. Moves with the state root.
const PUSH_STATE_DIR = resolve(gatewayStateRoot(), "push");

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  ua?: string;
  /** The signed-in device it belongs to (devices.ts). */
  device?: string;
  createdAt: string;
}

export interface PushSettings {
  enabled: boolean; // device delivery (push) on/off
  inApp: boolean; // the in-app notification inbox (the bell)
  perAgent: Record<string, boolean>; // absent key = enabled
  sources: SourcePrefs; // per app, per activity (push-sources.ts)
  sound: boolean;
  tone: string; // the in-app cue (TONES); device alerts keep the device's own sound
  vibration: boolean;
  quietHours: { enabled: boolean; start: string; end: string; tz: string };
  urgent: boolean; // time-sensitive alerts may come through quiet hours
  shabbat: boolean; // hold everything over Shabbat and Yom Tov
}

/** The in-app notification cues the app can play (web/src/lib/tones.ts renders each). */
export const TONES = ["Horizon", "Brass", "Soft", "Chime", "Glass", "Pulse", "Bell"] as const;

interface UserPushState {
  subscriptions: PushSubscriptionRecord[];
  settings: PushSettings;
  /** What came while it was quiet, waiting to be told together. */
  held?: Held[];
  /** Older ones that no longer fit in that list; they still count. */
  heldMore?: number;
}
interface Held { id: string; title: string; body: string; url: string; at: string; /** Kept because he was on a call. */ call?: true; /** The question it is about: settled meanwhile, it is not told. */ need?: string }

export const DEFAULT_PUSH_SETTINGS: PushSettings = {
  enabled: true,
  inApp: true,
  perAgent: {},
  sources: defaultSources(),
  sound: true,
  tone: "Chime",
  vibration: true,
  quietHours: { enabled: false, start: "22:00", end: "07:00", tz: "America/New_York" },
  urgent: false,
  // One line to turn off for people who do not keep it: APP_SHABBAT=off.
  shabbat: process.env.APP_SHABBAT !== "off",
};

// ---------- VAPID configuration ----------

let vapidConfigured = false;
let vapidPublic: string | null = null;

/** An installed AHI makes its own pair, once: the keys only prove that alerts come from this server. Alerts reach a
 * phone only through an https address, so without one there is nothing to make them for. */
function ownVapid(): { publicKey: string; privateKey: string } | null {
  if (!process.env.AHI_AI_ROOT || !/^https:/.test(APP_URL)) return null;
  const file = resolve(gatewayStateRoot(), "push-keys.json");
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
    const made = webpush.generateVAPIDKeys();
    atomicWriteJson(file, made);
    chmodSync(file, 0o600);
    return made;
  } catch (err) {
    console.error("[push] could not read or make this install's alert keys:", (err as Error).message);
    return null; // never a second pair over a file that is there: every phone already signed up would go quiet
  }
}
let warnedUnconfigured = false;

function ensureVapid(): boolean {
  if (vapidConfigured) return true;
  const own = process.env.VAPID_PUBLIC_KEY ? null : ownVapid();
  const pub = process.env.VAPID_PUBLIC_KEY ?? own?.publicKey;
  const priv = process.env.VAPID_PRIVATE_KEY ?? own?.privateKey;
  const subject = process.env.VAPID_SUBJECT || (own ? APP_URL : "mailto:owner@example.com");
  if (!pub || !priv) {
    if (!warnedUnconfigured) {
      console.warn("[push] VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY not set — web push disabled (generate with: npx web-push generate-vapid-keys)");
      warnedUnconfigured = true;
    }
    return false;
  }
  webpush.setVapidDetails(subject, pub, priv);
  vapidPublic = pub;
  vapidConfigured = true;
  return true;
}

export function pushConfigured(): boolean {
  return ensureVapid();
}

export function vapidPublicKey(): string | null {
  return ensureVapid() ? vapidPublic : null;
}

// ---------- per-user state ----------

function stateFile(userId: string): string {
  return resolve(PUSH_STATE_DIR, `${personName(userId, "push")}.json`);
}

const lists = (raw: any): boolean => [raw?.subscriptions, raw?.held].every((v) => v === undefined || !!isRecords(v)) && (raw?.subscriptions ?? []).every((s: any) => typeof s.endpoint === "string");
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const settled = (s: any = {}): boolean => shaped(s, DEFAULT_PUSH_SETTINGS) && !!isMaps(s.sources ?? {}) && shaped(s.quietHours ?? {}, DEFAULT_PUSH_SETTINGS.quietHours) && [s.quietHours?.start, s.quietHours?.end].every((t) => t === undefined || HHMM.test(t));
const asPush = (raw: any): UserPushState | undefined => (shaped(raw, { settings: {}, heldMore: 0 }) && lists(raw) && settled(raw.settings) && {
  subscriptions: raw.subscriptions ?? [],
  ...(raw.held?.length ? { held: raw.held } : {}),
  ...(raw.heldMore > 0 ? { heldMore: raw.heldMore } : {}),
  settings: { ...DEFAULT_PUSH_SETTINGS, ...raw.settings, sources: mergeSources(raw.settings?.sources, null), quietHours: { ...DEFAULT_PUSH_SETTINGS.quietHours, ...raw.settings?.quietHours } },
}) || undefined;
const noPush = (): UserPushState => ({ subscriptions: [], settings: { ...DEFAULT_PUSH_SETTINGS } });
/** To send with: nobody to send to while it cannot be read. */
const loadState = (userId: string): UserPushState => showState(stateFile(userId), asPush) ?? noPush();

/** The only way this state changes: read, changed and written in one step, so two things at once never lose one of them. */
function change<T>(userId: string, fn: (state: UserPushState) => T): T {
  const state = readState(stateFile(userId), asPush) ?? noPush(), out = fn(state);
  atomicWriteFile(stateFile(userId), JSON.stringify(state, null, 2));
  return out;
}

export async function addSubscription(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, ua?: string, device?: string): Promise<void> {
  const n = change(userId, (state) => {
    state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== sub.endpoint);
    return state.subscriptions.push({ endpoint: sub.endpoint, keys: sub.keys, ua, ...(device ? { device } : {}), createdAt: new Date().toISOString() });
  });
  console.log(`[push] subscription added for ${userId} (${n} device(s))`);
}

/** A device that was signed out gets nothing, also while its line in here could not be cleaned up. */
const gone = (s: { device?: string }): boolean => isOut(s.device);
/** A signed-out device gets no more alerts. */
export async function dropDeviceSubscriptions(userId: string, device: string): Promise<void> {
  if (readState(stateFile(userId), asPush)?.subscriptions.some((s) => s.device === device)) change(userId, (state) => void (state.subscriptions = state.subscriptions.filter((s) => s.device !== device)));
}

export async function removeSubscription(userId: string, endpoint: string): Promise<void> {
  if (!loadState(userId).subscriptions.some((s) => s.endpoint === endpoint)) return;
  const left = change(userId, (state) => (state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== endpoint)).length);
  console.log(`[push] subscription removed for ${userId} (${left} left)`);
}

export function getPushSettings(userId: string): PushSettings & { deviceCount: number } {
  const state = loadState(userId);
  return { ...state.settings, deviceCount: state.subscriptions.filter((s) => !gone(s)).length };
}

const validTz = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** A settings patch from the app, validated field by field: unknown keys and wrong types are dropped. */
export function cleanSettingsPatch(raw: unknown, current: PushSettings): PushSettings {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const next: PushSettings = { ...current, perAgent: { ...current.perAgent }, quietHours: { ...current.quietHours } };
  for (const k of ["enabled", "inApp", "sound", "vibration", "urgent", "shabbat"] as const) if (typeof p[k] === "boolean") next[k] = p[k] as boolean;
  if (typeof p.tone === "string" && (TONES as readonly string[]).includes(p.tone)) next.tone = p.tone;
  if (p.perAgent && typeof p.perAgent === "object" && !Array.isArray(p.perAgent))
    for (const [bot, v] of Object.entries(p.perAgent as Record<string, unknown>)) if (/^[a-z0-9_-]{1,40}$/.test(bot) && typeof v === "boolean") next.perAgent[bot] = v;
  const q = p.quietHours && typeof p.quietHours === "object" ? (p.quietHours as Record<string, unknown>) : null;
  if (q) {
    if (typeof q.enabled === "boolean") next.quietHours.enabled = q.enabled;
    const start = typeof q.start === "string" && HHMM.test(q.start) ? q.start : next.quietHours.start;
    const end = typeof q.end === "string" && HHMM.test(q.end) ? q.end : next.quietHours.end;
    if (start !== end) Object.assign(next.quietHours, { start, end });
    if (validTz(q.tz)) next.quietHours.tz = q.tz;
  }
  next.sources = mergeSources(current.sources, p.sources);
  return next;
}

export async function savePushSettings(userId: string, patch: unknown): Promise<PushSettings> {
  return change(userId, (state) => (state.settings = cleanSettingsPatch(patch, state.settings)));
}

// ---------- quiet hours ----------

/** Current HH:MM in the given IANA timezone (falls back to server time). */
function nowHHMM(tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  }
}

/** True when now falls inside the quiet window. Handles overnight ranges (22:00→07:00). */
export function inQuietHours(settings: PushSettings, nowStr?: string): boolean {
  const q = settings.quietHours;
  if (!q.enabled) return false;
  const now = nowStr ?? nowHHMM(q.tz);
  if (q.start <= q.end) return now >= q.start && now < q.end;
  return now >= q.start || now < q.end; // overnight wrap
}

// ---------- sending ----------

/**
 * Why a push may not go out (null = it may): device delivery off, the agent muted, the app or activity switched
 * off, or quiet hours (a time-sensitive alert passes when the user allowed that).
 */
export function pushVerdict(
  s: PushSettings,
  p: { agent?: string; source?: string; event?: string; timeSensitive?: boolean },
  nowStr?: string,
  sacred = restrictionAt(new Date()).restricted,
): "disabled" | "muted" | "source-off" | "quiet-hours" | "sacred" | null {
  if (!s.enabled) return "disabled";
  if (p.agent && s.perAgent[p.agent] === false) return "muted";
  if (p.source && !sourceAllows(s.sources, p.source, p.event ?? "")) return "source-off";
  if (sacred && s.shabbat) return "sacred";
  if (inQuietHours(s, nowStr) && !(p.timeSensitive && s.urgent)) return "quiet-hours";
  return null;
}

export function previewText(event: MessageEvent): string {
  const text = noSums((event.text || "").replace(/\s+/g, " ").trim());
  if (event.contentType === "voice") {
    return text ? `🎙️ ${text.slice(0, 120)}` : "🎙️ Voice note";
  }
  if (event.contentType === "photo") return text ? `📷 ${text.slice(0, 120)}` : "📷 Photo";
  if (event.contentType === "document") {
    if (text) return `📎 ${text.slice(0, 120)}`;
    // A file with no caption says which file — "Message-from-Michael.mp3".
    const files = event.mediaList?.length ? event.mediaList : event.media ? [event.media] : [];
    if (!files.length) return "📎 Document";
    const more = files.length > 1 ? ` +${files.length - 1}` : "";
    return `📎 ${noSums(files[0].originalName).slice(0, 100)}${more}`;
  }
  return text.slice(0, 140) || "New message";
}

function titleFor(bot: string): string {
  return bot.charAt(0).toUpperCase() + bot.slice(1);
}

/** Send one payload to every device of a user; prune the dead ones. */
async function deliverToDevices(userId: string, state: UserPushState, payload: string, except?: string): Promise<number> {
  const dead: string[] = [];
  let sent = 0;
  await Promise.all(
    state.subscriptions.filter((sub) => !gone(sub) && (!except || sub.device !== except)).map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: sub.keys },
          payload,
          { TTL: 3600, urgency: "high" },
        );
        sent += 1;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          dead.push(sub.endpoint);
        } else {
          console.error(`[push] send failed for ${userId} (${status ?? "?"}):`, (err as Error).message);
        }
      }
    }),
  );
  if (dead.length || state.subscriptions.some(gone)) {
    change(userId, (now) => void (now.subscriptions = now.subscriptions.filter((sub) => !gone(sub) && !dead.includes(sub.endpoint))));
    console.log(`[push] pruned ${dead.length} dead subscription(s) for ${userId}`);
  }
  return sent;
}

/** Where a tap on a message's notification lands: a review card announcement opens the card, everything else the app. */
export function messagePushUrl(event: Pick<MessageEvent, "meta">): string {
  const item = event.meta?.review?.item;
  return item ? `/?review=${encodeURIComponent(item)}` : "/";
}

/** Which switch a message answers to: what it is about, or simply that someone wrote. */
export function kindOf(event: Pick<MessageEvent, "contentType" | "meta">): { source: string; event: string } {
  const f = event.meta?.foreman?.kind, a = event.meta?.alert;
  if (a) return a;
  if (event.meta?.review?.item) return { source: "review", event: "requests" };
  if (f) return { source: "builds", event: f === "needs_operator" ? "question" : f === "failed" ? "failure" : "finished" };
  return { source: "messages", event: event.contentType === "voice" ? "voice" : "reply" };
}

/** An alert may carry Approve itself where one tap is all that answer takes. Asked of whoever knows (app-next). */
let approvable: (userId: string, need: string) => boolean = () => false;
export const setApprovable = (fn: typeof approvable): void => void (approvable = fn);
const approve = (userId: string, need: string | undefined | null | false) => (need && approvable(userId, need) ? { need } : {});

/**
 * Nothing sounds while he is on a call in the app: the call would hear the sound, or the words of the notice, as him. What comes is held as in quiet time and told when he hangs up. Asked of whoever knows (app-next).
 */
let calling: { on(userId: string): boolean; settled(userId: string, need: string): boolean } = { on: () => false, settled: () => false };
export const setCalling = (c: typeof calling): void => void (calling = c);

/** An answer asked for out loud at a computer: it is played there, and alerts only if it was not (aloud.ts). */
let playedAloud: (event: MessageEvent) => boolean = () => false;
export const setAloud = (fn: typeof playedAloud): void => void (playedAloud = fn);
/** Not into a call, and not into Shabbat. */
export const mayPlayAloud = (userId: string): boolean => !calling.on(userId) && !(loadState(userId).settings.shabbat && restrictionAt(new Date()).restricted);

const HELD_MAX = 40;
/** `id`, when given, is one it may be asked to hold again after a restart: it is held once. */
const hold = (userId: string, a: Omit<Held, "id"> & { id?: string }) => change(userId, (state) => {
  if (a.id && state.held?.some((h) => h.id === a.id)) return;
  const all = [...(state.held ?? []), { ...a, id: a.id ?? randomUUID() }], over = Math.max(0, all.length - HELD_MAX);
  state.held = all.slice(over);
  // One that is being told right now is not one more to tell.
  const more = all.slice(0, over).filter((h) => !telling.get(userId)?.has(h.id)).length;
  if (more) state.heldMore = (state.heldMore ?? 0) + more;
});
/** Whose held alerts are on their way out, by their ids, and after a failure when the next try is (later each time, at most hourly). */
const telling = new Map<string, Set<string>>(), again = new Map<string, { at: number; wait: number }>();
/** Quiet is over: what came meanwhile is told once, together. It stays held until a device has it. Called every few seconds. */
export async function deliverHeld(userId: string, now = Date.now()): Promise<number> {
  // Ones kept by the version before have no id of their own yet.
  if (loadState(userId).held?.some((h) => !h.id)) change(userId, (s) => s.held?.forEach((h) => (h.id ||= randomUUID())));
  if (calling.on(userId)) return 0;
  // Answered on the call: there is nothing left to tell.
  if (loadState(userId).held?.some((h) => h.need && calling.settled(userId, h.need))) change(userId, (s) => void (s.held = s.held?.filter((h) => !h.need || !calling.settled(userId, h.need))));
  const state = loadState(userId), held = state.held ?? [], more = state.heldMore ?? 0;
  const all = held.length + more;
  if (!all || telling.has(userId) || (again.get(userId)?.at ?? 0) > now || pushVerdict(state.settings, {})) return 0;
  if (!ensureVapid() || !state.subscriptions.length) return 0;
  const names = [...new Set(held.map((h) => h.title))], one = all === 1 && held.length === 1, some = all === 1 ? "One thing" : `${all} things`;
  const payload = JSON.stringify({
    ...(one ? approve(userId, held[0].need) : {}),
    title: one ? held[0].title : `${some} while ${held.every((h) => h.call) ? "you were on a call" : "it was quiet"}`,
    body: one ? held[0].body : !names.length ? "They are in the app." : names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "),
    bot: null, url: one ? held[0].url : "/?review=1", tag: "held", silent: !state.settings.sound, vibrate: state.settings.vibration ? [100, 50, 100] : [], timestamp: Date.now(),
  });
  const batch = new Set(held.map((h) => h.id));
  telling.set(userId, batch);
  try {
    const sent = await deliverToDevices(userId, state, payload);
    if (!sent) {
      const wait = Math.min(3_600_000, (again.get(userId)?.wait ?? 30_000) * 2);
      again.set(userId, { at: now + wait, wait });
      // Not told after all: the ones that made room meanwhile count again.
      change(userId, (s) => {
        const lost = batch.size - (s.held ?? []).filter((h) => batch.has(h.id)).length;
        if (lost) s.heldMore = (s.heldMore ?? 0) + lost;
      });
      return 0;
    }
    again.delete(userId);
    // Only what was told goes; whatever came in meanwhile waits its turn.
    change(userId, (s) => {
      s.held = (s.held ?? []).filter((h) => !batch.has(h.id));
      s.heldMore = Math.max(0, (s.heldMore ?? 0) - more);
      if (!s.held.length) delete s.held;
      if (!s.heldMore) delete s.heldMore;
    });
    return sent;
  } finally {
    telling.delete(userId);
  }
}

/**
 * Push a notification for a newly delivered out-message. Fire-and-forget
 * from the WS delivery path — never throws. The service worker suppresses
 * the banner when the app is focused; settings are enforced here so a
 * muted agent / quiet hours never even reaches the device.
 */
export function sendPushForMessage(event: MessageEvent): Promise<void> {
  return (async () => {
    try {
      if (event.direction !== "out" || event.meta?.quiet) return;
      if (!isPerson(event.userId)) return;
      if (playedAloud(event)) return;
      // A search the user ran themselves is already on their screen.
      if (event.meta?.search && event.meta.search.by === event.userId) return;
      // A studio job's "making 4" card is not news; its decision (the same
      // message, updated) is the push, and it replaces this tag anyway.
      if (event.meta?.studio?.state === "working") return;
      if (!ensureVapid()) return;

      const state = loadState(event.userId);
      if (state.subscriptions.length === 0) return;
      const s = state.settings;
      const blocked = pushVerdict(s, { agent: event.bot, ...kindOf(event) });
      const call = !blocked && calling.on(event.userId), item = event.meta?.review?.item;
      if (blocked === "quiet-hours" || blocked === "sacred" || call) return hold(event.userId, { title: titleFor(event.bot), body: previewText(event), url: messagePushUrl(event), at: event.timestamp, ...(call ? { call: true } : {}), ...(item ? { need: `item:${item}` } : {}), ...(event.meta?.aloud || event.meta?.agentFiles?.note ? { id: event.meta.messageId } : {}) });
      if (blocked) return;

      const payload = JSON.stringify({
        ...approve(event.userId, event.meta?.review?.item && `item:${event.meta.review.item}`),
        title: titleFor(event.bot),
        body: previewText(event),
        bot: event.bot,
        url: messagePushUrl(event),
        tag: event.meta?.messageId || `${event.bot}-${event.timestamp}`,
        silent: !s.sound,
        vibrate: s.vibration ? [100, 50, 100] : [],
        timestamp: Date.parse(event.timestamp) || Date.now(),
      });

      await deliverToDevices(event.userId, state, payload);
    } catch (err) {
      console.error("[push] sendPushForMessage crashed (non-fatal):", err);
    }
  })();
}

type DirectPushOutcome = "sent" | "on-call" | "unconfigured" | "no-devices" | "disabled" | "muted" | "source-off" | "quiet-hours" | "sacred" | "failed";

/**
 * A push that is not a thread message (review desk: a RED item waiting for
 * a fingerprint, a passkey added). Same rules as message pushes — the user's
 * on/off, the agent mute when `agent` is given, quiet hours — and the
 * outcome is returned so the caller can record why nothing went out.
 */
export async function sendPushToUser(
  userId: string,
  push: { title: string; body: string; url?: string; tag?: string; agent?: string; source?: string; event?: string; timeSensitive?: boolean; need?: string; /** During a call: "still" = it comes without a sound, "send" = he asked for it. Without this it is held until he hangs up. */ onCall?: "still" | "send"; /** Who sends it asks again by itself, so it is not held through quiet time. */ again?: boolean; /** Not the device he is holding. */ except?: string },
): Promise<DirectPushOutcome> {
  try {
    if (!ensureVapid()) return "unconfigured";
    const state = loadState(userId);
    if (state.subscriptions.every(gone)) return "no-devices";
    const s = state.settings;
    const call = calling.on(userId), blocked = pushVerdict(s, push) ?? (call && !push.onCall ? "on-call" : null);
    if ((blocked === "quiet-hours" || blocked === "sacred" || blocked === "on-call") && !push.again) hold(userId, { title: noSums(push.title), body: noSums(push.body).slice(0, 180), url: push.url || "/", at: new Date().toISOString(), ...(blocked === "on-call" ? { call: true } : {}), ...(push.need ? { need: push.need } : {}) });
    if (blocked) return blocked;
    const still = call && push.onCall === "still";
    const payload = JSON.stringify({
      ...approve(userId, push.need),
      title: noSums(push.title),
      body: noSums(push.body).slice(0, 180),
      bot: push.agent ?? null,
      url: push.url || "/",
      tag: push.tag,
      silent: still || !s.sound,
      vibrate: s.vibration && !still ? [100, 50, 100] : [],
      timestamp: Date.now(),
    });
    return (await deliverToDevices(userId, state, payload, push.except)) > 0 ? "sent" : "failed";
  } catch (err) {
    console.error("[push] sendPushToUser crashed (non-fatal):", err);
    return "failed";
  }
}
