import { NOT_NOW, StateUnreadable } from "./state-read.js";
import { APP_HOST, APP_URL } from "./app-url.js";
import { AI_ROOT } from "./ai-root.js";
import { sendFile } from "./file-range.js";
import { workingFolderLine } from "./working-folders.js";
import { appPrincipalChatId } from "./session-map.js";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { InputFile } from "grammy";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getClips, addClip, deleteClip } from "./clipboard.js";
import { listFiles, getFilePath, saveFile, deleteFile, listCategories, createCategory, renameCategory, deleteCategory, moveFile } from "./uploads.js";
import { broadcast, broadcastEvent, broadcastUpdate, deliverMessageEvent, type MessageEvent } from "./websocket.js";
import { trackTurn, type TrackedTurn, type TurnSurface } from "./turn-journal.js";
import { saveBotSetting } from "./bot-settings.js";
import { isAvailableClaudeModel, normalizeClaudeModel } from "./claude-models.js";
import { isKnownClaudeModel, isOfferedModel, modelGroups } from "./runtimes/catalog.js";
import { agentBrain, chatBrain, chatKey, onChatBrainChange, resolveBrain, runtimesFor, setAgentBrain, setChatBrain } from "./runtimes/prefs.js";
import { brainLabel, runtimeReady, switchConfirmation, withModel } from "./runtimes/route.js";
import { brainValue, parseBrain, RUNTIME_SHORT, type Brain } from "./runtimes/types.js";
import { CARTESIA_VOICE_IDS } from "./config.js";
import type { BotConfig } from "./config.js";
import { archiveDamaged, findMessageByClientId, findMessageById, getMessagesForUser, LIVE_THREAD_CAP, StoreUnreadable, threadsReadable, unfinishedVoiceNotes } from "./message-store.js";
import { invokeAgent } from "./claude-invoke.js";
import { followReply, isManualTurnCancel, runDashboardTurn, steerDashboardTurn, stopDashboardTurn, type LiveTurn } from "./dashboard-turns.js";
import { toStoredVoice, transcribeVoiceNote, VoiceTranscodeError } from "./voice-note-audio.js";
import { appendLiveNote, deleteLiveNote, finishLiveNote, takeLiveNote, voiceLiveEnabled, type LiveNote } from "./voice-live.js";
import { synthesizeSpeech, synthesizeVoiceNotes } from "./voice-out.js";
import { formatForVoice } from "./voice-format.js";
import { isDiskFullError, notifyDegraded, systemDiskKb } from "./degraded-notifier.js";
import { listMissionControl, readMissionControlFile, writeMissionControlFile } from "./mission-control.js";
import {
  L1_CARDS,
  listL2,
  readL3,
  writeNotes,
  type L1Type,
} from "./mc-structured.js";
import { costsFromCopy, getEntries as getCostEntries, addPersonalEntry, updatePersonalEntry, deletePersonalEntry, listCostCategories, createCostCategory, renameCostCategory, deleteCostCategory } from "./operating-costs.js";
import type { BotInstance } from "./telegram.js";
import { loadUsers, lookupByToken, lookupByUserId, userCanAccessAgent, toPublic, type UserConfig } from "./users.js";
import { isLanguage, setUserLanguage, userLanguage } from "./ui-prefs.js";
import { voiceSttProviderFor } from "./voice/stt-select.js";
import { takeSentinelFiles } from "./chat-files/sentinel.js";
import type { LineOpts } from "./reply-lines.js";
import { addBill, deleteBill, paidNow, shownDue, billsToChange, saveBillSettings, setBillsChangeListener, updateBill } from "./bills.js";
import { vapidPublicKey, pushConfigured, addSubscription, removeSubscription, getPushSettings, savePushSettings, mayPlayAloud, sendPushForMessage, setAloud, TONES } from "./push.js";
import { SOURCES, MEMBER_SOURCES } from "./push-sources.js";
import { tryReviewChatReply } from "./review/index.js";
import { registerUpdateRoutes } from "./updates.js";
import { recordAppAnswers } from "./foreman-messages/index.js";
import { closeSync, fstatSync, readFileSync, existsSync, openSync, statSync, readdirSync } from "fs";
import { readFile, writeFile } from "fs/promises";
import { homedir } from "os";
import { resolve, join, extname, basename } from "path";
import { ahiSessionsRoot, multiUserPaths, ensureDir, safeSegment } from "./multi-user-paths.js";
import {
  isAllowedUploadMime,
  mediaDownloadName,
  mediaRef,
  mediaThumbPath,
  chatPictures,
  type ChatPictures,
  describeCargo,
  probeDurationSec,
  registerMedia,
  mediaToSend, resolveMedia,
  saveTelegramMediaFile,
  setMediaTranscript,
  typeFromUpload,
  contentDisposition,
  type MediaRef,
} from "./media-store.js";
import { voiceShareResponse } from "./media-share.js";
import { mine, tagOf, tagOfFile } from "./private-cache.js";
import { isIn, isOut, seen, talkDevice, type Device } from "./devices.js";
import { Aloud, aloudPath, aloudRoutes } from "./aloud.js";
import { aloudLive, SpokenAnswer } from "./aloud-voice.js";
import { named } from "./app-next/install-name.js";
import { deviceOf, forgetDevice, noteDevice, tokenDevice } from "./app-next/devices.js";

const execFileAsync = promisify(execFile);

/** The normal alert of an answer that was not heard at the computer. Throws when the thread cannot be read: tried again. */
export async function alertAfterAll(id: string, userId: string, bot: string): Promise<void> {
  const said = findMessageById(bot, userId, id);
  if (said) await sendPushForMessage(said);
  else console.log(`[aloud] ${archiveDamaged(bot, userId) ? "an answer was not found, and the archive has lines that cannot be read" : "an answer that is no longer in its thread"}: nobody to tell`);
}
/** Notes from a computer's talk key, and whether their answers were heard there. */
const aloud = new Aloud(alertAfterAll, mayPlayAloud);
/** A turn picked up after a restart has answered. */
export const talkTurnOver = (userId: string, bot: string, clientMessageId: string | undefined) => aloud.over(userId, bot, clientMessageId);
setAloud((event) => aloud.hold(event));
/** The answer to a note from a computer's talk key, said there while it is being made. */
function spokenAnswer(config: BotConfig, userId: string, clientMessageId: string | undefined): SpokenAnswer | null {
  if (!aloudLive() || !aloud.has(userId, config.name, clientMessageId)) return null;
  return new SpokenAnswer(config, {
    wants: () => aloud.wants(userId, config.name, clientMessageId),
    begins: (speech) => aloud.begin(userId, config.name, clientMessageId, speech),
    aside: (speech) => aloud.aside(speech),
  });
}

/**
 * Resolve the authenticated user on a dashboard/PWA request. Accepts the
 * bearer token from (in order): X-AHI-Token header, ?token= query, or
 * ahi_token cookie. Returns null if none match a registered user.
 * Exported for the review desk (src/review/) — same auth, no new scheme.
 */
export function resolveUser(c: Context): UserConfig | null {
  const header = c.req.header("X-AHI-Token");
  if (header) {
    const u = lookupByToken(header);
    if (u) return u;
  }
  const q = c.req.query("token");
  if (q) {
    const u = lookupByToken(q);
    if (u) return u;
  }
  const cookie = getCookie(c, "ahi_token");
  if (cookie && !isOut(getCookie(c, "ahi_device"))) {
    const u = lookupByToken(cookie);
    if (u) return u;
  }
  return null;
}

/**
 * Attachments per message (design lock v4). The composer enforces this in
 * the shelf — dims the plus, notes the cap inline, declines the 11th on
 * drop — but the client is not the authority: a hand-rolled POST must not be
 * able to hang fifty files on one turn. Mirrors ATTACHMENT_CAP in
 * web/src/lib/staging.ts; the two must move together.
 */
const ATTACHMENT_CAP = 10;

const PUBLIC_DIR = resolve(import.meta.dirname, "../public");
// Cutover: the built dashboard SPA (web/dist, `npm run build:web`) is THE
// app on the app hosts. It replaced the old phone PWA at public/app — an
// installed old PWA picks up the new /sw.js on its next update check and
// upgrades itself to the new app.
const WEB_DIST_DIR = resolve(import.meta.dirname, "../web/dist");
const DISK_SNAPSHOT_PATH = resolve(AI_ROOT, "state/disk_snapshot.json");
const DISK_CACHE_MS = 30_000;

type DiskPayload = {
  free_gb: number;
  total_gb: number;
  free_pct: number;
  used_pct: number;
  delta_24h_gb: number | null;
  snapshot_age_hours: number | null;
  status: "ok" | "warn" | "urgent" | "emergency";
};

let diskCache: { at: number; payload: DiskPayload } | null = null;

// Hosts that serve the dashboard SPA (web/dist) at the root: this install's own address (AHI_APP_URL) and
// the local machine. Any non-API GET on these hosts is served from web/dist: static files when they exist,
// SPA fallback to index.html otherwise. Same-origin with /app/send and /ui/ws.
const PWA_HOSTS = new Set([APP_HOST, "localhost", "127.0.0.1"]);

// An optional older host (AHI_LEGACY_HOST) that redirects to the app when AHI_REDIRECT_LEGACY=true;
// <legacy host>/legacy/* always bypasses the redirect and serves the legacy dashboard. Off by default.
const LEGACY_HOST = (process.env.AHI_LEGACY_HOST || "").toLowerCase();
const LEGACY_BYPASS_PREFIX = "/legacy";

function isLegacyHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.split(":")[0].toLowerCase();
  return !!LEGACY_HOST && host === LEGACY_HOST;
}

function legacyRedirectEnabled(): boolean {
  return process.env.AHI_REDIRECT_LEGACY === "true";
}

// API path prefixes that stay API even on PWA hosts. Anything that DOES
// NOT start with one of these is treated as a PWA client route on
// the app host and falls through to the static/SPA handler.
const API_PATH_PREFIXES = [
  "/app/",       // /app/send etc.
  "/ui/",        // dashboard API + WS
  "/ui",         // exact /ui — dashboard login page (not served on PWA hosts)
  "/api/",       // shared gateway API (disk gauge, future live status)
  "/voice-upload",
  "/webhook",    // Telegram webhook (webhook mode)
  "/health",     // health check
];

function isApiPath(pathname: string): boolean {
  if (pathname === "/ui" || pathname === "/health" || pathname === "/voice-upload") return true;
  for (const p of API_PATH_PREFIXES) {
    if (p.endsWith("/") && pathname.startsWith(p)) return true;
  }
  return false;
}

function isPwaHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  // Strip port if present.
  const host = hostHeader.split(":")[0].toLowerCase();
  return PWA_HOSTS.has(host);
}

function readPublicFileResponse(
  relativePath: string,
  cacheControl = "no-cache, no-store, must-revalidate",
): Response | null {
  const fullPath = join(PUBLIC_DIR, relativePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !existsSync(fullPath)) return null;
  const data = readFileSync(fullPath);
  const ct = PWA_MIME[extname(fullPath)] || "application/octet-stream";
  return new Response(data, {
    headers: {
      "Content-Type": ct,
      "Cache-Control": cacheControl,
      "CDN-Cache-Control": "no-store",
    },
  });
}

/** A built file as it is served: the app's description carries the owner's name for it. */
const readDist = (path: string) => (path.endsWith(".webmanifest") ? named(readFileSync(path, "utf8")) : readFileSync(path));

function readWebDistFileResponse(
  relativePath: string,
  cacheControl = "no-cache, no-store, must-revalidate",
): Response | null {
  const fullPath = join(WEB_DIST_DIR, relativePath);
  if (!fullPath.startsWith(WEB_DIST_DIR) || !existsSync(fullPath)) return null;
  const data = readDist(fullPath);
  const ct = PWA_MIME[extname(fullPath)] || "application/octet-stream";
  return new Response(data, {
    headers: {
      "Content-Type": ct,
      "Cache-Control": cacheControl,
      "CDN-Cache-Control": "no-store",
    },
  });
}

// MIME map used by both dashboard and PWA static handlers.
const PWA_MIME: Record<string, string> = {
  ".css": "text/css",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
  ".woff": "font-woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".map": "application/json",
};

function statusForFreePct(freePct: number): DiskPayload["status"] {
  if (freePct < 5) return "emergency";
  if (freePct < 10) return "urgent";
  if (freePct < 20) return "warn";
  return "ok";
}

async function getDiskPayload(): Promise<DiskPayload> {
  const now = Date.now();
  if (diskCache && now - diskCache.at < DISK_CACHE_MS) {
    return diskCache.payload;
  }

  const { totalKb, freeKb } = systemDiskKb();
  if (!Number.isFinite(totalKb) || !Number.isFinite(freeKb) || totalKb <= 0) {
    throw new Error(`disk size was not readable: total=${totalKb} free=${freeKb}`);
  }

  const totalGb = Math.floor(totalKb / 1048576);
  const freeGb = Math.floor(freeKb / 1048576);
  const freePct = Math.floor((freeKb / totalKb) * 100);
  const usedPct = Math.max(0, Math.min(100, 100 - freePct));

  let delta24hGb: number | null = null;
  let snapshotAgeHours: number | null = null;
  try {
    const raw = readFileSync(DISK_SNAPSHOT_PATH, "utf-8");
    const snapshot = JSON.parse(raw) as { ts?: unknown; free_gb?: unknown };
    const prevFreeGb = Number(snapshot.free_gb);
    const prevTs = Number(snapshot.ts);
    if (Number.isFinite(prevFreeGb)) {
      delta24hGb = freeGb - prevFreeGb;
    }
    if (Number.isFinite(prevTs) && prevTs > 0) {
      snapshotAgeHours = Math.max(0, Math.floor((Date.now() / 1000 - prevTs) / 3600));
    }
  } catch {
    // Snapshot is best-effort context; current df state remains authoritative.
  }

  const payload: DiskPayload = {
    free_gb: freeGb,
    total_gb: totalGb,
    free_pct: freePct,
    used_pct: usedPct,
    delta_24h_gb: delta24hGb,
    snapshot_age_hours: snapshotAgeHours,
    status: statusForFreePct(freePct),
  };

  diskCache = { at: now, payload };
  return payload;
}

/** A Claude id Settings may save: the live Claude Code catalog, the curated list, or a legacy alias. */
function isSelectableClaudeModel(id: string): boolean {
  return isKnownClaudeModel(id) || isAvailableClaudeModel(id);
}

/**
 * Check a picked brain value for an agent (the Settings select and the brain
 * chip share it): parses, the agent may think on that runtime, the model is
 * one the pickers offer — and, for a switch that takes effect now, that the
 * runtime can start a turn on this box.
 */
function validatePick(bot: string, value: string, requireReady: boolean): { brain: Brain } | { error: string; status: 400 | 409 } {
  const brain = parseBrain(value);
  if (!brain) return { error: `Invalid model: ${value}`, status: 400 };
  if (!runtimesFor(bot).includes(brain.runtime)) return { error: `${bot} only thinks on Claude`, status: 400 };
  const offered = !brain.model || (brain.runtime === "claude" ? isSelectableClaudeModel(normalizeClaudeModel(brain.model)) : isOfferedModel(value));
  if (!offered) return { error: `Invalid model: ${value}`, status: 400 };
  if (requireReady) {
    const ready = runtimeReady(brain.runtime);
    if (!ready.ok) return { error: `${RUNTIME_SHORT[brain.runtime]} ${ready.why}`, status: 409 };
  }
  return { brain };
}

/** The Settings select's value for an agent: its non-Claude brain, else its Claude model. */
function agentSelection(bot: string, claudeModel: string): string {
  const b = agentBrain(bot);
  return b ? brainValue(b) : claudeModel;
}
const OPENAI_VOICES = ["alloy", "ash", "ballad", "cedar", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"];
// Google shared name pool — used by both Gemini 2.5 Flash TTS and Chirp 3 HD
const GOOGLE_VOICES = [
  "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede",
  "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba",
  "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar",
  "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi",
  "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
];
// ElevenLabs v3 saved voices (Step 6 — michael-only experiment; the `bots`
// filter below keeps the group out of other agents' pickers and the POST
// handler enforces the same). Names must match the owner's saved voices — the
// TTS layer resolves them via GET /v1/voices (env MICHAEL_ELEVEN_VOICE_ID
// pins the exact id while the name is unchanged).
const ELEVEN_VOICES = ["Daniel"];
// Cartesia Sonic voices — michael-only for now, same scoping as the
// ElevenLabs experiment. Names come from the CARTESIA_VOICE_IDS catalog in
// config.ts so the picker and the id sent to Cartesia share one source.
// English only: Hebrew is a separate localized voice_id (later ticket).
const CARTESIA_VOICES = Object.keys(CARTESIA_VOICE_IDS);
const VOICE_GROUPS = [
  { label: "OpenAI", provider: "openai" as const, voices: OPENAI_VOICES },
  { label: "Google (Gemini)", provider: "gemini" as const, voices: GOOGLE_VOICES },
  { label: "ElevenLabs (v3)", provider: "elevenlabs" as const, voices: ELEVEN_VOICES, bots: ["michael"] },
  { label: "Cartesia (Sonic 3.5)", provider: "cartesia" as const, voices: CARTESIA_VOICES, bots: ["michael"] },
];
const ALL_VOICE_NAMES = new Set([...OPENAI_VOICES, ...GOOGLE_VOICES, ...ELEVEN_VOICES, ...CARTESIA_VOICES]);

/** The voices an agent may be given. */
export function voiceGroupsFor(bot: string): Array<{ label: string; provider: string; voices: string[] }> {
  return VOICE_GROUPS.filter((g) => !("bots" in g) || g.bots!.includes(bot)).map(({ label, provider, voices }) => ({ label, provider, voices }));
}

/**
 * The voice actually serving for a bot, derived from its live BotConfig.
 * Single helper so the settings GET, the settings PATCH response and the UI
 * can never report a different voice than the one the TTS layer will use.
 */
export function effectiveVoiceFor(cfg: BotConfig): string {
  switch (cfg.ttsProvider) {
    case "cartesia": return cfg.cartesia.voiceName;
    case "elevenlabs": return cfg.eleven.voiceName;
    case "gemini": return cfg.geminiVoice;
    case "google":
    case "chirp": return cfg.googleVoice;
    default: return cfg.voice;
  }
}

const DASHBOARD_VOICE_MAX_BYTES = 25 * 1024 * 1024;
const DASHBOARD_ALWAYS_VOICE_BOTS = new Set(["miriam"]);
const DASHBOARD_IDENTITY_TAGGED_BOTS = new Set(["miriam"]);

function dashboardContainsCode(text: string): boolean {
  return /```[\s\S]*?```/.test(text) || (/`[^`]+`/.test(text) && text.split("`").length > 4);
}

function dashboardShouldVoiceRespond(botName: string, response: string, inputWasVoice: boolean): boolean {
  if (botName === "zali") return inputWasVoice && !dashboardContainsCode(response);
  if (DASHBOARD_ALWAYS_VOICE_BOTS.has(botName)) return true;
  return inputWasVoice;
}

function estimateVoiceDurationSec(text: string): number {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 2.6));
}

function splitTranscriptForVoiceMedia(text: string, count: number): string[] {
  if (count <= 1) return [text];
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return Array.from({ length: count }, () => text);
  const per = Math.ceil(words.length / count);
  return Array.from({ length: count }, (_, i) => words.slice(i * per, (i + 1) * per).join(" ") || text);
}

/**
 * The chat an app turn runs in. A user's own Telegram chat when she has one —
 * unchanged, so existing conversations keep their keys. Without one, her own
 * stable app chat (B6): never chat 0, which every app-only user used
 * to share, and never the agent's last chat, which could resume ANOTHER
 * person's session with the agent (an admin used to fall back to it).
 */
export function appChatId(user: Pick<UserConfig, "telegramChatId" | "userId">): number {
  return user.telegramChatId ?? appPrincipalChatId(user.userId);
}

export function tagDashboardMessageForBot(message: string, botName: string, user: Pick<UserConfig, "userId">): string {
  // A working location pinned in the app for this conversation rides every app turn (working-folders.ts).
  const where = workingFolderLine(user.userId, botName);
  const body = where ? `${message}\n\n${where}` : message;
  if (!DASHBOARD_IDENTITY_TAGGED_BOTS.has(botName)) return body;
  // Lowercase id, exactly as Telegram tags it ("[from: family]") — the soul keys on that form.
  return `[from: ${user.userId || "unknown"}]\n${body}`;
}

async function registerDashboardOutboundVoice(opts: {
  userId: string;
  botName: string;
  audioBuffer: Buffer;
  transcript: string;
  durationText?: string;
  part?: number;
  total?: number;
}): Promise<{ media: MediaRef; durationSec: number } | null> {
  try {
    const suffix = opts.total && opts.total > 1 ? `-part-${opts.part || 1}-of-${opts.total}` : "";
    const filename = `${opts.botName}-reply-${Date.now()}${suffix}.ogg`;
    const filePath = await saveTelegramMediaFile(opts.userId, filename, opts.audioBuffer);
    const durationSec = Math.round((await probeDurationSec(filePath)) ?? 0) || estimateVoiceDurationSec(opts.durationText || opts.transcript);
    const record = await registerMedia({
      userId: opts.userId,
      bot: opts.botName,
      source: "ui-upload",
      type: "voice",
      filePath,
      originalName: filename,
      mime: "audio/ogg",
      durationSec,
      transcript: opts.transcript,
    });
    return { media: mediaRef(record), durationSec };
  } catch (err) {
    console.warn(`[dashboard:${opts.botName}] outbound voice media registration failed: ${(err as Error).message}`);
    return null;
  }
}

/** What a dashboard reply showed: its text, and the voice-note audio (OGG/Opus) when it was spoken. */
export interface ShownReply {
  text: string;
  voice: Buffer[];
  /** The full written text of a long spoken reply (what Telegram gets as a follow-up). */
  longText?: string;
}

export async function broadcastDashboardAgentReply(opts: {
  instance: BotInstance;
  botName: string;
  response: string;
  inputWasVoice: boolean;
  user: UserConfig;
  chatId: number;
  source: "app" | "ui-send";
  /** Also send the reply to the user's Telegram chat (default true). */
  mirrorTelegram?: boolean;
  /** No alert for this one. */
  quiet?: boolean;
  /** Which alert switch it answers to. */
  alert?: { source: string; event: string };
  /** The message this answers: named on the reply so an app clears that message's status and no other. */
  replyTo?: MessageEvent;
  /** How the agent got here (app-next/steps.ts). */
  steps?: { id: string; n: number } | null;
  /** Sent by a routine: the app shows it as that routine's card. */
  routine?: FromRoutine;
  /** What a line of it may do. */
  may?: LineOpts["may"];
  /** Being said at the computer that asked already, as it was written. */
  spoken?: SpokenAnswer | null;
}): Promise<ShownReply | null> {
  const cfg = opts.instance.config;
  // Files the agent made (`[[send_file:]]`) land in this user's app chat;
  // the marker lines never reach the thread.
  // Asked at a computer's talk key: nothing about the answer sounds anywhere else.
  const toComputer = aloud.has(opts.user.userId, opts.botName, opts.replyTo?.meta?.clientMessageId);
  const shown = takeSentinelFiles(opts.response || "", { userId: opts.user.userId, admin: opts.user.admin, bot: opts.botName, may: opts.may, note: toComputer ? opts.replyTo?.meta?.clientMessageId : undefined });
  if (!shown.trim() && opts.response?.trim()) return null;
  const telegramChatId = opts.mirrorTelegram === false || toComputer ? null : opts.user.telegramChatId;
  // (below: `telegramChatId`, never opts.user.telegramChatId directly)
  const base = {
    bot: opts.botName,
    direction: "out" as const,
    timestamp: new Date().toISOString(),
    chatId: opts.chatId,
    userId: opts.user.userId,
    senderName: opts.user.name,
    source: opts.source,
  };
  const replyTo = opts.replyTo?.meta?.messageId ? { replyTo: { messageId: opts.replyTo.meta.messageId, ...(opts.replyTo.meta.clientMessageId ? { clientMessageId: opts.replyTo.meta.clientMessageId } : {}) } } : {};
  const meta = { ...replyTo, ...(toComputer ? { aloud: true as const } : {}), ...(opts.quiet ? { quiet: true as const } : {}), ...(opts.alert ? { alert: opts.alert } : {}), ...(opts.steps ? { steps: opts.steps } : {}), ...(opts.routine ? { routine: opts.routine } : {}) };
  const response = shown || "(No text came back from the agent this turn. Try rephrasing.)";
  const useVoice = dashboardShouldVoiceRespond(opts.botName, response, opts.inputWasVoice);
  if (!useVoice) {
    broadcast({ type: "message", ...base, contentType: "text", text: response, meta });
    if (telegramChatId) {
      opts.instance.bot.api.sendMessage(telegramChatId, response).catch(() => {});
    }
    return { text: response, voice: [] };
  }

  try {
    const { speakable, textSummary } = formatForVoice(response);
    if (toComputer) (opts.spoken ?? spokenAnswer(cfg, opts.user.userId, opts.replyTo?.meta?.clientMessageId))?.finish(speakable);
    const voiceItems: Array<{ media: MediaRef; durationSec: number }> = [];
    // One note however long the reply; parts only past Telegram's upload cap.
    const chunks = await synthesizeVoiceNotes({
      text: speakable,
      voice: cfg.voice,
      provider: cfg.ttsProvider,
      googleVoice: cfg.googleVoice,
      geminiVoice: cfg.geminiVoice,
      styleInstructions: cfg.styleInstructions,
      agentName: opts.botName,
      eleven: cfg.eleven,
      cartesia: cfg.cartesia,
    });
    const spokenParts = splitTranscriptForVoiceMedia(speakable, chunks.length);
    for (let i = 0; i < chunks.length; i += 1) {
      const registered = await registerDashboardOutboundVoice({
        userId: opts.user.userId,
        botName: opts.botName,
        audioBuffer: chunks[i].audioBuffer,
        transcript: response,
        durationText: spokenParts[i] || speakable,
        part: i + 1,
        total: chunks.length,
      });
      if (registered) voiceItems.push(registered);
      if (telegramChatId) {
        opts.instance.bot.api.sendVoice(telegramChatId, new InputFile(chunks[i].audioBuffer, "response.ogg")).catch(() => {});
      }
    }

    if (voiceItems.length > 0) {
      for (const item of voiceItems) {
        broadcast({
          type: "message",
          ...base,
          contentType: "voice",
          text: item.media.transcript || response,
          meta: { voiceDuration: item.durationSec, ...meta },
          media: item.media,
        });
      }
      const longText = textSummary && textSummary.length > 1024 ? textSummary : undefined;
      if (longText) void sendTelegramOnlyTextFollowup(opts.instance, telegramChatId, longText, opts.botName);
      return { text: response, voice: chunks.map((c) => c.audioBuffer), longText };
    }
  } catch (err) {
    console.error(`[dashboard:${opts.botName}] TTS failed, falling back to text:`, err);
  }

  broadcast({ type: "message", ...base, contentType: "text", text: response, meta: replyTo });
  if (telegramChatId) {
    opts.instance.bot.api.sendMessage(telegramChatId, response).catch(() => {});
  }
  return { text: response, voice: [] };
}

/**
 * A file the user sent an agent, kept exactly as an app chat attachment: saved into the user's files
 * (`saveFile`) and registered as media so the thread shows it. The app's /ui/upload uses it. null = the saved file could not be resolved.
 */
export async function saveUserAttachment(opts: { userId: string; botName?: string; fileName: string; data: ArrayBuffer | Buffer; mime?: string; category?: string }): Promise<{ name: string; media: MediaRef } | null> {
  const bytes = opts.data instanceof ArrayBuffer ? opts.data : opts.data.buffer.slice(opts.data.byteOffset, opts.data.byteOffset + opts.data.byteLength);
  const name = await saveFile(opts.userId, opts.fileName, bytes as ArrayBuffer, opts.category);
  const fullPath = getFilePath(opts.userId, name);
  if (!fullPath) return null;
  const record = await registerMedia({
    userId: opts.userId,
    bot: opts.botName || undefined,
    source: "ui-upload",
    type: typeFromUpload(opts.mime ?? "", opts.fileName),
    filePath: fullPath,
    originalName: opts.fileName,
    mime: opts.mime || undefined,
  });
  return { name, media: mediaRef(record) };
}

/**
 * The agent's input for a message with attachments: ONE turn, the files described in send order with their
 * real paths so the agent reads what it was sent (design lock v4). No attachments = the text, untouched.
 */
export function withCargo(cargo: MediaRef[], text: string, pictures?: Pick<ChatPictures, "shown" | "unreadable">): string {
  return cargo.length ? `${describeCargo(cargo, pictures)}${text}`.trim() : text;
}

/** One voice note saved into a user's media so the thread can show and play it. Its words come later. */
async function saveVoiceNote(opts: { userId: string; botName: string; audioBuffer: Buffer; durationSec: number; filename: string; mime?: string }): Promise<MediaRef> {
  const filePath = await saveTelegramMediaFile(opts.userId, opts.filename, opts.audioBuffer);
  const record = await registerMedia({
    userId: opts.userId,
    bot: opts.botName,
    source: "ui-upload",
    type: "voice",
    filePath,
    originalName: opts.filename,
    mime: opts.mime ?? "audio/ogg",
    durationSec: opts.durationSec,
  });
  return mediaRef(record);
}

/**
 * One voice note (OGG/Opus) into a user's media: saved, transcribed with the gateway's STT, registered so
 * the thread shows a playable bubble with its transcript. The app's voice send does the same two steps
 * itself, so the note can show before its words are ready.
 */
export async function ingestVoiceNote(opts: { userId: string; botName: string; audioBuffer: Buffer; durationSec: number; filename: string }): Promise<{ media: MediaRef; transcript: string }> {
  const [saved, transcript] = await Promise.all([saveVoiceNote(opts), transcribeVoiceNote(opts.audioBuffer, opts.durationSec)]);
  const record = setMediaTranscript(opts.userId, saved.id, transcript);
  return { media: record ? mediaRef(record) : { ...saved, transcript }, transcript };
}

/** What an owner turn runs on: the stored message, what the journal keeps, what the agent is sent, his words. */
interface TurnInput {
  inEvent: MessageEvent;
  /** What the turn journal keeps (and a resume replays). */
  journalPrompt: string;
  /** What the agent is sent. */
  message: string;
  said: string;
}

/** `p`, unless the turn is stopped or steered first. */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([p, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("AbortError: aborted by signal")), { once: true }))]);
}

/**
 * The one turn body behind /app/send and the app's voice send: journal the turn (so it
 * survives a restart), queue it in the user's per-agent lane, run the agent on the app's chat key and his
 * thread, and show the reply in his thread. Callers decide what to do with an error.
 *
 * `ready` is for a voice note: it takes its place in line when it is stored, and its words arrive later
 * (null = nothing was said, so no turn). A message sent after it is then answered after it, and Stop
 * reaches it while it is still being transcribed.
 */
async function runAppTurn(o: {
  instance: BotInstance;
  gatewayConfig: GatewayConfig;
  user: UserConfig;
  chatId: number;
  surface: TurnSurface;
  inputWasVoice: boolean;
  source: "app" | "ui-send";
  mirrorTelegram?: boolean;
  extraSystemHint?: string;
  /** The same, kept in the journal with the turn. */
  note?: string;
  /** Told before this returns: is the turn on disk, so that a restart carries it on? */
  journaled?(kept: boolean): void;
  /** What came with the message: its pictures are shown to the agent inline. A resumed turn has only the list of files. */
  cargo?: MediaRef[];
  /** He said yes to this whole job on its card, so this one turn may do it (app-next/turn.ts). */
  approved?: boolean;
  /** The question whose late yes started this turn. */
  yes?: string;
  invoke?: typeof invokeAgent;
} & (TurnInput | { inEvent: MessageEvent; ready: Promise<TurnInput | null> })): Promise<ShownReply | null> {
  const botName = o.instance.config.name;
  let turn: TrackedTurn | null = null;
  let ended = false;
  let wordsIn = !("ready" in o);
  // In the journal from the moment the words exist, wherever the turn stands in line. Never once the turn
  // has ended (he stopped a note whose words came later): an entry made then would have nobody to close
  // it, and the next restart would answer a note he stopped.
  const begin = (i: TurnInput): TurnInput => {
    wordsIn = true;
    if (ended) return i;
    settleAnswer(o.user, botName, i.inEvent.meta?.about, i.said);
    turn = trackTurn({ bot: botName, userId: o.user.userId, chatId: o.chatId, surface: o.surface, inputWasVoice: o.inputWasVoice, messageId: i.inEvent.meta?.messageId ?? null, prompt: i.journalPrompt, said: i.said, startedAt: i.inEvent.timestamp, ...(i.inEvent.meta?.about ? { about: i.inEvent.meta.about } : {}), ...(o.approved ? { approved: true } : {}), ...(o.yes ? { yes: o.yes } : {}), ...(o.note ? { note: o.note } : {}) });
    o.journaled?.(turn.key !== null);
    return i;
  };
  const input: Promise<TurnInput | null> = "ready" in o ? o.ready.then((i) => i && begin(i)) : Promise.resolve(begin(o));
  input.catch(() => {}); // heard again inside the lane
  const track = { messageId: o.inEvent.meta?.messageId ?? null, clientMessageId: o.inEvent.meta?.clientMessageId ?? null, onState: announceTurn, canSteer: () => wordsIn };
  // What the agent has written so far, for an app that opens or reconnects mid-answer (until the reply is in the thread).
  let streamId = "";
  const steps = new Steps(isOwner(o.user), (step) => broadcastEvent({ type: "stream-step", streamId, botName, userId: o.user.userId, step }));
  const reply = followReply(o.user.userId, botName, track, steps);
  // Whether Zali speaks at all depends on the whole answer, so that one waits for it.
  const spoken = o.inputWasVoice ? spokenAnswer(o.instance.config, o.user.userId, track.clientMessageId ?? undefined) : null, ahead = botName !== "zali";
  try {
    const result = await runDashboardTurn(o.user.userId, botName, async (abortSignal) => {
      const i = await untilAborted(input, abortSignal);
      if (!i) return null;
      // Read when the turn starts, not when it was sent: the speed and the mode are the ones set now, and
      // what the message is about is given as it stands now.
      const about = i.inEvent.meta?.about ? await sourceContext(o.user, botName, i.inEvent.meta.about) : "";
      const plan = planTurn(o.user, botName, { approved: o.approved, yes: o.yes });
      const { extraSystemHint, ...planned } = plan.options;
      if (ahead) spoken?.warm();
      const hint = [o.extraSystemHint, o.note, extraSystemHint].filter(Boolean).join("\n\n");
      const pictures = o.cargo?.length ? await chatPictures(o.cargo) : null;
      const message = pictures ? tagDashboardMessageForBot(withCargo(o.cargo!, i.said, pictures), botName, o.user) : i.message;
      return (o.invoke ?? invokeAgent)({
        ...planned,
        chatId: o.chatId,
        botName,
        message: about + message,
        ...(pictures?.frames.length ? { pictures: pictures.frames } : {}),
        sessionMap: o.instance.sessionMap,
        config: o.gatewayConfig,
        model: o.instance.config.model,
        abortSignal,
        onStreamEvent: (e) => {
          streamId = e.streamId;
          const placed = reply.note(e as unknown as Record<string, unknown>);
          if (ahead) spoken?.hear(placed);
          broadcastEvent(scopedStreamEvent(placed, o.user));
        },
        onStep: (s) => steps.took(s),
        thread: { userId: o.user.userId, excludeMessageId: i.inEvent.meta?.messageId ?? null },
        ...(hint ? { extraSystemHint: hint } : {}),
      }).then((r) => ({ ...r, response: plan.finish(r.response), may: plan.may })).finally(() => plan.close());
    }, track);
    if (!result) return null;
    return await broadcastDashboardAgentReply({ instance: o.instance, botName, response: result.response, inputWasVoice: o.inputWasVoice, user: o.user, chatId: o.chatId, source: o.source, mirrorTelegram: o.mirrorTelegram, replyTo: o.inEvent, steps: steps.save(o.user.userId), may: result.may, spoken });
  } finally {
    ended = true;
    reply.end();
    spoken?.close();
    // Over, whatever came of it: a reply, only a file, an error, nothing heard, a stop.
    broadcastEvent({ type: "turn-over", botName, userId: o.user.userId, messageId: track.messageId, clientMessageId: track.clientMessageId });
    (turn as TrackedTurn | null)?.done();
    aloud.over(o.user.userId, botName, o.inEvent.meta?.clientMessageId);
  }
}

/** His words into a conversation from somewhere else in the app (a yes on a card, a button that sends): his message in the thread, then a normal turn. `kept`: it is in the journal. `over`: it has ended, however it went; false: it broke before it was a turn, so nothing of it ran. */
export function runAppText(o: { instance: BotInstance; gatewayConfig: GatewayConfig; user: UserConfig; text: string; about?: NonNullable<MessageEvent["meta"]>["about"]; approved?: boolean; yes?: string; note?: string }): { kept: boolean; over: Promise<boolean> } {
  let kept = false, began = false;
  const { instance, user, text } = o;
  const bot = instance.config.name;
  const chatId = appChatId(user);
  const inEvent: MessageEvent = { type: "message", bot, direction: "in", contentType: "text", text, timestamp: new Date().toISOString(), chatId, userId: user.userId, senderName: user.name, source: "app", ...(o.about ? { meta: { about: o.about } } : {}) };
  broadcast(inEvent);
  const over = runAppTurn({
    instance, gatewayConfig: o.gatewayConfig, user, chatId, inEvent, approved: o.approved, yes: o.yes, note: o.note, journaled: (yes) => ((began = true), (kept = yes)),
    journalPrompt: text, message: tagDashboardMessageForBot(text, bot, user), said: text,
    surface: "app", inputWasVoice: false, source: "app", mirrorTelegram: false,
  }).catch((err) => {
    if (isManualTurnCancel(err)) return;
    console.error(`[dashboard] app turn error for ${bot}:`, err);
    broadcast({ type: "message", bot, direction: "out", contentType: "text", text: "Error processing message. Try again.", timestamp: new Date().toISOString(), chatId, userId: user.userId, senderName: user.name, source: "app" });
  }).then(() => began);
  return { kept, over };
}

/** Tell the user's open apps where their message stands: waiting behind another turn, or with the agent now. */
function announceTurn(turn: LiveTurn): void {
  broadcastEvent({ type: "turn-status", botName: turn.bot, userId: turn.userId, messageId: turn.messageId, clientMessageId: turn.clientMessageId, status: turn.state === "running" ? "received" : "queued" });
}

/**
 * An app says who it believes is signed in (`as`). The sign-in cookie is shared by every tab of a browser:
 * a tab left open as one user would otherwise send that user's waiting messages under whoever signed in
 * since, in another tab. False = the request is someone else's; it is refused before anything is stored.
 * An app from before that sends no `as` and is served as it always was.
 */
export function sentAs(user: Pick<UserConfig, "userId">, as: unknown): boolean {
  return typeof as !== "string" || !as || as === user.userId;
}
/** A name in a header, as the app sends it now: encoded. One that is not is given back as it is, so an older app is served as before. */
export function decoded(header: string): string {
  try {
    return decodeURIComponent(header);
  } catch {
    return header;
  }
}
export const WRONG_USER = { error: "This device is now signed in as someone else.", code: "wrong-user" };

/** The id an app gave its own message, trimmed to what the store keeps. */
function cleanClientMessageId(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 120) : undefined;
}

function splitTelegramText(text: string, maxLen = 4000): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > maxLen) {
    const candidates = [
      rest.lastIndexOf("\n\n", maxLen),
      rest.lastIndexOf("\n", maxLen),
      rest.lastIndexOf(" ", maxLen),
    ];
    const cut = candidates.find((index) => index > Math.floor(maxLen * 0.55)) ?? maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function sendTelegramOnlyTextFollowup(
  instance: BotInstance,
  telegramChatId: number | null | undefined,
  text: string,
  botName: string,
): Promise<void> {
  if (!telegramChatId || !text.trim()) return;
  try {
    for (const chunk of splitTelegramText(text)) {
      await instance.bot.api.sendMessage(telegramChatId, chunk);
    }
  } catch (err) {
    console.warn(`[dashboard:${botName}] Telegram text follow-up failed: ${(err as Error).message}`);
  }
}

function scopedStreamEvent(event: Record<string, unknown>, user: UserConfig): Record<string, unknown> {
  return { ...event, userId: user.userId, senderName: user.name };
}

import type { GatewayConfig } from "./config.js";
import { cleanSource, settleAnswer, sourceContext, type SourceRef } from "./app-next/sources.js";
import { isOwner } from "./app-next/kit.js";
import { Steps } from "./app-next/steps.js";
import type { FromRoutine } from "./app-next/shapes.js";
import { heldTurn, planTurn } from "./app-next/turn.js";
import { picksOf } from "./app-next/session.js";
import { effortNote } from "./runtimes/effort.js";
import { personName } from "./person-names.js";

/**
 * Variables attached to a dashboard request context. The auth middleware
 * populates `user` on every /ui/* route after a successful token lookup;
 * downstream handlers read it via `c.get("user")`. Typing it here keeps
 * c.set/c.get from falling back to Hono's default `never` key shape.
 */
type DashEnv = { Variables: { user: UserConfig; /** A computer's talk key made this call (aloud.ts). */ talker?: Device } };

export function createDashboard(instances: BotInstance[], gatewayConfig: GatewayConfig): Hono<DashEnv> {
  const dash = new Hono<DashEnv>();
  // The conversation cannot be read right now: nothing was stored, and a 5xx is what the app tries again by itself.
  dash.onError((err, c) => {
    console.error(err);
    if (err instanceof StateUnreadable) return c.json({ error: NOT_NOW }, 503);
    return err instanceof StoreUnreadable ? c.json({ error: "This conversation can't be opened right now. Try again." }, 503) : c.text("Internal Server Error", 500);
  });

  // --- /legacy bypass (ANY host) — the cutover rollback affordance ────────
  //
  // /legacy/PATH is stripped of the prefix and 308-rewritten to /ui...,
  // so the OLD dashboard stays reachable on both app hosts the whole time
  // the new SPA is the root app. Host is preserved by the redirect; the
  // /ui* handlers below serve the legacy shell + assets as they always
  // have. (Pre-cutover this lived inside the legacy-host handler only.)
  dash.use("*", async (c, next) => {
    const path = c.req.path;
    if (path !== LEGACY_BYPASS_PREFIX && !path.startsWith(LEGACY_BYPASS_PREFIX + "/")) return next();
    const stripped = path.slice(LEGACY_BYPASS_PREFIX.length) || "/";
    // /legacy → /ui · /legacy/ → /ui · /legacy/foo.css → /ui/foo.css
    const url = new URL(c.req.url);
    url.pathname = stripped === "/" ? "/ui" : `/ui${stripped}`;
    return c.redirect(url.toString(), 308);
  });

  // --- Legacy host handler (AHI_LEGACY_HOST) ──────────────────────────────
  //
  // Post-cutover the legacy host serves the NEW SPA at root (it is in
  // PWA_HOSTS below); its old root shell is retired. What remains here is
  // one address for the app: with AHI_REDIRECT_LEGACY=true,
  // <legacy host>/* 302s to the app address (query preserved)
  // so legacy bookmarks land on the canonical host. Default OFF — both
  // hosts then serve the same new app.
  dash.use("*", async (c, next) => {
    if (!isLegacyHost(c.req.header("host"))) return next();
    if (legacyRedirectEnabled()) {
      const url = new URL(c.req.url);
      url.host = new URL(APP_URL).host;
      url.protocol = "https:";
      // url.port intentionally cleared — public host has no explicit port.
      url.port = "";
      return c.redirect(url.toString(), 302);
    }
    return next();
  });

  // Root-scoped app/PWA assets. On app hosts these come from web/dist —
  // including sw.js (so previously installed PWAs, old dashboard and old
  // ahi-app alike, self-upgrade to the new app on their next SW update
  // check) and manifest.json mapped to the new manifest.webmanifest (CP2
  // pattern, retargeted). The public/ fallback keeps LEGACY PWA installs
  // on unknown hosts working. The icons named here are the ones of the
  // versions before: an app installed then goes on asking for them.
  for (const asset of ["manifest.json", "sw.js", "icon-192.png", "icon-512.png", "apple-touch-icon.png"]) {
    dash.get(`/${asset}`, (c) => {
      if (isPwaHost(c.req.header("host"))) {
        const pwaAsset = asset === "manifest.json" ? "manifest.webmanifest" : asset;
        const response = readWebDistFileResponse(pwaAsset);
        if (response) return response;
      }
      const response = readPublicFileResponse(asset);
      if (!response) return c.notFound();
      return response;
    });
  }

  // --- App host handler ───────────────
  //
  // Serves the built dashboard SPA from web/dist (cutover). API routes
  // (/app/send, /ui/*, /invoke/*, /transcribe/*, /voice-upload, /health)
  // pass through to the handlers below — same origin, zero CORS.
  //
  // Non-API GETs first try an on-disk file under web/dist/; if none is
  // found (a client route or bookmarked deep link) we fall back to
  // web/dist/index.html so the SPA takes over. Anything else (POST/PUT on
  // unknown paths) returns 404.
  dash.use("*", async (c, next) => {
    if (!isPwaHost(c.req.header("host"))) return next();
    if (isApiPath(c.req.path)) return next();
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();

    // Strip leading slash, normalize default root.
    const relRaw = c.req.path === "/" ? "/index.html" : c.req.path;
    const filePath = join(WEB_DIST_DIR, relRaw);
    const indexPath = join(WEB_DIST_DIR, "index.html");

    // Prevent path traversal — resolved path must remain inside WEB_DIST_DIR.
    const servePath = filePath.startsWith(WEB_DIST_DIR) && existsSync(filePath)
      ? filePath
      : indexPath;

    if (!existsSync(servePath)) {
      return c.text("Dashboard SPA not built — run `npm run build:web` in the gateway root.", 503);
    }

    const data = c.req.method === "HEAD" ? null : readDist(servePath);
    const ct = PWA_MIME[extname(servePath)] || "application/octet-stream";

    // Caching policy:
    //   - HTML shell: no-store (so fresh deploys take effect immediately).
    //   - sw.js + manifest: no-store (the SW must refresh on every load to
    //     pick up new CACHE_VERSION values).
    //   - Hashed assets under /assets/: long-lived (content-hashed by Vite).
    //   - Other static: short-lived (300s) as a safety default.
    let cacheControl = "public, max-age=300";
    if (ct.startsWith("text/html") || servePath.endsWith("sw.js") || servePath.endsWith(".webmanifest")) {
      cacheControl = "no-cache, no-store, must-revalidate";
    } else if (c.req.path.startsWith("/assets/")) {
      cacheControl = "public, max-age=31536000, immutable";
    }

    return new Response(data, {
      headers: {
        "Content-Type": ct,
        "Cache-Control": cacheControl,
      },
    });
  });

  // --- Auth middleware (only for /ui routes) ---
  //
  // Replaced the single-token DASHBOARD_TOKEN check with a users.json
  // registry lookup. Any registered token is valid; the resolved user is
  // attached to the request context (c.set("user", ...)) so downstream
  // handlers can scope by identity.
  dash.use("/ui/*", async (c: Context, next: Next) => {
    const path = c.req.path;
    // Static-asset skip: TOP-LEVEL /ui/<asset>.<ext> only (style.css,
    // app.js, icon.svg). The old `.+` also matched nested paths like
    // /ui/files/general%2Fshot.png, leaving c.get("user") unset — every
    // image-extension file download 401'd (pre-existing bug, hit by the
    // 3d thumbnails; the legacy dashboard has it too).
    if (path === "/ui/login" || path === "/ui/logout" || path === "/ui/health" || path.match(/^\/ui\/[^/]+\.(css|js|png|svg|ico|json|woff2?)$/)) {
      return next();
    }
    let user = resolveUser(c);
    // A computer's talk key opens these few calls and is no sign-in anywhere else.
    const talker = !user && aloudPath(c.req.method, path) ? talkDevice(c.req.header("X-AHI-Token")) : null;
    if (talker) {
      user = lookupByUserId(talker.userId);
      seen(talker.id, talker.userId, c.req.header("user-agent") ?? "");
      c.set("talker", talker);
    }
    if (!user) {
      if (path === "/ui" || path === "/ui/") {
        const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf-8");
        c.header("Cache-Control", "no-cache, no-store, must-revalidate");
        c.header("CDN-Cache-Control", "no-store");
        return c.html(html);
      }
      return c.json({ error: "Unauthorized" }, 401);
    }
    c.set("user", user);
    return next();
  });

  // --- Login ---
  dash.post("/ui/login", async (c) => {
    const body = await c.req.json<{ token: string }>();
    const user = lookupByToken(body.token);
    if (user) {
      tokenDevice(c, user, body.token);
      return c.json({ ok: true, user: toPublic(user) });
    }
    return c.json({ error: "Invalid token" }, 401);
  });

  // --- Session bootstrap ---
  //
  // Returns the authenticated user's public profile (name + allowed
  // agents) so the dashboard / PWA can filter the UI to only the
  // agents they're entitled to see. No token is echoed back.
  dash.get("/ui/session", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    noteDevice(c, user);
    return c.json({ user: toPublic(user) });
  });

  // --- Interface preferences (each user's own: Settings → Language) ---
  //
  // `hebrewVoice` says in plain terms what this install's voice setup does with
  // Hebrew, for the lead agent the user talks to, so Settings can tell them
  // before a call rather than during one.
  dash.get("/ui/prefs", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const lead = instances.find((i) => user.agents.includes(i.config.name))?.config;
    return c.json({ language: userLanguage(user.userId) ?? null, hebrewVoice: lead ? hebrewVoiceFor(lead) : "none" });
  });

  dash.post("/ui/prefs", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{ language?: unknown }>().catch(() => null);
    if (!isLanguage(body?.language)) return c.json({ error: "Unknown language" }, 400);
    setUserLanguage(user.userId, body.language);
    return c.json({ ok: true, language: body.language });
  });

  // --- Logout ---
  dash.post("/ui/logout", (c) => {
    forgetDevice(c, resolveUser(c));
    setCookie(c, "ahi_token", "", {
      path: "/",
      httpOnly: true,
      secure: true,
      maxAge: 0,
      sameSite: "None",
    });
    // What an earlier version let the browser keep for a day goes too.
    c.header("Clear-Site-Data", '"cache"');
    return c.json({ ok: true });
  });

  // --- Bot health/status ---
  //
  // Scoped to the requesting user's allowed agents so a family member / another user see
  // only the bots they're entitled to. /ui/health skips auth (it runs
  // before the auth middleware falls through) so we re-resolve the user
  // here and gate visibility accordingly; an unauthenticated caller
  // gets an empty bots list rather than a 401 to avoid breaking the
  // unauth login page's status indicators.
  dash.get("/ui/health", (c) => {
    const user = resolveUser(c);
    const allowed = user ? new Set(user.agents) : new Set<string>();
    return c.json({
      bots: instances
        .filter((i) => allowed.has(i.config.name))
        .map((i) => ({
          name: i.config.name,
          model: i.config.model,
          voice: i.config.voice,
          status: "online",
          lastMessage: i.lastMessageTime || null,
        })),
      ...(user ? { uptime: process.uptime() } : {}),
      user: user ? toPublic(user) : null,
    });
  });

  // --- Disk fuel gauge ---
  //
  // Backed by the live system-disk size (systemDiskKb) plus the cron-maintained 24h snapshot. The
  // result is cached for 30s so a dashboard refresh storm cannot hammer the
  // OS command path.
  dash.get("/api/disk", async (c) => {
    if (!resolveUser(c)) return c.json({ error: "Unauthorized" }, 401);
    try {
      c.header("Cache-Control", "no-cache, no-store, must-revalidate");
      return c.json(await getDiskPayload());
    } catch (err) {
      console.error("[dashboard] /api/disk failed:", err);
      return c.json({ error: "disk_unavailable" }, 500);
    }
  });

  // --- Updates (owner): a newer AHI release, and its skills shelf ---
  registerUpdateRoutes(dash, resolveUser, {
    appDir: resolve(import.meta.dirname, ".."),
    skillsRoot: resolve(AI_ROOT, "skills"),
    claudeSkillsDir: resolve(homedir(), ".claude/skills"),
  });

  // --- Brain chip (per chat) ---
  //
  // Which brain this person's thread with an agent thinks on, and the switch.
  // Anyone with the agent sees it; only an admin switches (a switch can bill an
  // API key). A switch writes a line into the thread itself, so it shows in the
  // chat on every device and in the history, like "use Codex now" said aloud.
  const brainState = (user: UserConfig, instance: BotInstance) => {
    const bot = instance.config.name;
    const key = chatKey(bot, user.userId, appChatId(user));
    const r = resolveBrain(bot, key);
    const brain = withModel(r.brain);
    const allowed = runtimesFor(bot);
    return {
      bot,
      value: brainValue(brain),
      label: brainLabel(brain, instance.config.model),
      runtime: brain.runtime,
      source: r.source,
      agentDefault: brainLabel(agentBrain(bot) ?? { runtime: "claude" }, instance.config.model),
      canSwitch: user.admin,
      ...(user.admin ? { modelGroups: modelGroups().filter((g) => allowed.includes(g.runtime)) } : {}),
    };
  };

  dash.get("/ui/brain", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const bot = c.req.query("bot") ?? "";
    if (!userCanAccessAgent(user, bot)) return c.json({ error: `No access to ${bot}` }, 403);
    const instance = instances.find((i) => i.config.name === bot);
    if (!instance) return c.json({ error: `Unknown bot: ${bot}` }, 404);
    return c.json(brainState(user, instance));
  });

  dash.post("/ui/brain", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const body = await c.req.json<{ bot?: string; value?: string | null }>().catch(() => ({}) as { bot?: string; value?: string | null });
    const bot = body.bot ?? "";
    if (!userCanAccessAgent(user, bot)) return c.json({ error: `No access to ${bot}` }, 403);
    const instance = instances.find((i) => i.config.name === bot);
    if (!instance) return c.json({ error: `Unknown bot: ${bot}` }, 404);
    const key = chatKey(bot, user.userId, appChatId(user));
    let picked: Brain | null = null;
    if (body.value != null && body.value !== "" && body.value !== "default") {
      const v = validatePick(bot, body.value, true);
      if ("error" in v) return c.json({ error: v.error }, v.status);
      picked = withModel(v.brain);
    }
    const before = chatBrain(key);
    setChatBrain(key, picked);
    const state = brainState(user, instance);
    console.log(`[runtimes] chat ${key} brain → ${state.value} (${state.source}) by ${user.userId} via chip`);
    if (!before || !picked || brainValue(before) !== brainValue(picked)) {
      const text = switchConfirmation(state.label, picked?.runtime ?? null, undefined, effortNote(picked ?? withModel(resolveBrain(bot, key).brain), picksOf(bot, user.userId).effort, instance.config.model));
      broadcast({ type: "message", bot, direction: "out", contentType: "text", text, timestamp: new Date().toISOString(), chatId: appChatId(user), userId: user.userId, senderName: user.name, source: "ui-send" });
    }
    return c.json(state);
  });

  // Every switch — the chip, or "use Codex now" said in any surface — refreshes the chip on every device.
  onChatBrainChange((bot, userId) => {
    if (userId) broadcastEvent({ type: "brain-update", botName: bot, userId });
  });

  // --- Settings ---
  //
  // Admin-only. Non-admin users shouldn't be reshaping bot models/voices;
  // we hide the tab in the UI and return 403 here as belt-and-suspenders.
  dash.get("/ui/settings", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);

    const allowed = new Set(user.agents);
    const bots: Array<{ name: string; model: string; voice: string; ttsProvider: string; runtimes: string[] }> = [];
    for (const i of instances) {
      if (!allowed.has(i.config.name)) continue;
      const cfg = i.config;
      const effectiveVoice = effectiveVoiceFor(cfg);
      bots.push({
        name: cfg.name,
        model: agentSelection(cfg.name, cfg.model),
        voice: effectiveVoice,
        ttsProvider: cfg.ttsProvider,
        runtimes: runtimesFor(cfg.name),
      });
    }
    const groups = modelGroups();

    return c.json({
      bots,
      // Flat Claude list for older clients; the grouped lists refresh from each runtime (runtimes/catalog.ts).
      availableModels: groups.find((g) => g.runtime === "claude")!.models.map((m) => m.value),
      modelGroups: groups,
      voiceGroups: VOICE_GROUPS,
    });
  });

  dash.post("/ui/settings", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);

    const { bot, model, voice } = await c.req.json<{ bot: string; model?: string; voice?: string }>();

    if (!userCanAccessAgent(user, bot)) {
      return c.json({ error: `No access to ${bot}` }, 403);
    }

    const instance = instances.find((i) => i.config.name === bot);
    if (!instance) return c.json({ error: `Unknown bot: ${bot}` }, 404);

    if (model) {
      // One select carries every brain: a Claude id sets the Claude model (and
      // clears a non-Claude default); "codex:…"/"gemini:…" sets the brain and
      // keeps the Claude model as the fallback a down runtime hands over to.
      const v = validatePick(bot, model, false);
      if ("error" in v) return c.json({ error: v.error }, v.status);
      if (v.brain.runtime === "claude") {
        const nextModel = normalizeClaudeModel(v.brain.model ?? instance.config.model);
        if (!isSelectableClaudeModel(nextModel)) return c.json({ error: `Invalid model: ${model}` }, 400);
        instance.config.model = nextModel;
        saveBotSetting(bot, "model", nextModel);
        setAgentBrain(bot, null);
        saveBotSetting(bot, "brain", "");
      } else {
        setAgentBrain(bot, model);
        saveBotSetting(bot, "brain", model);
      }
    }
    if (voice) {
      if (!ALL_VOICE_NAMES.has(voice)) return c.json({ error: `Invalid voice: ${voice}` }, 400);
      const isOpenAI = OPENAI_VOICES.includes(voice);
      const isEleven = ELEVEN_VOICES.includes(voice);
      const isCartesia = CARTESIA_VOICES.includes(voice);
      if (isEleven && bot !== "michael") {
        // Step 6 guardrail: the ElevenLabs experiment is michael-only.
        return c.json({ error: `ElevenLabs voices are michael-only for now` }, 400);
      }
      if (isCartesia && bot !== "michael") {
        // Same scoping as the ElevenLabs experiment.
        return c.json({ error: `Cartesia voices are michael-only for now` }, 400);
      }
      const provider = isCartesia ? "cartesia" : isEleven ? "elevenlabs" : isOpenAI ? "openai" : "gemini";
      instance.config.ttsProvider = provider;
      saveBotSetting(bot, "ttsProvider", provider);
      if (isCartesia) {
        // Persist the NAME; the id is derived from the catalog so the label
        // in the UI and the id sent to Cartesia can never disagree.
        instance.config.cartesia.voiceName = voice;
        instance.config.cartesia.voiceId = CARTESIA_VOICE_IDS[voice];
        saveBotSetting(bot, "cartesiaVoiceName", voice);
      } else if (isEleven) {
        // If the picked name differs from the env-configured one, drop the
        // pinned voice_id so the name lookup (with its non-premade
        // preference) resolves the new voice instead of the stale pin.
        if (voice !== instance.config.eleven.voiceName) {
          instance.config.eleven.voiceId = undefined;
        }
        instance.config.eleven.voiceName = voice;
        saveBotSetting(bot, "elevenVoiceName", voice);
      } else if (isOpenAI) {
        instance.config.voice = voice;
        saveBotSetting(bot, "voice", voice);
      } else {
        instance.config.geminiVoice = voice;
        saveBotSetting(bot, "geminiVoice", voice);
      }
    }

    const effectiveVoiceOut = effectiveVoiceFor(instance.config);
    console.log(`[settings] ${bot} updated — model: ${agentSelection(bot, instance.config.model)}, provider: ${instance.config.ttsProvider}, voice: ${effectiveVoiceOut}`);
    return c.json({
      ok: true,
      name: bot,
      model: agentSelection(bot, instance.config.model),
      ttsProvider: instance.config.ttsProvider,
      voice: effectiveVoiceOut,
    });
  });

  // --- Mission Control ---
  //
  // Admin gets ~/ai/mission-control/ directly. Non-admin gets
  // ~/ai/mission-control/<userId>/, seeded on first access with their
  // template file set. File whitelist is also template-derived so a
  // non-admin user can't read admin files by guessing a filename.
  dash.get("/ui/mc", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    return c.json({ files: listMissionControl(user.userId, user.admin) });
  });

  dash.get("/ui/mc/:file", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const file = c.req.param("file");
    const entry = readMissionControlFile(user.userId, user.admin, file);
    if (!entry) return c.json({ error: `Unknown file: ${file}` }, 404);
    return c.json(entry);
  });

  dash.put("/ui/mc/:file", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const file = c.req.param("file");
    const { content } = await c.req.json<{ content: string }>();
    if (typeof content !== "string") return c.json({ error: "content must be a string" }, 400);
    const entry = writeMissionControlFile(user.userId, user.admin, file, content);
    if (!entry) return c.json({ error: `Unknown file: ${file}` }, 404);
    console.log(`[mc] ${user.userId}/${file} saved via dashboard (${content.length} bytes)`);
    return c.json(entry);
  });

  // --- Mission Control structured (L2/L3 read + the owner's Notes write-back) ---
  //
  // Lives ALONGSIDE the legacy
  // /ui/mc whole-file API above — this is the structured surface the new
  // PWA mission-control screens consume. Admin-only for tonight; non-admin
  // users continue to use the per-user whole-file API. C2 will add
  // mark-complete / reassign / change-priority mutations behind golden-file
  // tests.
  //
  // Endpoints:
  //   GET  /app/mc/cards?level=1                 → L1 card list
  //   GET  /app/mc/cards?level=2&type=<l1>       → L2 sub-card list per L1 type
  //   GET  /app/mc/card?l1=<l1>&id=<taskId>      → L3 detail (incl. notes)
  //   POST /app/mc/notes  body { l1, id, notes } → atomic backup-then-write of
  //                                                 the <!-- owner-notes -->
  //                                                 fence inside the entry.

  const VALID_L1: L1Type[] = ["handoff", "today", "activity", "todo", "agents", "architecture", "fitness"];
  function isValidL1(s: unknown): s is L1Type {
    return typeof s === "string" && (VALID_L1 as string[]).includes(s);
  }

  dash.get("/app/mc/cards", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const level = c.req.query("level") || "1";
    if (level === "1") {
      return c.json({ cards: L1_CARDS });
    }
    if (level === "2") {
      const type = c.req.query("type");
      if (!isValidL1(type)) return c.json({ error: `Unknown type: ${type}` }, 400);
      try {
        return c.json({ cards: listL2(type), type });
      } catch (err) {
        console.error(`[mc-structured] /app/mc/cards level=2 type=${type} parse error:`, err);
        return c.json({ error: "Parse failed", detail: (err as Error).message }, 500);
      }
    }
    return c.json({ error: `Unknown level: ${level}` }, 400);
  });

  dash.get("/app/mc/card", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const l1 = c.req.query("l1");
    const id = c.req.query("id");
    if (!isValidL1(l1)) return c.json({ error: `Unknown l1: ${l1}` }, 400);
    if (!id) return c.json({ error: "Missing id" }, 400);
    try {
      const detail = readL3(l1, id);
      if (!detail) return c.json({ error: `Entry not found: ${id}` }, 404);
      return c.json(detail);
    } catch (err) {
      console.error(`[mc-structured] /app/mc/card l1=${l1} id=${id} error:`, err);
      return c.json({ error: "Read failed", detail: (err as Error).message }, 500);
    }
  });

  dash.post("/app/mc/notes", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    let body: { l1?: unknown; id?: unknown; notes?: unknown };
    try {
      body = await c.req.json<typeof body>();
    } catch {
      return c.json({ error: "Body must be JSON" }, 400);
    }
    if (!isValidL1(body.l1)) return c.json({ error: `Unknown l1: ${body.l1}` }, 400);
    if (typeof body.id !== "string" || !body.id.trim()) return c.json({ error: "id must be a non-empty string" }, 400);
    if (typeof body.notes !== "string") return c.json({ error: "notes must be a string" }, 400);
    const result = writeNotes(body.l1, body.id.trim(), body.notes);
    if (!result.ok) {
      const code = result.error.startsWith("Entry not found") ? 404 : 500;
      console.error(`[mc-structured] /app/mc/notes l1=${body.l1} id=${body.id} write failed:`, result.error);
      return c.json({ error: result.error }, code);
    }
    console.log(
      `[mc-structured] notes saved l1=${body.l1} id=${body.id} (${body.notes.length} chars; backup=${result.backupPath || "none"})`,
    );
    // Re-read so the client gets the canonical post-write detail back.
    let updated = null;
    try {
      updated = readL3(body.l1, body.id.trim());
    } catch {/* swallow — write already succeeded */}
    return c.json({ ok: true, backupPath: result.backupPath, detail: updated });
  });

  // --- PWA Clipboard (per-user, source: app) ---
  //
  // Mirrors the legacy `/ui/clips*`
  // surface but uses `resolveUser(c)` directly per the owner's auth-fix
  // lesson — every NEW endpoint under `/app/*` MUST resolve the user
  // explicitly (the `/ui/*` middleware that populates `c.get("user")`
  // doesn't fire for `/app/*` routes).
  //
  // Same persistence backend as `/ui/clips*` (clipboard.ts), so a clip
  // added via the legacy dashboard appears in the PWA right-rail
  // panel and vice versa.
  dash.get("/app/clipboard", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    return c.json(getClips(user.userId));
  });

  dash.post("/app/clipboard", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    let body: { text?: unknown } = {};
    try {
      body = await c.req.json<{ text?: unknown }>();
    } catch {
      /* body left as {} — falls through to "Empty clip" below */
    }
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return c.json({ error: "Empty clip" }, 400);
    return c.json(addClip(user.userId, text));
  });

  dash.delete("/app/clipboard/:id", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const id = c.req.param("id");
    return c.json({ ok: deleteClip(user.userId, id) });
  });

  // --- PWA Status (per-user, source: app) ---
  //
  // Read-only summary surface for the right-rail Status card. Pulls:
  //   - bot health (online dots + last-seen) scoped to the user's
  //     allowed agents — same shape as `/ui/health` but namespaced
  //     under /app for the auth-fix-lesson reasons above.
  //   - operating-costs monthly totals — admin-only payload subset
  //     (non-admin users get an empty `costs` field).
  //   - gateway uptime + version.
  //
  // No mutations. This is the at-a-glance card.
  dash.get("/app/status", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    const allowed = new Set(user.agents);
    const bots = instances
      .filter((i) => allowed.has(i.config.name))
      .map((i) => ({
        name: i.config.name,
        model: i.config.model,
        status: "online",
        lastMessage: i.lastMessageTime || null,
      }));

    let costs: { monthlyTotal: number; topCategories: Array<{ category: string; total: number }> } | null = null;
    if (user.admin) {
      try {
        const entries = getCostEntries().filter((e) => e.active);
        let monthlyTotal = 0;
        const byCategory = new Map<string, number>();
        for (const e of entries) {
          const m = e.monthly_cost_fixed ?? e.monthly_cost_estimate ?? 0;
          if (typeof m === "number" && Number.isFinite(m)) {
            monthlyTotal += m;
            const prev = byCategory.get(e.category) || 0;
            byCategory.set(e.category, prev + m);
          }
        }
        const topCategories = Array.from(byCategory.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([category, total]) => ({ category, total }));
        costs = { monthlyTotal, topCategories };
      } catch (err) {
        console.error("[dashboard] /app/status costs aggregate error:", err);
        costs = { monthlyTotal: 0, topCategories: [] };
      }
    }

    c.header("Cache-Control", "no-cache, no-store, must-revalidate");
    return c.json({
      bots,
      uptime: process.uptime(),
      costs,
    });
  });

  // --- Bills: every user's OWN private list (bills.ts) ---
  //
  // The userId is ALWAYS the authenticated caller's; nothing in the URL or
  // body can name another user, and there is no admin override. The owner's
  // bills are his file, a family member's are hers.
  setBillsChangeListener((userId, file) => broadcastEvent({ type: "bills-update", userId, bills: file.bills, settings: file.settings }));

  dash.get("/app/bills", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const file = billsToChange(user.userId);
    c.header("Cache-Control", "no-store");
    const today = new Date().toLocaleDateString("en-CA", { timeZone: user.timezone });
    return c.json({ bills: file.bills.map((b) => ({ ...b, due: shownDue(b, today), paid: paidNow(b, today) })), settings: file.settings });
  });

  dash.post("/app/bills", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const r = await addBill(user.userId, body, "user");
    return r.ok ? c.json({ ok: true, bill: r.bill }) : c.json({ error: r.error }, r.status);
  });

  dash.put("/app/bills/settings", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const r = await saveBillSettings(user.userId, body);
    return r.ok ? c.json({ ok: true, settings: r.file.settings }) : c.json({ error: r.error }, r.status);
  });

  dash.put("/app/bills/:id", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const r = await updateBill(user.userId, c.req.param("id"), body, "user");
    return r.ok ? c.json({ ok: true, bill: r.bill }) : c.json({ error: r.error }, r.status);
  });

  dash.delete("/app/bills/:id", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const r = await deleteBill(user.userId, c.req.param("id"));
    return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
  });

  // --- Operating Costs (admin-only) ---
  //
  // Operating costs is the owner-personal data — subscriptions, the business costs,
  // personal finance buckets. Hidden from the UI for non-admin; 403 here
  // is belt-and-suspenders.
  // ── Step 3d (additive): dynamic cost categories ────────────────────
  dash.get("/ui/cost-categories", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    return c.json({ categories: listCostCategories() });
  });

  dash.post("/ui/cost-categories", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const body = await c.req.json<{ label?: string }>().catch(() => ({} as { label?: string }));
    const result = createCostCategory(body.label ?? "");
    return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
  });

  dash.put("/ui/cost-categories/:key", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const body = await c.req.json<{ label?: string }>().catch(() => ({} as { label?: string }));
    const result = renameCostCategory(c.req.param("key"), body.label ?? "");
    return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
  });

  dash.delete("/ui/cost-categories/:key", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const result = deleteCostCategory(c.req.param("key"));
    return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
  });

  dash.get("/ui/costs", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    return c.json({ entries: getCostEntries(), from_copy: costsFromCopy() });
  });

  dash.post("/ui/costs", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const body = await c.req.json();
    const result = addPersonalEntry(body);
    if (!result.ok) return c.json({ error: result.error }, 400);
    console.log(`[costs] added entry (${result.entry.bucket}): ${result.entry.id}`);
    return c.json(result.entry);
  });

  dash.put("/ui/costs/:id", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const id = c.req.param("id");
    const body = await c.req.json();
    const result = updatePersonalEntry(id, body);
    if (!result.ok) {
      const code = result.error.startsWith("Entry not found") ? 404 : 400;
      return c.json({ error: result.error }, code);
    }
    console.log(`[costs] updated entry (${result.entry.bucket}): ${id}`);
    return c.json(result.entry);
  });

  dash.delete("/ui/costs/:id", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);
    const id = c.req.param("id");
    const result = deletePersonalEntry(id);
    if (!result.ok) {
      const code = result.error.startsWith("Entry not found") ? 404 : 400;
      return c.json({ error: result.error }, code);
    }
    console.log(`[costs] deleted entry: ${id}`);
    return c.json({ ok: true });
  });

  // --- Messages (per-bot, per-user history) ---
  //
  // Every request is scoped to the authenticated user's own threads.
  // The owner no longer sees a family member's Miriam/a learning agent conversations, and
  // vice-versa. another user's a private agent thread stays private to another user only.
  // Agents the user isn't entitled to see return an empty list.
  dash.get("/ui/messages", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const bot = c.req.query("bot");
    const limit = parseInt(c.req.query("limit") || "100", 10);

    if (bot && bot !== "all") {
      if (!userCanAccessAgent(user, bot)) return c.json([]);
      // Not an empty conversation: an app would take what it still shows of it for deleted.
      if (!threadsReadable([bot], user.userId)) return c.json({ error: "That conversation cannot be read just now. Try again in a moment." }, 503);
      return c.json(getMessagesForUser(bot, user.userId, limit));
    }
    // "all" view — merge across this user's allowed agents.
    const all = [] as ReturnType<typeof getMessagesForUser>;
    for (const b of user.agents) {
      all.push(...getMessagesForUser(b, user.userId, limit));
    }
    all.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    return c.json(all.slice(-limit));
  });

  // --- Clipboard (per-user) ---
  //
  // Each authenticated user reads/writes their own business-scoped clipboard.
  // Legacy state/clipboard files remain read fallbacks until the owner runs the
  // quiet-window migration.
  dash.get("/ui/clips", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    return c.json(getClips(user.userId));
  });

  dash.post("/ui/clips", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const { text } = await c.req.json<{ text: string }>();
    if (!text || !text.trim()) return c.json({ error: "Empty clip" }, 400);
    return c.json(addClip(user.userId, text.trim()));
  });

  dash.delete("/ui/clips/:id", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const id = c.req.param("id");
    return c.json({ ok: deleteClip(user.userId, id) });
  });

  // --- File uploads (per-user) ---
  //
  // Each authenticated user's files live under business/<user>/files/general/.
  // Legacy state/uploads files remain read fallbacks until the owner runs the
  // quiet-window migration.
  // List/download/delete all scope to the caller's userId so a user can
  // never see or touch another user's files.
  dash.get("/ui/files", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    return c.json(listFiles(user.userId));
  });

  dash.post("/ui/upload", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const formData = await c.req.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return c.json({ error: "No file provided" }, 400);
    }
    if (!isAllowedUploadMime(file.type, file.name)) {
      return c.json({ error: "Unsupported file type. Upload images, PDFs, documents, audio (mp3, m4a, ogg, wav) or video (mp4, mov, webm)." }, 400);
    }
    try {
      // Step 3d: optional target category; absent → "general" (pre-3d behavior).
      const categoryRaw = formData.get("category");
      const category = typeof categoryRaw === "string" && categoryRaw.trim() ? categoryRaw : undefined;
      const botNameRaw = formData.get("bot");
      const botName = typeof botNameRaw === "string" ? botNameRaw : "";
      const textRaw = formData.get("text");
      const text = typeof textRaw === "string" ? textRaw.trim() : "";
      const saved = await saveUserAttachment({ userId: user.userId, botName, fileName: file.name, data: await file.arrayBuffer(), mime: file.type, category });
      if (!saved) return c.json({ error: "Saved file could not be resolved" }, 500);
      const { name, media } = saved;

      // Legacy Files tab upload: no bot means "save only", same behavior as before.
      if (!botName) {
        return c.json({ ok: true, name, media });
      }

      if (!userCanAccessAgent(user, botName)) {
        return c.json({ error: `No access to ${botName}` }, 403);
      }
      const instance = instances.find((i) => i.config.name === botName);
      if (!instance) return c.json({ error: `Unknown bot: ${botName}` }, 404);

      const chatId = appChatId(user);
      const now = new Date().toISOString();
      const displayText = text || (media.type === "image" ? "[image]" : `[${file.name}]`);
      const inEvent: MessageEvent = {
        type: "message",
        bot: botName,
        direction: "in",
        contentType: media.type === "image" ? "photo" : "document",
        text: displayText,
        timestamp: now,
        chatId,
        userId: user.userId,
        senderName: user.name,
        source: "ui-send",
        media,
      };
      broadcast(inEvent);

      const agentMessage = media.type === "image"
        ? `[The user uploaded an image: "${file.name}" (${media.mime}). Read and analyze the image at ${media.path} then respond.]\n\n${text || ""}`.trim()
        : `[The user uploaded a document: "${file.name}" (${media.mime}). Read the file at ${media.path} then respond.]\n\n${text || ""}`.trim();

      const turn = trackTurn({ bot: botName, userId: user.userId, chatId, surface: "ui-send", inputWasVoice: false, messageId: inEvent.meta?.messageId ?? null, prompt: agentMessage, said: displayText, startedAt: now });
      heldTurn(user, botName, undefined, (held) => invokeAgent({
        ...held,
        chatId,
        botName,
        message: tagDashboardMessageForBot(agentMessage, botName, user),
        sessionMap: instance.sessionMap,
        config: gatewayConfig,
        model: instance.config.model,
        onStreamEvent: (e) => broadcastEvent(scopedStreamEvent(e, user)),
        thread: { userId: user.userId, excludeMessageId: inEvent.meta?.messageId ?? null },
      })).then((result) => {
        const shown = takeSentinelFiles(result.response, { userId: user.userId, admin: user.admin, bot: botName, may: result.may });
        if (shown) broadcast({ type: "message", bot: botName, direction: "out", contentType: "text", text: shown, timestamp: new Date().toISOString(), chatId, userId: user.userId, senderName: user.name, source: "ui-send" });
        turn.done();
        if (user.telegramChatId && shown) {
          instance.bot.api.sendMessage(user.telegramChatId, shown).catch(() => {});
        }
      }).catch((err) => {
        console.error(`[dashboard] Upload send error for ${botName}:`, err);
        broadcast({ type: "message", bot: botName, direction: "out", contentType: "text", text: "Error processing upload. Try again.", timestamp: new Date().toISOString(), chatId, userId: user.userId, senderName: user.name, source: "ui-send" });
        turn.done();
      });

      return c.json({ ok: true, name, media });
    } catch (err: any) {
      if (isDiskFullError(err)) {
        await notifyDegraded("file-save-enospc", `/ui/upload ${file.name} couldn't write`);
        return c.json({ error: "Disk full; couldn't save upload. Resend after cleanup." }, 507);
      }
      console.error("[dashboard] /ui/upload error:", err);
      return c.json({ error: "Upload failed. Try again." }, 400);
    }
  });

  // ── Step 3d (additive): file categories + move ─────────────────────
  // Distinct path prefixes (/ui/file-categories, /ui/files-move) so the
  // existing /ui/files/:name param routes can never shadow them.
  dash.get("/ui/file-categories", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    return c.json({ categories: listCategories(user.userId) });
  });

  dash.post("/ui/file-categories", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{ name?: string }>().catch(() => ({} as { name?: string }));
    const result = createCategory(user.userId, body.name ?? "");
    return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
  });

  dash.put("/ui/file-categories/:name", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{ name?: string }>().catch(() => ({} as { name?: string }));
    const result = renameCategory(user.userId, c.req.param("name"), body.name ?? "");
    return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
  });

  dash.delete("/ui/file-categories/:name", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const result = deleteCategory(user.userId, c.req.param("name"));
    return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
  });

  dash.post("/ui/files-move", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{ name?: string; category?: string }>().catch(() => ({} as { name?: string; category?: string }));
    if (!body.name) return c.json({ error: "name required" }, 400);
    const result = moveFile(user.userId, body.name, body.category ?? "");
    return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
  });

  type VoiceSendResult = { status: 200 | 400 | 401 | 409 | 422 | 507; body: Record<string, unknown> };
  /** Voice notes being worked on right now, by user, agent and message: a repeat of the same upload joins it. */
  const voiceInFlight = new Map<string, Promise<VoiceSendResult>>();
  const voiceKey = (userId: string, botName: string, inEvent: MessageEvent | null, clientMessageId?: string) => {
    const id = clientMessageId ?? inEvent?.meta?.clientMessageId ?? inEvent?.meta?.messageId;
    return id ? `${userId}:${botName}:${id}` : null;
  };
  /** One piece of voice-note work under its key; a second caller with the same key gets the first one's outcome. */
  function oncePerNote(key: string | null, work: () => Promise<VoiceSendResult>): Promise<VoiceSendResult> {
    const running = key ? voiceInFlight.get(key) : undefined;
    if (running) return running;
    const started = work();
    if (key) {
      voiceInFlight.set(key, started);
      const done = () => void voiceInFlight.delete(key);
      started.then(done, done);
    }
    return started;
  }

  /** Is this note stored? A store that cannot be looked at now does not undo an answer that says so. */
  function noteTaken(botName: string, userId: string, id: string, result: VoiceSendResult): boolean {
    try {
      return !!findMessageByClientId(botName, userId, id);
    } catch {
      return result.status === 200;
    }
  }

  /** The words of a saved note, tried again after a pause when the transcriber fails (it is usually back in seconds). */
  async function wordsOf(audio: Buffer, durationSec: number, mime?: string): Promise<string> {
    // Each transcription call has its own 90 s deadline and honours an abort (voice-note-audio.ts); this
    // bounds the whole note, retries included, because the note holds its place in line meanwhile.
    let giveUp!: ReturnType<typeof setTimeout>;
    const tooLong = new Promise<never>((_, reject) => (giveUp = setTimeout(() => reject(new Error("transcription took too long")), Number(process.env.VOICE_NOTE_WORDS_MAX_MS ?? 240_000))));
    try {
      return await Promise.race([wordsWithRetries(audio, durationSec, mime), tooLong]);
    } finally {
      clearTimeout(giveUp);
    }
  }
  async function wordsWithRetries(audio: Buffer, durationSec: number, mime?: string): Promise<string> {
    const waits = (process.env.VOICE_NOTE_RETRY_MS ?? "0,3000,10000").split(",").map(Number).filter((n) => Number.isFinite(n) && n >= 0);
    let last: unknown = new Error("no transcription attempt was made");
    for (const wait of waits.length ? waits : [0]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      try {
        return await transcribeVoiceNote(audio, durationSec, undefined, mime);
      } catch (err) {
        last = err;
        console.warn(`[dashboard] voice note transcription attempt failed: ${(err as Error).message}`);
      }
    }
    throw last;
  }

  /**
   * A saved voice note (already in the thread, marked transcribing) through to its answer: its words, with
   * retries; then the agent's turn, which took its place in line the moment this started. If the words
   * never come, the note is marked as not transcribed and the agent says so in the thread, so nobody is
   * left looking at a note that will never be answered. Used for a fresh upload, for a repeat of one whose
   * work was cut short, and at start-up for notes a stop interrupted.
   *
   * `early` = the words of a note that was sent up while it was recorded (voice-live.ts). If they fail, the
   * saved audio is transcribed as any note is.
   */
  async function finishVoiceNote(user: UserConfig, instance: BotInstance, inEvent: MessageEvent, audioBuffer: Buffer, early?: Promise<string>): Promise<VoiceSendResult> {
    const botName = instance.config.name;
    const chatId = appChatId(user);
    const media = inEvent.media!;
    const say = (text: string, replyTo?: MessageEvent, quiet = false) =>
      broadcast({ type: "message", bot: botName, direction: "out", contentType: "text", text, timestamp: new Date().toISOString(), chatId, userId: user.userId, senderName: user.name, source: "app", ...(replyTo?.meta?.messageId ? { meta: { replyTo: { messageId: replyTo.meta.messageId, ...(replyTo.meta.clientMessageId ? { clientMessageId: replyTo.meta.clientMessageId } : {}) }, ...(quiet ? { quiet: true as const } : {}) } } : {}) });
    /** The note as stored right now (its words may have landed since this started). */
    const storedNow = () => getMessagesForUser(botName, user.userId, LIVE_THREAD_CAP).find((m) => m.meta?.messageId === inEvent.meta?.messageId) ?? inEvent;

    let wordsFailed = false;
    const fromAudio = () => wordsOf(audioBuffer, inEvent.meta?.voiceDuration ?? 1, media.mime);
    const words = early
      ? early.catch((err) => {
          console.warn(`[dashboard] the words heard while recording were not usable, transcribing the saved note: ${(err as Error).message}`);
          return fromAudio();
        })
      : fromAudio();
    const heard = words.then((transcript) => {
      const record = setMediaTranscript(user.userId, media.id, transcript);
      const event: MessageEvent = { ...inEvent, text: transcript || "[voice note]", media: record ? mediaRef(record) : { ...media, transcript }, meta: { ...inEvent.meta, transcribing: false, transcriptFailed: false } };
      broadcastUpdate(event);
      return { transcript, event };
    });
    // A note he stopped is never answered: not now, not by a repeat of the upload, not after a restart.
    if (!inEvent.meta?.turnCancelled) {
      runAppTurn({
        instance, gatewayConfig, user, chatId, inEvent,
        surface: "app-reply", inputWasVoice: true, source: "app",
        ready: heard.then(({ transcript, event }) => {
          if (!transcript) return null;
          const voicePrompt = tagDashboardMessageForBot(transcript, botName, user);
          return { inEvent: event, journalPrompt: voicePrompt, message: voicePrompt, said: transcript };
        }),
      }).catch((err) => {
        if (wordsFailed) return;
        if (isManualTurnCancel(err)) {
          // Stop (or a cancel while it waited in line). Written on the stored note, so that a restart
          // before its words are in finishes the words and starts nothing.
          try {
            const now = storedNow();
            broadcastUpdate({ ...now, meta: { ...now.meta, turnCancelled: true } });
          } catch (e) {
            console.error("[dashboard] could not record a stopped voice note:", e);
          }
          return;
        }
        console.error(`[dashboard] Voice send error for ${botName}:`, err);
        say("Error processing voice note. Try again.");
      });
    } else {
      heard.catch(() => {}); // heard again below
    }

    try {
      const { transcript, event } = await heard;
      if (!transcript) {
        // Not a failure (a silent note sent by accident should not sit on the phone asking for a retry),
        // but never silence either: the thread says nothing was heard.
        if (!storedNow().meta?.turnCancelled) say("I didn't hear anything in that voice note.", inEvent, aloud.has(user.userId, botName, inEvent.meta?.clientMessageId));
        return { status: 200, body: { ok: true, media: event.media, transcript, warning: "No transcript detected" } };
      }
      return { status: 200, body: { ok: true, media: event.media, transcript, durationSec: event.meta?.voiceDuration } };
    } catch (err) {
      wordsFailed = true;
      console.error("[dashboard] voice note could not be transcribed:", err);
      const now = storedNow();
      broadcastUpdate({ ...now, text: "[voice note]", meta: { ...now.meta, transcribing: false, transcriptFailed: true } });
      if (!now.meta?.turnCancelled) say("I couldn't transcribe that voice note. The recording is saved here in the thread. Please send it again, or type it.");
      return { status: 400, body: { error: "Couldn't transcribe the voice note. Try again." } };
    }
  }

  /**
   * One voice note from the app. The note is saved and shown in the thread as soon as its audio is in the
   * stored format; finishVoiceNote takes it from there. Safe to repeat: the same clientMessageId is the
   * same note, stored once, and a note whose work was cut short is picked up from its saved audio.
   *
   * The audio is either the upload itself, or (`live`) a recording that arrived while it was being recorded
   * and has now been sent: most of its words are in already.
   */
  async function takeInVoiceNote(o: { user: UserConfig; instance: BotInstance; clientDuration?: number; clientMessageId?: string; about?: SourceRef | null; /** From a computer's talk key: which one, and when it was said. */ talker?: { device: string; saidAt: number } } & ({ raw: Buffer; mime: string } | { live: LiveNote })): Promise<VoiceSendResult> {
    const { user, instance } = o;
    const botName = instance.config.name;
    const chatId = appChatId(user);
    try {
      const existing = o.clientMessageId ? findMessageByClientId(botName, user.userId, o.clientMessageId) : null;
      if (existing) {
        // The id belongs to something that is not this user's voice note: never answer for it.
        if (existing.direction !== "in" || existing.contentType !== "voice" || !existing.media) return { status: 409, body: { error: "That message id was already used for a different message." } };
        if (existing.meta?.transcribing || existing.meta?.transcriptFailed) return finishVoiceNote(user, instance, { ...existing, meta: { ...existing.meta, transcribing: true } }, await readFile(existing.media.path));
        deliverMessageEvent(existing); // the app may have missed it the first time
        return { status: 200, body: { ok: true, duplicate: true, media: existing.media, transcript: existing.media.transcript ?? "", durationSec: existing.meta?.voiceDuration } };
      }

      const audio = "live" in o ? finishLiveNote(o.live) : { stored: toStoredVoice(o.raw, o.mime), words: undefined };
      const stored = await audio.stored;
      // The length the audio itself reports; the app's figure only when the audio reports none, and bounded.
      const claimed = Number.isFinite(o.clientDuration) ? Math.min(Number(o.clientDuration), 4 * 3600) : 0;
      const durationSec = Math.max(1, Math.round(stored.durationSec || claimed || 1));
      const media = await saveVoiceNote({ userId: user.userId, botName, audioBuffer: stored.audioBuffer, durationSec, filename: `pwa-voice-${Date.now()}.${stored.ext}`, mime: stored.mime });
      const now = new Date().toISOString();
      // Only a real Telegram chat may become the forwarding target.
      if (user.telegramChatId != null) instance.lastChatId = chatId;
      instance.lastMessageTime = now;
      const inEvent: MessageEvent = {
        type: "message",
        bot: botName,
        direction: "in",
        contentType: "voice",
        text: "",
        timestamp: now,
        chatId,
        userId: user.userId,
        senderName: user.name,
        source: "app",
        // The app's own id comes back so it can match this to the note it is showing (P4).
        meta: { voiceDuration: durationSec, transcribing: true, ...(o.about ? { about: o.about } : {}), ...(o.clientMessageId ? { clientMessageId: o.clientMessageId } : {}) },
        media,
      };
      // Signed out while it was on its way.
      if (o.talker && !isIn(o.talker.device)) return { status: 401, body: { error: "Unauthorized" } };
      if (o.talker && o.clientMessageId) aloud.take({ id: o.clientMessageId, userId: user.userId, bot: botName, ...o.talker });
      broadcast(inEvent);
      return await finishVoiceNote(user, instance, inEvent, stored.audioBuffer, audio.words);
    } catch (err: any) {
      if (isDiskFullError(err)) {
        await notifyDegraded("voice-save-enospc", `/ui/voice-send couldn't write`);
        return { status: 507, body: { error: "Disk full; couldn't save voice note. Resend after cleanup." } };
      }
      if (err instanceof VoiceTranscodeError) return { status: 422, body: { error: err.message } };
      if (err instanceof StoreUnreadable) throw err;
      console.error("[dashboard] /ui/voice-send error:", err);
      return { status: 400, body: { error: "Voice send failed. Try again." } };
    }
  }

  /**
   * Notes that were saved but never transcribed because the gateway stopped mid-way (a restart is how a new
   * version ships, and an older app deletes its own copy as soon as the note shows in the
   * thread). Each is picked up from its saved audio. One older than a day is marked as not transcribed
   * without a late answer nobody expects.
   */
  function recoverVoiceNotes(): void {
    for (const user of loadUsers()) {
      for (const instance of instances) {
        const botName = instance.config.name;
        if (!userCanAccessAgent(user, botName)) continue;
        for (const note of unfinishedVoiceNotes(botName, user.userId)) {
          if (Date.now() - Date.parse(note.timestamp) > 24 * 3600_000) {
            broadcastUpdate({ ...note, text: note.text || "[voice note]", meta: { ...note.meta, transcribing: false, transcriptFailed: true } });
            continue;
          }
          console.log(`[dashboard] picking up an unfinished voice note for ${user.userId}/${botName}`);
          oncePerNote(voiceKey(user.userId, botName, note), async () => {
            try {
              return await finishVoiceNote(user, instance, note, await readFile(note.media!.path));
            } catch (err) {
              console.error("[dashboard] could not pick up a voice note:", err);
              broadcastUpdate({ ...note, text: "[voice note]", meta: { ...note.meta, transcribing: false, transcriptFailed: true } });
              return { status: 400 as const, body: { error: "Voice note recovery failed." } };
            }
          }).catch((err) => console.error("[dashboard] voice note recovery could not record its outcome (the note stays for the next start):", err));
        }
      }
    }
  }
  // After the sockets are up, so an open app sees the note move on.
  setTimeout(() => {
    try {
      recoverVoiceNotes();
    } catch (err) {
      console.error("[dashboard] voice note recovery did not run:", err);
    }
  }, Number(process.env.VOICE_NOTE_RECOVER_AFTER_MS ?? 3000)).unref?.();

  aloudRoutes(dash, aloud, () => instances.map((i) => i.config.name));
  aloud.start();

  // Refused by its declared size before any of it is read into memory, and by what arrives when it declares none (the form adds a little to the audio).
  dash.use("/ui/voice-send", bodyLimit({ maxSize: DASHBOARD_VOICE_MAX_BYTES + 64 * 1024, onError: (c) => c.json({ error: "Voice note too large" }, 413) }));
  dash.post("/ui/voice-send", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    const formData = await c.req.formData();
    const file = formData.get("audio") || formData.get("file");
    const botNameRaw = formData.get("bot");
    const botName = typeof botNameRaw === "string" ? botNameRaw : "";
    if (!botName) return c.json({ error: "Missing bot" }, 400);
    if (!userCanAccessAgent(user, botName)) return c.json({ error: `No access to ${botName}` }, 403);
    const instance = instances.find((i) => i.config.name === botName);
    if (!instance) return c.json({ error: `Unknown bot: ${botName}` }, 404);
    if (!file || !(file instanceof File)) return c.json({ error: "No audio provided" }, 400);

    const raw = Buffer.from(await file.arrayBuffer());
    if (raw.length <= 0) return c.json({ error: "Empty audio" }, 400);
    if (raw.length > DASHBOARD_VOICE_MAX_BYTES) return c.json({ error: "Voice note too large" }, 413);

    const originalMime = file.type || "application/octet-stream";
    if (originalMime && originalMime !== "application/octet-stream" && !originalMime.toLowerCase().startsWith("audio/")) {
      return c.json({ error: "Unsupported audio type" }, 400);
    }

    if (!sentAs(user, formData.get("as"))) return c.json(WRONG_USER, 412);
    const clientDurationRaw = formData.get("durationSec");
    const clientMessageId = cleanClientMessageId(formData.get("clientMessageId"));
    const talker = c.get("talker");
    if (talker && !isIn(talker.id)) return c.json({ error: "Unauthorized" }, 401);
    if (talker && !clientMessageId) return c.json({ error: "Missing clientMessageId" }, 400);
    // The whole recording is here: what was held from while it was recorded is not needed (and is wiped).
    if (clientMessageId && !talker) deleteLiveNote(user.userId, clientMessageId);
    const result = await oncePerNote(voiceKey(user.userId, botName, null, clientMessageId), () =>
      takeInVoiceNote({ user, instance, raw, mime: originalMime, clientDuration: typeof clientDurationRaw === "string" ? Number(clientDurationRaw) : undefined, clientMessageId, about: cleanSource(formData.get("source")), talker: talker && { device: talker.id, saidAt: Date.now() - Math.max(0, Number(formData.get("agoMs")) || 0) } }),
    );
    // A talk key hears what became of a note, never its words or its recording: the id may be that of one it did not send.
    const { ok, warning, error } = result.body;
    // `taken` = it is stored here, so whoever sent it need not keep it, whatever became of its words.
    return c.json({ ...(talker ? { ok, warning, error } : result.body), taken: !!clientMessageId && noteTaken(botName, user.userId, clientMessageId, result) }, result.status);
  });

  /*
   * A voice note sent up WHILE it is recorded (voice-live.ts). Until Send, what arrives here is held in
   * memory only and belongs to nobody but the recorder: nothing is stored, shown, journaled or logged,
   * and no turn starts. Three calls:
   *   POST /ui/voice-live          more audio, at a byte offset of the recording
   *   POST /ui/voice-live/commit   Send: the last bytes, then the note goes the way an uploaded one does
   *   POST /ui/voice-live/discard  Delete: wiped at once
   * A gateway from before this has none of them (404) and the app sends the whole recording as before.
   */
  function liveNoteRequest(c: Context): { user: UserConfig; instance: BotInstance; id: string; offset: number } | Response {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!voiceLiveEnabled()) return c.json({ error: "Not available" }, 404);
    const botName = c.req.query("bot") ?? "";
    if (!userCanAccessAgent(user, botName)) return c.json({ error: `No access to ${botName}` }, 403);
    const instance = instances.find((i) => i.config.name === botName);
    if (!instance) return c.json({ error: `Unknown bot: ${botName}` }, 404);
    const id = cleanClientMessageId(c.req.query("id"));
    const offset = Number(c.req.query("offset"));
    if (!id || !Number.isSafeInteger(offset) || offset < 0) return c.json({ error: "Bad request" }, 400);
    if (!sentAs(user, c.req.query("as"))) return c.json(WRONG_USER, 412);
    const mime = liveNoteMime(c);
    if (mime !== "application/octet-stream" && !mime.startsWith("audio/")) return c.json({ error: "Unsupported audio type" }, 400);
    return { user, instance, id, offset };
  }
  const liveNoteMime = (c: Context) => (c.req.header("content-type") || "application/octet-stream").split(";")[0].trim().toLowerCase();
  /**
   * The request's body, read only as far as a voice note may be long: what the request SAYS its length is
   * proves nothing (and may be missing), so the count is kept while reading. Null = too large.
   */
  async function liveNoteBody(c: Context): Promise<Buffer | null> {
    if (Number(c.req.header("content-length") ?? 0) > DASHBOARD_VOICE_MAX_BYTES) return null;
    const reader = c.req.raw.body?.getReader();
    const parts: Buffer[] = [];
    let size = 0;
    for (let next = await reader?.read(); next && !next.done; next = await reader!.read()) {
      size += next.value.length;
      if (size > DASHBOARD_VOICE_MAX_BYTES) {
        await reader!.cancel().catch(() => {});
        return null;
      }
      parts.push(Buffer.from(next.value));
    }
    return Buffer.concat(parts);
  }
  const TOO_LARGE = { error: "Voice note too large" };
  const LIVE_STATUS = { ok: 200, mismatch: 409, gone: 410, "too-large": 413 } as const;

  dash.post("/ui/voice-live", async (c) => {
    const r = liveNoteRequest(c);
    if (r instanceof Response) return r;
    const bytes = await liveNoteBody(c);
    if (!bytes) return c.json(TOO_LARGE, 413);
    const result = appendLiveNote({ userId: r.user.userId, bot: r.instance.config.name, id: r.id, mime: liveNoteMime(c), offset: r.offset, bytes, recordedMs: Number(c.req.query("ms")), maxBytes: DASHBOARD_VOICE_MAX_BYTES });
    return c.json({ ok: result.status === "ok", have: result.have }, LIVE_STATUS[result.status]);
  });

  dash.post("/ui/voice-live/commit", async (c) => {
    const r = liveNoteRequest(c);
    if (r instanceof Response) return r;
    const { user, instance, id } = r;
    const botName = instance.config.name;
    const key = voiceKey(user.userId, botName, null, id);
    const bytes = await liveNoteBody(c);
    if (!bytes) return c.json(TOO_LARGE, 413);
    // Nothing below waits until the note is handed over, so Send and an upload of the whole recording
    // (the app's fallback) can never both take it in. Already stored, or being taken in right now: this
    // request gets that note's answer. A refusal here is this request's alone: nothing was sent.
    let live: LiveNote | null = null;
    if (!findMessageByClientId(botName, user.userId, id) && !(key && voiceInFlight.has(key))) {
      const appended = appendLiveNote({ userId: user.userId, bot: botName, id, mime: liveNoteMime(c), offset: r.offset, bytes, maxBytes: DASHBOARD_VOICE_MAX_BYTES, last: true });
      if (appended.status !== "ok") return c.json({ ok: false, have: appended.have }, LIVE_STATUS[appended.status]);
      // Sent only if every byte the app recorded is here. If not, nothing is: the app sends the whole recording.
      live = takeLiveNote(user.userId, botName, id, Number(c.req.query("total")));
      if (!live) return c.json({ ok: false, have: appended.have }, 409);
    }
    const result = await oncePerNote(key, () => takeInVoiceNote({ user, instance, clientDuration: Number(c.req.query("durationSec")), clientMessageId: id, about: cleanSource(c.req.query("source")), ...(live ? { live } : { raw: Buffer.alloc(0), mime: "" }) }));
    // `taken` = the note is stored. Only then is a failure final for the app (its words could not be had);
    // without it nothing was sent, whatever the status, and the app uploads the whole recording.
    return c.json({ ...result.body, taken: noteTaken(botName, user.userId, id, result) }, result.status);
  });

  dash.post("/ui/voice-live/discard", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const id = cleanClientMessageId(c.req.query("id"));
    if (!id) return c.json({ error: "Bad request" }, 400);
    if (!sentAs(user, c.req.query("as"))) return c.json(WRONG_USER, 412);
    deleteLiveNote(user.userId, id);
    return c.json({ ok: true });
  });

  function extractLinks(text: string): string[] {
    const urls = new Set<string>();
    const re = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text || "")) !== null) {
      urls.add(match[0].replace(/[.,;:!?]+$/, ""));
    }
    return [...urls];
  }

  dash.get("/ui/media", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const bot = c.req.query("bot");
    const category = c.req.query("category") || "images";
    const limit = Math.min(Math.max(parseInt(c.req.query("limit") || "100", 10) || 100, 1), 500);

    const bots = bot && bot !== "all" ? [bot] : user.agents;
    const items: Array<Record<string, unknown>> = [];
    for (const b of bots) {
      if (!userCanAccessAgent(user, b)) continue;
      for (const msg of getMessagesForUser(b, user.userId, 500)) {
        if (category === "links") {
          for (const url of extractLinks(msg.text || "")) {
            items.push({
              id: `${msg.timestamp}:${url}`,
              type: "link",
              bot: b,
              url,
              title: url.replace(/^https?:\/\//, "").replace(/\/$/, ""),
              text: msg.text,
              timestamp: msg.timestamp,
              senderName: msg.senderName,
              direction: msg.direction,
            });
          }
          continue;
        }
        if (!msg.media) continue;
        if (category === "images" && msg.media.type !== "image") continue;
        if (category === "documents" && msg.media.type !== "document") continue;
        items.push({
          id: msg.media.id,
          type: msg.media.type,
          bot: b,
          media: msg.media,
          text: msg.text,
          timestamp: msg.timestamp,
          senderName: msg.senderName,
          direction: msg.direction,
        });
      }
    }
    items.sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
    c.header("Cache-Control", "no-cache, no-store, must-revalidate");
    return c.json({ items: items.slice(0, limit), category, bot: bot || "all" });
  });

  dash.get("/ui/media/:id/thumb", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const record = resolveMedia(user.userId, c.req.param("id"));
    if (!record) return c.json({ error: "Not found" }, 404);
    const thumbPath = mediaThumbPath(record);
    if (!thumbPath) return c.json({ error: "Thumb not found" }, 404);
    const own = mine(c, tagOfFile(statSync(thumbPath)));
    return own.have ?? new Response(readFileSync(thumbPath), { headers: { "Content-Type": "image/jpeg", ...own.headers } });
  });

  // Share / Save in the PWA: the note as AAC .m4a, so iPhone recipients can
  // play it. Converted once per note and cached; OGG stays the in-app format.
  dash.get("/ui/media/:id/m4a", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const id = c.req.param("id"), own = mine(c, tagOf("m4a", id)); // a voice note is never recorded over
    return own.have && resolveMedia(user.userId, id) ? own.have : voiceShareResponse(user.userId, id, own.headers);
  });

  dash.get("/ui/media/:id", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const record = resolveMedia(user.userId, c.req.param("id"));
    if (!record) return c.json({ error: "Not found" }, 404);
    let fd: number;
    try {
      fd = openSync(record.path, "r");
    } catch {
      return c.json({ error: "Not found" }, 404);
    }
    const disposition: "attachment" | "inline" = c.req.query("dl") === "1" ? "attachment" : "inline";
    const own = mine(c, tagOfFile(fstatSync(fd)));
    if (own.have) return closeSync(fd), own.have;
    return sendFile(fd, {
      "Content-Type": record.mime || "application/octet-stream",
      // Original name + extension, UTF-8 safe (RFC 5987): an mp3 lands in
      // Android's Downloads as the file it was, usable by the sound picker.
      "Content-Disposition": contentDisposition(disposition, mediaDownloadName(record)),
      ...own.headers,
    }, { method: c.req.method, range: own.range });
  });

  dash.get("/ui/files/:name", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const name = c.req.param("name");
    const path = getFilePath(user.userId, name);
    if (!path) return c.json({ error: "Not found" }, 404);
    const data = readFileSync(path);
    return new Response(data, {
      headers: { "Content-Disposition": contentDisposition("attachment", name), "Cache-Control": "no-store" },
    });
  });

  dash.delete("/ui/files/:name", (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const name = c.req.param("name");
    return c.json({ ok: deleteFile(user.userId, name) });
  });

  // --- Quick Send (invoke Claude, broadcast to feed) ---
  //
  // IMPORTANT: every message event emitted from this endpoint carries
  // `source: "ui-send"`. Dashboard Quick Send forges the last-known chatId
  // onto outgoing messages so the feed stays coherent — but those records
  // are test injections, NOT real user turns. The retrieval corpus-load
  // logic filters them out so they never pollute scoring.
  //
  // So it is said here, explicitly.
  dash.post("/ui/send", async (c) => {
    const user = c.get("user") as UserConfig | undefined;
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    const { bot: botName, text, clientMessageId } = await c.req.json<{ bot: string; text: string; clientMessageId?: string }>();
    if (!userCanAccessAgent(user, botName)) {
      return c.json({ error: `No access to ${botName}` }, 403);
    }
    const instance = instances.find((i) => i.config.name === botName);
    if (!instance) return c.json({ error: `Unknown bot: ${botName}` }, 404);

    // Prefer the user's own Telegram chatId for outbound mirroring so a
    // a family member or another user Quick Send lands in HER Telegram, not the owner's.
    const chatId = appChatId(user);
    const now = new Date().toISOString();

    // Broadcast the user's message to the feed, attributed to the
    // authenticated user.
    const clientId = cleanClientMessageId(clientMessageId);
    const inEvent: MessageEvent = { type: "message", bot: botName, direction: "in", contentType: "text", text, timestamp: now, chatId, userId: user.userId, senderName: user.name, source: "ui-send", meta: clientId ? { clientMessageId: clientId } : undefined };
    broadcast(inEvent);
    const turn = trackTurn({ bot: botName, userId: user.userId, chatId, surface: "ui-send", inputWasVoice: false, messageId: inEvent.meta?.messageId ?? null, prompt: text, said: text, startedAt: now });

    // Invoke Claude in the background — don't block the response
    heldTurn(user, botName, undefined, (held) => invokeAgent({
      ...held,
      chatId,
      botName,
      message: tagDashboardMessageForBot(text, botName, user),
      sessionMap: instance.sessionMap,
      config: gatewayConfig,
      model: instance.config.model,
      onStreamEvent: (e) => broadcastEvent(scopedStreamEvent(e, user)),
      thread: { userId: user.userId, excludeMessageId: inEvent.meta?.messageId ?? null },
    })).then((result) => {
      const shown = takeSentinelFiles(result.response, { userId: user.userId, admin: user.admin, bot: botName, may: result.may });
      if (shown) broadcast({ type: "message", bot: botName, direction: "out", contentType: "text", text: shown, timestamp: new Date().toISOString(), chatId, userId: user.userId, senderName: user.name, source: "ui-send" });
      turn.done();
      // Also send to Telegram only if this user has a real chatId.
      if (user.telegramChatId && shown) {
        instance.bot.api.sendMessage(user.telegramChatId, shown).catch(() => {});
      }
    }).catch((err) => {
      console.error(`[dashboard] Quick send error for ${botName}:`, err);
      broadcast({ type: "message", bot: botName, direction: "out", contentType: "text", text: "Error processing message. Try again.", timestamp: new Date().toISOString(), chatId, userId: user.userId, senderName: user.name, source: "ui-send" });
      turn.done();
    });

    return c.json({ ok: true });
  });

  // --- PWA Send (invoke Claude, broadcast to feed, source: "app") ---
  //
  // Mirrors /ui/send but tags messages with source: "app" so they are
  // INCLUDED in the retrieval corpus (unlike /ui/send which tags "ui-send"
  // and gets filtered out). Use this from the PWA (ahi-app on
  // a preview host) for real user turns that should land in the
  // scoring pipeline.
  //
  // Auth: DASHBOARD_TOKEN via X-AHI-Token header OR ?token= query param.
  // (Cookie auth also accepted, but the PWA is cross-origin so cookie
  // won't usually be present.)
  dash.post("/app/send", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    const { bot: botName, text, clientMessageId, attachments, answers, as, source } = await c.req.json<{
      bot: string;
      /** What it is about: the button it started from, or the message it replies to (app-next/sources.ts). */
      source?: unknown;
      text: string;
      clientMessageId?: string;
      /** The user the app believes is signed in (see sentAs). */
      as?: string;
      /**
       * Build questions this message answers (Answer in thread on a Builds card
       * / Feed row, quote kept, words added): {build, record, added} each, see
       * foreman-messages/answer.ts. The message goes to Michael exactly as
       * without it; the card's question clears too.
       */
      answers?: unknown;
      /**
       * Staged media ids, in send order (design lock v4). The composer
       * uploads files as it goes via the save-only branch of /ui/upload,
       * which registers media WITHOUT broadcasting or invoking anything —
       * then quotes the ids here so the words and the cargo become one
       * message and one turn.
       */
      attachments?: string[];
    }>();
    if (!sentAs(user, as)) return c.json(WRONG_USER, 412);
    if (!userCanAccessAgent(user, botName)) {
      return c.json({ error: `No access to ${botName}` }, 403);
    }
    const instance = instances.find((i) => i.config.name === botName);
    if (!instance) return c.json({ error: `Unknown bot: ${botName}` }, 404);

    const chatId = appChatId(user);
    const now = new Date().toISOString();

    // The same message again (the app retries when an answer is lost, or after it was closed mid-send):
    // it is already stored and its turn already ran or is running. Show it again, start nothing.
    const clientId = cleanClientMessageId(clientMessageId);
    const already = clientId ? findMessageByClientId(botName, user.userId, clientId) : null;
    if (already) {
      // The same id on a different message (other words, or a voice note) is not a repeat: never answer for it.
      if (already.direction !== "in" || already.contentType === "voice" || already.text !== text) return c.json({ error: "That message id was already used for a different message." }, 409);
      deliverMessageEvent(already);
      return c.json({ ok: true, duplicate: true, messageId: already.meta?.messageId });
    }

    // What he put on it goes with it, or nothing goes: words that arrive without their file are another message. Only his
    // own files are found here, so nobody can quote another person's.
    const asked = Array.isArray(attachments) ? attachments : [];
    if (asked.length > ATTACHMENT_CAP) return c.json({ error: `At most ${ATTACHMENT_CAP} files go on one message.` }, 400);
    const found = asked.map((id) => (typeof id === "string" ? mediaToSend(user.userId, id) : null));
    if (found.includes(null)) return c.json({ error: "A file that was on it is not here any more. Attach it again and send." }, 400);
    const cargo = found.map((r) => mediaRef(r!));
    // Nothing left to say: an empty bubble and an agent answering silence is worse than a plain refusal.
    if (!cargo.length && !(typeof text === "string" && text.trim())) {
      return c.json({ error: "Nothing to send." }, 400);
    }

    // Broadcast the user's message to the feed with source: "app".
    // ONE message carries the caption AND the cargo — never a separate
    // message per file, and never a caption that arrives on its own.
    const about = cleanSource(source);
    const clientMeta = clientId || about ? { ...(clientId ? { clientMessageId: clientId } : {}), ...(about ? { about } : {}) } : undefined;
    const firstImage = cargo.find((m) => m.type === "image");
    const inEvent: MessageEvent = {
      type: "message",
      bot: botName,
      direction: "in",
      contentType: cargo.length ? (firstImage ? "photo" : "document") : "text",
      text,
      timestamp: now,
      chatId,
      userId: user.userId,
      senderName: user.name,
      source: "app",
      meta: clientMeta,
      // `media` stays the first item so every existing single-media path
      // keeps working; `mediaList` is what the sent grid lays out.
      ...(cargo.length ? { media: cargo[0], mediaList: cargo } : {}),
    };
    broadcast(inEvent);

    // His answer to a build's question is in Michael's thread now — clear the
    // card too (build_answered.sh, the record Michael runs by hand). Background:
    // a failure is logged and the card keeps asking; the send never waits on it.
    if (answers !== undefined) void recordAppAnswers(user, botName, answers, text);

    // Review desk: a bare "yes 1, 2, no 3, hold 4" answering Michael's
    // digest is decided by the desk (YELLOW only, deterministic) and never
    // becomes an agent turn. Anything else falls through untouched.
    if (!cargo.length && tryReviewChatReply(user, botName, text)) return c.json({ ok: true, review: true, messageId: inEvent.meta?.messageId });

    // ONE turn for the whole message. The cargo is described to the agent in
    // send order, with real paths, so it can read the files it was actually
    // sent — previously each file spawned its own turn and the caption a
    // further one, which is what the lock exists to stop.
    // With no cargo this is the untouched `text` the endpoint always sent —
    // not a trimmed copy of it. A cargo-less send stays byte-identical on
    // the wire and identical in the agent's input.
    // Marked in flight from acceptance, so a message queued behind another turn in this lane also survives a
    // restart (a resumed turn shows no pictures inline, so it gets the plain file list). Same reply path as an
    // app voice note: files the agent made land in the chat. App-only: nothing mirrors to Telegram.
    const appPrompt = withCargo(cargo, text);
    runAppTurn({
      instance, gatewayConfig, user, chatId, inEvent, cargo,
      journalPrompt: appPrompt, message: tagDashboardMessageForBot(appPrompt, botName, user), said: text,
      surface: "app", inputWasVoice: false, source: "app", mirrorTelegram: false,
    }).catch((err) => {
      if (isManualTurnCancel(err)) return;
      console.error(`[dashboard] PWA /app/send error for ${botName}:`, err);
      broadcast({ type: "message", bot: botName, direction: "out", contentType: "text", text: "Error processing message. Try again.", timestamp: new Date().toISOString(), chatId, userId: user.userId, senderName: user.name, source: "app" });
    });

    return c.json({ ok: true, messageId: inEvent.meta?.messageId });
  });

  // User-owned kill switch for the current app turn. The AbortSignal reaches
  // the Claude process tree; claude-invoke treats it as terminal and never
  // enters the fresh-session retry path.
  dash.post("/app/stop", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{ bot?: string }>().catch((): { bot?: string } => ({}));
    const botName = body.bot;
    if (!botName || !userCanAccessAgent(user, botName)) {
      return c.json({ error: "Unknown agent" }, 400);
    }
    return c.json({ ok: true, stopped: stopDashboardTurn(user.userId, botName) });
  });

  dash.post("/app/steer", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json<{ bot?: string }>().catch((): { bot?: string } => ({}));
    const botName = body.bot;
    if (!botName || !userCanAccessAgent(user, botName)) {
      return c.json({ error: "Unknown agent" }, 400);
    }
    return c.json({ ok: true, steered: steerDashboardTurn(user.userId, botName) });
  });

  // --- Morning-brief injection (Step 7 — Zali) ---
  //
  // POST /app/brief — deliver a PRE-AUTHORED agent message to BOTH surfaces:
  // the app (persisted to the message store + WS broadcast, as a playable
  // voice note in the agent's configured voice with the written body as the
  // message text) AND Telegram (voice note + text). Unlike /app/send this
  // does NOT invoke Claude — the caller (the daily-learning job) already
  // authored the content; this endpoint is pure delivery.
  //
  // Contract: { bot, userId?, key, spoken, body }
  //   - key:    idempotency key, e.g. "morning-brief-2026-07-13". One
  //             delivery per key ever; a re-POST retries ONLY surfaces that
  //             previously failed, so a re-run never double-sends.
  //   - spoken: short spoken lead — this is what gets TTS'd (style-card
  //             audio tags welcome).
  //   - body:   the written substance — app message text and Telegram text.
  //   Fail-soft: TTS failure degrades to text on both surfaces; one surface
  //   failing never blocks the other. Response reports per-surface results.
  dash.post("/app/brief", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    const { bot: botName, userId, key, spoken, body } = await c.req.json<{
      bot: string; userId?: string; key: string; spoken: string; body: string;
    }>();

    if (userId && userId !== user.userId) {
      return c.json({ error: "userId does not match authenticated user" }, 403);
    }
    if (!userCanAccessAgent(user, botName)) {
      return c.json({ error: `No access to ${botName}` }, 403);
    }
    const instance = instances.find((i) => i.config.name === botName);
    if (!instance) return c.json({ error: `Unknown bot: ${botName}` }, 404);
    if (typeof key !== "string" || !/^[a-zA-Z0-9._-]{1,120}$/.test(key)) {
      return c.json({ error: "key must be a short [a-zA-Z0-9._-] identifier" }, 400);
    }
    const bodyText = typeof body === "string" ? body.trim() : "";
    const spokenText = typeof spoken === "string" ? spoken.trim() : "";
    if (!bodyText) return c.json({ error: "body is required" }, 400);

    // Idempotency ledger: one file per key under ~/ai/state/brief-delivery.
    const ledgerDir = resolve(AI_ROOT, "state/brief-delivery");
    const ledgerPath = resolve(ledgerDir, `${personName(user.userId)}-${key}.json`);
    let ledger: { app: boolean; telegram: boolean; voice: boolean } = { app: false, telegram: false, voice: false };
    if (existsSync(ledgerPath)) {
      try {
        ledger = { ...ledger, ...JSON.parse(readFileSync(ledgerPath, "utf8")).surfaces };
      } catch { /* corrupt ledger — treat as undelivered */ }
    }
    if (ledger.app && ledger.telegram) {
      return c.json({ ok: true, alreadyDelivered: true, delivered: ledger });
    }

    const cfg = instance.config;
    const chatId = appChatId(user);
    const base = {
      bot: botName,
      direction: "out" as const,
      timestamp: new Date().toISOString(),
      chatId,
      userId: user.userId,
      senderName: user.name,
      source: "app" as const,
      meta: { turnId: `brief-${key}` },
    };

    // TTS the spoken lead (fail-soft: null → text-only delivery).
    let audio: { audioBuffer: Buffer } | null = null;
    if (spokenText) {
      try {
        audio = await synthesizeSpeech({
          text: spokenText,
          voice: cfg.voice,
          provider: cfg.ttsProvider,
          googleVoice: cfg.googleVoice,
          geminiVoice: cfg.geminiVoice,
          styleInstructions: cfg.styleInstructions,
          agentName: botName,
          eleven: cfg.eleven,
          cartesia: cfg.cartesia,
        });
      } catch (err) {
        console.error(`[dashboard:${botName}] /app/brief TTS failed (degrading to text):`, err);
      }
    }

    // Surface 1 — the app: persisted + WS, voice note when we have audio.
    if (!ledger.app) {
      try {
        if (audio) {
          const registered = await registerDashboardOutboundVoice({
            userId: user.userId,
            botName,
            audioBuffer: audio.audioBuffer,
            transcript: bodyText,
            durationText: spokenText,
          });
          if (registered) {
            broadcast({
              type: "message", ...base, contentType: "voice",
              text: bodyText,
              meta: { ...base.meta, voiceDuration: registered.durationSec },
              media: registered.media,
            });
            ledger.app = true;
            ledger.voice = true;
          }
        }
        if (!ledger.app) {
          broadcast({ type: "message", ...base, contentType: "text", text: bodyText });
          ledger.app = true;
        }
      } catch (err) {
        console.error(`[dashboard:${botName}] /app/brief app-surface delivery FAILED:`, err);
      }
    }

    // Surface 2 — Telegram: voice note (if audio) + body text, chunked.
    if (!ledger.telegram) {
      if (!user.telegramChatId) {
        // No Telegram for this user — mark the surface terminal so the key
        // can close out (otherwise retries re-run + re-TTS forever).
        console.warn(`[dashboard:${botName}] /app/brief: user ${user.userId} has no telegramChatId — Telegram surface marked n/a`);
        ledger.telegram = true;
      } else {
        try {
          if (audio) {
            await instance.bot.api.sendVoice(user.telegramChatId, new InputFile(audio.audioBuffer, "morning-brief.ogg"));
          }
          for (const chunk of splitTelegramText(bodyText)) {
            await instance.bot.api.sendMessage(user.telegramChatId, chunk);
          }
          ledger.telegram = true;
        } catch (err) {
          console.error(`[dashboard:${botName}] /app/brief Telegram delivery FAILED:`, err);
        }
      }
    }

    try {
      ensureDir(ledgerDir);
      await writeFile(ledgerPath, JSON.stringify({
        key, bot: botName, userId: user.userId, surfaces: ledger,
        updatedAt: new Date().toISOString(),
      }, null, 2));
    } catch (err) {
      console.error(`[dashboard:${botName}] /app/brief ledger write failed:`, err);
    }

    const ok = ledger.app || ledger.telegram;
    if (!ok) console.error(`[dashboard:${botName}] /app/brief: BOTH surfaces failed for key ${key}`);
    return c.json({ ok, alreadyDelivered: false, delivered: ledger }, ok ? 200 : 502);
  });

  // --- Web Push (Step 8 — Zali) ---
  //
  // The PWA's notification stack: the client fetches the VAPID public key,
  // subscribes via its service worker, and registers the subscription
  // here. Notification SETTINGS (per-agent on/off, sound, vibration,
  // quiet hours) live server-side with the subscriptions and are enforced
  // at SEND time (src/push.ts) — a muted agent or quiet hours means no
  // push leaves the gateway at all.

  dash.get("/app/push/vapid-public-key", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const key = vapidPublicKey();
    if (!key) return c.json({ error: "Push not configured on the gateway" }, 503);
    return c.json({ key });
  });

  dash.post("/app/push/subscribe", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (!pushConfigured()) return c.json({ error: "Push not configured on the gateway" }, 503);
    const { subscription } = await c.req.json<{ subscription?: { endpoint?: string; keys?: { p256dh?: string; auth?: string } } }>();
    if (!subscription?.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
      return c.json({ error: "subscription with endpoint + keys required" }, 400);
    }
    await addSubscription(
      user.userId,
      { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } },
      c.req.header("user-agent"),
      deviceOf(c),
    );
    return c.json({ ok: true });
  });

  dash.post("/app/push/unsubscribe", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const { endpoint } = await c.req.json<{ endpoint?: string }>();
    if (!endpoint) return c.json({ error: "endpoint required" }, 400);
    await removeSubscription(user.userId, endpoint);
    return c.json({ ok: true });
  });

  dash.get("/app/push/settings", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const sources = user.admin ? SOURCES : SOURCES.filter((x) => MEMBER_SOURCES.has(x.id));
    return c.json({ settings: getPushSettings(user.userId), configured: pushConfigured(), sources, tones: TONES });
  });

  dash.put("/app/push/settings", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const patch = await c.req.json<unknown>().catch(() => null);
    if (!patch || typeof patch !== "object") return c.json({ error: "settings object required" }, 400);
    const settings = await savePushSettings(user.userId, patch);
    return c.json({ ok: true, settings });
  });

  // --- PWA Sessions endpoints (Zali) ---
  //
  // Read-only feed for the Sessions Sidebar in the PWA. The canonical
  // index lives at `~/ai/infra/sessions/index.json` (the AHI memory index).
  // We surface a sanitized copy of each entry — the raw
  // index can carry filesystem paths that we don't want to leak across the
  // wire.
  //
  // Auth: standard X-AHI-Token / cookie / ?token=. No special user
  // scoping yet — every authenticated user sees the AHI memory index.
  // Per-user filtering can layer on top later (filter by user.userId
  // appearing in entry.telegram_user, etc).
  dash.get("/app/sessions/index", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    // The whole fleet's memory, the owner's Michael transcripts included: admins only.
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);

    const indexPath = resolve(ahiSessionsRoot(), "index.json");
    if (!existsSync(indexPath)) {
      return c.json([], 200);
    }
    try {
      const raw = readFileSync(indexPath, "utf-8");
      const all = JSON.parse(raw) as Array<Record<string, unknown>>;
      // Strip filesystem paths from the wire response — the client only
      // needs them as opaque IDs which we re-resolve server-side via the
      // /transcript endpoint (keyed by session_id).
      // The wire response no
      // longer carries absolute filesystem paths. The client gets opaque
      // `session_id` plus boolean format flags only; the server resolves
      // real paths internally on the /transcript fetch. This shrinks the
      // attack surface (no path leaks, no client-supplied path trust) and
      // keeps the wire shape stable across multi-user / cross-host setups
      // where the PWA may not be co-located with the storage volume.
      const sanitized = all.map((e) => ({
        session_id: e.session_id ?? null,
        agent: e.agent ?? null,
        channel: e.channel ?? null,
        telegram_chat_id: e.telegram_chat_id ?? null,
        telegram_user: e.telegram_user ?? null,
        started_at: e.started_at ?? null,
        ended_at: e.ended_at ?? null,
        episode_name: e.episode_name ?? null,
        category: e.category ?? null,
        summary: e.summary ?? null,
        message_count: e.message_count ?? null,
        source_family: e.source_family ?? null,
        shaar: e.shaar ?? null,
        shoresh: e.shoresh ?? null,
        // Boolean availability flags so the client knows which content
        // form the read view will receive without us shipping the path.
        has_md: typeof e.transcript_path_md === "string" && (e.transcript_path_md as string).length > 0,
        has_jsonl: typeof e.transcript_path === "string" && (e.transcript_path as string).length > 0,
      }));
      c.header("Cache-Control", "no-cache, no-store, must-revalidate");
      return c.json(sanitized);
    } catch (err) {
      console.error("[dashboard] /app/sessions/index error:", err);
      return c.json({ error: "Failed to read sessions index" }, 500);
    }
  });

  // --- Single-session transcript fetch ---
  //
  // Returns the markdown-rendered transcript (preferred) and/or the
  // raw JSONL turns for a given session_id. The session must appear in
  // the index — we look it up by id, then read whichever transcript file
  // is registered for it. We never trust client-supplied paths, only
  // session_id.
  dash.get("/app/sessions/transcript", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    // The whole fleet's memory, the owner's Michael transcripts included: admins only.
    if (!user.admin) return c.json({ error: "Forbidden" }, 403);

    const id = c.req.query("id");
    if (!id || typeof id !== "string") {
      return c.json({ error: "Missing id" }, 400);
    }

    const indexPath = resolve(ahiSessionsRoot(), "index.json");
    if (!existsSync(indexPath)) {
      return c.json({ md: null, jsonl: null });
    }
    try {
      const raw = readFileSync(indexPath, "utf-8");
      const all = JSON.parse(raw) as Array<Record<string, unknown>>;
      const entry = all.find((e) => e.session_id === id);
      if (!entry) {
        return c.json({ error: "Unknown session id" }, 404);
      }

      let md: string | null = null;
      let jsonl: string | null = null;

      const mdPath = entry.transcript_path_md;
      if (typeof mdPath === "string" && existsSync(mdPath)) {
        try {
          md = readFileSync(mdPath, "utf-8");
        } catch (e) {
          console.warn(`[dashboard] failed to read md transcript ${mdPath}:`, e);
        }
      }

      const jsonlPath = entry.transcript_path;
      if (typeof jsonlPath === "string" && existsSync(jsonlPath)) {
        try {
          jsonl = readFileSync(jsonlPath, "utf-8");
        } catch (e) {
          console.warn(`[dashboard] failed to read jsonl transcript ${jsonlPath}:`, e);
        }
      }

      c.header("Cache-Control", "no-store");
      return c.json({ md, jsonl });
    } catch (err) {
      console.error("[dashboard] /app/sessions/transcript error:", err);
      return c.json({ error: "Failed to read transcript" }, 500);
    }
  });

  // --- PWA Files endpoints (Zali) ---
  //
  // Storage layout: <business root>/<userId>/files/<conversation_id>/<filename>
  // (resolved via multi-user-paths so we never hand-roll the path).
  // `conversation_id` is the agent key in the current PWA model — there's
  // one chat thread per agent. When B-future ships per-thread conversations
  // the client just passes a different id; the endpoints don't care.
  //
  // SCOPE NOTE: B5 is "pure file write only" — no OCR, no claude-turn
  // spawn. The upload endpoint persists the bytes and broadcasts a chat
  // event so the file appears in the conversation timeline. Downstream
  // skills processing is a separate later wave.

  /** Sanitize a user-supplied filename. Blocks path traversal, strips
   *  control chars, collapses whitespace, caps length. Returns null if
   *  the input cannot produce a safe segment (e.g. all chars stripped). */
  const sanitizeFilename = (raw: string | undefined | null): string | null => {
    if (!raw) return null;
    // Take only the basename — defangs `../../etc/passwd`, `C:\\foo\\bar`.
    const baseOnly = basename(String(raw));
    // Drop anything that isn't a safe printable char. Allow letters,
    // digits, dot, underscore, hyphen, space, parens — the owner attaches
    // things like "the business Q2 (final).pdf" and we want that intact.
    const cleaned = baseOnly
      .replace(/[\x00-\x1f\x7f]/g, "")
      .replace(/[^A-Za-z0-9._\-() ]/g, "_")
      .replace(/\s+/g, " ")
      .replace(/^\.+/, "") // no dotfiles
      .trim();
    if (!cleaned) return null;
    // Cap at 200 chars total, preserving the extension.
    const MAX = 200;
    if (cleaned.length <= MAX) return cleaned;
    const ext = extname(cleaned);
    const stem = cleaned.slice(0, cleaned.length - ext.length);
    return stem.slice(0, MAX - ext.length) + ext;
  };

  /** Resolve a unique filename in `dir` by appending " (n)" before the
   *  extension if a collision exists. */
  const uniqueInDir = (dir: string, name: string): string => {
    if (!existsSync(join(dir, name))) return name;
    const ext = extname(name);
    const stem = name.slice(0, name.length - ext.length);
    for (let i = 2; i < 1000; i++) {
      const candidate = `${stem} (${i})${ext}`;
      if (!existsSync(join(dir, candidate))) return candidate;
    }
    // Fallback: timestamp tail. Should be unreachable in practice.
    return `${stem}-${Date.now()}${ext}`;
  };

  /** Bytes ceiling for a single upload. Mirrors uploads.ts. */
  const FILES_MAX_BYTES = 50 * 1024 * 1024;

  // POST /app/files/upload  — multipart/form-data
  //   field "file": one or more File entries
  //   field "conversation_id": agent key (e.g. "michael")
  //   field "kind" (optional): "camera" | "gallery" | "file" — passed
  //     through to the broadcast event so the chat surface can render
  //     a sender-aware affordance later.
  dash.post("/app/files/upload", async (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json({ error: "Expected multipart/form-data" }, 400);
    }

    const conversationIdRaw = formData.get("conversation_id");
    const conversationId = typeof conversationIdRaw === "string"
      ? safeSegment(conversationIdRaw, "general")
      : "general";
    const kindRaw = formData.get("kind");
    const kind = typeof kindRaw === "string" ? kindRaw : null;

    const entries = formData.getAll("file");
    if (entries.length === 0) {
      return c.json({ error: "No file provided" }, 400);
    }

    // Multi-user resolver — never hand-roll the path. This is the
    // canonical hook into B3's storage layout.
    const paths = multiUserPaths(user.userId);
    const dir = paths.filesDir(conversationId);
    try {
      ensureDir(dir);
    } catch (err) {
      if (isDiskFullError(err)) {
        await notifyDegraded("file-save-enospc", `${dir} couldn't write`);
        return c.json({ error: "Disk full; couldn't save upload. Resend after cleanup." }, 507);
      }
      throw err;
    }

    const saved: Array<{ name: string; size: number }> = [];
    const errors: Array<{ name: string; error: string }> = [];

    for (const entry of entries) {
      if (!(entry instanceof File)) continue;
      const safeName = sanitizeFilename(entry.name);
      if (!safeName) {
        errors.push({ name: String(entry.name ?? "(blank)"), error: "Invalid filename" });
        continue;
      }
      if (entry.size > FILES_MAX_BYTES) {
        errors.push({ name: safeName, error: "File too large (max 50MB)" });
        continue;
      }
      const finalName = uniqueInDir(dir, safeName);
      const full = join(dir, finalName);
      try {
        const buf = Buffer.from(await entry.arrayBuffer());
        await writeFile(full, buf);
        saved.push({ name: finalName, size: entry.size });

        // Broadcast a chat-side metadata event so the file appears as
        // exchanged in the conversation timeline. Match the `message`
        // shape that the existing message-store path uses; clients
        // receiving on /ui/ws can render a file chip from this.
        // Use "document" contentType so the existing message bus
        // schema accepts the broadcast unchanged. The richer file
        // metadata (mime, conversationId, attachKind) is carried
        // alongside the canonical fields and ignored by consumers
        // that don't know about the B5 attach pipeline yet.
        broadcast({
          type: "message",
          bot: conversationId,
          direction: "in",
          contentType: "document",
          text: finalName,
          timestamp: new Date().toISOString(),
          chatId: user.telegramChatId ?? 0,
          userId: user.userId,
          senderName: user.name,
          source: "app",
        });

        // Also fire a B5 dedicated event so the FilesLens hook can
        // optimistically prepend without parsing the message stream.
        broadcastEvent({
          type: "files.new",
          conversation_id: conversationId,
          userId: user.userId,
          file: {
            name: finalName,
            size: entry.size,
            mime: entry.type || null,
            modified: new Date().toISOString(),
            sender: user.name.toLowerCase(),
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isDiskFullError(err)) {
          await notifyDegraded("file-save-enospc", `${full} couldn't write`);
        }
        errors.push({ name: safeName, error: msg });
      }
    }

    if (saved.length === 0) {
      const status = errors.some((e) => isDiskFullError(e.error)) ? 507 : 400;
      return c.json({ error: status === 507 ? "Disk full; no files saved" : "No files saved", errors }, status);
    }
    console.log(
      `[dashboard] /app/files/upload — user=${user.userId} conv=${conversationId} saved=${saved.length}`,
    );
    return c.json({ ok: true, conversation_id: conversationId, saved, errors });
  });

  // GET /app/files/list?conversation_id=...
  // Returns typed metadata for every file in the conversation's storage
  // dir, sorted descending by mtime. Pre-existing files (e.g. files
  // landed via the legacy /ui/upload path under "general") still show
  // up because we read the disk directly via the resolver.
  dash.get("/app/files/list", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    const conversationId = safeSegment(c.req.query("conversation_id") ?? "general", "general");
    const paths = multiUserPaths(user.userId);
    const dir = paths.filesDir(conversationId);
    if (!existsSync(dir)) return c.json({ conversation_id: conversationId, files: [] });

    const entries: Array<{
      name: string;
      size: number;
      modified: string;
      mime: string | null;
      ext: string;
    }> = [];
    try {
      for (const f of readdirSync(dir)) {
        if (f.startsWith(".")) continue;
        const full = join(dir, f);
        let st;
        try {
          st = statSync(full);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        entries.push({
          name: f,
          size: st.size,
          modified: st.mtime.toISOString(),
          mime: null, // mime sniffing happens client-side from the extension
          ext: extname(f).slice(1).toLowerCase(),
        });
      }
    } catch (err) {
      console.error("[dashboard] /app/files/list readdir error:", err);
      return c.json({ error: "Failed to read files dir" }, 500);
    }

    entries.sort((a, b) => b.modified.localeCompare(a.modified));
    c.header("Cache-Control", "no-cache, no-store, must-revalidate");
    return c.json({ conversation_id: conversationId, files: entries });
  });

  // GET /app/files/get?conversation_id=...&name=...
  // Streams a single file's bytes. Used by previews (image lightbox,
  // PDF first-page render, audio player, generic open-in-app). Caller
  // must pass BOTH conversation_id and name; we never resolve a bare
  // name across conversations because that would let a malicious
  // client probe arbitrary directories.
  dash.get("/app/files/get", (c) => {
    const user = resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    const conversationId = safeSegment(c.req.query("conversation_id") ?? "", "general");
    const rawName = c.req.query("name");
    const safeName = sanitizeFilename(rawName);
    if (!safeName) return c.json({ error: "Missing or invalid name" }, 400);

    const paths = multiUserPaths(user.userId);
    const dir = paths.filesDir(conversationId);
    const full = join(dir, safeName);

    // Belt-and-suspenders containment check. `safeName` is already
    // basename-only, but verify the resolved full path stays under the
    // expected dir.
    if (!full.startsWith(dir)) return c.json({ error: "Path traversal blocked" }, 400);
    if (!existsSync(full)) return c.json({ error: "Not found" }, 404);

    let st;
    try {
      st = statSync(full);
    } catch {
      return c.json({ error: "Not found" }, 404);
    }
    if (!st.isFile()) return c.json({ error: "Not a file" }, 400);

    const own = mine(c, tagOfFile(st));
    if (own.have) return own.have;
    const data = readFileSync(full);
    const ct = PWA_MIME[extname(safeName).toLowerCase()] || "application/octet-stream";
    const inlineDisposition = contentDisposition(c.req.query("dl") === "1" ? "attachment" : "inline", safeName);
    return new Response(data, {
      headers: {
        "Content-Type": ct,
        "Content-Disposition": inlineDisposition,
        ...own.headers,
      },
    });
  });

  // --- Serve static files ---
  dash.get("/ui", (c) => {
    const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf-8");
    c.header("Cache-Control", "no-cache, no-store, must-revalidate");
    c.header("CDN-Cache-Control", "no-store");
    return c.html(html);
  });

  const MIME: Record<string, string> = {
    ".css": "text/css",
    ".js": "application/javascript",
    ".html": "text/html",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
  };

  dash.get("/ui/*", (c) => {
    const rel = c.req.path.replace("/ui", "");
    const filePath = join(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR) || !existsSync(filePath)) {
      return c.notFound();
    }
    const data = readFileSync(filePath);
    const ct = MIME[extname(filePath)] || "application/octet-stream";
    return new Response(data, {
      headers: {
        "Content-Type": ct,
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "CDN-Cache-Control": "no-store",
      },
    });
  });

  return dash;
}

/**
 * Hebrew through this agent's voice: it HEARS Hebrew when calls can listen through OpenAI (chosen over
 * Cartesia's English-only live model for a Hebrew owner, voice/stt-select.ts) or Google, and voice notes
 * are transcribed by OpenAI; it SPEAKS Hebrew with OpenAI, Google and Cartesia voices.
 */
/** What this install's voice does with Hebrew (the web app's Settings → Language shows it; same union there). */
export type HebrewVoice = "full" | "hears" | "speaks" | "none";

export function hebrewVoiceFor(cfg: Pick<BotConfig, "name" | "ttsProvider">, env: NodeJS.ProcessEnv = process.env): HebrewVoice {
  const hears = !!env.OPENAI_API_KEY || voiceSttProviderFor(cfg.name) === "google";
  const speaks = ["openai", "google", "chirp", "cartesia"].includes(cfg.ttsProvider);
  return hears && speaks ? "full" : hears ? "hears" : speaks ? "speaks" : "none";
}
