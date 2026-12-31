/** What the app and the gateway say to each other, in one place both read. Types only: the app's build imports nothing else from here. */
export interface Need {
  /** `<owner>:<ref>`: ask (a turn), item (the review desk), build (its question), ship, close. */
  id: string;
  /** approve: a yes does something · question: it wants words. */
  kind: "approve" | "question";
  from: string;
  at: string;
  /** What it belongs to, in a word. */
  biz: string;
  title: string;
  body: string;
  conseq: string;
  /** The yes button. */
  action: string;
  payload: Array<[string, string]>;
  /** It asks for the go-ahead of a whole job: what `body` says, for the page to say in his language. */
  job?: { places: string[]; words: string; how: "wrote" | "said"; at: string };
  /** Why it takes a fingerprint, or null. */
  bio: string | null;
  /** Finished work to look at: Review shows it. */
  review: boolean;
  /** Finished and only waiting to be put away: on Review, never counted as needing him. */
  quiet?: boolean;
  /** The work behind it (Work opens it). */
  card?: string;
  /** It is about his money: the part of Money that settles it. */
  money?: "banks" | "accounts";
  /** For a question on a build: what an answer clears. */
  question?: { build: string; record: string };
  state: "open" | "later" | "done" | "no";
  result?: string;
  doneAt?: string;
  until?: string | null;
  canUndo?: boolean;
}
export interface NeedList {
  open: Need[];
  later: Need[];
  done: Need[];
  /** The end of the Shabbat or Yom Tov that is on or near, and its name. */
  restEnds: string | null;
  restName: string | null;
  /** Jobs he gave the go-ahead (go-ahead.ts): the ones that run, and those that ended this week. */
  jobs: GoAhead[];
}
export interface GoAhead {
  id: string;
  bot: string;
  job: string;
  /** In words. */
  places: string[];
  words: string;
  saidAt: string;
  until: string;
  live: boolean;
  /** It was used as often as one go-ahead can be. */
  spent?: boolean;
  ended?: { at: string; by: "him" | "agent" };
  /** What was allowed under it without asking, newest first; how it went is not known here. `cut`: only the beginning is shown. */
  uses: Array<{ at: string; title: string; detail: string; cut?: boolean }>;
}

export type Speed = "standard" | "fast";
export type Perm = "look" | "ask" | "act";
/** What one conversation keeps. `where`: "server", or another place this gateway can reach. */
export interface ChatChoices {
  /** "standard" = nothing picked: the model's own level. */
  effort: string;
  speed: Speed;
  perm: Perm;
  where: string;
}
export interface Choice {
  id: string;
  label: string;
  sub: string;
}
export interface Place extends Choice {
  ready: boolean;
}
export type Capability =
  | "review" | "builds" | "calendar" | "money" | "banks" | "vault" | "mail" | "connections" | "files" | "allFiles" | "search" | "studio" | "push" | "fingerprint" | "calls"
  | "speak" | "listen" | "phone" | "telegram" | "whatsapp" | "drive" | "googleCalendar"
  // Only in this app:
  | "ring" | "routines" | "tree" | "ideas" | "devices" | "terminal" | "browser" | "realweb" | "previews"
  /** Shabbat and Yom Tov are kept here (AHI_JEWISH_CALENDAR). */
  | "restDays";

export interface SetupAgent {
  id: string;
  name: string;
  role: string;
  blurb: string;
  hue: string;
  /** claude, codex or gemini. */
  brain: string;
  /** The exact model, as the model menu knows it. */
  value: string;
  modelLabel: string;
  brains: string[];
  voice: string;
  voices: Array<{ label: string; provider: string; voices: string[] }>;
  session: ChatChoices;
  /** The levels the model in use takes (none = the choice is not shown), what runs when nothing is picked, what runs now, why that is not what he picked, and the level of calls. */
  effort: { levels: string[]; own: string | null; runs: string | null; note: string; calls: string | null };
  /** What the faster lane of the model in use does and costs; null = it has none. */
  fast: string | null;
}
/** Why something is not ready: a word the app has a sentence for, in each language (src/setup/brains.ts). */
export type PartState = "ready" | "attention" | "off" | "unavailable";
export interface SetupBrain {
  id: string;
  label: string;
  ready: boolean;
  why: string | null;
  models: ReadonlyArray<{ value: string; label: string; quick?: true }>;
  /** Whether each step can be stopped and asked about on this brain. */
  checked: boolean;
}
/** GET /app/setup: one answer behind every menu, in this app and in the one before it. */
export interface Setup {
  v: number;
  user: { id: string; name: string; admin: boolean; owner: boolean; timezone: string };
  install: { version: string | null; kind: string; system: string };
  agents: SetupAgent[];
  /** The one the app opens on, and the one an opener without an agent of its own speaks to. */
  lead: string | null;
  brains: SetupBrain[];
  efforts: Choice[];
  speeds: Choice[];
  perms: Choice[];
  permUnchecked: string;
  places: Place[];
  /** Which call engines are set up here. */
  engines: Array<{ id: string; label: string }>;
  /** Who else has a door of their own here; only the owner is told. */
  people: Array<{ name: string; admin: boolean }>;
  mail: Array<{ id: string; email: string }>;
  can: Partial<Record<Capability, boolean>>;
  parts: Record<string, { state: PartState; why: string | null }>;
  /** Everything that can be linked here; only the owner is told. */
  links: {
    canOpenSetup: boolean;
    brains: Array<{ id: string; label: string; state: PartState; why: string | null; runs: boolean }>;
    voices: Array<{ id: string; label: string; speaks: boolean; listens: boolean; state: string }>;
  } | null;
}

export interface CallLine {
  role: "user" | "agent";
  text: string;
  quick?: true;
  at?: number;
}
/** One talk kept whole: a call in the app, or a phone call. */
export interface CallRecord {
  id: string;
  bot: string;
  startedAt: number;
  durationSec: number;
  turns: number;
  transcript: CallLine[];
  cut: number;
  maybeCut?: true;
  channel?: "phone";
  direction?: "inbound" | "outbound";
  ending?: string;
  summary: { text: string; at: string } | null;
  live?: true;
}

/** One idea, from words to a build. */
/** Where ideas and routines are sorted: one list for both (categories.ts). */
export interface Category {
  id: string;
  name: string;
  group: string;
}
export interface CategoryList {
  groups: Array<{ id: string; name: string }>;
  categories: Category[];
}
export interface Idea {
  id: string;
  title: string;
  /** The idea in words. */
  body: string;
  tag: string | null;
  date: string | null;
  /** The project it is filed under, or null. */
  project: { id: string; title: string } | null;
  /** Its category's id; null = not sorted yet. */
  category: string | null;
  /** unplanned: words only · planned: a plan is ready · starting, started, failed: his yes was given ·
   *  stopped: it has a build that was stopped · built: it became a build that finished, and left the list. */
  state: "unplanned" | "planned" | "starting" | "started" | "failed" | "stopped" | "built";
  /** When he asked for a plan. */
  askedAt: string | null;
  plan: string[];
  asks: Array<{ q: string; opts: string[]; pick: number }>;
  who: string;
  model: string | null;
  cost: string | null;
  time: string | null;
  touches: string | null;
  canStart: boolean;
  why: string | null;
  /** The build it became. */
  build: string | null;
}
export interface WorkNode {
  id: string;
  /** The run Pause and Stop reach, or null when nothing is running. */
  run: string | null;
  paused: boolean;
  why: string | null;
  model: string | null;
  runtime: string;
  short: string | null;
  project: { id: string; title: string; why: string | null } | null;
  kind: "build" | "fix";
  /** As on the tree. ready: only he can move it on · review: Michael is looking at it. */
  state: "queued" | "running" | "review" | "ready" | "live" | "stuck" | "closed" | null;
  log: string[] | null;
  /** It ended before it was finished: why, and the note that was left about it. `replaced` = a later run finished the job. */
  stop: { why: string; hold: string | null; replaced: boolean } | null;
}
export interface Done {
  id: string;
  who: string;
  text: string;
  at: string;
  sub: string;
  bad?: true;
  seen: boolean;
  /** Where a tap goes: a place, and what is open in it. */
  to: { place: string; sub?: Record<string, string> };
}
export interface Upcoming {
  id: string;
  at: string;
  /** "Tomorrow", when it has a day and no hour. */
  day?: true;
  title: string;
  sub: string;
  to: { place: string; sub?: Record<string, string> };
}
export interface TodayView {
  done: Done[];
  up: Upcoming[];
  /** Kept back for him over Shabbat and Yom Tov. */
  rests: boolean;
}
export interface Act {
  id: string;
  at: string;
  who: string;
  text: string;
  card?: string;
}
export interface CalItem {
  id: string;
  /** block: from his repeating week · event: a single thing on a single day. */
  kind: "block" | "event";
  start: string;
  end: string;
  title: string;
  sub: string;
  by: string;
  sacred: boolean;
  approx: boolean;
  status: "past" | "now" | "later";
  seen: boolean;
  /** Things waiting on him that belong to it. */
  unread: number;
  moved: { by: string; from: string; why: string } | null;
}
export interface CalDay {
  date: string;
  today: boolean;
  items: CalItem[];
}
export interface CalView {
  zone: string;
  today: string;
  weekStart: string;
  note: string | null;
  /** Why the week shown is not the newest one he saved. */
  error: string | null;
  days: CalDay[];
}
export interface RoutineRun {
  at: string;
  ok: boolean;
  said: string;
  ms: number;
  told?: true;
  /** It ran, and what it found needs a look. */
  look?: true;
}
/** What a routine brought back: a few parts any answer can fill (routine-card.ts). */
export interface RoutineCard {
  headline?: string;
  big?: string;
  note?: string;
  rows?: Array<{ icon: string; text: string; value?: string }>;
  list?: string[];
  look?: true;
}
/** On a message that a routine sent. */
export interface FromRoutine {
  id: string;
  title: string;
  card?: RoutineCard;
  /** The words under the card; without a card the message's own text. */
  rest?: string;
  failed?: true;
}
export interface RoutineView {
  id: string;
  /** Which state of it this is: a change made from an older one is refused. Only for his own. */
  rev?: string;
  /** His own, made on the page; otherwise one the system already had. */
  own: boolean;
  title: string;
  /** Its category's id; null = not sorted yet. */
  category: string | null;
  what: string;
  why: string;
  bot: string;
  on: boolean;
  /** When, in words. */
  when: string;
  days: number[] | null;
  time: string | null;
  every: number | null;
  next: string | null;
  running: boolean;
  checking: boolean;
  question: string | null;
  last: RoutineRun | null;
  runs: RoutineRun[];
  canRun: boolean;
  canSwitch: boolean;
  note: string | null;
  /** Its last run had nothing to say: Today leaves it out unless it failed. */
  quiet?: boolean;
}
/** One thing in the Inbox that waits for someone. */
export interface InboxItem {
  id: string;
  src: "gmail";
  title: string;
  sub: string;
  /** One line from the agent about it. */
  note: string | null;
  at: string;
  to: { mail?: string };
}
export interface InboxView {
  waiting: InboxItem[];
  counts: Record<"gmail", number>;
  /** Mail accounts Google wants a new sign-in for, and ones that did not answer this time. */
  signIn: Array<{ id: string; email: string }>;
  unread: string[];
}
export interface DeviceView {
  id: string;
  name: string;
  kind: "phone" | "laptop";
  made: string;
  seen: string;
  here: boolean;
}

export interface Prefs {
  /** Routines speak only when something fails. */
  routineq: boolean;
  /** Lock Money when he leaves it. */
  lockLeave: boolean;
  /** Hide sums while his screen is shared. */
  maskShare: boolean;
  /** Another word that opens a call from standby; the agent's own name always does. */
  wake: string;
  /** The agent may ring his phone. */
  ring: boolean;
  /** A conversation past its limit starts a new working session by itself. */
  selfclear: boolean;
  /** Which engine carries his calls. */
  engine: "standard" | "second";
}

/** true/false = a switch he may move; the other two are how it is here, always. */
export type Allowed = Record<"read" | "draft" | "send", boolean | "always" | "never">;
export interface ConnectionView {
  id: string;
  kind: "app" | "mail" | "bank";
  /** Which mark is drawn. */
  look: string;
  name: string;
  who: string | null;
  ok: boolean;
  why: string | null;
  checked: string | null;
  locked?: boolean;
  may: Allowed;
  says: Record<"read" | "draft" | "send", string>;
  open?: { place: string; sub?: Record<string, string> };
  /** The gateway writes down what the team does in it. */
  deeds?: boolean;
  /** Can be disconnected from here. */
  off: boolean;
}
export interface ConnectionsView {
  mine: ConnectionView[];
  add: Array<{ id: string; kind: "app" | "mail" | "bank"; look: string; name: string; sub: string; host: string; asks: string[]; note?: string }>;
  /** He may ask for a service that is not on the list. */
  other: boolean;
}

/** One step on the way to an answer (steps.ts). `failed` = why it did not work, where he may read that. */
export interface Step {
  n: number;
  at: string;
  kind: "said" | "did";
  line: string;
  more?: string;
  code?: string;
  failed?: string | true;
}

/** One thing found by Search. `look` is its picture where the kind alone does not say. */
export interface Found {
  kind: "message" | "call" | "work" | "project" | "idea" | "routine" | "event" | "file";
  id: string;
  title: string;
  sub: string;
  bot?: string;
  at?: string;
  look?: string;
}
export interface FoundGroup { label: string; items: Found[]; more: number }
/** A build with a page of its own to show. `up` = it answered just now. */
export interface PreviewView { id: string; title: string; who: string; live: boolean; up: boolean; at: string }

/** GET /app/call: his live call, wherever it is. `on` = the device's name, null while it is reconnecting. */
export interface LiveCall {
  live: { id: string; bot: string; startedAt: number; on: string | null } | null;
}
