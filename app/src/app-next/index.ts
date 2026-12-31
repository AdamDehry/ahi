/**
 * The new app's server side. Everything here is additive: an installed app that knows none of it keeps the
 * routes and the answers it always had.
 */
import type { Context, Hono } from "hono";
import type { GatewayConfig } from "../config.js";
import { invokeAgent } from "../claude-invoke.js";
import { appChatId, broadcastDashboardAgentReply, runAppText, saveUserAttachment } from "../dashboard.js";
import { getFullThreadForUser } from "../message-store.js";
import { sendPushToUser, setApprovable, setCalling } from "../push.js";
import { onBuildStep } from "../foreman-messages/index.js";
import { searchService } from "../search/index.js";
import { displayName } from "../foreman-messages/render.js";
import type { ReviewDesk } from "../review/desk.js";
import type { FeedDesk } from "../review/feed-desk.js";
import type { BotInstance } from "../telegram.js";
import { loadUsers, lookupByUserId, userCanAccessAgent, type UserConfig } from "../users.js";
import { readCall } from "../voice/call-record.js";
import { voiceScopedChatId } from "../voice/session-scope.js";
import { smallJob } from "../small-model.js";
import { claudeWorks } from "../setup/brains.js";
import { onEffortKnown } from "../runtimes/effort.js";
import { onHookProof } from "../runtimes/hooked.js";
import { appCallHeld, broadcast, broadcastEvent, liveAppCall, onAppCallChange, recentVoiceLines } from "../websocket.js";
import type { Live } from "../browser/live.js";
import { Calendar } from "./calendar.js";
import { connectionRoutes } from "./connections.js";
import { appLocked } from "../vault/lock.js";
import { VaultStore, vaultRoot } from "../vault/store.js";
import { deviceOf, deviceRoutes } from "./devices.js";
import { devicesOf } from "../devices.js";
import { beginEdition, editionFor, editionRoutes } from "./edition.js";
import { findRoutes, type FindDeps } from "./find.js";
import { AskGate, byHand, type AskRecord } from "./gate.js";
import { recordedWords } from "./his-words.js";
import { onElevenCall } from "../voice/eleven/side.js";
import type { VoiceAsk } from "../voice/spoken-ask.js";
import { AppError, isOwner, leadOf, router } from "./kit.js";
import { libraryRoutes } from "./library.js";
import { messageRoutes, sweepMessages } from "./messages.js";
import { stepRoutes } from "./steps.js";
import { Needs } from "./needs.js";
import { Alerts, stepAlert } from "./alerts.js";
import { describeGoal, moneyRoutes } from "./money.js";
import { Panel, type BuildPage } from "./panel.js";
import { previewOf } from "../browser/preview.js";
import { installNameRoutes } from "./install-name.js";
import { prefRoutes, prefsOf } from "./prefs.js";
import { Categories } from "./categories.js";
import { Routines } from "./routines.js";
import { inForce, sessionRoutes } from "./session.js";
import { placesFor } from "./places.js";
import { forApp, lookOf } from "./setup.js";
import type { BaseSetup, Capability as SetupPart } from "../setup/index.js";
import type { Capability, LiveCall } from "./shapes.js";
import { messageSource, onAnswer, registerSource } from "./sources.js";
import { recordAppAnswers } from "../foreman-messages/index.js";
import { loadIdentity } from "../prompt-assembly.js";
import { Show, type ShowDeps } from "./show.js";
import { TakeUp, approvedNote } from "./take-up.js";
import { aloneTurn, setApps, setAskGate } from "./turn.js";
import { setLineGate } from "../reply-lines.js";
import { runLine } from "../chat-files/sentinel.js";
import { usageRoutes } from "./usage.js";
import { isShuttingDown, turnJournal } from "../turn-journal.js";
import { Today } from "./today.js";
import { Work } from "./work.js";
import { setAlsoWakes } from "../voice/floor.js";
import { setAgentNames } from "../voice/spoken-ask.js";
import { ForemanTimeline } from "../foreman-messages/timeline.js";
import { withoutCode } from "../review/ledger.js";
import { readWorkRuns } from "../work-tree/index.js";
import { gatewayStateRoot } from "../multi-user-paths.js";
import type { ScheduleService } from "../schedule/service.js";
import { join } from "node:path";
import { agentScript, shellPath } from "../agent-scripts.js";
import type { GmailService } from "../gmail/gmail.js";
import { Inbox } from "./inbox.js";

/** A button that starts something new has no item yet: what it was for still travels, so his words may be only the thing itself. */
const ASK_NO_KEY = "Never ask for a password, a code or a key in the conversation, and never repeat one: the owner signs in on the service's own page, and a key goes only where keys are already kept (the password vault or the server's settings).";
const STARTS: Record<string, (user: UserConfig) => string | null> = {
  idea: (u) => (u.admin ? "The “Tell an idea” button under Work, Ideas. The message is a new idea: file it in the ideas list as it is said, and say where it is." : null),
  invite: (u) => (u.admin ? "The “Set someone up” button in Settings. The message names a person who should get their own access here. Nobody has been given anything yet: say what they would see, and ask before giving it." : null),
  passkey: (u) => (u.admin ? "The “Add this device” button in Settings. They want the passkey window opened so they can add the device they are on." : null),
  preview: (u) => (u.admin ? `The “Ask for one” button in the panel. The message names a build whose page they want to open in the app: have its builder start the page and register it (${agentScript("build-preview.mjs")}).` : null),
  // Asked for from Connections. How it is set up is said here, to the agent; the page says it in plain words.
  connect: (u) => (isOwner(u) ? `“Connect something else” under Connections. The message names the service. ${ASK_NO_KEY} Find how that service lets an assistant in (its own sign-in for agents first, then an official connection, then a key), say in plain words what it would open and what it costs, and set it up on their yes. Reading only until they say more.` : null),
};
/** What this app says of itself, beside what the setup answers for. The type names every one: a page left out here is in no menu, and nothing says so. */
const ONLY_HERE: Record<Exclude<Capability, SetupPart | "connections">, true> = { ring: true, routines: true, tree: true, ideas: true, devices: true, terminal: true, browser: true, realweb: true, previews: true, restDays: true };
export interface AppNextDeps {
  instances: BotInstance[];
  config: GatewayConfig;
  resolveUser(c: Context): UserConfig | null;
  review: ReviewDesk | null;
  feed: FeedDesk | null;
  schedule: ScheduleService | null;
  can: Partial<Record<Capability, (user: UserConfig) => boolean>>;
  /** The real browser (browser/live.ts). */
  live: Live | null;
  gmail: GmailService | null;
  /** The voice of a live call, for a question asked out loud (index.ts, voice/spoken-ask.ts). */
  aloud?: { ask(userId: string, bot: string, ask: VoiceAsk, call: string): void; over(id: string): void };
  /** Put a turn for what he approved in line on that call (index.ts). */
  onCall(call: string, ask: AskRecord): void;
  /** Say one line on that call, after what it says now. */
  sayOnCall(call: string, ask: AskRecord, line: string): void;
}
/** After a call begins or ends: its voice is up by then, and a call that only changed hands is there again. */
const CALL_SETTLES_MS = 1_500;
/** What a call may do with a question it asked out loud, and with a yes he gave to one on the screen. */
interface AskAnswers {
  takeUp: TakeUp;
  answer(userId: string, id: string, answer: "yes" | "no", words: string): Promise<void>;
  /**
   * `else`: he talks about something else. `screen`: his answers could not be taken by voice, so it waits for his hand.
   * False: it was not let go of, the work still waits for his hand.
   */
  release(userId: string, id: string, why: "else" | "screen"): boolean;
}

/** Gives back what this app adds to the server's answer about what is set up, and what a call may do with a question it asked. */
export function installAppNext(app: Hono<any>, d: AppNextDeps): AskAnswers & { forApp(user: UserConfig, base: BaseSetup): object } {
  const on = router(app, d.resolveUser);
  const changed = (userId: string, what: string, bot?: string) => broadcastEvent({ type: "app-update", what, userId, ...(bot ? { botName: bot } : {}) });

  // A brain's check was tried, or what a model does on its own became known: the menus changed.
  const menus = () => broadcastEvent({ type: "app-update", what: "session" });
  onHookProof(menus);
  onEffortKnown(menus);

  const older = (userId: string) => { const u = lookupByUserId(userId); return !!u && editionFor(u) === "classic"; };
  const gate = new AskGate({
    notify: (userId, bot) => changed(userId, "needs", bot),
    // The alert names who asks, never what: a command or an amount does not belong on a lock screen.
    push: (a) => void sendPushToUser(a.userId, { title: `${lookOf(a.bot).name} needs a yes`, body: "Open the app to see what it is.", url: "/?review=1", tag: a.id, need: `ask:${a.id}`, agent: a.bot, source: "review", event: a.kind === "money" ? "money" : "requests", timeSensitive: true }),
    ...(d.aloud ? { aloud: { ask: (a: AskRecord, finger: boolean, call: string) => d.aloud!.ask(a.userId, a.bot, { id: a.id, kind: a.kind, tool: a.tool, title: a.title, detail: a.detail, finger, hand: byHand(a), cut: a.cut }, call), over: d.aloud.over } } : {}),
    // A yes to a whole job is for the chat's own turn: it opens that one turn, not one thing (turn.ts).
    resume: (user, bot, text, approved) => void (approved ? inChat(user, bot, text, { approved }) : takeUp.place()),
    line: runLine,
    user: lookupByUserId,
    passkeys: d.review?.passkeys ?? null,
    setting: (userId, bot) => inForce(bot, userId),
    hisWords: (userId, bot) => {
      const call = liveAppCall(userId);
      return recordedWords(getFullThreadForUser(bot, userId), (id) => readCall(userId, id)?.transcript ?? null, call?.bot === bot ? recentVoiceLines(call.voiceStreamId, 5_000) : [], Date.now());
    },
    older,
    wrote: (userId, address) => (d.gmail ? d.gmail.wrote(userId, address) : Promise.resolve(false)),
    url: () => `http://127.0.0.1:${d.config.port}/api/app/gate`,
  });
  const inChat = (user: UserConfig, bot: string, text: string, more: { approved?: boolean; note?: string; yes?: string }) => {
    const instance = d.instances.find((i) => i.config.name === bot);
    return instance ? runAppText({ instance, gatewayConfig: d.config, user, text, ...more }) : null;
  };
  const takeUp = new TakeUp({
    gate,
    call: (userId, bot) => {
      const l = liveAppCall(userId);
      return l?.bot === bot ? { id: l.voiceStreamId } : appCallHeld(userId, bot) ? "held" : null;
    },
    say: d.onCall,
    journaled: (id) => turnJournal().carries(id),
    chat: (a, over) => {
      const user = lookupByUserId(a.userId), turn = user && inChat(user, a.bot, `Yes, go ahead: ${a.title}`, { note: approvedNote(a), yes: a.id });
      if (!turn) return null;
      if (turn.kept) return "kept";
      // Nobody journals this person's turns, or it could not be written. One the shutdown cuts is not over.
      void turn.over.then((ran) => isShuttingDown() || over(ran));
      return "started";
    },
    failed: (call, a) => d.sayOnCall(call, a, `What you approved, “${a.title}”, didn't go through. Tell me to try again, and I'll ask for your yes once more.`),
    tell: (a, said) => {
      const user = lookupByUserId(a.userId);
      if (user) tellChat(user, a.bot, said).catch((err) => console.error("[take-up] what the call's turn said did not reach the chat:", (err as Error).message));
    },
  });
  const placeSoon = () => void setTimeout(() => takeUp.place(), CALL_SETTLES_MS).unref();
  setInterval(() => takeUp.tidy(), 3_600_000).unref();
  setAskGate(gate);
  setLineGate({ perm: (userId, bot) => inForce(bot, userId).perm, offer: (...a) => gate.offerLine(...a), older });
  gate.routes(app);
  const base = () => `http://127.0.0.1:${d.config.port}`;
  const apps = connectionRoutes(app, on, {
    gate, signedIn: d.resolveUser, gmail: d.gmail,
    can: (user, what) => !!d.can[what]?.(user), changed: (userId) => changed(userId, "connections"),
    banks: (user) => {
      const store = new VaultStore(user.userId, vaultRoot(user.userId));
      return appLocked(store.root, new Date(), true) ? "locked" : !store.exists ? [] : store.read().connections.filter((b) => b.status !== "disconnected").map((b) => ({ id: b.id, name: b.institution, ok: b.status === "active", checked: b.last_refresh_at }));
    },
    lost: (userId, a) => void sendPushToUser(userId, { title: `${a.name} needs you to sign in again`, body: "The team cannot reach it until you do.", url: "/#connections", tag: `app-${a.id}`, source: "connections", event: "attention" }),
  });
  // A live call can be picked up on another of his devices; the engine moves it to whoever claims it by name.
  onAppCallChange((userId) => {
    changed(userId, "call");
    placeSoon();
  });
  on("get", "/app/call", "user", ({ user }): { live: LiveCall["live"] } => {
    const l = liveAppCall(user.userId);
    return { live: l && { id: l.voiceStreamId, bot: l.bot, startedAt: l.startedAt, on: devicesOf(user.userId).find((x) => x.id === l.on)?.name ?? null } };
  });
  on("post", "/app/call/move", "user", async ({ c, user }) => {
    const l = liveAppCall(user.userId);
    if (!l) throw new AppError(404, "That call has already ended.");
    const sent = await sendPushToUser(user.userId, { title: `Your call with ${lookOf(l.bot).name}`, body: "Tap to take it on this device.", url: "/#today", tag: "call-move", agent: l.bot, timeSensitive: true, onCall: "send", except: deviceOf(c) });
    return { told: sent === "sent" };
  });
  const needs = new Needs({ gate, review: d.review, feed: d.feed, may: (u) => !!d.can.review?.(u), changed: (userId) => changed(userId, "needs") });
  needs.routes(on);
  stepRoutes(on);
  setCalling({ on: (userId) => !!liveAppCall(userId) || onElevenCall(userId), settled: (userId, need) => { const u = lookupByUserId(userId); return !!u && needs.isSettled(u, need); } });
  needs.resume(lookupByUserId);

  registerSource("message", messageSource(getFullThreadForUser, (user, bot) => userCanAccessAgent(user, bot)));
  registerSource("agent", (user, id) => {
    if (!userCanAccessAgent(user, id)) return null;
    const l = lookOf(id), who = isOwner(user) ? loadIdentity(id) : null;
    return [`${l.name}, ${l.role || "an agent here"}.`, l.blurb && `How the app describes ${l.name}: ${l.blurb}`, who?.found && `Who ${l.name} is, as written now (the whole of it is in ${who.fullSoulPath}):\n${who.identity}`].filter(Boolean).join("\n");
  });
  registerSource("start", (user, id) => {
    const said = STARTS[id]?.(user) ?? null;
    if (said && id === "passkey" && d.review) return `${said} Open it with: ${agentScript("passkey-window.mjs")} ${shellPath(d.review.passkeys.windowFile(user.userId))} and tell them to press “Add this device” within fifteen minutes.`;
    return said && id === "idea" && d.feed?.opts.ideasPath ? `${said} The list is the file ${d.feed.opts.ideasPath} (make it if it is not there), one idea as "## YYYY-MM-DD — Title", then "**Status:** parked", then the idea in words.` : said;
  });

  registerSource("item", (user, id) => needs.describe(user, id));
  onAnswer((user, bot, id, words) => { const q = needs.question(user, id); if (q) void recordAppAnswers(user, bot, [{ ...q, added: words }], words); });

  let previews: (user: UserConfig) => BuildPage[] = () => [];
  const panel = new Panel({ gate, live: d.live, previews: (user) => previews(user), user: lookupByUserId, may: (user) => !!d.can.browser?.(user), step: (userId, id) => broadcastEvent({ type: "app-update", what: "panel-step", userId, id }) });
  panel.routes(app, on);
  d.live?.routes(on);
  registerSource("page", (user, id, bot) => panel.describe(user, id, bot));
  // On a call the panel's tools come along only while he has handed a page over: each one more is a little more to start up.
  let fileAt: ShowDeps["file"] = () => null;
  const show = new Show({ gate, user: lookupByUserId, lead: (u) => leadOf(d.instances, u), call: liveAppCall, file: (user, said) => fileAt(user, said), broadcast, step: (userId, id) => broadcastEvent({ type: "app-update", what: "show-step", userId, id }) });
  show.routes(app, on);
  setApps((userId, from, bot) => {
    const { how } = from, mine = apps.forTurn(userId, base()), p = how === "typed" || (how === "aside" && panel.has(userId)) ? panel.forTurn(userId, base()) : null, s = show.forTurn(userId, bot, from, base());
    return mine || p || s ? { config: JSON.stringify({ mcpServers: { ...mine?.config, ...p?.config, ...s?.config } }), tools: [...(mine?.tools ?? []), ...(p ? [p.tool] : []), ...(s ? [s.tool] : [])], ...(s ? { hint: s.hint } : {}) } : null;
  });
  const finders: FindDeps["more"] = [];
  const reading = smallJob(process.env.APP_ROUTINE_CHECK, process.env.APP_ROUTINE_CHECK_MODEL), note = smallJob(process.env.APP_MAIL_NOTES, process.env.APP_MAIL_NOTE_MODEL), write = smallJob(process.env.APP_MAIL_WRITE, process.env.APP_MAIL_WRITE_MODEL);
  const categories = new Categories(reading);
  categories.routes(on);
  const timeline = new ForemanTimeline(), buildsDir = d.feed?.opts.foremanBuildsDir ?? null;
  if (d.review && d.feed && buildsDir) {
    const review = d.review;
    const work = new Work({
      categories, review, feed: d.feed, timeline, buildsDir, foremanRoot: d.feed.opts.foremanRoot, ideasPath: d.feed.opts.ideasPath ?? undefined, logDir: join(gatewayStateRoot(), "app", "work-log"),
      tell: (user, text) => void review.wakeMichael(user.userId, text).catch((err) => console.error("[work] the note was not passed on:", (err as Error).message)),
    });
    work.routes(on);
    finders.push((user, match) => work.find(user, match));
    previews = (user) => (user.admin ? readWorkRuns(buildsDir).reverse().slice(0, 80).flatMap((r): BuildPage[] => {
      const note = previewOf(buildsDir, r.id);
      return note ? [{ id: `bld-${r.id}`, build: r.id, title: note.title || withoutCode(r.title ?? "") || r.name, who: r.agent, live: r.state === "running", note }] : [];
    }) : []);
    registerSource("preview", (user, id, bot) => panel.describePreview(user, id, bot, work.describeWork(user, id)));
    registerSource("build", (user, id) => work.describeWork(user, id));
    registerSource("idea", (user, id) => work.describeIdea(user, id));
    registerSource("project", (user, id) => work.describeProject(user, id));
  }
  const calendar = d.schedule && new Calendar({
    schedule: d.schedule, changed: (userId) => changed(userId, "calendar"),
    tell: (user, text) => void d.review?.wakeMichael(user.userId, text).catch((err) => console.error("[calendar] the note was not passed on:", (err as Error).message)),
  });
  if (calendar) {
    calendar.routes(on);
    registerSource("event", (user, id) => (user.admin ? calendar.describe(user, id) : null));
  }
  if (calendar) finders.push((user, match) => (d.can.calendar?.(user) ? calendar.ahead(user).filter((e) => match(e.title, e.sub)).map((e) => ({ kind: "event", id: e.id, title: e.title, sub: "Calendar", at: e.start })) : []));
  const instanceOf = (bot: string) => {
    const i = d.instances.find((x) => x.config.name === bot);
    if (!i) throw new Error(`${lookOf(bot).name} is not running here.`);
    return i;
  };
  const tellChat = async (user: UserConfig, bot: string, response: string, more: Partial<Parameters<typeof broadcastDashboardAgentReply>[0]> = {}) =>
    void (await broadcastDashboardAgentReply({ instance: instanceOf(bot), botName: bot, response, inputWasVoice: false, user, chatId: appChatId(user), source: "app", mirrorTelegram: false, ...more }));
  const routines = new Routines({
    user: lookupByUserId,
    agent: (user) => d.instances.map((i) => i.config.name).find((b) => userCanAccessAgent(user, b)) ?? null,
    // Its own session, never his conversation's: what it reads and does stays out of what he and the agent are talking about.
    run: async (user, bot, id, text, signal) => {
      const instance = instanceOf(bot), open = aloneTurn(user.userId, bot);
      try {
        const r = await invokeAgent({ chatId: voiceScopedChatId(user.userId, `routine:${id}`), principalUserId: user.userId, botName: bot, message: text, sessionMap: instance.sessionMap, config: d.config, model: instance.config.model, abortSignal: signal, settings: open.settings, childEnv: open.childEnv,
          // Claude has the check in front of every step, and the connected apps. Where only another AI is linked the same check goes in front of that one, which can only read if the check does not hold on it.
          ...(claudeWorks() ? { apps: open.apps, claudeOnly: "a routine's check before each step" } : { toolHook: open.hook }) });
        if (r.failed) throw new Error(signal.aborted ? "Stopped." : "The brain did not answer.");
        return r.response;
      } finally {
        open.close();
      }
    },
    tell: (user, bot, text, quiet, from) => tellChat(user, bot, text, { quiet, routine: from, ...(from.failed ? { alert: { source: "routines", event: "failed" } } : {}) }),
    get ask() { return reading(); },
    onlyFailures: (userId) => prefsOf(userId).routineq,
    changed: (userId) => changed(userId, "routines"),
    categories,
  });
  routines.routes(on);
  routines.start();
  registerSource("routine", (user, id) => (isOwner(user) ? routines.describe(user, id) : null));
  finders.push((user, match) => (isOwner(user) ? routines.list(user.userId).filter((r) => match(r.title, r.what, r.why)).map((r) => ({ kind: "routine", id: r.id, title: r.title, sub: `Routine, ${r.when}` })) : []));
  findRoutes(on, {
    thread: getFullThreadForUser, label: (bot) => lookOf(bot).name, more: finders, search: searchService,
    keep: async (user, fileName, data, mime) => {
      const made = await saveUserAttachment({ userId: user.userId, fileName, data, mime });
      if (!made) return null;
      const { path: _path, ...media } = made.media;
      return media;
    },
  });
  const owner = loadUsers().find((u) => isOwner(u));
  setAgentNames(d.instances.map((i) => i.config.name));
  if (owner) setAlsoWakes(() => prefsOf(owner.userId).wake);
  prefRoutes(on, (userId) => changed(userId, "prefs"));
  new Today({
    routines: (user) => (isOwner(user) ? routines.list(user.userId) : []),
    instances: d.instances, timeline, runs: () => (buildsDir ? readWorkRuns(buildsDir) : []), calendar, needs: (user) => needs.view(user),
    lead: (u) => leadOf(d.instances, u) ?? "", mayBuilds: (u) => !!d.can.builds?.(u), mayCalendar: (u) => !!d.can.calendar?.(u),
  }).routes(on);

  const inbox = new Inbox({
    gmail: d.gmail, passkeys: d.review?.passkeys ?? null,
    get note() { return note(); },
    get write() { return write(); },
    changed: (userId, what) => changed(userId, what),
  });
  inbox.routes(on);
  registerSource("email", (user, id) => inbox.describeMail(user, id));

  moneyRoutes(on, d.review?.passkeys ?? null);
  registerSource("goal", (user) => (d.can.money?.(user) ? describeGoal(user) : null));

  new Alerts({
    calendar: (user) => (calendar && d.can.calendar?.(user) ? { ahead: calendar.ahead(user), moved: calendar.moved(user) } : null),
    waiting: (user, mail) => (user.admin && d.can.mail?.(user) ? inbox.waiting(user, mail) : Promise.resolve([])),
    name: (bot) => lookOf(bot).name,
  }).start();
  onBuildStep(stepAlert((build) => timeline.read(build), (build) => displayName({ build, title: null })));
  // Approve on the alert itself: only where the new app is the one he uses, and only where one tap is the whole answer.
  setApprovable((userId, id) => {
    const user = lookupByUserId(userId);
    return !!user && editionFor(user) === "new" && needs.oneTap(user, id);
  });

  deviceRoutes(app, on, d.review?.passkeys ?? null, (userId) => changed(userId, "devices"));
  beginEdition();
  editionRoutes(on);
  installNameRoutes(on);
  sessionRoutes(on, (user, bot) => changed(user.userId, "session", bot), (user, bot) => instanceOf(bot).sessionMap.delete(appChatId(user), bot), () => d.instances.map((i) => i.config.name));
  usageRoutes(on);
  messageRoutes(on, {
    instances: d.instances,
    gone: (userId, bot, id) => broadcastEvent({ type: "app-update", what: "message-gone", userId, botName: bot, id }),
    back: (msg) => broadcastEvent({ type: "app-update", what: "message-back", userId: msg.userId, botName: msg.bot, message: msg }),
  });
  const library = libraryRoutes(on, {
    thread: getFullThreadForUser,
    label: (bot) => lookOf(bot).name,
    call: (user, id) => {
      const call = readCall(user.userId, id);
      return call && userCanAccessAgent(user, call.bot) ? { bot: call.bot, label: call.summary?.text.slice(0, 200) || `A call with ${lookOf(call.bot).name}` } : null;
    },
  });
  fileAt = library.at;
  // What was deleted goes for good after its time, also when nothing else is deleted: looked at soon after a start, then every day.
  const sweep = () => {
    for (const fn of [sweepMessages, library.sweep, () => routines.sweep()]) {
      try {
        fn();
      } catch (err) {
        console.warn("[app] what was deleted could not be cleared:", (err as Error).message);
      }
    }
  };
  setTimeout(sweep, 5 * 60_000).unref();
  setInterval(sweep, 86_400_000).unref();
  // The place itself is there once something can be connected: an app of the owner's, a mailbox or a bank.
  const connections = (u: UserConfig) => (isOwner(u) && apps.catalog().length > 0) || !!d.can.mail?.(u) || !!d.can.banks?.(u);
  const only = Object.fromEntries((Object.keys(ONLY_HERE) as Array<keyof typeof ONLY_HERE>).flatMap((k) => (d.can[k] ? [[k, d.can[k]]] : []))) as AppNextDeps["can"];
  return {
    forApp: (user, base) => forApp({ instances: d.instances, can: { ...only, connections }, places: (u) => placesFor(u, () => changed(u.userId, "session")) }, user, base),
    takeUp,
    answer: async (userId, id, answer, words) => {
      const user = lookupByUserId(userId);
      if (user) await needs.answer(user, `ask:${id}`, answer, undefined, words);
    },
    release: (userId, id, why) => gate.aside(userId, id, why === "screen" ? "It could not be answered out loud. It did not run; the question is on their screen, they were just told so, and you will be told if they say yes. Do not ask it again or try it again on this call. Go on with whatever else there is; if there is nothing else, say nothing more about it." : "They started talking about something else instead of answering. It did not run; the question stays on their list. Do not mention it now: say nothing, and answer what they say next."),
  };
}
