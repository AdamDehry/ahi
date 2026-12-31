import { pageHeaders } from "./page-headers.js";
import { Hono } from "hono";
import { backupCosts } from "./operating-costs.js";
import { dropMessage, dropSummary } from "./voice/call-drop.js";
import { asksToLook, estimateImageTokens, framePolicy, type ScreenFrame } from "./voice/screen-frame.js";
import { formatPick, type WatchPick } from "./voice/screen-watch.js";
import { serve } from "@hono/node-server";
import { loadConfig } from "./config.js";
import { migrateLegacyAgentHome } from "./agent-rename.js";
import { folderRefused } from "./agent-scripts.js";
import { AI_ROOT } from "./ai-root.js";
import { createBot, setupWebhook, startPolling, type BotInstance } from "./telegram.js";
import { appChatId, createDashboard, decoded, resolveUser, sentAs, tagDashboardMessageForBot, WRONG_USER } from "./dashboard.js";
import { takeSentinelFiles } from "./chat-files/sentinel.js";
import { activeFeed, installReviewDesk } from "./review/index.js";
import { smallJob } from "./small-model.js";
import { cardCopy, shortLine } from "./voice/call-record.js";
import { registerCallRecordRoutes } from "./voice/call-record-routes.js";
import { installSchedule } from "./schedule/index.js";
import { installVault } from "./vault/index.js";
import { installCodexLive } from "./codex-live/index.js";
import { installForemanMessages } from "./foreman-messages/index.js";
import { installChatFiles } from "./chat-files/index.js";
import { installSearch, searchService } from "./search/index.js";
import { registerFolderRoutes } from "./working-folders.js";
import { registerDocTreeRoutes } from "./doc-tree.js";
import { registerGmailRoutes } from "./gmail/gmail.js";
import { gatewayStateRoot } from "./multi-user-paths.js";
import { keepPersonNames } from "./person-names.js";
import { installStudio, studioService } from "./studio/index.js";
import { workerMessage } from "./studio/engines.js";
import { installPhone } from "./phone/install.js";
import { markVoiceCallEnded, voiceCallEnded } from "./voice/ended-calls.js";
import { beginWorkingTurn, describeWork, turnsInFlight, type WorkingTurn } from "./voice/turn-liveness.js";
import { backchannel, classifyWhileWorking, queuesWhileWorking, statusLine } from "./voice/work-gate.js";
import { BARGE_NOTE, CARRY_NOTE, MERGE_NOTE, QUEUED_NOTE, TurnBook, bargeCarryOn, bargeNote, cutNoteMs, formatRoute, joinPieces, ms, type RunningTurn } from "./voice/turn-taking.js";
import { CallCuts, keptText } from "./voice/heard-cut.js";
import {
  handleUpgrade,
  setVoiceTurnHandler,
  setVoiceTentativeHandler,
  setVoiceDraftHandler,
  setVoiceInterruptHandler,
  setVoiceSpecCancelHandler,
  setVoiceSessionOpenHandler,
  setVoiceSessionCloseHandler,
  setVoiceSessionRecordHandler,
  setVoiceModeEnabled,
  recordVoiceAgentTurn,
  reserveVoiceAgentTurn,
  recentVoiceLines,
  callTalking,
  trimVoiceAgentTurn,
  lastVoiceAgentLine,
  voiceAgentLineAt,
  voiceAgentTurnEnded,
  setVoiceCommandHandler,
  broadcast,
  broadcastUpdate,
  announceRestart,
  broadcastEvent,
  liveCallCount,
  restoreLiveCalls,
  liveAppCall,
  onCallStop,
  liveCallFor,
  callUnanswered,
  setCallUnanswered,
  type MessageEvent,
  type VoiceSessionRecord,
  joinDevice,
  signedInOn,
} from "./websocket.js";
import { newCode } from "./devices.js";
import { loadUsers, lookupByUserId, ownerUserId, voiceLanguageFor, type UserConfig } from "./users.js";
import { getFullThreadForUser, upsertMessageById } from "./message-store.js";
import { installElevenTransport } from "./voice/eleven/install.js";
import { elevenEngineConfigured, elevenTransportOn, staleTransportNote } from "./voice/eleven/config.js";
import { execFileSync } from "child_process";
import { createHash } from "crypto";
import { resolve as resolvePath } from "path";
import { applySavedSettings } from "./bot-settings.js";
import { claudeWorks, installBrains } from "./setup/brains.js";
import { sacredTimeOn } from "./review/sacred-time.js";
import { installSetup, partsFor, type Capability as SetupPart, type SetupDeps } from "./setup/index.js";
import { VaultCipher } from "./vault/crypto.js";
import { providerFromEnv as vaultProviderFromEnv } from "./vault/providers/index.js";
import { applyLiveEnv } from "./setup/live-env.js";
import { logClaudeBinAtStartup } from "./claude-bin.js";
import { watchMissionControl } from "./mission-control.js";
import { invokeAgent, prepareClaudeSettings } from "./claude-invoke.js";
import { registerGlassesRoutes } from "./glasses.js";
import { getDegradedStates, getLiveDiskFreeGb, getSelfHealedEvents } from "./degraded-notifier.js";
import { withBotSlot, ConcurrencyCapError } from "./concurrency.js";
import { synthesizeSpeech } from "./voice-out.js";
import { SpokenTextFeed, type CallTtsStream, type WordTimestamps } from "./voice-tts-stream.js";
import { callTtsProviderFor, createCallTtsStream, fillerSampleRate, renderFillerPcm, streamFillerPcm, type CallTtsProvider } from "./voice/call-tts.js";
import { agentDisplayName, frontLineFor, rememberFrontLine, RacedFrontVoice, FRONT_VOICE_MODEL_DEFAULT } from "./voice/front-voice.js";
import { userEffectiveZone } from "./time-context.js";
import { FrontGate, bareBeat, bridgeOn, frontGateFor, gateClockLine, gateLine, fastAnswersNote, readStyleCard, type CallLine, type GateClaim, type GateLine, type GateVerdict } from "./voice/front-gate.js";
import { TALKER_PRIME, caller, talkerOn, talkerSystemPrompt, talkerTurn } from "./voice/talker.js";
import { lookupRequestFor, talkerLookup } from "./voice/talker-lookup.js";
import { NOTHING_NEW, QuickHistory, isNothingNew, restates, talkerHold } from "./voice/restate.js";
import { workAsk, type WorkAsk } from "./voice/work-ask.js";
import { HoldLineBank, holdLines, holdMs } from "./voice/hold-line.js";
import {
  AnswerLadder,
  dropSecondStall,
  holdOncePerThought,
  holdThoughtMs,
  holdWaitsForSilence,
  isBareBeat,
  isBareStall,
  ladderAskFloorMs,
  ladderAskMs,
  ladderBridgeWaitMs,
  ladderClaimMs,
  ladderGraceMs,
  queuedTurnHolds,
} from "./voice/answer-ladder.js";
import { GateDrafts, draftIsGuess, draftOneLane, gateDraftOn, type GateDraft } from "./voice/gate-draft.js";
import { loopWatch, startLoopWatch } from "./voice/loop-watch.js";
import { createAckClassifier, decideAck, echoProtection, looksLikeEcho, silentAcksEnabled } from "./voice/ack-gate.js";
import { playoutEndsAt, cutPlayout, forgetPlayout, heardDuringPlayout } from "./voice/echo-window.js";
import { SpokenAsks } from "./voice/spoken-ask.js";
import { mouthFor } from "./voice/mouth.js";
import { ECHO_SHARE, echoShare, echoWindow, echoWords, formatEchoVerdict, isVerbatimEcho, oldEchoRules } from "./voice/echo-rule.js";
import type { CallTransport } from "./voice/call-transport.js";
import { TurnIntake } from "./voice/turn-intake.js";
import { TurnAudioSequencer, fillerOptions, quickTimings, runFrontVoiceTurn, type FrontVoiceTurnResult } from "./voice/turn-audio.js";
import { voiceTurnInvokeOptions } from "./voice/voice-invoke.js";
import { recordStartupAndCheckThrottle } from "./crash-throttle.js";
import { acquireSingletonLockOrExit } from "./singleton.js";
import { installShutdownGuard } from "./turn-journal.js";
import { installTurnResume } from "./turn-resume-install.js";
import { installAppNext } from "./app-next/index.js";
import type { AskRecord } from "./app-next/gate.js";
import { approvedNote } from "./app-next/take-up.js";
import { isOwner } from "./app-next/kit.js";
import { Live } from "./browser/live.js";
import { APP_URL } from "./app-url.js";
import { previewRoad } from "./browser/preview.js";
import { healthFor, voiceUpload } from "./open-doors.js";
import { aloneTurn, heldTurn } from "./app-next/turn.js";
import type { LineOpts } from "./reply-lines.js";
import { pushConfigured } from "./push.js";
import { installLifecycle } from "./lifecycle.js";
import {
  abortSpeculativeTurn,
  attachSpeculativeTts,
  commitSpeculativeTurn,
  getSpeculativeTurn,
  startSpeculativeTurn,
} from "./spec-state.js";
import { normalizedLevenshtein } from "./levenshtein.js";
import { isRuntimeSpeculationEnabled, logTurn } from "./turn-logger.js";
import { makeTurnGate, type TurnGate } from "./voice/turn-gate.js";
import { setVoiceSttProvider } from "./voice/stt-select.js";
import { desktopProof } from "./desktop-proof.js";
import { APP_VERSION, refuseHomeNotReadyOrExit, updateGate, updateOpened, updateWaiting } from "./update-gate.js";
import { nonEnglishLanguageName } from "./ui-prefs.js";

// ── A folder no command can name ─────────────────────────────────────────────
// Only on Windows, and before anything is written. AHI Setup knows this line (ahi-runtime.cjs exitReason).
const unfit = folderRefused([import.meta.dirname, AI_ROOT]);
if (unfit) {
  console.error(`[start] THIS FOLDER CANNOT BE USED: ${unfit}`);
  process.exit(1);
}

// ── OS-level singleton ───────────────────────────────────────────────────────
// BEFORE anything else: enforce that only one gateway process exists. The
// per-process concurrency cap in concurrency.ts is useless if two processes
// are both polling — each has its own cap, effective concurrency doubles.
// Lockfile at ~/ai/logs/gateway.pid. Exits(1) loudly if another live gateway
// owns the lock; reaps stale PIDs from crashed predecessors. See singleton.ts.
acquireSingletonLockOrExit();
// The home is ours. One in the middle of an update, or a newer AHI's, is not ours to open (update-gate.ts).
refuseHomeNotReadyOrExit();
keepPersonNames();
prepareClaudeSettings();
// Right after the lock (whose SIGTERM/SIGINT handlers do the exiting): say how
// the last process died, start this one's heartbeat, shield it from the OOM
// killer's coin toss (lifecycle.ts).
installLifecycle({ liveCalls: allLiveCalls });
// After the lock's SIGTERM/SIGINT exit handlers exist: from the first signal
// on, a dying turn's cut-short reply never clears its in-flight marker.
installShutdownGuard();
// A planned restart (systemd sends SIGTERM) is announced to every open app
// before the singleton's exit handler runs — the header says RESTARTING, not
// RECONNECTING. Prepended so it runs first. SIGINT (a hand Ctrl-C) is not a
// restart and keeps today's behaviour.
process.prependListener("SIGTERM", () => {
  try {
    const told = announceRestart();
    if (told) console.log(`[gateway] SIGTERM — told ${told} app socket(s) we are restarting`);
  } catch (err) {
    console.error("[gateway] restart announcement failed (exiting anyway):", err);
  }
});
// AHI Setup runs this server as its child over an IPC channel and stops it with a message: on Windows a kill is
// TerminateProcess, which skips the exit handlers above and leaves a stale lock. A stop is a quit, not a restart.
// It also says when a voice key was saved there, or a brain signed in (src/setup/). It is answered once the change is in
// force; without an answer Setup starts the server again at the next open.
type SetupMessage = { type?: string; id?: number; env?: unknown; signedIn?: string; /** ahi:new-code: for the browser Setup opens itself. */ opens?: boolean };
let setupChanged: ((m: SetupMessage) => void) | null = null; // until the parts below are up
if (process.send) process.on("message", (m) => {
  if (m === "ahi:stop") process.emit("SIGINT");
  else if ((m as SetupMessage | null)?.type === "ahi:setup" && setupChanged) {
    setupChanged(m as SetupMessage);
    process.send?.({ type: "ahi:setup-applied", id: (m as SetupMessage).id });
  } else if ((m as SetupMessage | null)?.type === "ahi:new-code" && setupChanged) {
    // Setup on the owner's own server lets a device in. Asked here and not over the port, so the owner's key goes nowhere.
    process.send?.({ type: "ahi:new-code", id: (m as SetupMessage).id, ...newCode(ownerUserId(), Date.now(), (m as SetupMessage).opens === true) });
  }
});

// ── Crash-loop throttle ──────────────────────────────────────────────────────
// First thing we do at startup: record the timestamp and check if we've been
// restarting in a hot loop. If 3+ startups within 5min, write a loud marker
// file so the owner knows on next glance. Protection #4 — see crash-throttle.ts.
const throttle = recordStartupAndCheckThrottle();
if (throttle.crashLoop) {
  console.error(
    `[gateway] CRASH LOOP DETECTED — ${throttle.recentCount} startups in last ${throttle.windowMs / 60000}min. ` +
    `See ${AI_ROOT}/logs/gateway.CRASHED-REPEATEDLY. Continuing boot but flagging loudly.`,
  );
}

// ── Global crash guard ───────────────────────────────────────────────────────
// A rejected Telegram API call (e.g. message too long → 400 Bad Request) used
// to bubble up through a grammY middleware and take the whole Node process
// down. The LaunchAgent then restarted us, the same pending update was
// redelivered, and we'd crash again — an infinite crash-loop that wedged all
// five bots. Catch async errors at the process boundary so one bad reply
// never takes the gateway offline.
process.on("uncaughtException", (err) => {
  console.error("[gateway] uncaughtException:", err);
});
process.on("unhandledRejection", (reason) => {
  // Benign 409 Conflict from getUpdates polling overlap during restart should
  // already be caught by the supervisor in startPolling(). If one slips past
  // (e.g. a race during startup), don't dump a full stack — it's noise that
  // makes real errors harder to spot. Log a single greppable WARN line.
  const r = reason as { error_code?: number; description?: string; message?: string } | undefined;
  const isConflict =
    !!r &&
    (r.error_code === 409 ||
      /Conflict: terminated by other getUpdates/i.test(r.description ?? "") ||
      /Conflict: terminated by other getUpdates/i.test(r.message ?? ""));
  if (isConflict) {
    console.warn("[gateway-409-suppressed] bot=? reason=getUpdates-conflict (top-level handler)");
    return;
  }
  console.error("[gateway] unhandledRejection:", reason);
});

// Before anything reads agent state: an install from before the builder's rename gets its folders and keys renamed.
migrateLegacyAgentHome(AI_ROOT, gatewayStateRoot());
const config = loadConfig();
applySavedSettings(config.bots);
watchMissionControl();
void logClaudeBinAtStartup();

// Publish each bot's voice-mode STT provider AFTER applySavedSettings, so the
// dashboard override wins over the env bootstrap — same precedence as
// ttsProvider. websocket.ts reads it when opening a voice session.
for (const bot of config.bots) {
  setVoiceSttProvider(bot.name, bot.voiceSttProvider);
  setVoiceModeEnabled(bot.name, bot.voiceModeEnabled);
}
console.log(
  `[voice] STT providers: ${config.bots.map((b) => `${b.name}=${b.voiceSttProvider}`).join(", ")}`,
);
const voiceOn = config.bots.filter((b) => b.voiceModeEnabled).map((b) => b.name);
console.log(`[voice] voice mode enabled: ${voiceOn.length ? voiceOn.join(", ") : "(none — dark)"}`);
// Voice step 3: app calls are native; ElevenLabs is the rollback (voice/eleven/config.ts).
console.log(`[voice] app call transport: ${elevenTransportOn() ? "elevenlabs (VOICE_CALL_ROLLBACK)" : "native"}`);
{
  const stale = staleTransportNote();
  if (stale) console.log(`[voice] ${stale}`);
}

const app = new Hono();
/** ElevenLabs' client SDK reaches their API from the app — allowed only where that engine is set up. */
const ELEVEN_CSP_CONNECT = elevenEngineConfigured()
  ? " https://api.elevenlabs.io https://*.elevenlabs.io https://*.livekit.cloud"
  : "";

app.use("*", updateGate);
app.use("*", previewRoad(config.port));
// The new app says with every request who it believes is signed in. When that is not so any more nothing is read or done.
app.use("*", async (c, next) => {
  const as = c.req.header("x-ahi-as"), user = as ? resolveUser(c) : null;
  if (user && !sentAs(user, as) && !sentAs(user, decoded(as!))) return c.json(WRONG_USER, 412);
  await next();
});
app.use("*", pageHeaders(ELEVEN_CSP_CONNECT));

// Create a bot instance for each configured bot
const instances: BotInstance[] = config.bots.map((botCfg) => createBot(botCfg, config));
const activeVoiceControllers = new Map<string, AbortController>();
/** The running turn's front-voice controller, so a barge-in can stop a filler that has not played. */
const activeFrontVoice = new Map<string, AbortController>();

/**
 * One single-flight gate per voice session — the "replies never drop"
 * guarantee, ported from the simulator (src/voice/turn-gate.ts).
 *
 * Voice turns are dispatched fire-and-forget from the socket, so before this
 * a second utterance could start a turn while the first was still generating.
 * Both then died: the first's stream chunks were dropped by the orchestrator's
 * sequence guard, and the second was rejected because the resident bridge
 * holds exactly one turn. Two utterances, zero replies, no visible cause.
 *
 * The gate serializes turns per voice session and supersedes the in-flight one
 * synchronously, reusing the same abort path as a barge-in.
 */
const voiceTurnGates = new Map<string, TurnGate<[() => Promise<void>]>>();

function voiceTurnGateFor(voiceStreamId: string): TurnGate<[() => Promise<void>]> {
  const existing = voiceTurnGates.get(voiceStreamId);
  if (existing) return existing;
  const gate = makeTurnGate<[() => Promise<void>]>({
    run: (turn) => turn(),
    supersede: () => {
      // Identical to a barge-in: stop generating and stop speaking, now.
      //
      // "Stop speaking" means cancelling the Cartesia context too, not just
      // aborting the agent. Synthesis runs ahead of playback, so a superseded
      // turn that is only aborted keeps streaming the sentences it had already
      // handed to Sonic — the user hears the answer to the question they just
      // talked over, arriving on top of the new one. Same call the barge-in
      // handler makes, for the same reason.
      voiceTtsStreams.get(voiceStreamId)?.cancel();
      nextSpeechGen(voiceStreamId);
      cutPlayout(voiceStreamId);
      activeFrontVoice.get(voiceStreamId)?.abort();
      abortSpeculativeTurn(voiceStreamId, "user_bargein");
      activeVoiceControllers.get(voiceStreamId)?.abort("superseded");
    },
    onError: (err) => {
      console.error(`[voice-turn] turn failed (${voiceStreamId}):`, err.message);
    },
  });
  voiceTurnGates.set(voiceStreamId, gate);
  return gate;
}

// ── Phone leg — Michael's Twilio line, both directions ──────────────────────
// POST /api/phone/voice + /status (Twilio-signed) · POST /api/phone/call
// (REVIEW_DESK_TOKEN; scripts/phone-call.mjs) · WS /api/phone/stream.
// Registered BEFORE the dashboard: its host middleware (legacy redirect, SPA
// fallback) must never see Twilio's requests. Dark unless PHONE_ENABLED.
const phone = installPhone(app, instances);

// ── ElevenLabs call transport (voice/eleven/) ───────────────────────────────
// POST /api/voice/eleven/session + /event (app auth) · WS /api/eleven/upstream
// (ElevenLabs' JWT + our secret). Inert unless VOICE_CALL_ROLLBACK=elevenlabs (voice step 3):
// the app only asks for it when the session names the agent in `elevenBots`.
const eleven = installElevenTransport(app, { instances, config, writeCallCard });

// Mount dashboard routes
const dashboard = createDashboard(instances, config);
app.route("/", dashboard);

// ── Glasses endpoint — Even G2 "Michael on the lens" ─────────────────────────
// POST /api/glasses/ask · bearer GLASSES_TOKEN · see src/glasses.ts.
registerGlassesRoutes(app, instances, config);

// POST /voice-upload?bot=<agent> · a recording from a phone's shortcut, to the sender's own Telegram chat (open-doors.ts).
app.post("/voice-upload", (c) => voiceUpload(c, resolveUser(c), instances));

/** The build this process runs: its git sha, read once at boot (a ship confirms "back on <sha>" against it). */
const BUILD_IDENTITY = (() => {
  let sha: string | null = null;
  let branch: string | null = null;
  try {
    sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: process.cwd(), encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: process.cwd(), encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    /* not a checkout — identity unknown, never fatal */
  }
  return { sha, branch, started: new Date().toISOString() };
})();

/** Every live call on every transport (/health, the lifecycle heartbeat). Before the transports exist, the native calls alone. */
function allLiveCalls(): number {
  try {
    return liveCallCount() + eleven.liveCalls();
  } catch {
    return liveCallCount();
  }
}

// Which AHI home this server serves, as a short hash (never the path): AHI Setup compares it before treating a server
// already on the port as its own (onboarding/src/ahi-runtime.cjs homeId).
const HOME_ID = process.env.AHI_AI_ROOT ? createHash("sha256").update(process.env.AHI_AI_ROOT).digest("hex").slice(0, 16) : null;

function healthPayload() {
  const degraded = getDegradedStates();
  const ok = degraded.length === 0;
  return {
    ok,
    status: ok ? "ok" : "degraded",
    // The release this server is: AHI Setup never leaves an older one serving a home it has updated.
    version: APP_VERSION,
    build: BUILD_IDENTITY,
    home: HOME_ID,
    // The first start after an update, not let go yet (update-gate.ts).
    ...(updateWaiting() ? { waiting: true } : {}),
    // Calls live right now — a ship's restart waits for zero (ship-restart.sh), the app says "a call is on".
    // App calls and phone legs register in websocket.ts; ElevenLabs calls live in their own transport and
    // count too, or a check-in could ring the owner mid-call.
    calls: allLiveCalls(),
    degraded: degraded.map(({ reason, since, detail }) => ({ reason, since, detail })),
    // Fixed by the gateway itself (a bloated session cleared) — informational, never "degraded".
    self_healed: getSelfHealedEvents().map(({ reason, count, last }) => ({ reason, count, last })),
    disk_free_gb: getLiveDiskFreeGb(),
    // Worst event-loop delay lately (voice/loop-watch.ts): is the gateway itself stalling?
    loop: loopWatch()?.summary() ?? null,
    bots: instances.map((i) => ({
      name: i.config.name,
      model: i.config.model,
      voice: i.config.voice,
    })),
    mode: config.mode,
    uptime: process.uptime(),
  };
}

// Health check: what it says depends on who asks (open-doors.ts).
for (const path of ["/health", "/api/health"]) app.get(path, (c) => c.json(healthFor(c, resolveUser(c), healthPayload, () => desktopProof(c.req.query("challenge")) ?? null)));

// ── Review desk — approvals (RED by fingerprint), digest, day-close, tracks ──
// /app/review/* = the owner's existing user auth · /api/review/* = REVIEW_DESK_TOKEN.
// See src/review/. Never throws at boot.
const reviewDesk = installReviewDesk(app, instances, resolveUser);

// ── Vault — the owner's financial picture, read-only, behind his fingerprint ──
// /app/vault/* = the owner's existing user auth (404 for anyone else) · /api/vault/* = VAULT_SERVICE_TOKEN
// (scripts/vault.mjs). RED actions reuse the review desk's passkeys. See src/vault/. Never throws at boot.
installVault(app, resolveUser, reviewDesk);

// ── Foreman messages — structured build status rendered in code ──
// POST /foreman/status (record → timeline; needs_operator/closed/failed → the owner's chat, once)
// POST /foreman/wake (Michael's supervision turn, off the owner's chat) · GET /foreman/{builds,timeline/:id}.
// See src/foreman-messages/. Never throws at boot.
const foremanDesk = installForemanMessages(app, instances, config, resolveUser);

// ── Schedule — the owner's week, live: the calendar icon in the app header ──
// /app/schedule/* (admin) — blocks, the current block's briefs, the background
// lane, and the unread badge. Week + tags are files Michael edits; decisions via
// scripts/schedule.mjs. Overrule wakes Michael on the review desk's path. Never throws.
const schedule = installSchedule(app, resolveUser, {
  reviewItems: reviewDesk ? (owner) => reviewDesk.store.all().filter((it) => it.owner === owner) : null,
  wake: reviewDesk ? (owner, text) => reviewDesk.wakeMichael(owner, text) : null,
});

// ── Codex live — a foreman Codex build, watchable live on its build card ──
// GET /app/codex-live/:build (admin, read-only) tails the build's Codex rollout;
// a `codex-live` socket frame rings when it moves. See src/codex-live/. Never throws.
installCodexLive(app, resolveUser);

// ── Chat files — an agent sends a user files in the app; the media panel ──
// POST /api/chat/files (REVIEW_DESK_TOKEN; scripts/send-file.mjs) ·
// GET /app/media (+ /context) for the Media / Files / Links panel.
// See src/chat-files/. Never throws at boot.
installChatFiles(app, instances, resolveUser);

// ── Inline search — SerpApi web + image results as cards in the chat ──
// /app/search (+ /status, /img proxy, /attach) for the app · POST /api/search
// (REVIEW_DESK_TOKEN; scripts/search.mjs) · `[[search_images: …]]` in replies.
// Off (and hidden in the app) without SERPAPI_API_KEY. See src/search/. Never throws.
installSearch(app, instances, resolveUser);
registerFolderRoutes(app, { resolveUser, bots: () => instances.map((i) => i.config.name) });
// Documents → the real AHI folder tree: owner only, read-only but for "add a folder".
registerDocTreeRoutes(app, { resolveUser });
// Gmail: every connected Gmail account, read + search + drafts; Google sign-in in the browser.
const gmail = registerGmailRoutes(app, { resolveUser, stateDir: gatewayStateRoot(), changed: (userId) => broadcastEvent({ type: "app-update", what: "gmail", userId }) });

// Calls, whole: "In short", then every turn with its time. See src/voice/call-record-routes.ts.
const inShort = smallJob(process.env.CALL_IN_SHORT, process.env.CALL_IN_SHORT_MODEL);
const callRecords = registerCallRecordRoutes(app, {
  resolveUser,
  get ask() { return inShort(); },
  agentLabel: agentDisplayName,
  userName: (userId) => lookupByUserId(userId)?.name ?? "You",
  thread: getFullThreadForUser,
  linkCard: (bot, userId, messageId, recordId) => {
    const m = getFullThreadForUser(bot, userId).find((x) => x.meta?.messageId === messageId);
    if (m?.meta?.voiceSession) upsertMessageById({ ...m, meta: { ...m.meta, voiceSession: { ...m.meta.voiceSession, recordId } } });
  },
  notify: (userId, recordId) => broadcastEvent({ type: "call-record", userId, recordId }),
  landed: (call) => {
    const card = getFullThreadForUser(call.bot, call.userId).filter((m) => m.meta?.voiceSession?.recordId === call.id).pop();
    if (card) broadcastUpdate({ ...card, meta: { ...card.meta, quiet: true, voiceSession: { ...card.meta!.voiceSession!, short: shortLine(call) } } });
  },
});

// ── Live studio — Avi's background generations + decision cards ──
// `[[studio_job: {…}]]` / `[[studio_decision: {…}]]` in Avi's replies (chat or
// call) · /app/studio/status + /stop · POST /api/studio/job + /decision
// (REVIEW_DESK_TOKEN; scripts/studio.mjs). A job's card posts at once and turns
// into the decision when it lands; a live call hears one line. Never throws.
installStudio(app, resolveUser, {
  stateDir: config.sessionDir,
  // A background Avi with every tool (Higgsfield MCP, the video pipeline).
  // Ephemeral: no session, no thread, nothing resumed; not in Avi's chat slot,
  // so his chat stays free — the studio allows one at a time (it holds one of
  // the global spawn slots while it runs).
  runWorker: async (job, ctx) => {
    const instance = instances.find((i) => i.config.name === job.bot);
    if (!instance) throw new Error(`${job.bot} is not running on this gateway`);
    const tools = (process.env.STUDIO_WORKER_TOOLS ?? "mcp__claude_ai_Higgsfield,Bash,Edit").split(",").map((t) => t.trim()).filter(Boolean);
    // It works by itself, so the check stands in front of it as for a routine: money, a message and publishing ask.
    const open = aloneTurn(job.userId, job.bot);
    const r = await invokeAgent({
      settings: open.settings,
      childEnv: open.childEnv,
      // On another AI than Claude the same check goes in front of it; where it does not hold, it can only read.
      ...(claudeWorks() ? { apps: open.apps, claudeOnly: "a Studio job's check before each step" } : { toolHook: open.hook }),
      botName: job.bot,
      chatId: 0,
      message: workerMessage(job),
      sessionMap: instance.sessionMap,
      config,
      model: instance.config.model,
      principalUserId: job.userId,
      ephemeral: true,
      abortSignal: ctx.signal,
      extraAllowedTools: tools,
      extraAddDirs: [job.outDir],
    }).finally(() => open.close());
    return { text: r.response };
  },
  announce: (userId, bot, text) => {
    const call = liveCallFor(userId, bot);
    if (!call) return false;
    sayOnCall(call.voiceStreamId, bot, call.transport, text);
    return true;
  },
});

// ── What is set up here — GET /app/setup, the one answer behind every menu (src/setup/, CAPABILITIES.md) ──
let addForApp: ReturnType<typeof installAppNext>["forApp"] | null = null;
const setupDeps: SetupDeps = {
  brains: installBrains(),
  bots: () => instances.map((i) => i.config),
  version: APP_VERSION,
  mail: gmail,
  vault: { locked: () => new VaultCipher().locked, banks: () => vaultProviderFromEnv().configured() },
  has: { review: !!reviewDesk, phone: !!phone, search: () => !!searchService()?.enabled(), studio: () => !!studioService()?.jobs && Object.values(studioService()!.jobs.engines()).some((e) => e.kind !== "fixture" && e.unavailable() === null), push: pushConfigured },
  openSetup: process.send && process.env.AHI_SETUP_WINDOW === "1" ? (screen) => void process.send!({ type: "ahi:open-setup", screen }) : null,
  forApp: (user, base) => addForApp?.(user, base) ?? base,
};
const setup = installSetup(app, { ...setupDeps, resolveUser, users: loadUsers, tell: broadcastEvent });
setupChanged = ({ env, signedIn }) => {
  const names = applyLiveEnv(env, { bots: instances.map((i) => i.config), loadConfig, applySavedSettings, setVoiceSttProvider });
  if (names.length) console.log(`[setup] voice settings changed in Setup: ${names.join(", ")}`);
  setup.tellChanges();
  if (signedIn === "claude") installBrains().turnWorked(); // Setup just ran a turn on it; a voice key says nothing about Claude
  void installBrains().refresh();
};

// An approval in Review STARTS the work: each one wakes Michael
// once, in his own quiet turn — the same in-process path /foreman/wake (and so
// foreman_wake.sh) uses; never the owner's chat. A failed turn makes the review
// desk's outbox retry; with no foreman desk the wakes stay queued.
if (reviewDesk && foremanDesk) {
  reviewDesk.setWaker(async (userId, text) => {
    if (!(await foremanDesk.wake(userId, text))) throw new Error("Michael's wake turn failed");
  });
  // The ship lane: his Ship tap on a card records the approval on
  // the foreman desk and wakes Michael; the ship's result closes the card.
  reviewDesk.setShipper((o) => foremanDesk.shipApprove(o));
  foremanDesk.bind({
    onShipResult: (state) => reviewDesk.shipLanded(state),
    shipCommand: (build, restart) => `${resolvePath(process.cwd(), "scripts/ship/ship.sh")} ${build}${restart === "now" ? " --now" : ""}`,
  });
}

// The costs list has a copy for each day it was full (operating-costs.ts): on start, then as the days go by.
const keepCosts = () => {
  try {
    if (backupCosts()) console.log("[costs] copied for today");
  } catch (err) {
    console.error("[costs] no copy today:", err);
  }
};
keepCosts();
setInterval(keepCosts, 3 * 3_600_000).unref();

// ── The new app's server side: what is set up here, speed and permissions per conversation, the
// questions a turn asks, what a message is about. See src/app-next/. Before turn resume: a resumed turn
// runs in its conversation's mode.
const ready = (part: SetupPart) => (u: UserConfig) => partsFor(setupDeps, u)[part].state === "ready";
/** The names in these addresses. */
const hostsOf = (...urls: Array<string | undefined>) => urls.flatMap((u) => { try { return [new URL(u!).hostname]; } catch { return []; } });
const live = new Live({
  may: (u) => isOwner(u), user: lookupByUserId, who: signedInOn, join: joinDevice,
  // Every name this AHI goes by, and all under each. More at will: APP_BROWSER_NOT="a.example,b.example".
  names: [...hostsOf(APP_URL, process.env.PHONE_PUBLIC_URL, process.env.PUBLIC_URL, process.env.REVIEW_APP_URL, process.env.WEBHOOK_URL, process.env.APP_CONNECT_ORIGIN, ...(process.env.REVIEW_WEBAUTHN_ORIGINS ?? "").split(",")), ...(process.env.APP_BROWSER_NOT ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)],
});
const appNext = installAppNext(app, {
  instances,
  live,
  config,
  resolveUser,
  review: reviewDesk,
  feed: activeFeed(),
  schedule,
  gmail,
  aloud: {
    // Only on a call in the app, which its owner is signed in to: a phone line asks on the screen as before.
    // And only on the call the work came from: what a routine or a typed message asks is not for whoever talks just then.
    ask: (userId, bot, ask, from) => {
      const call = liveAppCall(userId), on = call?.bot === bot && call.voiceStreamId === from ? liveCallFor(userId, bot) : null;
      if (call && on && on.voiceStreamId === call.voiceStreamId) spokenAsksFor(call.voiceStreamId, bot, userId, on.transport).add(ask);
    },
    over: (id) => callAsks.forEach((c) => c.settled(id)),
  },
  onCall: (voiceStreamId, ask) => {
    const call = liveAppCall(ask.userId), user = lookupByUserId(ask.userId);
    if (call?.voiceStreamId !== voiceStreamId || !user) return;
    // He said nothing: a turn of its own, behind whatever runs.
    handleVoiceTurn(
      { botName: ask.bot, transcript: "", voiceStreamId, transport: call.transport, user, audioRoute: "app", speculationEnabled: false, forceSpeculationOnBluetooth: false, voiceStartedAt: Date.now(), tentativeFiredAt: null },
      0,
      { mode: "queue", approved: ask },
    );
  },
  sayOnCall: (voiceStreamId, ask, line) => {
    const call = liveAppCall(ask.userId);
    if (call?.voiceStreamId === voiceStreamId) void speakFixedLine(voiceStreamId, ask.bot, call.transport, line);
  },
  can: {
    ...Object.fromEntries((["review", "builds", "calendar", "money", "vault", "banks", "files", "allFiles", "search", "studio", "push", "fingerprint", "calls"] as const).map((p) => [p, ready(p)])),
    // Connecting a mailbox starts on this app's own page, so the page is there once it can be connected at all.
    mail: (u) => gmail.configured() && ready("review")(u),
    tree: ready("builds"),
    ideas: ready("builds"),
    restDays: () => sacredTimeOn(),
    ring: (u) => !!phone && isOwner(u),
    routines: (u) => isOwner(u),
    browser: (u) => isOwner(u),
    realweb: (u) => live.has(u),
    previews: (u) => isOwner(u) && ready("builds")(u),
    terminal: (u) => isOwner(u) && ready("builds")(u),
  },
});
addForApp = appNext.forApp;

// ── Turn resume — no reply is ever lost to a restart ──
// Chat turns leave an in-flight marker until their reply is in the thread
// (turn-journal.ts). At boot, markers the previous process left are re-run as
// normal replies in the same thread, or — if too old — get one line offering
// to pick them up (turn-resume.ts). Started after the HTTP server is up.
const turnResumer = installTurnResume(instances, config);

// Status page
app.get("/", (c) => {
  const lines = [
    `AHI Gateway v${APP_VERSION ?? "?"}`,
    `Mode: ${config.mode}`,
    `Bots: ${instances.map((i) => i.config.name).join(", ")}`,
    `Uptime: ${Math.floor(process.uptime())}s`,
    `Dashboard: http://localhost:${config.port}/ui`,
    "",
    ...instances.map((i) => `  ${i.config.name} — model: ${i.config.model}, voice: ${i.config.voice}`),
  ];
  return c.text(lines.join("\n"));
});

function speculationEnvEnabled(): boolean {
  return (
    (process.env.AHI_SPECULATION === "true" || process.env.AHI_SPECULATION_ENABLED === "true") &&
    isRuntimeSpeculationEnabled()
  );
}

function specEditDistanceMax(): number {
  const n = Number(process.env.AHI_SPEC_EDIT_DISTANCE_MAX);
  return Number.isFinite(n) ? n : 0.30;
}


function isSupersededVoiceTurn(err: unknown): boolean {
  const anyErr = err as { name?: unknown; message?: unknown; cause?: unknown };
  const name = typeof anyErr?.name === "string" ? anyErr.name : "";
  const message = typeof anyErr?.message === "string" ? anyErr.message : String(err ?? "");
  const cause = typeof anyErr?.cause === "string" ? anyErr.cause : "";
  return (
    name === "AbortError" ||
    /aborted by signal/i.test(message) ||
    /superseded/i.test(message) ||
    /superseded/i.test(cause)
  );
}

function isBluetoothRoute(route: string): boolean {
  const lower = route.toLowerCase();
  return lower.includes("bluetooth") || lower.includes("airpods");
}

setVoiceTentativeHandler((opts) => {
  const instance = instances.find((i) => i.config.name === opts.botName);
  if (!instance) return;
  if (!speculationEnvEnabled()) return;
  if (!opts.speculationEnabled) return;
  if (opts.turnIndex < 1) return;
  if (isBluetoothRoute(opts.audioRoute) && !opts.forceSpeculationOnBluetooth) return;
  if (getSpeculativeTurn(opts.voiceStreamId)) return;
  // What he says now may be the answer to a question the running turn waits on.
  if (callAsks.get(opts.voiceStreamId)?.waiting) return;

  const controller = new AbortController();
  const invokePromise = withBotSlot(opts.botName, () =>
    heldTurn(opts.user, opts.botName, undefined, (held) => invokeAgent({
      ...held,
      // The SAME options as the cold path (voiceTurnInvokeOptions): model,
      // effort, principal, thread. A speculated turn answering as a different
      // agent than the turn it replaces would be visible the moment it commits.
      ...voiceTurnInvokeOptions(instance.config, opts.user, opts.voiceStreamId),
      // Tagged exactly like the cold path, so a committed speculation is the same turn.
      message: tagDashboardMessageForBot(opts.interimText, opts.botName, opts.user),
      sessionMap: instance.sessionMap,
      config,
      abortSignal: controller.signal,
    }), opts.voiceStreamId),
  );
  const turn = startSpeculativeTurn({
    voiceStreamId: opts.voiceStreamId,
    botName: opts.botName,
    userId: opts.user.userId,
    interimText: opts.interimText,
    controller,
    invokePromise,
  });
  // NO speculative TTS pre-synth in voice mode.
  //
  // `attachSpeculativeTts` exists because audio used to be a BLOB you could
  // build early and hold until the turn committed. Streaming has no
  // equivalent: streaming IS speaking, so pre-synthesizing would read an
  // uncommitted reply out loud, and buffering it until commit would
  // reintroduce the wait-for-the-whole-reply this path exists to remove.
  //
  // Speculation still earns its keep — it hides the genuinely slow part, the
  // agent's think time. What it no longer hides is synthesis, and Sonic's
  // TTFB on an already-complete reply is far cheaper than the REST + ffmpeg
  // transcode it replaces, so a speculated turn should still land FASTER than
  // it did on the blob path.
  //
  // The machinery below (`attachSpeculativeTts`, `SpeculativeTurn.tts` /
  // `.ttsPromise`) is deliberately left INTACT and simply not populated here.
  // POST-PROVING CLEANUP: once streaming is proven on the owner's device, these
  // fields are dead for voice mode and can come out — that deletion does not
  // belong in this diff.
  void attachSpeculativeTts;
  console.log(`[voice-spec] started ${opts.voiceStreamId} bot=${opts.botName} user=${opts.user.userId}`);
});

setVoiceSpecCancelHandler(({ voiceStreamId, reason }) => {
  abortSpeculativeTurn(voiceStreamId, reason);
});

/* ── Per-call streaming TTS sockets ───────────────────────────────────────
   One Cartesia socket per CALL, not per turn. websocket.ts signals the call
   lifecycle; the Cartesia voice config lives on BotConfig, which websocket.ts
   does not know about, so ownership sits here.

   Connecting is deliberately fire-and-forget at call start: it happens while
   the user is still drawing breath, and a turn that arrives before the socket
   is up simply finds `ready === false` and falls back rather than blocking
   voice-start on a third-party handshake.                                  */
const voiceTtsStreams = new Map<string, CallTtsStream>();

/* ── Per-call front voice ─────────────────────────────────────────────────
   Two warm Haiku processes per call, raced each turn (front-voice.ts),
   opened with the call so the first turn finds them ready.
   Kill switch: FRONT_VOICE=off. Lanes: FRONT_VOICE_LANES (1–3, default 2). */
interface CallFrontVoice {
  /** The holding-line front voice (CALL_FRONT_GATE=off). */
  fv?: RacedFrontVoice;
  /** Fast OR slow (front-gate.ts), the ElevenLabs call's gate — the default since voice-speed. */
  gate?: FrontGate;
}
const callFrontVoices = new Map<string, CallFrontVoice>();

/**
 * What the fast voice answered in full on this call since the main brain
 * last finished a turn — told to the main brain on its next turn as already
 * said (front-gate.ts fastAnswersNote; the ElevenLabs call does the same).
 */
const callFastNotes = new Map<string, { heard: string; said: string }[]>();

/** Fast OR slow on the native call (app and phone). CALL_FRONT_GATE=off = the holding-line front voice, as before. */
function callFrontGateOn(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.CALL_FRONT_GATE ?? "on").trim().toLowerCase();
  return v !== "off" && v !== "false" && v !== "0";
}

/**
 * The hold lines (voice/hold-line.ts), rendered once per voice — bot,
 * provider and the model the call is actually speaking on — and shared by
 * every call in that voice.
 */
const holdBanks = new Map<string, HoldLineBank>();
function holdBankFor(bot: BotInstance["config"], provider: CallTtsProvider, model: string | undefined): HoldLineBank {
  const talker = talkerOn(process.env, bot.name);
  const lines = holdLines(process.env, talker);
  const key = `${bot.name}:${provider}:${model ?? ""}:${talker ? "lru" : "alt"}:${lines.join("|")}`;
  let bank = holdBanks.get(key);
  if (!bank) {
    bank = new HoldLineBank((text) => renderFillerPcm(bot, provider, text, model), lines, (l) => console.warn(l), talker);
    holdBanks.set(key, bank);
  }
  bank.warm();
  return bank;
}

/** Why the main turn was aborted when the fast voice's reply was the whole answer. */
const FRONT_FULL = "front-full";

/** Each call's gate drafts (voice/gate-draft.ts), and the do-not-repeat key its turns use (set by the first draft). */
const callGateDrafts = new Map<string, GateDrafts>();
const callUserKeys = new Map<string, string>();
/** Each call's user: the gate's clock (their zone); the talker's principal and, for an admin on Michael's call, the builds list. */
const callUsers = new Map<string, { userId: string; admin: boolean }>();
/**
 * Where the main brain's last reply sits in each call's record: the talker's
 * "last report" (talker.ts). Read when needed, so a barge-in that trimmed the
 * line to what he heard is what the talker gets; never words he did not hear.
 */
const callThinkerLast = new Map<string, number>();

/**
 * What the main brain is told on a talker call: what its fast
 * voice already said (heard, word for word), and on a work ask how to take it.
 * The repeat rule is also enforced on what it says (voice/restate.ts).
 */
function talkerNote(said: readonly string[], work: WorkAsk, user: string): string {
  const heard = said.map((l) => `"${l.slice(0, 400)}"`).join(" then ");
  const { He, him } = caller(user);
  return (
    (heard
      ? `\n\n(${He} has already heard your fast voice say, word for word: ${heard}. Your reply is the next line of the same speaker after a pause: never restate any of it, say only what is new, and if it said you would do something, do it. If it already said everything worth saying, reply with exactly "${NOTHING_NEW}" and any work lines (»).)`
      : "") + (work ? `\n\n${work === "start" ? `(${He} asked for this to start, and your fast voice told ${him} it's starting. Start the work now; say in a line what you're doing.)` : WORK_ASK_MAYBE}` : "")
  );
}

/** The A/B call on a work ask: the main brain makes it, every time. */
const WORK_ASK_MAYBE =
  "(This sounds like a request for work, or an idea still forming. If it is explicit and complete, start it now and say so. If it is big or still forming (a large build or new idea poured out at once, a paused thought, obvious missing pieces), don't build from the rough draft: take in the whole idea, name the one or two pieces that are missing, and ask if there's more before you build. Harmless prep, like drafting the brief, may start in the background. Serious or dry, in your own words; never a canned line.)";

/**
 * Each call's speech generation: bumped when its speech is cancelled (a
 * barge-in, a supersede) and when a new spoken turn begins. A turn whose
 * generation has passed says, shows and ends nothing more (held text
 * released after a barge-in reached the next turn's voice).
 */
const callSpeechGen = new Map<string, number>();
const nextSpeechGen = (voiceStreamId: string): number => {
  const g = (callSpeechGen.get(voiceStreamId) ?? 0) + 1;
  callSpeechGen.set(voiceStreamId, g);
  return g;
};

/** The talker lines he has heard on each call since the main brain's last full reply: its repeat check (voice/restate.ts). */
const callQuickSaid = new Map<string, QuickHistory>();
/** A key for a talker line the record did not take (no slot): never cut, still heard. */
let quickNoSlot = 0;

/** How long the main brain waits for the talker's verdict before it starts anyway (CALL_TALKER_MAIN_WAIT_MS). */
const talkerMainWaitMs = (env: NodeJS.ProcessEnv = process.env): number => ms(env.CALL_TALKER_MAIN_WAIT_MS, 4_000);

/**
 * One talker turn on a call (talker.ts): the context gather in the lookup
 * worker (talker-lookup.ts), then the talker's lanes, as the call's agent.
 */
function talkerVerdictFor(
  voiceStreamId: string,
  botName: string,
  /** The caller: the principal filter's key; an admin on Michael's call also gets the builds list. */
  user: { userId: string; admin: boolean },
  gate: FrontGate,
  ask: NonNullable<Parameters<typeof frontGateFor>[7]>,
  heard: string,
  recentCall: readonly CallLine[],
  signal: AbortSignal,
  onClaim: (c: GateClaim) => void,
): Promise<GateVerdict> {
  const work = workAsk(heard);
  const lastAgent = [...recentCall].reverse().find((l) => l.role === "agent")?.text ?? "";
  return talkerTurn(
    ask,
    {
      heard,
      recentCall,
      clock: gateClockFor(user.userId),
      system: gate.system,
      persona: gate.persona,
      onClaim,
      work,
      gather: async (sig) => {
        const r = await talkerLookup().gather(lookupRequestFor(botName, user, heard, lastAgent, Date.now()), undefined, sig);
        return { address: r?.address ?? "", memory: r?.memory ?? "", board: r?.board ?? null, last: voiceAgentLineAt(voiceStreamId, callThinkerLast.get(voiceStreamId) ?? -1) ?? "", ms: r?.ms ?? 0 };
      },
    },
    signal,
  );
}

/** The gate's "Now:" line for this user (voice step 5, front-gate.ts): his day, date and time in his zone. */
function gateClockFor(userId: string | undefined): string {
  return gateClockLine(new Date(), userEffectiveZone(userId ?? null).zone);
}

/** The gate's language line for this user: their Settings language when it isn't English. */

/* ── Drafting while he talks (voice step 4) ───────────────────────────────
   At each pause the fast gate drafts its verdict (voice/gate-draft.ts). The
   main brain does NOT start early on the native doors: a speculated turn
   runs its tools before the final transcript confirms the words (Codex,
   step 4), so it waits for a side-effect-free mode — step 4 REPORT.       */
setVoiceDraftHandler((opts) => {
  callUserKeys.set(opts.voiceStreamId, `${opts.botName}:${opts.user.userId}`);
  callUsers.set(opts.voiceStreamId, { userId: opts.user.userId, admin: opts.user.admin });
  if (gateDraftOn()) callGateDrafts.get(opts.voiceStreamId)?.draft(opts.text, opts.why);
});

/** The front line streamed as it renders (turn-audio.ts openFiller). CALL_FILLER_STREAM=off = whole renders, as before. */
function callFillerStreamOn(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.CALL_FILLER_STREAM ?? "on").trim().toLowerCase();
  return v !== "off" && v !== "false" && v !== "0";
}

/* ── Per-call ack gate (voice/ack-gate.ts) ────────────────────────────────
   One warm Haiku process per call that decides whether an utterance is only
   an acknowledgement. Kill switch: SILENT_ACKS=off.                       */
const callAckGates = new Map<string, ReturnType<typeof createAckClassifier>>();

function frontVoiceEnabled(botName: string): boolean {
  const v = (process.env[`${botName.toUpperCase()}_FRONT_VOICE`] ?? process.env.FRONT_VOICE ?? "on").toLowerCase();
  return v !== "off" && v !== "false" && v !== "0";
}

/** End of user speech → when the filler may play if the answer is silent. */
function frontVoiceDeadlineMs(): number {
  const n = Number(process.env.FRONT_VOICE_DELAY_MS);
  return Number.isFinite(n) && n >= 0 ? n : 1_200;
}

function connectCallTts(voiceStreamId: string, bot: BotInstance["config"], provider: CallTtsProvider): void {
  // The caller is read per turn: their Settings language is Cartesia's fallback when a reply has no letters.
  const stream = createCallTtsStream(bot, provider, voiceStreamId, () => voiceLanguageFor(callUsers.get(voiceStreamId)?.userId));
  voiceTtsStreams.set(voiceStreamId, stream);
  stream.on({
    onError: (err) => console.warn(`[voice-tts] ${voiceStreamId}:`, err.message),
  });
  stream.connect().then(
    () => console.log(`[voice-tts] ${voiceStreamId}: ${stream.provider} ${stream.activeModel} ready (${stream.sampleRate} Hz)`),
    (err) => {
      console.warn(`[voice-tts] ${provider} connect failed for ${voiceStreamId}:`, (err as Error).message);
      if (voiceTtsStreams.get(voiceStreamId) !== stream) return;
      voiceTtsStreams.delete(voiceStreamId);
      stream.close();
      // The note voice could not stream: keep the call SPEAKING in the
      // previous call voice rather than dropping to the blob path.
      if (provider !== "cartesia") connectCallTts(voiceStreamId, bot, "cartesia");
    },
  );
}

/**
 * How long to wait for Cartesia's `done` after we close a turn's context.
 *
 * Only reached when `done` never comes — a barge-in cancels the context, and
 * a cancelled context is never "done". Without this bound the durable-record
 * write would hang forever on an interrupted turn, and the partially spoken
 * reply would never reach the thread.
 */
const SYNTH_SETTLE_TIMEOUT_MS = 5_000;

setVoiceSessionOpenHandler(({ botName, voiceStreamId, userName, userId }) => {
  const instance = instances.find((i) => i.config.name === botName);
  if (!instance) return;
  if (userId && !callUsers.has(voiceStreamId)) callUsers.set(voiceStreamId, { userId, admin: lookupByUserId(userId)?.admin === true });
  if (voiceTtsStreams.has(voiceStreamId)) return;

  // Same voice as the voice notes (call-tts.ts), separate plumbing.
  connectCallTts(voiceStreamId, instance.config, callTtsProviderFor(instance.config));
  // The hold lines in the call's voice, before the first turn needs one.
  if (holdMs() > 0) {
    const tts = voiceTtsStreams.get(voiceStreamId);
    if (tts) holdBankFor(instance.config, tts.provider as CallTtsProvider, tts.activeModel);
  }

  if (frontVoiceEnabled(botName) && !callFrontVoices.has(voiceStreamId)) {
    const lanes = Number(process.env.FRONT_VOICE_LANES);
    const laneCount = Number.isInteger(lanes) && lanes >= 1 && lanes <= 3 ? lanes : 2;
    // The front voice speaks AS this call's agent TO this caller (Miriam to
    // a family member), never as Michael to the owner.
    const persona = { agent: agentDisplayName(botName), user: userName || "the owner" };
    const model = process.env.FRONT_VOICE_MODEL || FRONT_VOICE_MODEL_DEFAULT;
    if (callFrontGateOn()) {
      // The same lanes the front voice held, now with the gate's prompt: no more processes per call.
      // The native calls' gate gives QUICK a bridge (voice step 6); the ElevenLabs call's gate does not.
      // CALL_TALKER=on, every agent's calls: the lanes are the talker's instead (voice/talker.ts).
      const talker = talkerOn(process.env, botName);
      const gate = new FrontGate(model, persona, laneCount, undefined, talker ? { talker: { system: talkerSystemPrompt(persona, readStyleCard(persona)), prime: TALKER_PRIME } } : { bridge: bridgeOn() });
      gate.warm();
      if (talker) talkerLookup().warm();
      callFrontVoices.set(voiceStreamId, { gate });
      // The gate drafts at each pause while he talks (voice/gate-draft.ts); the turn takes the draft with its words.
      callGateDrafts.set(
        voiceStreamId,
        new GateDrafts(
          (text, signal, onClaim, why) =>
            gate.talker
              ? talkerVerdictFor(voiceStreamId, botName, callUsers.get(voiceStreamId) ?? { userId: "", admin: false }, gate, draftOneLane() && draftIsGuess(why) ? gate.askOne : gate.askEach, text, recentVoiceLines(voiceStreamId, 12), signal, onClaim)
              : frontGateFor(
              gate.ask,
              callUserKeys.get(voiceStreamId) ?? botName,
              text,
              recentVoiceLines(voiceStreamId, 6),
              signal,
              Date.now,
              gate.persona,
              // A guess on his partial words takes one lane: the turn's real ask finds the other free (voice step 6).
              draftOneLane() && draftIsGuess(why) ? gate.askOne : gate.askEach,
              { onClaim, clock: gateClockFor(callUsers.get(voiceStreamId)?.userId), language: nonEnglishLanguageName(callUsers.get(voiceStreamId)?.userId), bridge: gate.bridge },
            ),
          Date.now,
          (l) => console.log(`${l.replace("]", `] ${voiceStreamId}`)}`),
        ),
      );
    } else {
      const fv = new RacedFrontVoice(model, laneCount, undefined, undefined, persona);
      fv.warm();
      callFrontVoices.set(voiceStreamId, { fv });
    }
  }

  if (silentAcksEnabled(botName) && !callAckGates.has(voiceStreamId)) {
    const gate = createAckClassifier(undefined, { agent: agentDisplayName(botName), user: userName || "the owner" });
    gate.warm();
    callAckGates.set(voiceStreamId, gate);
  }
});

/**
 * The call log (frame 3F) — one centered card per call, in the chat thread.
 *
 * Written HERE, in the service process, through `broadcast` → `storeMessage`.
 * That is the whole point: gateway state files are read through an in-process
 * cache and rewritten whole, so a card written from anywhere else survives
 * only until the next save from this process erases it.
 *
 * It rides as a normal text message with the record under `meta.voiceSession`.
 * A new contentType would have to be understood by every existing reader —
 * Telegram bridge, retrieval corpus, exports — where a card is meaningless.
 * Clients that don't know about `meta.voiceSession` show a plain, true line.
 */
setVoiceSessionRecordHandler((opts) => writeCallCard(opts));

function writeCallCard({ botName, user, record, card: had }: { botName: string; user: UserConfig; record: VoiceSessionRecord; card?: MessageEvent }): void {
  const instance = instances.find((i) => i.config.name === botName);
  if (!instance) return;
  // A phone call's card says so (and which way it went); an app call's is unchanged.
  const title =
    record.channel === "phone"
      ? `PHONE CALL${record.direction === "outbound" ? " · MICHAEL CALLED" : record.direction === "inbound" ? " · YOU CALLED" : ""}`
      : "ENTERED VOICE MODE";
  // The whole call goes in its own file; the card carries the end of it (voice/call-record.ts).
  const { cut, callId, transcript, ...facts } = record;
  let card = record;
  try {
    const kept = callRecords.keep({ ...facts, bot: botName, userId: user.userId, transcript, ...(cut ? { cut } : {}), ...(had?.meta?.voiceSession?.recordId ? { id: had.meta.voiceSession.recordId } : {}) });
    card = { ...facts, ...(callId ? { callId } : {}), ...(cut ? { cut } : {}), ...cardCopy(transcript), recordId: kept.id, short: shortLine(kept) };
  } catch (err) {
    // The card still carries everything: a full disk must not lose the call.
    console.error(`[calls] the record of a call was not saved: ${(err as Error).message}`);
  }
  const text = `${title} · ${formatCallDuration(record.durationSec)} · ${record.turns} turn${record.turns === 1 ? "" : "s"}`;
  // The app's copy of a call that was carded without it: the same card and the same record, whole now.
  if (had) {
    broadcastUpdate({ ...had, text, meta: { ...had.meta, quiet: true, voiceSession: card } });
    if (card.recordId) broadcastEvent({ type: "call-record", userId: user.userId, recordId: card.recordId });
    return;
  }
  broadcast({
    type: "message",
    bot: botName,
    direction: "in",
    contentType: "text",
    text,
    timestamp: new Date().toISOString(),
    chatId: appChatId(user),
    userId: user.userId,
    senderName: user.name,
    source: "app",
    meta: { voiceSession: card },
  });
}

function formatCallDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

setVoiceSessionCloseHandler(({ voiceStreamId }) => {
  callAsks.get(voiceStreamId)?.close();
  callAsks.delete(voiceStreamId);
  callVoiceAgain.delete(voiceStreamId);
  callSayers.delete(voiceStreamId);
  callTurnBooks.delete(voiceStreamId);
  callCuts.delete(voiceStreamId);
  callQuickSaid.delete(voiceStreamId);
  callSequencers.get(voiceStreamId)?.stopFiller();
  callSequencers.delete(voiceStreamId);
  lastBackchannels.delete(voiceStreamId);
  callFrontVoices.get(voiceStreamId)?.fv?.close();
  callFrontVoices.get(voiceStreamId)?.gate?.close();
  callFrontVoices.delete(voiceStreamId);
  callGateDrafts.get(voiceStreamId)?.drop();
  callGateDrafts.delete(voiceStreamId);
  callUserKeys.delete(voiceStreamId);
  callUsers.delete(voiceStreamId);
  callThinkerLast.delete(voiceStreamId);
  callFastNotes.delete(voiceStreamId);
  callAckGates.get(voiceStreamId)?.close();
  callAckGates.delete(voiceStreamId);
  callTurnIntakes.get(voiceStreamId)?.close();
  callTurnIntakes.delete(voiceStreamId);
  forgetPlayout(voiceStreamId);
  const stream = voiceTtsStreams.get(voiceStreamId);
  if (!stream) return;
  voiceTtsStreams.delete(voiceStreamId);
  stream.close();
});

setVoiceInterruptHandler(({ voiceStreamId, reason, heardSec, stop }) => {
  // The work waits for his answer (voice/spoken-ask.ts): talking over the question stops the voice, never the work.
  const asks = reason !== "hangup" && !stop ? callAsks.get(voiceStreamId) : undefined, onlyVoice = !!asks?.waiting;
  if (onlyVoice) {
    mouthFor(voiceStreamId)?.cutHeard(heardSec);
    asks!.cut();
  }
  // The call is over: queued turns must not start either (voice/ended-calls.ts).
  if (reason === "hangup") {
    markVoiceCallEnded(voiceStreamId);
    // Pending ack verdicts die with the call (S1).
    callTurnIntakes.get(voiceStreamId)?.close();
  }
  // A confirmed barge-in against the running turn (voice/turn-taking.ts): his
  // words that commit next go straight to supersede, never the work gate —
  // the aborted turn is still "in flight" until its process exits.
  if (reason !== "hangup" && !onlyVoice) callTurnBooks.get(voiceStreamId)?.barge();
  // What he actually heard of the reply he cut (voice-streaming-bargein): the
  // record keeps only that, and his next turn tells the model so. Works the
  // same whether the reply was still generating or long finished — the app
  // plays seconds behind synthesis, and its cut position is the truth.
  if (reason !== "hangup" && heardSec !== undefined) noteCut(voiceStreamId, heardSec);
  abortSpeculativeTurn(voiceStreamId, "user_bargein");
  // Cancel synthesis BEFORE aborting the agent. Cartesia is generating ahead
  // of playback, so anything still queued there is speech the user has
  // already talked over — cancelling the context is what stops the reply from
  // continuing to arrive after they interrupted it.
  voiceTtsStreams.get(voiceStreamId)?.cancel();
  nextSpeechGen(voiceStreamId);
  // A paced filler stops sending words he has already cut off (turn-audio.ts); a talker line still
  // timed by a guess is sent again by the words he heard of it.
  callSequencers.get(voiceStreamId)?.stopFiller(reason === "hangup" ? undefined : heardSec);
  // The app cut its speaker: nothing after now can be our echo (B2).
  cutPlayout(voiceStreamId);
  // A filler that has not played yet must not play after he started talking.
  activeFrontVoice.get(voiceStreamId)?.abort();
  if (onlyVoice) return callVoiceAgain.get(voiceStreamId)?.();
  activeVoiceControllers.get(voiceStreamId)?.abort(reason === "hangup" ? "call_ended" : "user_bargein");
});

// ── Fixed lines and the work gate ───────────────────────

/**
 * The live spoken turn of each call, as "say one line into it" — set while a
 * turn runs with a voice, cleared with it. A status answer or a queued-ack
 * rides the running turn's own downlink, no model call (work-gate.ts).
 */
const callSayers = new Map<string, (text: string, ask?: number) => boolean>();

onCallStop((voiceStreamId) => appNext.takeUp.stop(voiceStreamId));

/** The question each call is asking out loud (voice/spoken-ask.ts). */
const callAsks = new Map<string, SpokenAsks>();
/** Gives the running turn a voice again after only its voice was cut. */
const callVoiceAgain = new Map<string, () => void>();
function spokenAsksFor(voiceStreamId: string, bot: string, userId: string, transport: CallTransport): SpokenAsks {
  let asks = callAsks.get(voiceStreamId);
  if (!asks) {
    asks = new SpokenAsks({
      say: (line, id) => void sayOnCall(voiceStreamId, bot, transport, line, id),
      playedUntil: () => playoutEndsAt(voiceStreamId),
      heard: (id, by, some) => mouthFor(voiceStreamId)?.lineHeard(id, by, some) ?? null,
      answer: (id, answer, words) => appNext.answer(userId, id, answer, words),
      release: (id, why) => appNext.release(userId, id, why),
      log: (l) => console.log(`${l.replace("[ask]", `[ask] ${voiceStreamId}`)}`),
    });
    callAsks.set(voiceStreamId, asks);
  }
  return asks;
}

/** Each call's last backchannel for a queued remark ("Mm-hm."): the next is never the same. */
const lastBackchannels = new Map<string, string>();
/**
 * Each call's running turn and last barge-in (voice/turn-taking.ts): what a
 * new utterance does to the turn in flight — merge, supersede, or the work gate.
 */
const callTurnBooks = new Map<string, TurnBook>();

function turnBookFor(voiceStreamId: string): TurnBook {
  let book = callTurnBooks.get(voiceStreamId);
  if (!book) {
    book = new TurnBook();
    // What he said and was never answered outlives a gateway restart in the call's checkpoint.
    const owed = callUnanswered(voiceStreamId);
    if (owed.length) {
      book.restore(owed);
      console.log(`[turn] ${voiceStreamId} unanswered restored pieces=${owed.length}`);
    }
    const mine = book;
    // A book left over from a closed session never writes over a newer one's.
    book.onChange = (ledger) => {
      if (callTurnBooks.get(voiceStreamId) === mine) setCallUnanswered(voiceStreamId, ledger);
    };
    callTurnBooks.set(voiceStreamId, book);
  }
  return book;
}

/**
 * Each call's last spoken turn and the last barge-in cut on it
 * (voice/heard-cut.ts): what he actually heard, for the record and the note.
 */
const callCuts = new Map<string, CallCuts>();
function callCutsFor(voiceStreamId: string): CallCuts {
  let c = callCuts.get(voiceStreamId);
  if (!c) {
    c = new CallCuts();
    callCuts.set(voiceStreamId, c);
  }
  return c;
}

/** Each call's newest spoken turn's sequencer: a cut or a new turn stops its paced filler. */
const callSequencers = new Map<string, TurnAudioSequencer>();

/** A barge-in cut the last spoken turn at `heardSec` on its clock. */
function noteCut(voiceStreamId: string, heardSec: number): void {
  const { heard, action, quick } = callCutsFor(voiceStreamId).cut(heardSec);
  if (heard === null) return;
  if (quick) {
    trimVoiceAgentTurn(voiceStreamId, quick.at, quick.text);
    // The repeat check goes by what he heard of it, too.
    callQuickSaid.get(voiceStreamId)?.cut(quick.at, quick.heard);
  }
  if (action.kind === "trim") trimVoiceAgentTurn(voiceStreamId, action.at, action.text);
  else if (action.kind === "record") callCutsFor(voiceStreamId).recordedCut(recordVoiceAgentTurn(voiceStreamId, action.text));
  // `while=finished`: the reply was done generating when he cut it — the case
  // that used to play on over him (content-free: a count, never the words).
  const phase = turnsInFlight(voiceStreamId) > 0 ? "generating" : "finished";
  console.log(`[voice-cut] ${voiceStreamId} heard ${heardSec.toFixed(2)}s · ${heard ? heard.split(/\s+/).length : 0} word(s) kept while=${phase}`);
}

/** A fixed line for a standing call's commands; none for a word-perfect echo of the floor. */
const COMMAND_LINES: Record<"sleep" | "wake" | "quiet" | "name" | "watch" | "watch-dropped" | "watch-share-first", string> = {
  sleep: "Going to sleep. Say my name when you need me.",
  wake: "I'm here.",
  quiet: "Going quiet.",
  name: "Yes?",
  // Record mode (voice/screen-watch.ts): one word to say it started, then silence until he stops it.
  watch: "Watching.",
  "watch-dropped": "Dropped it.",
  "watch-share-first": "Share your screen first, then say watch this.",
};

/** Fixed lines' own ids on the mouth (each its own lane). */
let fixedLineSeq = 0;
/** Each spoken turn's id on the call's mouth: a barge-in or the next turn retires it by id. */
let voiceTurnSeq = 0;

/**
 * Speak one fixed line on a call with NO model turn: rendered in the call's
 * voice over the filler path (call-tts.ts), sent as text and audio through
 * the call's own downlink. Runs through the call's turn gate so it never
 * overlaps a reply — queued behind the running turn, never cutting it.
 */
function speakFixedLine(voiceStreamId: string, botName: string, transport: CallTransport, text: string, ask?: number): Promise<void> {
  const instance = instances.find((i) => i.config.name === botName);
  if (!instance) return Promise.resolve();
  const run = async (): Promise<void> => {
    if (voiceCallEnded(voiceStreamId)) return;
    const provider = callTtsProviderFor(instance.config);
    const sampleRate = fillerSampleRate(instance.config, provider);
    transport.event({ type: "stream-chunk", streamId: voiceStreamId, botName, userId: "", chunk: `${text} `, voiceCall: voiceStreamId });
    recordVoiceAgentTurn(voiceStreamId, text);
    // A cut on a fixed line must not trim the reply before it.
    callCutsFor(voiceStreamId).spoken(null);
    let pcm: Buffer;
    try {
      pcm = await renderFillerPcm(instance.config, provider, text, voiceTtsStreams.get(voiceStreamId)?.activeModel);
    } catch (err) {
      console.warn(`[voice-line] ${voiceStreamId} could not render a line of ${text.length} characters: ${(err as Error).message}`);
      transport.event({ type: "voice-tts", voiceStreamId, bot: botName, audioBase64: "", mimeType: "", text });
      return;
    }
    // A lane of the call's mouth (voice/mouth.ts): on air when nothing else is audible.
    const out = transport.audioOut({ voiceStreamId, bot: botName, turnId: `line:${++fixedLineSeq}`, priority: "line", label: "fixed-line" });
    if (ask !== undefined) out.ask?.(ask, text);
    out.start(sampleRate);
    // Lit up word by word like any reply (its words spread over its own length).
    out.words(quickTimings(text, 0, pcm.length / 2 / sampleRate));
    const step = (sampleRate * 2) / 10; // 100 ms frames
    for (let off = 0; off < pcm.length; off += step) out.frame(pcm.subarray(off, Math.min(pcm.length, off + step)));
    out.done();
  };
  const gate = voiceTurnGateFor(voiceStreamId);
  return gate.queue(run).then(() => {
    // Same retirement rule as a turn: only when nothing is running or queued.
    if (gate.idle && voiceTurnGates.get(voiceStreamId) === gate) voiceTurnGates.delete(voiceStreamId);
  });
}

/**
 * Say one line into the call now. Through the running turn's voice if there is
 * one (the only way to speak INTO work without stopping it); otherwise as a
 * fixed line behind whatever is queued. Returns whether it was spoken live.
 * `ask`: the line is that question (voice/spoken-ask.ts).
 */
function sayOnCall(voiceStreamId: string, botName: string, transport: CallTransport, text: string, ask?: number): boolean {
  const live = callSayers.get(voiceStreamId);
  if (live && live(text, ask)) return true;
  if (turnsInFlight(voiceStreamId) > 0) {
    // Work is running without a live voice (degraded path, or before its
    // first sentence): the screen carries the line, not spoken.
    transport.event({ type: "voice-work", voiceStreamId, bot: botName, text, voiceCall: voiceStreamId });
    return false;
  }
  void speakFixedLine(voiceStreamId, botName, transport, text, ask);
  return false;
}

setVoiceCommandHandler(({ botName, voiceStreamId, command, transport }) => {
  void speakFixedLine(voiceStreamId, botName, transport, COMMAND_LINES[command]);
});

// ── Voice Mode turn handler ──────────────────────
type VoiceTurnArgs = Parameters<Parameters<typeof setVoiceTurnHandler>[0]>[0];

/**
 * Silent acks (voice/ack-gate.ts): an utterance that only acknowledges what
 * Michael just said gets no reply, no TTS and no model turn. Decided BEFORE
 * the turn gate, and an ack is never submitted to it — an "okay" while
 * Michael is working must not supersede and abort that work. Anything not
 * plainly an ack goes straight through (the lexical check is instant).
 *
 * Every utterance goes through the call's TurnIntake (voice/turn-intake.ts),
 * numbered in the order it was said: a late verdict on an older "Okay." never
 * supersedes a newer real turn, and nothing is dispatched after hang-up (S1).
 */
const callTurnIntakes = new Map<string, TurnIntake<VoiceTurnArgs>>();

function turnIntakeFor(voiceStreamId: string): TurnIntake<VoiceTurnArgs> {
  const existing = callTurnIntakes.get(voiceStreamId);
  if (existing) return existing;
  const intake = new TurnIntake<VoiceTurnArgs>({
    dispatch: (args, ms) => handleVoiceTurn(args, ms),
    ended: () => voiceCallEnded(voiceStreamId),
    // Part six: a turn carrying something he dropped in is always a real
    // turn — never an ack, never echo.
    immediate: (args) => Boolean(args.drops?.length),
    // Michael's own voice coming back through the mic — the one echo rule
    // (voice/echo-rule.ts): most of his words are words that
    // were PLAYING while he spoke. The old rule (B2: began during
    // playout, ≥80% of the whole last reply, never a question or directive)
    // is the CALL_ECHO_RULE=old lever, and is logged where the two disagree.
    isEcho: (args) => {
      const old = looksLikeEcho(args.transcript, lastVoiceAgentLine(voiceStreamId), {
        duringPlayout: heardDuringPlayout(voiceStreamId, args.utteranceStartedAt),
      });
      const mouth = mouthFor(voiceStreamId);
      if (!mouth || oldEchoRules() || args.utteranceStartedAt == null) return old;
      const spokeSec = args.speechEndedAt ? Math.max(0, args.speechEndedAt - args.utteranceStartedAt) / 1000 : 0;
      const w = echoWindow(spokeSec);
      const played = mouth.echoText(args.utteranceStartedAt, w.backSec, w.aheadSec, () => lastVoiceAgentLine(voiceStreamId) ?? "");
      const share = echoShare(args.transcript, played);
      // Dropping a whole turn costs more than declining a barge-in, so the intake
      // keeps two guards around the one rule (Codex, step 3): his speech began
      // while Michael was audible, and a question, a directive or an answer to
      // an offer is never echo — unless it is a long stretch of her own words, in her order.
      const one =
        share >= ECHO_SHARE &&
        heardDuringPlayout(voiceStreamId, args.utteranceStartedAt) &&
        (echoProtection(args.transcript, lastVoiceAgentLine(voiceStreamId)) === null || isVerbatimEcho(args.transcript, played));
      if (one || old) console.log(formatEchoVerdict(voiceStreamId, "intake", one, old, share, echoWords(args.transcript).length));
      return one;
    },
    echo: (args) => {
      console.log(`[voice-turn] ${voiceStreamId} ECHO dropped words=${args.transcript.split(/\s+/).length}`);
      args.transport.event({ type: "voice-ack", voiceStreamId, bot: args.botName, echo: true });
    },
    answers: (args) => {
      if (callAsks.get(voiceStreamId)?.hear(args.transcript, args.utteranceStartedAt, args.unsure) !== "taken") return false;
      // Nothing that began on his first words may answer them as well.
      abortSpeculativeTurn(voiceStreamId, "user_bargein");
      callGateDrafts.get(voiceStreamId)?.drop();
      args.transport.event({ type: "voice-ack", voiceStreamId, bot: args.botName });
      return true;
    },
    decide: (args, signal) => {
      const gate = callAckGates.get(voiceStreamId);
      if (!gate || !silentAcksEnabled(args.botName)) return null;
      return decideAck({
        heard: args.transcript,
        lastAgentLine: lastVoiceAgentLine(voiceStreamId),
        ask: gate.ask,
        names: { agent: agentDisplayName(args.botName), user: args.user.name },
        signal,
      }).then((d) => {
        if (!d.silent && d.reason.startsWith("model")) console.log(`[ack-gate] ${voiceStreamId} TURN (${d.reason}) ${d.ms}ms`);
        return d;
      });
    },
    silent: (args, d) => {
      console.log(`[ack-gate] ${voiceStreamId} SILENT ack words=${args.transcript.split(/\s+/).length} (${d.reason}) ${d.ms}ms`);
      // Informational for the client (unknown types are ignored); the call
      // stays where it was — listening, or waiting on work in flight.
      args.transport.event({ type: "voice-ack", voiceStreamId, bot: args.botName });
      logTurn({
        turn_id: voiceStreamId,
        user: args.user.userId,
        ts: new Date().toISOString(),
        final_text: args.transcript,
        audio_route: args.audioRoute,
        spec_invoked: false,
        spec_committed: false,
        spec_aborted: false,
        silent_ack: true,
        ack_gate_ms: d.ms,
      });
    },
    log: (line) => console.log(`[voice-turn] ${voiceStreamId} ${line}`),
  });
  callTurnIntakes.set(voiceStreamId, intake);
  return intake;
}

setVoiceTurnHandler((args) => turnIntakeFor(args.voiceStreamId).submit(args));

function handleVoiceTurn(
  args: VoiceTurnArgs,
  /** Time already spent deciding it was not an ack — counted in its latency. */
  ackGateMs: number,
  /**
   * `submit` (default) supersedes a running turn, as always. `queue` is an
   * addition said into running work, delivered after it. `classified` skips
   * the work gate — this utterance was already judged (his "yes" to the ask).
   * `approved`: nothing was said; the turn is for what he approved on the screen (app-next/take-up.ts).
   */
  how: { mode?: "submit" | "queue"; classified?: boolean; approved?: AskRecord } = {},
): void {
  const { botName, transcript: heardText, voiceStreamId, transport, user, audioRoute, voiceStartedAt, screenFrame, drops = [], speechEndedAt = null } = args;
  /** What this turn answers: what he just said, or — merged — the whole thought. */
  let said = heardText;
  const instance = instances.find((i) => i.config.name === botName);
  if (!instance) {
    console.warn(`[voice-turn] unknown bot: ${botName}`);
    return;
  }
  const mode = how.mode ?? "submit";
  const book = turnBookFor(voiceStreamId);
  let turnId = `turn:${++voiceTurnSeq}`;

  /* ── Turn-taking (voice/turn-taking.ts): what this does to the turn running ──
     barge  a barge-in was just confirmed against it → supersede, never the gate
     merge  the rest of the thought he paused in (≤8 s, no tool yet) → one turn
     talk   the running turn is a reply, not real work → supersede
     gate   real work → the work gate below
     A drop is always a real turn (he put something in front of Michael on
     purpose) and supersedes, as before.                                     */
  let pieces = 1;
  let turnNote = "";
  let route: ReturnType<TurnBook["route"]> = { kind: "idle" };
  if (mode === "submit" && !how.classified && !drops.length && said) {
    route = book.route(turnsInFlight(voiceStreamId) > 0);
    if (route.kind !== "idle") console.log(formatRoute(voiceStreamId, route));
    if (route.kind === "merge") {
      said = joinPieces(route.prior.transcript, said);
      pieces = route.prior.pieces + 1;
      turnNote = MERGE_NOTE;
      transport.event({ type: "voice-gate", voiceStreamId, bot: botName, verdict: "merged", text: heardText });
    } else if (route.kind === "barge") {
      turnNote = BARGE_NOTE;
    } else if (route.kind === "talk" && route.spokenLines > 0) {
      turnNote = BARGE_NOTE;
    }
    // He cut the last reply off — while it was generating or long after: the
    // model hears how far he got, not just that he cut in.
    const cuts = callCuts.get(voiceStreamId);
    if (route.kind === "merge" || route.kind === "gate") cuts?.dropNote();
    else {
      const heard = cuts?.takeHeard(cutNoteMs());
      if (heard != null) turnNote = bargeNote(heard);
    }
  }

  /* ── The work gate (voice/work-gate.ts): a remark does not abort work ──
     Only for REAL work now (turn-taking.ts): an addressed utterance that is
     not an ack is classified before it can touch the turn gate.             */
  if (route.kind === "gate") {
    const verdict = classifyWhileWorking(said, botName);
    console.log(`[gate] ${voiceStreamId} ${verdict} while working words=${said.split(/\s+/).length}`);
    if (verdict !== "stop") transport.event({ type: "voice-gate", voiceStreamId, bot: botName, verdict, text: said });
    if (verdict === "status") {
      const beat = describeWork(voiceStreamId);
      const line = statusLine(beat ?? { sinceMs: 0, tools: 0, lastWork: null });
      sayOnCall(voiceStreamId, botName, transport, line);
      return;
    }
    if (queuesWhileWorking(verdict)) {
      // Queued, never asked back: a listener's sound, rotated.
      handleVoiceTurn(args, ackGateMs, { mode: "queue" });
      const sound = backchannel(lastBackchannels.get(voiceStreamId) ?? null);
      lastBackchannels.set(voiceStreamId, sound);
      sayOnCall(voiceStreamId, botName, transport, sound);
      return;
    }
    // stop: supersede, as today — straight through to the gate below. What he approved and it had begun is off with it.
    appNext.takeUp.stop(voiceStreamId);
  }

  // The barge-in ledger (talker build): every turn he starts — a wordless drop too — carries every word he
  // said since the last reply he heard in full; a queued remark waits in it. `covers` is what this turn's reply answers.
  let covers: number[] = [];
  if (bargeCarryOn() && (heardText || (mode === "submit" && drops.length))) {
    let trimmed = 0;
    if (mode === "queue") ({ covers, trimmed } = book.note(heardText));
    else {
      // A merge onto a turn whose words are not in the ledger (a drop he said nothing with) keeps them first.
      const prior = route.kind === "merge" ? route.prior : null;
      const c = book.carry(heardText, { lead: prior && !prior.covers.length ? prior.transcript : "", held: prior?.covers });
      ({ covers, trimmed } = c);
      said = c.text;
      if (c.carried) {
        turnNote = turnNote && turnNote !== BARGE_NOTE ? `${CARRY_NOTE} ${turnNote}` : CARRY_NOTE;
        console.log(`[turn] ${voiceStreamId} carry route=${route.kind} pieces=${c.covers.length} words=${said.split(/\s+/).length}`);
      }
    }
    if (trimmed) console.warn(`[turn] ${voiceStreamId} unanswered over the bound: oldest ${trimmed} piece(s) dropped`);
  }

  const finalAt = Date.now() - ackGateMs;
  // Part six: what he dropped in rides this turn. `transcript` (what the
  // front voice, logs and speculation read) names the drop when he said
  // nothing; the model's message spells the drop out.
  const transcript = said || (drops.length ? dropSummary(drops) : said);
  // "Look at my screen" (voice/screen-watch.ts). A record-mode review carries
  // its clip. Otherwise, while sharing, the frames on screen while he said
  // this — a merged turn's from where its first piece began — aligned to his
  // words (every turn by default; CALL_SCREEN_FRAMES=ask limits it to turns
  // that ask to look). CALL_SCREEN_WATCH=off: the latest frame, as before.
  let screenPick: WatchPick | null = args.screenReview ?? null;
  if (!screenPick && args.takeScreen) {
    const pick = args.takeScreen(route.kind === "merge");
    if (pick && (framePolicy() === "every" || asksToLook(said))) screenPick = pick;
  }
  const turnFrame =
    !screenPick && !args.takeScreen && !args.screenReview && screenFrame && (framePolicy() === "every" || asksToLook(said)) ? screenFrame : null;
  const screenImages: ScreenFrame[] = screenPick ? screenPick.frames : turnFrame ? [turnFrame] : [];
  if (screenPick) console.log(formatPick(voiceStreamId, screenPick, args.screenReview ? "recording" : "turn"));
  if (turnFrame) {
    console.log(
      `[voice-screen] ${voiceStreamId} frame attached ${turnFrame.width}x${turnFrame.height} ` +
        `${Math.round(turnFrame.data.length / 1024)} kB ~${estimateImageTokens(turnFrame.width, turnFrame.height)} tokens ` +
        `age=${Date.now() - turnFrame.capturedAt}ms`,
    );
  }
  // A door broke mid-reply and the mouth could not re-say it: he is told what reached the owner (voice/mouth.ts).
  const doorNote = mouthFor(voiceStreamId)?.takeDoorNote() ?? null;
  const agentMessage =
    (drops.length ? dropMessage(said, drops, user.name) : said) +
    (screenPick?.note ? `\n\n${screenPick.note}` : "") +
    (mode === "queue" && !how.approved ? `\n\n${QUEUED_NOTE}` : turnNote ? `\n\n${turnNote}` : "") +
    (doorNote ? `\n\n${doorNote}` : "");
  // This turn's record for turn-taking: a dispatched turn supersedes what ran,
  // so it is the running one from now; a queued turn becomes it when it starts.
  let rt: RunningTurn | null = mode === "submit" ? book.begin(transcript, finalAt, pieces, covers) : null;
  const dropImages = drops.flatMap((d) => (d.kind === "image" ? [d.frame] : []));
  const spec = getSpeculativeTurn(voiceStreamId);
  const distance = spec ? normalizedLevenshtein(spec.interimText, transcript) : undefined;
  const baseLog = {
    turn_id: voiceStreamId,
    user: user.userId,
    ts: new Date().toISOString(),
    // Telemetry must name the model that actually answered, not the agent's
    // text model — otherwise a voice latency read is attributed to the wrong
    // model the moment these two differ.
    model: voiceTurnInvokeOptions(instance.config, user, voiceStreamId).model,
    effort: instance.config.voiceModeEffort,
    final_text: transcript,
    audio_route: audioRoute,
    stt_final_ms: finalAt - voiceStartedAt,
    ...(screenImages.length
      ? {
          screen_frames: screenImages.length,
          screen_tokens: screenPick?.tokens ?? screenImages.reduce((n, f) => n + estimateImageTokens(f.width, f.height), 0),
          screen_usd: screenPick ? Number(screenPick.usd.toFixed(4)) : undefined,
          screen_kind: args.screenReview ? "recording" : "turn",
        }
      : {}),
  };
  if (!how.approved) transport.event({ type: "voice-thinking", voiceStreamId, bot: botName });
  // What this surface adds to every turn (the phone: its rules, its denials).
  const hints = transport.turnHints?.() ?? null;

  /* ── One spoken turn over the call's Cartesia socket ──────────────────
     Owns the per-turn context: forwards PCM frames and word timings to the
     client as they arrive, accumulates the same PCM for the durable record,
     and resolves when synthesis finishes.

     Handlers are re-bound per turn rather than per socket. That is safe
     because the turn gate guarantees one turn at a time, and every callback
     re-checks the context id anyway — a frame from a cancelled turn is
     dropped, not spoken over the live one.                                */
  interface SpokenTurn {
    /** Feed generated text. Buffers to a clause before synthesizing. */
    push(text: string): void;
    /**
     * An assistant message just ended (the agent moved on to a tool call).
     * Whatever it wrote is complete: speak it now, as its own sentence.
     */
    boundary(): void;
    /** No more text — flush the tail and close the context; held, after the release (resolves then). */
    finish(): Promise<void>;
    /**
     * A working turn's own check-in line (voice/turn-liveness.ts): shown and
     * spoken as part of this reply, and recorded so the echo guard knows the
     * voice said it. Bypasses the sentence feed — it is already a sentence.
     * `ask`: the line is that question.
     */
    say(text: string, ask?: number): void;
    /** Resolves with the full PCM once synthesis ends (or is cut). */
    done: Promise<Buffer>;
    /** Synthesis latency: context open → first audio byte. */
    ttfbMs(): number;
    /** Absolute ms timestamp of the ANSWER's first audio, or 0 if none arrived. */
    firstAudioAt(): number;
    /** Characters actually sent to synthesis — the billing figure. */
    chars(): number;
    /** Characters shown as work lines and kept OUT of synthesis. */
    workChars(): number;
    /** The model that spoke each sentence (HTTP path), else the call's model. */
    models(): string[];
    /** This turn's downlink — the filler and the answer, in order. */
    seq: TurnAudioSequencer;
    /**
     * CALL_TALKER: say and show nothing of the reply until `ready` (the talker's
     * line decided and all of its audio here), then drop each sentence the
     * check `dropFor` gives says was already said (voice/restate.ts); none
     * when the talker said nothing. `unheard`: a line the reply was told he
     * heard that never played, said first.
     */
    holdUntil(ready: Promise<unknown>, dropFor: () => ((sentence: string) => boolean) | null, unheard?: () => string | null): void;
    provider: string;
    /**
     * The turn will say nothing more (the fast voice's reply was the whole
     * answer): tell the listener synthesis is over, once, whether or not the
     * voice ever reports done for an empty turn.
     */
    closeDownlink(): void;
  }

  /** What he approved on the screen that this turn carries on (app-next/take-up.ts), how that went, and what was said of it. */
  let approvals: AskRecord[] = [];
  let carried: { how: "done" | "cut" | "failed"; said: string } = { how: "cut", said: "" };
  /** This turn's liveness toward the listener, while it runs (voice/turn-liveness.ts). */
  let live: WorkingTurn | null = null;
  /** The spoken turn in progress, for the check-in line; null on the degraded path. */
  let currentSpoken: SpokenTurn | null = null;
  /** The fast gate's verdict this turn, for the logs. */
  let gateSeen: import("./voice/front-gate.js").GateVerdict | null = null;
  /** The fast voice's reply that was the whole answer (front-gate.ts "full"); the main turn was cancelled for it. */
  let fastTook: string | null = null;
  /** Where the talker's line sits in the call record (CALL_TALKER), -1 until it went on air. */
  let quickAt = -1;
  /** Its key in the call's quick-line history (the repeat check's input): its record slot, so a barge-in trims both. */
  let quickKey: number | null = null;
  /** This turn's work ask (voice/work-ask.ts) and repeat check (voice/restate.ts): sentences dropped, how long the reply waited for the talker's line, check time. */
  const restate = { dropped: [] as string[], heldMs: 0, checkMs: 0, work: null as WorkAsk };
  /** The cold path's main-turn controller, so a full reply can cancel it. */
  let mainController: AbortController | null = null;
  /** The hold line this turn said, and when (ms after the final), if one played (voice/hold-line.ts). */
  let holdPlayed: { text: string; atMs: number } | null = null;
  /**
   * An earlier piece of this thought already played its holding sound (voice
   * step 5, answer-ladder.ts): this turn plays none, and the main answer's
   * own stall is not said either. Read once, as the turn is dispatched.
   */
  const thoughtHeld = mode === "submit" && holdOncePerThought() && book.thoughtHeld(holdThoughtMs());
  if (thoughtHeld) console.log(`[ladder] ${voiceStreamId} the thought already had its holding sound — none this turn`);
  /** The turn's arbiter, once it exists (runCold): the answer's feed asks it whether a bridge is waiting. */
  let turnLadder: AnswerLadder | null = null;
  /** The bridge this turn said, if one played (voice step 6): the answer's own bare beat after it is not said. */
  let bridgeSaid: string | null = null;

  const beginSpokenTurn = (): SpokenTurn | null => {
    const tts = voiceTtsStreams.get(voiceStreamId);
    if (!tts?.ready) return null;

    let contextId = tts.beginTurn();
    let gen = nextSpeechGen(voiceStreamId);
    /** Cancelled, or a newer turn has the voice: this one is over. */
    const stale = (): boolean => callSpeechGen.get(voiceStreamId) !== gen;
    const openedAt = Date.now();
    const frames: Buffer[] = [];
    // Everything this turn says goes out through ONE sequencer, so a filler
    // and the answer can never overlap (voice/turn-audio.ts).
    // On the call's playout clock, so the echo filter knows when he was audible (B2).
    const newSequencer = () => new TurnAudioSequencer(
      // This turn's lane of the call's one mouth (voice/mouth.ts), on the call's playout clock.
      transport.audioOut({ voiceStreamId, bot: botName, turnId, priority: "turn", label: "turn" }),
      tts.sampleRate,
      Date.now,
      {
        ...fillerOptions(),
        // A filler already playing when the answer arrived ends at its next word break.
        onFillerCut: (sent, total) =>
          console.log(`[front-voice] ${voiceStreamId} cut at ${sent.toFixed(2)}s of ${total.toFixed(2)}s — the answer was ready`),
        // The talker's line is a reply: in the record, marked, before the full reply that follows it.
        onQuick: (q) => {
          // Sent again with exact timings, or cut: the same record line, corrected.
          const text = q.cut ? keptText(q.text) : q.text;
          if (quickAt >= 0) trimVoiceAgentTurn(voiceStreamId, quickAt, text);
          else quickAt = recordVoiceAgentTurn(voiceStreamId, text, true);
          if (quickAt >= 0) callCutsFor(voiceStreamId).quick(seq, quickAt, q.words);
          quickKey ??= quickAt >= 0 ? quickAt : --quickNoSlot;
          const said = callQuickSaid.get(voiceStreamId) ?? new QuickHistory();
          said.said(quickKey, q.text);
          callQuickSaid.set(voiceStreamId, said);
        },
        // Queued: its place in the record now, before the full reply; its words once it plays.
        onQuickQueued: () => {
          if (quickAt < 0) quickAt = reserveVoiceAgentTurn(voiceStreamId, true);
        },
      },
    );
    let seq = newSequencer();
    // The last spoken turn of the call, for a barge-in that lands after it
    // finished generating: what he heard is read off its words.
    callCutsFor(voiceStreamId).spoken(seq);
    // The turn before this one says nothing more, filler included.
    callSequencers.get(voiceStreamId)?.stopFiller();
    callSequencers.set(voiceStreamId, seq);
    // Re-emissions, sentence buffering, message boundaries and the spoken/work
    // split — see its docs. On a call with a live voice the SCREEN is fed from
    // here too (not from raw tokens), so each line shows exactly once and in
    // its kind: spoken lines as the reply, work lines as "not spoken".
    /** The answer has said something real: stalls after that are part of it, not holding sounds. */
    let spokeSubstance = false;
    /** The answer's own stall was this turn's holding sound (nothing played before it). */
    let saidStall = false;
    const feed = new SpokenTextFeed(
      (piece, why) => {
        // After "One sec." or the fast line, a stall before the answer says anything real would
        // be a second holding sound on this turn — the opener, and one after a tool
        // call alike (Codex, step 4): shown, not said (voice/answer-ladder.ts).
        if (!spokeSubstance && dropSecondStall() && isBareStall(piece)) {
          // A bridge waiting for the answer is this turn's holding sound too (voice step 6): the stall would jump it.
          if (seq.filler || saidStall || thoughtHeld || turnLadder?.bridgePending) {
            console.log(`[ladder] ${voiceStreamId} a stall before the answer is not said (a holding sound already played)`);
            return;
          }
          saidStall = true;
          // The answer opens with its own holding sound: a bridge not yet on air must not stack on it (Codex, step 6).
          turnLadder?.answerOpened("stall");
        } else if (!spokeSubstance && bridgeSaid && dropSecondStall() && isBareBeat(piece)) {
          console.log(`[ladder] ${voiceStreamId} the answer's own beat is not said (the bridge gave it)`);
          return;
        } else {
          // The answer opens with a bare beat of its own ("Good question."): no bridge before it either (Codex, step 6).
          if (!spokeSubstance && !bridgeSaid && isBareBeat(piece)) turnLadder?.answerOpened("beat");
          spokeSubstance = true;
        }
        // The answer's first sentence is in the voice's hands: a filler that
        // has not started yet would only make it wait (turn-audio.ts).
        seq.answerReady();
        seq.handed(piece);
        tts.speakPiece(piece, why);
      },
      (kind, text) => {
        if (kind === "work") {
          workChars += text.length;
          live?.note("work", text);
          transport.event({ type: "voice-work", voiceStreamId, bot: botName, text, voiceCall: voiceStreamId });
          return;
        }
        // A reply line handed to the voice: this turn is talking, not working (turn-taking.ts).
        if (rt) rt.spokenLines++;
        transport.event({
          type: "stream-chunk",
          streamId: voiceStreamId,
          botName,
          userId: user.userId,
          chunk: text,
          voiceCall: voiceStreamId,
          turn: turnId,
        });
      },
    );
    let workChars = 0;
    let ttfb = 0;
    let firstAudio = 0;
    let settled = false;
    let downlinkClosed = false;
    let resolveDone!: (pcm: Buffer) => void;
    const done = new Promise<Buffer>((r) => (resolveDone = r));
    const settle = (): void => {
      if (settled) return;
      settled = true;
      resolveDone(Buffer.concat(frames));
    };
    tts.on({
      onAudio: (pcm, ctx) => {
        if (ctx !== contextId) return;
        live?.note("audio");
        if (!firstAudio) {
          firstAudio = Date.now();
          ttfb = firstAudio - openedAt;
          // He is being answered: the thought's holding sound is spent (answer-ladder.ts).
          book.answered();
        }
        frames.push(pcm);
        seq.answerAudio(pcm);
      },
      onTimestamps: (wt, ctx) => {
        if (ctx !== contextId) return;
        seq.answerWords(wt);
      },
      onUntimedText: (text, ctx) => {
        if (ctx === contextId) seq.answerUntimed(text);
      },
      onDone: (ctx) => {
        if (ctx !== contextId) return;
        if (!downlinkClosed) {
          downlinkClosed = true;
          seq.answerDone();
        }
        settle();
      },
      onError: (err) => {
        console.warn(`[voice-tts] ${voiceStreamId}:`, err.message);
        if (err.name === "TtsVoiceLost") {
          // B3: both voices failed mid-answer. Its words are already on
          // screen; say so there rather than leave the call quietly short.
          // Not a voice-error: that would cut the audio still playing.
          transport.event({
            type: "voice-work",
            voiceStreamId,
            bot: botName,
            text: "(My voice dropped for the rest of that answer. It's all on screen.)",
            voiceCall: voiceStreamId,
          });
        }
        settle();
      },
    });

    /** While held: when the reply's first text started waiting (the added latency is measured from here). */
    let heldSince: number | null = null;
    let holding = false;
    const turn: SpokenTurn = {
      push(text) {
        if (holding) heldSince ??= Date.now();
        feed.push(text);
      },
      holdUntil(ready, dropFor, unheard) {
        holding = true;
        feed.hold();
        void ready.then(() => {
          holding = false;
          restate.heldMs = heldSince === null ? 0 : Date.now() - heldSince;
          if (stale()) {
            // Cut (or the next turn has begun) while it waited: what it held is never said or shown.
            console.log(`[restate] ${voiceStreamId} reply dropped while held (cut)`);
            feed.cancel();
            return;
          }
          console.log(`[restate] ${voiceStreamId} reply released, held ${restate.heldMs}ms`);
          const drop = dropFor();
          const first = unheard?.() ?? null;
          if (first) console.log(`[restate] ${voiceStreamId} the talker's line never played: the reply says it first`);
          feed.release(drop, first);
        });
      },
      boundary() {
        feed.boundary();
      },
      say(text, ask) {
        if (settled) return;
        if (ask !== undefined) seq.ask(ask, text);
        else seq.handed(text);
        transport.event({
          type: "stream-chunk",
          streamId: voiceStreamId,
          botName,
          userId: user.userId,
          chunk: `${text} `,
          voiceCall: voiceStreamId,
          turn: turnId,
        });
        tts.speakPiece(text, "checkin");
        recordVoiceAgentTurn(voiceStreamId, text);
      },
      finish() {
        // Held (CALL_TALKER): the voice's turn ends after the held text has gone to it, never before.
        return feed.finish(() => {
          // A later turn may own the voice by now: ending "this" turn would end that one.
          if (!stale()) tts.endTurn();
          // A barged-in turn is cancelled, so `done` would never arrive and the
          // durable record would never be written. Bound the wait so whatever
          // was actually spoken still reaches the thread.
          setTimeout(settle, SYNTH_SETTLE_TIMEOUT_MS).unref();
        });
      },
      done,
      ttfbMs: () => ttfb,
      firstAudioAt: () => firstAudio,
      chars: () => tts.charsSent,
      workChars: () => workChars,
      models: () => (tts.lastTurnModels?.length ? tts.lastTurnModels.filter(Boolean) : [tts.activeModel]),
      get seq() {
        return seq;
      },
      provider: tts.provider,
      closeDownlink() {
        if (downlinkClosed) return;
        downlinkClosed = true;
        // End the voice's turn WITHOUT flushing the sentence feed: a half
        // sentence the cancelled answer had buffered must never be spoken.
        // (No text reached the voice — the full reply only plays while the
        // answer has handed it nothing.) This also stops the HTTP voice's
        // keep-warm timer for the turn.
        tts.endTurn();
        seq.answerDone();
        settle();
      },
    };
    currentSpoken = turn;
    // Only its voice was cut, over a question it waits on (voice/spoken-ask.ts): the rest of this turn is said on a line of its own.
    callVoiceAgain.set(voiceStreamId, () => {
      if (settled || currentSpoken !== turn) return;
      turnId = `turn:${++voiceTurnSeq}`;
      contextId = tts.beginTurn();
      gen = nextSpeechGen(voiceStreamId);
      seq = newSequencer();
      callCutsFor(voiceStreamId).spoken(seq);
      callSequencers.set(voiceStreamId, seq);
    });
    return turn;
  };

  /**
   * The front voice for this turn (voice/front-voice.ts): a fresh line
   * reacting to what he said, spoken only if the answer is still silent at
   * the deadline. Runs beside the answer and never delays it.
   */
  const startFrontVoice = (
    spoken: SpokenTurn | null,
    /** A full reply may BE the answer (the cold path); false where the answer is already complete. */
    mayAnswer = false,
    /** The turn's arbiter (voice/answer-ladder.ts): hears the gate's claim, admits its line. */
    ladder?: AnswerLadder,
  ): { controller: AbortController; result: Promise<FrontVoiceTurnResult>; mainGo?: Promise<string | null> } | null => {
    const call = callFrontVoices.get(voiceStreamId);
    // The draft is this turn's or nobody's: taken (or dropped) whether or not the gate is used.
    const draft: GateDraft | null = callGateDrafts.get(voiceStreamId)?.take(transcript) ?? null;
    if (!spoken || !call || (!call.gate && !call.fv)) {
      draft?.cancel();
      return null;
    }
    const controller = new AbortController();
    activeFrontVoice.get(voiceStreamId)?.abort();
    activeFrontVoice.set(voiceStreamId, controller);
    const userKey = `${botName}:${user.userId}`;
    const provider = spoken.provider as CallTtsProvider;
    let line: Promise<GateLine | { line: string | null; reason?: string }>;
    /** The talker's verdict (CALL_TALKER), for when the main brain may start (below). */
    let talkerVerdict: Promise<GateVerdict> | null = null;
    if (call.gate) {
      const g = call.gate;
      const claim = (c: GateClaim): void => {
        if (!controller.signal.aborted) ladder?.claimTurn(c);
      };
      // The gate is asked (or its draft still out): the hold waits a moment for its first word.
      if (!draft?.settled && !draft?.claim) ladder?.asking(draft ? draft.startedAt : Date.now());
      let verdict: ReturnType<typeof frontGateFor>;
      if (draft) {
        // Drafted while he talked (voice/gate-draft.ts): often decided already.
        controller.signal.addEventListener("abort", () => draft.cancel(), { once: true });
        draft.onClaim(claim);
        verdict = draft.verdict.then((v) => ({ ...v, reason: `${v.reason},draft`, ms: Math.max(0, v.ms - (finalAt - draft.startedAt)) }));
      } else {
        // The call so far, without the line being answered (the gate gets that on its own) — as the ElevenLabs call does.
        const recentCall = recentVoiceLines(voiceStreamId, g.talker ? 13 : 7).slice(0, -1);
        verdict = g.talker
          ? talkerVerdictFor(voiceStreamId, botName, user, g, g.askEach, transcript, recentCall, controller.signal, claim)
          : frontGateFor(g.ask, userKey, transcript, recentCall, controller.signal, Date.now, g.persona, g.askEach, {
              onClaim: claim,
              clock: gateClockFor(user.userId),
              language: nonEnglishLanguageName(user.userId),
              bridge: g.bridge,
            });
      }
      if (g.talker) {
        talkerVerdict = verdict;
        restate.work = workAsk(transcript);
      }
      line = gateLine(verdict, mayAnswer).then((r) => {
        // The line that won may be another lane's kind than the first tag streamed: the claim follows the line (Codex, step 6).
        if (r.line && !r.answer && !controller.signal.aborted) ladder?.claimTurn(r.bridge ? "bridge" : "filler");
        if (r.verdict) {
          gateSeen = r.verdict;
          console.log(`[front-gate] ${voiceStreamId} ${r.verdict.kind} reason=${r.verdict.reason} ${r.verdict.ms}ms`);
        }
        return r;
      });
    } else {
      draft?.cancel();
      line = frontLineFor(call.fv!.generate, userKey, transcript, controller.signal, Date.now, call.fv!.persona);
    }
    const result = runFrontVoiceTurn({
      seq: spoken.seq,
      line,
      // The line IS the answer: the main turn stops before it says a word (front-gate.ts "full").
      onPlayed: (said, answer, bridge) => {
        // A WORK line or a bridge is this thought's holding sound; a FULL answers it (answer-ladder.ts).
        if (!answer) {
          if (bridge) bridgeSaid = said;
          book.held();
          return;
        }
        book.answered();
        fastTook = said;
        // The talker's answer opens the turn; the main brain still takes it and says only what is new.
        if (!call.gate?.talker) mainController?.abort(FRONT_FULL);
      },
      // Same model the answer is speaking on, read per turn: if the socket
      // refused the configured one mid-call, the filler follows the fallback.
      render: (text) => renderFillerPcm(instance.config, provider, text, voiceTtsStreams.get(voiceStreamId)?.activeModel),
      // Streamed: the line's first word plays without waiting for the rest (voice-speed). CALL_FILLER_STREAM=off = whole renders.
      ...(callFillerStreamOn()
        ? {
            stream: (text: string, onPcm: (pcm: Buffer) => void, signal: AbortSignal, onWords?: (wt: WordTimestamps) => void) =>
              streamFillerPcm(instance.config, provider, text, voiceTtsStreams.get(voiceStreamId)?.activeModel, onPcm, signal, onWords),
          }
        : {}),
      // With the arbiter, a line plays the moment it is ready and admitted (a WORK line means the answer is 10 s+ away).
      deadlineMs: ladder ? 0 : frontVoiceDeadlineMs(),
      signal: controller.signal,
      startedAt: finalAt,
      ...(ladder ? { ladder } : {}),
      quick: call.gate?.talker === true,
    }).then((r) => {
      // A full reply is an answer, not a holding line: it does not go on the do-not-repeat list.
      if (r.played && !r.answer) rememberFrontLine(userKey, r.played);
      console.log(
        `[front-voice] ${voiceStreamId} ${r.played ? `${r.answer ? "answered" : "played"} at ${r.playedAtMs}ms` : `skipped (${r.skipped})`}` +
          (r.lineMs !== undefined ? ` line=${r.lineMs}ms` : ""),
      );
      return r;
    });
    /**
     * The talker never swallows a turn: the main brain takes
     * every one. It waits for the talker's verdict so it starts with the line
     * he is hearing (bounded by CALL_TALKER_MAIN_WAIT_MS), except on an
     * explicit, complete work ask: that work starts at once, and its reply is
     * held and checked against the line instead (runCold).
     */
    const mainGo = talkerVerdict
      ? restate.work === "start"
        ? Promise.resolve(null)
        : Promise.race([
            talkerVerdict.then((v) => (v.kind === "silent" ? null : v.line), () => null),
            new Promise<null>((r) => setTimeout(() => r(null), talkerMainWaitMs()).unref()),
          ])
      : undefined;
    return { controller, result, mainGo };
  };

  const finishFrontVoice = async (
    front: ReturnType<typeof startFrontVoice>,
  ): Promise<FrontVoiceTurnResult | null> => {
    if (!front) return null;
    // The answer is fully synthesized: a filler that has not played by now
    // never will. Stop waiting on it.
    front.controller.abort();
    if (activeFrontVoice.get(voiceStreamId) === front.controller) activeFrontVoice.delete(voiceStreamId);
    return front.result;
  };

  const frontLog = (r: FrontVoiceTurnResult | null, spoken: SpokenTurn | null) => ({
    tts_provider: spoken?.provider,
    // Part five: what was shown as work lines and never synthesized.
    tts_chars: spoken?.chars(),
    work_chars: spoken?.workChars(),
    front_voice_line: r?.played ?? null,
    front_voice_skipped: r && !r.played ? r.skipped ?? null : null,
    front_voice_line_ms: r?.lineMs,
    front_voice_played_ms: r?.playedAtMs,
    any_first_audio_ms: spoken?.seq.firstAudioAt ? spoken.seq.firstAudioAt - finalAt : undefined,
    ...firstSound(spoken),
    // CALL_TALKER: the work ask and the repeat check (voice/work-ask.ts, voice/restate.ts).
    ...(callFrontVoices.get(voiceStreamId)?.gate?.talker
      ? { work_ask: restate.work, restate_dropped: restate.dropped.length, restate_held_ms: restate.heldMs, restate_check_ms: Math.round(restate.checkMs * 100) / 100 }
      : {}),
  });

  /**
   * Step 0's clock (voice-speed): his speech ended → the first sound of any
   * kind this turn sent toward him, per door. One line per turn, and the same
   * numbers in the turn log. The end is the first end-of-speech signal, so it
   * runs late by that signal's silence window (the report states it).
   */
  const firstSound = (spoken: SpokenTurn | null) => {
    const first = spoken?.seq.firstAudioAt ?? 0;
    const fromEnd = first && speechEndedAt ? first - speechEndedAt : undefined;
    const fromFinal = first ? first - finalAt : undefined;
    // The hold first: "One sec." then the fast answer is a hold turn by its first sound.
    const by = !first
      ? "none"
      : spoken!.seq.answerFirstAudioAt === first
        ? "answer"
        : holdPlayed
          ? "hold"
          : fastTook !== null
            ? "front-full"
            : bridgeSaid !== null
              ? "bridge"
              : "front-line";
    // A bridge's seam (voice step 6): silence on his side between its last word and the answer's first (0 = straight on).
    const answerAt = spoken?.seq.answerFirstAudioAt ?? 0;
    const bridgeGap = by === "bridge" && answerAt ? Math.max(0, Math.round(answerAt - first - (spoken!.seq.filler?.seconds ?? 0) * 1000)) : undefined;
    console.log(
      `[first-sound] ${new Date().toISOString()} ${voiceStreamId} door=${transport.kind} by=${by}` +
        ` speech-end+${fromEnd ?? "?"}ms final+${fromFinal ?? "?"}ms` +
        (gateSeen ? ` gate=${gateSeen.kind}/${gateSeen.ms}ms` : "") +
        (bridgeGap !== undefined ? ` bridge-gap=${bridgeGap}ms` : ""),
    );
    return {
      door: transport.kind,
      first_sound_by: by,
      hold_line_ms: holdPlayed?.atMs,
      speech_end_to_first_audio_ms: fromEnd,
      front_gate: gateSeen?.kind,
      front_gate_reason: gateSeen?.reason,
      front_gate_ms: gateSeen?.ms,
    };
  };

  const deliver = async (
    result: Awaited<ReturnType<typeof invokeAgent>>,
    spoken: SpokenTurn | null,
  ): Promise<void> => {
    // The agent's half of the server's own call record.
    //
    // A voice reply is no longer written to the thread as a message at all —
    // the call's transcript IS its record — so this is the only place the
    // agent's words are captured for the card the server writes when the
    // client cannot report one.
    // Work lines (part five) were shown, not said; the record marks them.
    // Files and bills the agent handed over on the call land in the chat / the
    // Bills tab of the caller, exactly as in text (chat-files/sentinel.ts).
    result.response = takeSentinelFiles(result.response, { userId: user.userId, admin: user.admin, bot: botName, may: (result as { may?: LineOpts["may"] }).may });
    // Cut off before it got here (a barge-in mid-generation that did not
    // abort in time): the record already holds what he heard, and keeps it.
    const cuts = callCutsFor(voiceStreamId);
    // What was said and shown: without the sentences dropped as already said by the talker (voice/restate.ts).
    const kept = restate.dropped.reduce((text, d) => text.replace(d, ""), result.response).replace(/[ \t]{2,}/g, " ");
    if (!kept.trim()) {
      // It said nothing new (the talker had said it all): nothing to record, and the last report stands.
    } else if (cuts.mayRecordFull(spoken?.seq ?? null)) {
      const at = recordVoiceAgentTurn(voiceStreamId, kept.replace(/^(\s*)» ?/gm, "$1(on screen) "));
      cuts.recorded(spoken?.seq ?? null, at);
      callThinkerLast.set(voiceStreamId, at);
    } else {
      // Cut before it was recorded: what he heard is already in the call so far; no "last report" to trust.
      callThinkerLast.delete(voiceStreamId);
    }

    try {
      if (spoken) {
        // The live path already spoke this turn frame by frame. Voice-mode
        // replies stay in the call transcript, so there is no chat message or
        // durable voice-note artifact to upsert here.
        await spoken.done;
      } else {
        // DEGRADED PATH — availability, not design.
        //
        // Reached only when the call has no usable Cartesia socket (handshake
        // failed, or it dropped mid-call). The streamed downlink is the one
        // designed experience; this exists so a third-party blip costs the
        // user audio quality rather than the reply itself. It is logged loudly
        // because a call quietly served this way looks like a latency
        // regression with no cause.
        console.warn(
          `[voice-turn] ${voiceStreamId}: no TTS stream — falling back to blob synthesis`,
        );
        if (transport.kind === "phone") {
          // The phone cannot play a file: it says the reply itself, in the
          // call's voice and spoken lines only (phone/stream.ts). Synthesizing
          // a blob here too would pay for the same words twice.
          transport.event({ type: "voice-tts", voiceStreamId, bot: botName, audioBase64: "", mimeType: "", text: result.response });
          return;
        }
        let audioBuffer: Buffer | null = null;
        let mimeType = "";
        const tts = await synthesizeSpeech({
          text: result.response,
          voice: instance.config.voice,
          provider: instance.config.ttsProvider,
          googleVoice: instance.config.googleVoice,
          geminiVoice: instance.config.geminiVoice,
          styleInstructions: instance.config.styleInstructions,
          agentName: instance.config.name,
          eleven: instance.config.eleven,
          cartesia: instance.config.cartesia,
        });
        if (tts?.audioBuffer?.length) {
          audioBuffer = tts.audioBuffer;
          mimeType = tts.mimeType ?? "";
        }
        transport.event({
          type: "voice-tts",
          voiceStreamId,
          bot: botName,
          audioBase64: audioBuffer ? audioBuffer.toString("base64") : "",
          mimeType,
          text: result.response,
        });
      }
    } catch (err) {
      console.error("[voice-turn] TTS error:", (err as Error).message);
    }
  };

  const runCold = async (abortReason: "edit_distance" | "timeout" | "user_bargein" | "manual_cancel" | "other" | null): Promise<void> => {
    const controller = new AbortController();
    activeVoiceControllers.set(voiceStreamId, controller);
    mainController = controller;
    const coldStarted = Date.now();
    let front: ReturnType<typeof startFrontVoice> = null;
    let spokenTurn: SpokenTurn | null = null;
    let ladder: AnswerLadder | null = null;
    // What the fast voice settled alone since the main brain last finished: said, not to be said again.
    const fastBefore = [...(callFastNotes.get(voiceStreamId) ?? [])];
    /** The fast voice's reply was the whole answer: close the turn with nothing more said. */
    /** The talker lines he has heard since the last full reply, plus this turn's (it may not be on air yet). */
    const heardQuick = (opened: string | null): string[] => {
      const said = callQuickSaid.get(voiceStreamId)?.list() ?? [];
      return opened && !said.includes(opened) ? [...said, opened] : said;
    };
    const finishFast = async (spoken: SpokenTurn | null): Promise<void> => {
      const said = fastTook ?? "";
      const frontResult = await finishFrontVoice(front);
      front = null;
      // The downlink ends behind the line: once all of its audio is out (streamed), bounded.
      if (frontResult?.audioDone) await Promise.race([frontResult.audioDone, new Promise((r) => setTimeout(r, 10_000).unref())]);
      spoken?.closeDownlink();
      // The talker's answer is in the record already, marked, from when it went on air.
      if (quickAt < 0) recordVoiceAgentTurn(voiceStreamId, said);
      // Not if he cut in while it played: his new words are the next turn's to answer.
      if (!rt?.aborted) book.heardInFull(covers);
      const notes = callFastNotes.get(voiceStreamId) ?? [];
      notes.push({ heard: transcript, said });
      if (notes.length > 6) notes.shift();
      callFastNotes.set(voiceStreamId, notes);
      console.log(`[voice-turn] ${voiceStreamId} answered by the fast voice in ${Date.now() - finalAt}ms — main turn cancelled`);
      logTurn({
        ...baseLog,
        ...frontLog(frontResult, spoken),
        spec_invoked: !!spec,
        spec_committed: false,
        spec_aborted: !!spec,
        cost_usd_final: 0,
        tts_path: spoken ? "stream" : "blob",
        first_audio_ms: undefined,
        latency_final_to_audio_ms: Date.now() - finalAt,
        spec_abort_reason: abortReason,
      });
    };
    try {
      // Open the TTS context BEFORE invoking. This is the whole point of the
      // cold path: text is spoken as it generates, so the reply starts coming
      // out of the speaker while the agent is still writing the end of it.
      const spoken = beginSpokenTurn();
      spokenTurn = spoken;
      // One arbiter owns what he hears first this turn (voice/answer-ladder.ts): the fast
      // layer's instant answer, its WORK line, or "One sec." at 1.4 s after his speech
      // ended — never two holding sounds. No hold on a bare greeting, yes/no or thanks.
      if (spoken) {
        const hold = holdMs();
        const bank = hold > 0 ? holdBankFor(instance.config, spoken.provider as CallTtsProvider, voiceTtsStreams.get(voiceStreamId)?.activeModel) : null;
        const seq = spoken.seq;
        const startedAt = Date.now();
        ladder = new AnswerLadder({
          seq,
          // A queued addition runs after the turn before it: its silence starts now, not when he spoke.
          anchorAt: mode === "queue" ? startedAt : speechEndedAt && speechEndedAt <= finalAt ? speechEndedAt : finalAt,
          startedAt,
          // No hold on a bare beat; none on a turn queued behind work (it ran long after he spoke, voice step 5).
          holdMs: bank && bareBeat(transcript) !== null && (mode !== "queue" || queuedTurnHolds()) ? hold : 0,
          claimMs: ladderClaimMs(),
          askMs: ladderAskMs(),
          askFloorMs: ladderAskFloorMs(),
          graceMs: ladderGraceMs(),
          bridgeWaitMs: ladderBridgeWaitMs(),
          thoughtHeld,
          ...(holdWaitsForSilence() ? { talking: () => callTalking(voiceStreamId) } : {}),
          playHold: () => {
            const line = bank?.next();
            if (!line || !seq.offerFiller(line.text, line.pcm)) return null;
            book.held();
            holdPlayed = { text: line.text, atMs: Date.now() - finalAt };
            console.log(`[hold] ${voiceStreamId} played at ${holdPlayed.atMs}ms`);
            return line.text;
          },
          signal: controller.signal,
          log: (l) => console.log(l.replace("[ladder]", `[ladder] ${voiceStreamId}`)),
        });
      }
      turnLadder = ladder;
      // The front voice starts with the answer, not after it: its line is
      // being written while the main model is still reading the prompt.
      // It answers what he said: nothing, where the turn is only for what he approved; and it is never the whole answer where the turn has that to do too.
      front = how.approved ? null : startFrontVoice(spoken, !approvals.length, ladder ?? undefined);
      const talking = !!front?.mainGo;
      /** The talker's line the main brain is told he heard (talkerNote), and whether it played: false = it never will. */
      let toldLine: string | null = null;
      if (spoken && talking) {
        // The reply waits for the talker's line (decided, all of its audio here), then skips what it already said (bounded).
        const f = front!;
        const hold = talkerHold(f.result, talkerMainWaitMs(), () => f.controller.abort());
        // Its render failed or the ladder held it back: he never heard it, so the reply says it first (talker-all-agents e2e).
        const unheard = (): string | null => (hold.played() === false && toldLine ? toldLine : null);
        spoken.holdUntil(hold.ready, () => {
          // Released on the timeout with the line still being said: it counts for what its audio holds so far, not
          // its whole text — the answer may cut it before the rest, and those words must not be dropped.
          const sure = spoken.seq.quickHeardBy(Number.POSITIVE_INFINITY)?.join(" ") ?? null;
          if (sure !== null && quickKey !== null) callQuickSaid.get(voiceStreamId)?.said(quickKey, sure);
          const said = callQuickSaid.get(voiceStreamId)?.list() ?? [];
          if (!said.length) return null;
          return (sentence) => {
            if (isNothingNew(sentence)) {
              restate.dropped.push(sentence);
              return true;
            }
            const t = performance.now();
            const r = restates(sentence, said);
            restate.checkMs += performance.now() - t;
            if (r.drop) {
              restate.dropped.push(sentence);
              console.log(`[restate] ${voiceStreamId} dropped share=${r.share} order=${r.order} words=${sentence.split(/\s+/).length}`);
            }
            return r.drop;
          };
        }, unheard);
      }
      // The main brain starts with the talker's line in hand (a work ask that should start now does not wait).
      const opened = talking ? ((await front!.mainGo) ?? null) : null;
      toldLine = opened;
      if (fastTook !== null && controller.signal.reason === FRONT_FULL) return await finishFast(spoken);
      let streamedChars = 0;
      let result: Awaited<ReturnType<typeof invokeAgent>>;
      const onStreamEvent = (e: Parameters<NonNullable<Parameters<typeof invokeAgent>[0]["onStreamEvent"]>>[0]): void => {
        // The fast voice's reply was the whole answer: nothing of this turn may follow it.
        if (controller.signal.reason === FRONT_FULL) return;
        // `voiceCall` tells the PWA these tokens belong to a call. The
        // voice screen needs them — the karaoke line takes its words from
        // what the agent actually wrote — but the chat thread must not
        // raise a streaming bubble for a reply being spoken on another
        // surface. Nothing would ever clear that bubble either: a voice
        // reply is no longer written to the thread as a message, so the
        // out-message that used to consume the stream card never arrives.
        // It would just sit in the thread after the call.
        // With a live voice, text reaches the screen through the spoken
        // feed (split into spoken and work lines); raw tokens are not
        // forwarded, or every line would show twice.
        if (e.type === "stream-chunk") {
          live?.note("text");
          // No live voice: the reply is shown, not spoken — still a reply line.
          if (!spoken && e.chunk && rt) rt.spokenLines++;
        } else if (e.type === "stream-tool-use") {
          live?.note("tool");
          if (rt) rt.toolStarted = true;
        }
        if (!(spoken && e.type === "stream-chunk")) transport.event({ ...e, voiceCall: voiceStreamId });
        if (spoken && e.type === "stream-chunk" && e.chunk) {
          streamedChars += e.chunk.length;
          spoken.push(e.chunk);
        }
        // The message before a tool call is complete: say it while the
        // tool runs, not after the whole turn.
        if (spoken && e.type === "stream-tool-use") spoken.boundary();
      };
      try {
        result = await withBotSlot(botName, () =>
          heldTurn(user, botName, [hints?.extraSystemHint, ...approvals.map((a) => approvedNote(a, !how.approved))].filter(Boolean).join("\n\n"), (held) => invokeAgent({
            ...held,
            // Same brain, same memory as chat — see voice/voice-invoke.ts.
            ...voiceTurnInvokeOptions(instance.config, user, voiceStreamId),
            // Miriam serves two people: the call tells her who is on it, as Telegram does.
            message: tagDashboardMessageForBot(
              fastAnswersNote(fastBefore) + (how.approved ? `Approved in the app: “${how.approved.title}”.${agentMessage}` : agentMessage) + (talking ? talkerNote(heardQuick(opened), restate.work, callFrontVoices.get(voiceStreamId)?.gate?.persona.user ?? "the caller") : ""),
              botName,
              user,
            ),
            ...(hints?.disallowedTools?.length ? { disallowedTools: hints.disallowedTools } : {}),
            ...(screenImages.length || dropImages.length ? { images: [...screenImages, ...dropImages] } : {}),
            sessionMap: instance.sessionMap,
            config,
            onStreamEvent,
            abortSignal: controller.signal,
          }), voiceStreamId, approvals.map((a) => a.id)),
        );
      } catch (err) {
        // Cancelled for the fast voice's full reply: that line was the turn.
        if (fastTook !== null && controller.signal.reason === FRONT_FULL) return await finishFast(spoken);
        throw err;
      }
      if (fastTook !== null && controller.signal.reason === FRONT_FULL) return await finishFast(spoken);
      if (!controller.signal.aborted) carried = { how: result.failed ? "failed" : "done", said: result.response };
      // The main brain has these in its session now.
      if (fastBefore.length) callFastNotes.get(voiceStreamId)?.splice(0, fastBefore.length);
      // Short replies sometimes arrive whole with no deltas at all. Without
      // this they would be silent — text in the thread, nothing spoken.
      if (spoken && streamedChars === 0 && result.response) spoken.push(result.response);
      // Released first: the record keeps only what the repeat check let through.
      await spoken?.finish();
      await deliver(result, spoken);
      // The turn ran to its end: whatever it said answered him (a new thought starts next).
      if (!controller.signal.aborted) {
        book.answered();
        book.heardInFull(covers);
        // The talker lines before it are answered for: the next reply checks against new ones only.
        callQuickSaid.delete(voiceStreamId);
      }
      const frontResult = await finishFrontVoice(front);
      front = null;
      logTurn({
        ...baseLog,
        ...frontLog(frontResult, spoken),
        spec_invoked: !!spec,
        spec_committed: false,
        spec_aborted: !!spec,
        input_tokens_spec: spec?.result?.inputTokens ?? 0,
        input_tokens_final: result.inputTokens ?? 0,
        output_tokens: result.outputTokens ?? 0,
        cost_usd_spec: spec?.result?.cost ?? 0,
        cost_usd_final: result.cost ?? 0,
        cost_usd_wasted: spec?.result?.cost ?? 0,
        tts_path: spoken ? "stream" : "blob",
        tts_models: spoken?.models(),
        tts_ttfb_ms: spoken?.ttfbMs(),
        first_audio_ms: spoken?.firstAudioAt() ? spoken.firstAudioAt() - finalAt : undefined,
        latency_final_to_audio_ms: Date.now() - finalAt,
        baseline_estimate_ms: Date.now() - coldStarted,
        latency_saved_ms: 0,
        interim_text: spec?.interimText,
        normalized_levenshtein: distance,
        spec_abort_reason: abortReason,
      });
    } finally {
      ladder?.close();
      if (front) void finishFrontVoice(front);
      // Superseded or barged: a paced filler still going out is speech nobody asked for.
      // (A full reply is the answer and went out whole: nothing of it is left to stop.)
      if (controller.signal.aborted && controller.signal.reason !== FRONT_FULL) spokenTurn?.seq.stopFiller();
      if (mainController === controller) mainController = null;
      activeVoiceControllers.delete(voiceStreamId);
    }
  };

  // Everything below is ONE turn. It runs through the session's gate, which
  // guarantees it is never entered while a previous turn is still generating
  // — that turn is superseded first.
  const runTurn = async (): Promise<void> => {
    // The call hung up while this turn was queued (or deciding it was an ack).
    if (voiceCallEnded(voiceStreamId)) {
      console.log(`[voice-turn] ${voiceStreamId} dropped — the call has ended`);
      return;
    }
    approvals = appNext.takeUp.begin(voiceStreamId, how.approved?.id);
    if (how.approved) {
      // It ran in the meantime, or somebody else has it.
      if (!approvals.length) return;
      // Not over a reply he still hears: this stops what plays.
      if (!mouthFor(voiceStreamId)?.audible) transport.event({ type: "voice-thinking", voiceStreamId, bot: botName });
    }
    // For as long as this turn runs, the listener is told it is alive — one
    // content-free `voice-working` every few seconds — and after a long
    // silence hears one calm line. The app's watchdog counts the beats as
    // life; without them, 45 s of honest tool work ended the call
    // (voice-call-drop). Ends with the turn, however it ends.
    // A queued turn is the running one from the moment it starts.
    rt ??= book.begin(transcript, finalAt, pieces, covers);
    // Work from its first moment: a remark of his waits for it, only a cut-in or a "stop" ends it.
    if (how.approved) rt.toolStarted = true;
    live = beginWorkingTurn({
      voiceStreamId,
      bot: botName,
      send: (msg) => transport.event(msg),
      say: (text) => currentSpoken?.say(text),
      waiting: () => !!callAsks.get(voiceStreamId)?.waiting,
    });
    // A status question or an addition heard mid-turn is answered INTO this
    // turn's voice (work-gate.ts) — the only way to speak without stopping it.
    callSayers.set(voiceStreamId, (text, ask) => {
      if (!currentSpoken) return false;
      currentSpoken.say(text, ask);
      return true;
    });
    try {
      await runTurnBody();
    } finally {
      live.end();
      live = null;
      currentSpoken = null;
      callVoiceAgain.delete(voiceStreamId);
      callSayers.delete(voiceStreamId);
      // Nothing more of this turn will be said: its lane never holds the air past it (voice/mouth.ts).
      mouthFor(voiceStreamId)?.turnOver(turnId);
      if (rt) book.end(rt);
      // The floor stays open for a while after his last line (voice/floor.ts).
      voiceAgentTurnEnded(voiceStreamId);
      appNext.takeUp.end(voiceStreamId, approvals, carried.how, carried.said);
    }
  };

  const runTurnBody = async (): Promise<void> => {
    // A speculative answer was written without the fast voice's "already answered" note:
    // while one is pending, the turn runs cold so the note reaches it.
    const fastPending = (callFastNotes.get(voiceStreamId)?.length ?? 0) > 0;
    if (spec && !fastPending && !approvals.length && !screenImages.length && !drops.length && distance !== undefined && distance <= specEditDistanceMax()) {
      await Promise.race([
        spec.invokePromise,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
      ])
        .then(async (result) => {
          if (!result) {
            abortSpeculativeTurn(voiceStreamId, "timeout");
            await runCold("timeout");
            return;
          }
          commitSpeculativeTurn(voiceStreamId);
          // A committed speculative reply is already COMPLETE, so there is
          // nothing left to stream progressively — the text goes into the
          // same Cartesia context the cold path uses and starts speaking at
          // Sonic's TTFB. One downlink behaviour for every turn in the call:
          // the client cannot tell a speculated turn from a cold one, which
          // is the point.
          const spoken = beginSpokenTurn();
          const front = startFrontVoice(spoken);
          if (result.response) {
            // The speculative invoke runs without an `onStreamEvent`, so the
            // client never saw a token of this reply — and the karaoke line
            // takes its TIMING from Cartesia but its words from the agent's
            // own text. With nothing to match against, a committed turn
            // rendered the synthesiser's bare tokens: lowercase, unpunctuated,
            // numbers spelled out. Visibly a different class of reply from a
            // cold turn, which is exactly what committing is supposed to be
            // indistinguishable from. The reply is already complete here, so
            // it goes out as one chunk.
            // With a live voice the feed shows it (spoken and work lines);
            // without one it goes out whole, as before.
            if (spoken) spoken.push(result.response);
            else
              transport.event({
                type: "stream-chunk",
                streamId: voiceStreamId,
                botName,
                userId: user.userId,
                chunk: result.response,
                voiceCall: voiceStreamId,
              });
          }
          await spoken?.finish();
          await deliver(result, spoken);
          book.answered();
          if (!rt?.aborted) book.heardInFull(covers);
          const frontResult = await finishFrontVoice(front);
          const latency = Date.now() - finalAt;
          logTurn({
            ...baseLog,
            ...frontLog(frontResult, spoken),
            spec_invoked: true,
            spec_committed: true,
            spec_aborted: false,
            input_tokens_spec: result.inputTokens ?? 0,
            input_tokens_final: 0,
            output_tokens: result.outputTokens ?? 0,
            cost_usd_spec: result.cost ?? 0,
            cost_usd_final: 0,
            cost_usd_wasted: 0,
            tts_path: spoken ? "stream" : "blob",
            tts_models: spoken?.models(),
            tts_ttfb_ms: spoken?.ttfbMs(),
            first_audio_ms: spoken?.firstAudioAt() ? spoken.firstAudioAt() - finalAt : undefined,
            latency_final_to_audio_ms: latency,
            baseline_estimate_ms: result.durationMs,
            latency_saved_ms: Math.max(0, (result.durationMs ?? latency) - latency),
            interim_text: spec.interimText,
            normalized_levenshtein: distance,
            spec_abort_reason: null,
          });
          console.log(`[voice-spec] committed ${voiceStreamId} distance=${distance.toFixed(3)}`);
        })
        .catch(async (err) => {
          if ((err as Error)?.name === "AbortError") return;
          console.warn("[voice-spec] failed, cold fallback:", (err as Error).message);
          await runCold("other");
        });
      return;
    }

    if (spec) abortSpeculativeTurn(voiceStreamId, "edit_distance");

    await runCold(spec ? "edit_distance" : null).catch(coldFailed);
  };

  /** A turn that failed or was superseded: said and logged once, the same for every path. */
  const coldFailed = (err: unknown): void => {
    if (isSupersededVoiceTurn(err)) {
      console.log(`[voice-turn] superseded ${voiceStreamId}`);
      return;
    }
    carried.how = "failed";
    if (err instanceof ConcurrencyCapError) {
      console.warn("[voice-turn] dropped — cap hit:", err.message);
      const msg = "I'm handling another message right now. One sec.";
      transport.event({ type: "voice-error", voiceStreamId, bot: botName, error: msg });
      transport.event({
        type: "voice-tts",
        voiceStreamId,
        bot: botName,
        audioBase64: "",
        mimeType: "",
        text: msg,
      });
      logTurn({
        ...baseLog,
        spec_invoked: !!spec,
        spec_committed: false,
        spec_aborted: !!spec,
        interim_text: spec?.interimText,
        normalized_levenshtein: distance,
        spec_abort_reason: spec ? "edit_distance" : null,
      });
      return;
    }
    console.error("[voice-turn] invokeAgent failed:", err);
    const msg = "Error processing voice turn. Try again.";
    transport.event({ type: "voice-error", voiceStreamId, bot: botName, error: msg });
    transport.event({
      type: "voice-tts",
      voiceStreamId,
      bot: botName,
      audioBase64: "",
      mimeType: "",
      text: msg,
    });
  };

  const gate = voiceTurnGateFor(voiceStreamId);
  void (mode === "queue" ? gate.queue(runTurn) : gate.submit(runTurn)).then(() => {
    // Retire the gate only when NOTHING is left — running or queued.
    //
    // Checking `busy` here was a real bug: between a settling turn and the
    // queued one behind it, `busy` is false while work is still pending. The
    // gate got dropped mid-session, the next utterance built a FRESH gate,
    // and that gate superseded nothing — so two turns ran side by side and
    // killed each other. That is precisely the two-utterances-zero-replies
    // failure the gate exists to prevent, resurrected by its own cleanup.
    if (gate.idle && voiceTurnGates.get(voiceStreamId) === gate) {
      voiceTurnGates.delete(voiceStreamId);
    }
  });
}

if (config.mode === "webhook") {
  const basePath = `/webhook`;
  for (const instance of instances) {
    if (instance.config.token) setupWebhook(app, instance, basePath);
  }
} else {
  // Start the bots that have a Telegram token in polling mode concurrently; the rest live in the app only.
  void updateOpened().then(() => {
    for (const instance of instances) {
      if (instance.config.token) startPolling(instance);
    }
  });
}

// Is the gateway itself stalling? One histogram, a line per bad second (voice/loop-watch.ts).
startLoopWatch();

// Start HTTP server
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`[gateway] AHI Gateway listening on port ${info.port}`);
  console.log(`[gateway] Dashboard: http://localhost:${info.port}/ui`);
  console.log(`[gateway] Health: http://localhost:${info.port}/health`);
  console.log(`[gateway] Bots: ${instances.map((i) => i.config.name).join(", ")}`);
  void updateOpened().then(resumeWork);
});

function resumeWork() {
  // Calls the last process died under: held for the app to resume, else carded.
  restoreLiveCalls();
  // What he approved and no turn has taken up yet: to his call when it comes back, else to the chat.
  appNext.takeUp.start();
  if (turnResumer) {
    const delay = Number(process.env.TURN_RESUME_BOOT_DELAY_MS ?? 5_000);
    setTimeout(() => {
      turnResumer
        .boot()
        .then((r) => {
          if (r.resumed + r.noticed + r.deferred + r.failed + r.gaveUp + r.skipped > 0) console.log(`[turn-resume] boot drain: ${JSON.stringify(r)}`);
        })
        .catch((err) => console.error("[turn-resume] boot drain failed:", err));
    }, Number.isFinite(delay) && delay >= 0 ? delay : 5_000).unref();
  }
}

// Handle WebSocket upgrades for /ui/ws (the app) and /api/phone/stream (Twilio)
server.on("upgrade", (req, socket, head) => {
  const url = req.url || "";
  if (updateWaiting()) {
    socket.destroy();
  } else if (url.startsWith("/ui/ws")) {
    handleUpgrade(req, socket, head);
  } else if (live.upgrade(req, socket as import("node:net").Socket, head)) {
    // The live browser's picture (browser/live.ts) — handled or refused there.
  } else if (phone && (url === "/api/phone/stream" || url.startsWith("/api/phone/stream?"))) {
    phone.handleUpgrade(req, socket as import("node:net").Socket, head);
  } else if (eleven.handleUpgrade(req, socket as import("node:net").Socket, head)) {
    // ElevenLabs' upstream socket (voice/eleven/upstream.ts) — handled or refused there.
  } else {
    socket.destroy();
  }
});
