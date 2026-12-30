/**
 * Work: one piece of work with its log, pausing, resuming and stopping it, ideas from words to a build, and
 * what the team did. The foreman owns the builds and Michael owns the ideas file; this reads both, and changes
 * them only the way they are changed by hand: the foreman's own scripts, its HOLD note, the idea's own Status line.
 *
 *   GET  /app/work/node?id=                 what the board does not say about one piece of work
 *   POST /app/work/act {id, do}             pause · resume · stop
 *   POST /app/work/plan/challenge {ids}     one fingerprint for several planned builds,
 *   POST /app/work/plan/start {ids, webauthn}
 *   GET  /app/ideas (what is open)  ?all=1 (and what became a build, and what was put away) · POST /app/ideas/pick {id,q,k} · /file {id,project} · /delete {id} · /restore {id}
 *   GET  /app/activity?day=                 what was done, by whom, and the month's counts
 */
import { osPath } from "../ai-root.js";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { defaultRedactor, type Redactor } from "../codex-live/redact.js";
import type { ForemanTimeline } from "../foreman-messages/timeline.js";
import { atomicWriteFile } from "../multi-user-paths.js";
import { humanize, timelineItems, type BuildDetail } from "../review/builds.js";
import { localIsoDate } from "../review/clock.js";
import type { ReviewDesk } from "../review/desk.js";
import type { FeedDesk } from "../review/feed-desk.js";
import { ideaSlug, readIdeas } from "../review/ideas.js";
import { defaultRunner, type Runner } from "../review/launches.js";
import type { UserConfig } from "../users.js";
import { readRegistry, readWorkRuns } from "../work-tree/index.js";
import { matches, sectionOfRun, stateOf, type WorkRun } from "../work-tree/tree.js";
import { withoutCode } from "../review/ledger.js";
import type { Categories } from "./categories.js";
import { AppError, StateFile, oneOf, str, type Route } from "./kit.js";
import type { Match } from "./find.js";
import type { Act, Found, Idea, WorkNode } from "./shapes.js";

export interface WorkDeps {
  review: ReviewDesk;
  feed: FeedDesk;
  timeline: Pick<ForemanTimeline, "builds" | "read">;
  buildsDir: string;
  foremanRoot?: string;
  ideasPath?: string;
  runner?: Runner;
  categories: Categories;
  /** Where a script's own words go. */
  logDir: string;
  /** The agent who looks after the builds hears about a pause in a line, so nobody restarts it behind him. */
  tell(user: UserConfig, text: string): void;
}

interface IdeasState {
  /** An idea filed by hand: idea id → project id. */
  project: Record<string, string>;
  /** A plan put away: it stays on disk. */
  away: string[];
  /** The Status line an idea had before he deleted it. */
  was: Record<string, string | null>;
  /** Why it was put away, when the clean-up did it. */
  why?: Record<string, string>;
}
const kept = new StateFile<IdeasState>("ideas.json", () => ({ project: {}, away: [], was: {} }));
const LOG_LINES = 80;
const FOUND_IN: Record<string, string> = { needs_you: "Needs you", ready: "Ready", moving: "Working", stuck: "Stuck", queued: "Next up", closed_week: "Closed" };

/** The parts of a brief he reads before saying yes: "## Plan" as steps, "## Questions" as choices, and three facts on lines of their own. */
function readPlan(text: string): Pick<Idea, "plan" | "asks" | "cost" | "time" | "touches"> & { intro: string } {
  const body = text.replace(/^---[\s\S]*?\n---\n?/, "");
  const parts = body.split(/^##\s+/m), head = parts.shift() ?? "";
  const part = (re: RegExp) => parts.find((p) => re.test(p.split("\n")[0]))?.split("\n").slice(1).join("\n") ?? "";
  const items = (s: string) => s.split("\n").flatMap((l) => /^\s{0,3}(?:\d+[.)]|[-*])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(l)?.[1].replace(/\*\*|`/g, "").trim() ?? []);
  const fact = (name: string) => new RegExp(`^\\**${name}:\\**\\s*(.+?)\\s*$`, "im").exec(body)?.[1].slice(0, 240) ?? null;
  const picked = part(/^picked in the app/i);
  const asks = items(part(/questions|needs to know/i)).flatMap((l) => {
    const m = /^(.+?\?)\s*(.+)$/.exec(l), opts = m?.[2].split(/\s+\/\s+/).map((o) => o.trim()).filter(Boolean) ?? [];
    if (!m || opts.length < 2) return [];
    const had = items(picked).find((p) => p.startsWith(m[1]))?.slice(m[1].length).trim();
    return [{ q: m[1], opts, pick: Math.max(0, opts.indexOf(had ?? "")) }];
  });
  const intro = head.replace(/^#\s+.*$/m, "").trim().split(/\n\s*\n/).filter((p) => !/^\**(cost|time|touches):/i.test(p.trim()))[0] ?? "";
  return { plan: items(part(/plan|steps/i)).slice(0, 20), asks, cost: fact("Cost"), time: fact("Time"), touches: fact("Touches"), intro: intro.replace(/\*\*|`/g, "").slice(0, 1_200) };
}
/** His answers go into the plan itself, so whoever builds it reads them. */
function writePicks(text: string, asks: Idea["asks"]): string {
  const block = `## Picked in the app\n${asks.map((a) => `- ${a.q} ${a.opts[a.pick]}`).join("\n")}\n`;
  const at = text.search(/^## Picked in the app$/m);
  if (at < 0) return `${text.replace(/\s*$/, "")}\n\n${block}`;
  const rest = text.slice(at + 3).search(/^## /m);
  return text.slice(0, at) + block + (rest < 0 ? "" : `\n${text.slice(at + 3 + rest)}`);
}
/** The idea's own Status line, and nothing else, changes. Null = that idea is not in the file. */
function setIdeaStatus(text: string, date: string, title: string, status: string | null): { text: string; was: string | null } | null {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => new RegExp(`^##\\s+${date}\\s+[—–-]+\\s+`).test(l) && l.replace(/^##\s+\S+\s+[—–-]+\s+/, "").trim().slice(0, 160) === title);
  if (at < 0) return null;
  let end = lines.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l));
  if (end < 0) end = lines.length;
  const i = lines.findIndex((l, n) => n > at && n < end && /^\*\*Status:\*\*/.test(l));
  const was = i < 0 ? null : lines[i].replace(/^\*\*Status:\*\*\s*/, "").trim();
  if (status === null) {
    if (i >= 0) lines.splice(i, 1);
  } else if (i < 0) lines.splice(at + 1, 0, `**Status:** ${status}`);
  else lines[i] = `**Status:** ${status}`;
  return { text: lines.join("\n"), was };
}

export class Work {
  private readonly root: string;
  private readonly ideasPath: string;
  private readonly runner: Runner;
  private redactor: Redactor | null = null;
  constructor(private readonly d: WorkDeps) {
    this.root = d.foremanRoot ?? osPath("foreman");
    this.ideasPath = d.ideasPath ?? "";
    this.runner = d.runner ?? defaultRunner;
  }

  private card(user: UserConfig, id: string): BuildDetail {
    const board = this.d.review.buildDetail(user.userId, id) ?? this.d.review.buildDetail(user.userId, `bld-${id}`);
    if (board) return board;
    // The tree names a build by its newest run; the board may keep it under another id.
    const all = Object.values(this.d.review.buildsView(user.userId).sections).flat();
    const c = all.find((x) => x.runs.some((r) => r.build === id));
    const found = c && this.d.review.buildDetail(user.userId, c.id);
    if (!found) throw new AppError(404, "That piece of work is no longer on the board.");
    return found;
  }
  private runOf = (c: BuildDetail) => [...c.runs].reverse().find((r) => r.state === "running")?.build ?? null;
  private hold = (run: string) => join(this.d.buildsDir, run, "HOLD");

  /** A piece of work that left the board long ago still opens from the tree: its own record says what it was. */
  private old(id: string): BuildDetail | null {
    const run = readWorkRuns(this.d.buildsDir).find((r) => r.id === id.replace(/^bld-/, ""));
    if (!run) return this.gone(id.replace(/^bld-/, ""));
    const entries = timelineItems(this.d.timeline.read(run.id)), at = (run.stateAt ?? run.lastEventAt ?? run.created).toISOString();
    const r = { build: run.id, agent: run.agent, started: run.created.toISOString(), state: run.state, cause: null, counted: true, ...(run.runtime ? { runtime: run.runtime } : {}) };
    return {
      id: `bld-${run.id}`, title: withoutCode(run.title ?? "") || humanize(run.name), order: null, kicker: "closed", from: null, opened_at: run.created.toISOString(), last_activity_at: at, ask: null, ask_build: null, ask_record: null, review_item: null,
      done: "", left: "", steps: null, now: null, checks: entries.find((e) => e.checks)?.checks ?? null, close_note: entries.find((e) => e.finished)?.finished ?? null, runs: [r], closed: { at, how: run.state }, track_ids: [], ship: null, section: "closed_week",
      timeline: [{ run: run.id, agent: run.agent, started: r.started, state: run.state, cause: null, counted: true, entries }],
    };
  }

  /** Its folder was cleared away after it closed: the board still knows what it was and when it ended. */
  private gone(build: string): BuildDetail | null {
    const t = this.d.review.tracks.all().find((x) => x.source === "build" && x.builds.includes(build));
    if (!t) return null;
    const entries = timelineItems(this.d.timeline.read(build)), at = t.closed_at ?? t.updated, state = t.closed_at ? "done" : "abandoned", note = entries.find((e) => e.finished)?.finished ?? "It is finished. Its folder was cleared away, so only this line is left of it.";
    return {
      id: t.id, title: humanize(t.title), order: null, kicker: "closed", from: null, opened_at: t.created, last_activity_at: at, ask: null, ask_build: null, ask_record: null, review_item: null, done: "", left: "", steps: null, now: null,
      checks: entries.find((e) => e.checks)?.checks ?? null, close_note: note, runs: [{ build, agent: "", started: t.created, state, cause: null, counted: true }], closed: { at, how: t.closed_how ?? "closed" }, track_ids: [], ship: null, section: "closed_week",
      timeline: [{ run: build, agent: "", started: t.created, state, cause: null, counted: true, entries }],
    };
  }

  node(user: UserConfig, id: string, withLog: boolean): WorkNode & { card: BuildDetail } {
    let card: BuildDetail;
    try {
      card = this.card(user, id);
    } catch (err) {
      const old = this.old(id);
      if (!old) throw err;
      card = old;
    }
    const newest = card.runs.at(-1)?.build ?? "", run = this.runOf(card);
    const all = readWorkRuns(this.d.buildsDir), meta = all.find((r) => r.id === (run ?? newest));
    const reg = readRegistry(this.root), name = (meta?.name ?? "").replace(/-\d{8}$/, "");
    const p = reg.projects.find((x) => x.id === meta?.project) ?? reg.projects.find((x) => matches(x.match, name)) ?? null;
    return {
      card, id: card.id, run, paused: !!run && existsSync(this.hold(run)), why: meta?.why ?? null, model: meta?.model ?? null, runtime: meta?.runtime ?? "claude", short: meta?.short ?? null,
      project: p ? { id: p.id, title: p.title, why: p.why ?? null } : null, kind: meta?.level === "fix" || (meta?.short ? meta.short.startsWith("F-") : matches(p?.fixes, name)) ? "fix" : "build", log: withLog ? this.log(run ?? newest) : null,
      state: meta ? stateOf(meta, sectionOfRun(card, card.section, meta), all.filter((r) => card.runs.some((x) => x.build === r.id))) : null,
      stop: run || !meta ? null : this.stopOf(meta),
    };
  }
  /** Why a run ended without finishing, in words, with the note that was left in its folder. */
  private stopOf(r: WorkRun): WorkNode["stop"] {
    if (!r.superseded?.done && r.state !== "abandoned" && r.state !== "failed" && r.state !== "stalled") return null;
    const clean = (this.redactor ??= defaultRedactor()), hold = this.hold(r.id), said = (r.stateDetail ?? "").replace(/^ledger hygiene [\d-]+:\s*/i, "");
    const note = existsSync(hold) ? clean.redact(readFileSync(hold, "utf8").slice(0, 4_000)).trim() : null;
    const why = r.superseded?.done ? "This run was replaced, and the later one finished the job."
      : /never (launched|ran)/i.test(said) ? "It never started."
      : /session (died|gone)|OOM|heartbeat|tmux/i.test(said) ? "Its session broke off before it was finished."
      : !said || /^(closed by foreman|abandoned|rc=\d+)$/i.test(said) ? "It was closed before it was finished."
      : clean.redact(said).slice(0, 300);
    return { why, hold: note, replaced: !!r.superseded?.done };
  }
  private log(run: string): string[] {
    const clean = (this.redactor ??= defaultRedactor());
    const f = join(this.d.buildsDir, run, "events.jsonl");
    if (!/^[\w.-]+$/.test(run) || !existsSync(f)) return [];
    const time = new Intl.DateTimeFormat("en-US", { timeZone: this.d.review.cfg.tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return readFileSync(f, "utf8").trim().split("\n").slice(-LOG_LINES).flatMap((l) => {
      try {
        const e = JSON.parse(l) as { ts: number; type: string; detail?: string };
        return [`${time.format(new Date(e.ts * 1000))}  ${e.type}${e.detail ? `  ${clean.redact(String(e.detail)).replaceAll(homedir(), "~").replace(/\s+/g, " ").slice(0, 300)}` : ""}`];
      } catch {
        return [];
      }
    });
  }

  private script(name: string, args: string[]): void {
    const unit = `ahi-app-${name.replace(/\W/g, "-")}-${Date.now().toString(36)}`;
    const r = this.runner({ script: join(this.root, "bin", name), args, cwd: this.root, unit, logPath: join(this.d.logDir, `${unit}.log`) });
    if (!r.ok) throw new AppError(503, "The builders could not be reached. Try again in a minute.");
  }
  act(user: UserConfig, id: string, what: "pause" | "resume" | "stop"): { ok: true; paused: boolean } {
    const c = this.card(user, id), run = this.runOf(c);
    if (!run) throw new AppError(409, "It is not running any more.");
    const hold = this.hold(run), held = existsSync(hold), gemini = c.runs.find((r) => r.build === run)?.runtime === "gemini";
    if (what === "pause") {
      if (held) return { ok: true, paused: true };
      // The note comes first: from here on nobody nudges it, whatever the keystroke does.
      writeFileSync(hold, `Paused by ${user.name} from the app at ${new Date().toISOString()}. It waits until it is resumed there.\n`);
      try {
        if (gemini) this.script("build_say.sh", [run, `${user.name} paused this from the app. Stop at the next safe point and wait.`]);
        else this.script("build_keys.sh", [run, "raw", "Escape"]);
      } catch (err) {
        renameSync(hold, `${hold}.failed`);
        throw err;
      }
      this.d.tell(user, `${user.name} paused “${c.title}” (${run}) from the app. Leave it paused until it is resumed there. No reply is needed.`);
      return { ok: true, paused: true };
    }
    if (what === "resume") {
      if (!held) return { ok: true, paused: false };
      this.script("build_say.sh", [run, `${user.name} resumed this from the app. Carry on from where you stopped.`]);
      // Kept, not deleted: it may be somebody else's note about why the work waited.
      renameSync(hold, `${hold}.lifted-${Date.now()}`);
      return { ok: true, paused: false };
    }
    this.script("build_done.sh", [run, "abandoned"]);
    this.d.tell(user, `${user.name} stopped “${c.title}” (${run}) from the app. What it made so far is kept. Do not start it again unless ${user.name} asks. No reply is needed.`);
    return { ok: true, paused: false };
  }

  /** A line typed under a build's log goes to its builder as words, never to a shell. */
  say(user: UserConfig, id: string, text: string): void {
    const c = this.card(user, id), run = this.runOf(c);
    if (!run) throw new AppError(409, "It is not running any more, so nobody would read it. Say it in the chat instead.");
    this.script("build_say.sh", [run, `${user.name} says from the app: ${text}`]);
    this.d.tell(user, `${user.name} told the builder of “${c.title}” (${run}) from the app: “${text}” It was handed over already. No reply is needed.`);
  }

  /** Every idea and every plan there is, those that became a build too (`built`). */
  private every(user: UserConfig): Idea[] {
    const cards = new Map(readIdeas(this.ideasPath).cards.map((c) => [c.id, c])), s = kept.read(), reg = readRegistry(this.root);
    const rows = this.d.feed.view(user.userId).rows.filter((r) => /^(idea|brief)-/.test(r.id) && r.status !== "gone" && !s.away.includes(r.id));
    const list = rows.map((r): Idea => {
      const c = cards.get(r.id), b = r.start?.brief, built = r.start?.built ?? null, l = r.start?.launch;
      // A finished one is a line in a list: its plan is not read.
      const plan = b && built?.state !== "done" ? readPlan(this.brief(b.path)) : null;
      const pid = s.project[r.id] ?? (b && reg.projects.find((p) => matches(p.match, b.name))?.id), p = reg.projects.find((x) => x.id === pid);
      return {
        id: r.id, title: r.what, body: c?.body || plan?.intro || b?.summary || "", tag: c?.tag ?? null, date: c?.date ?? null, project: p ? { id: p.id, title: p.title } : null,
        category: null,
        state: built ? ({ done: "built", running: "started", stopped: "stopped" } as const)[built.state] : !b ? "unplanned" : r.status === "starting" ? "starting" : r.status === "running" ? "started" : r.status === "failed" ? "failed" : "planned",
        askedAt: r.action.kind === "ask-brief" ? r.action.asked_at : null,
        plan: plan?.plan.length ? plan.plan : (c?.steps.map((x) => x.text) ?? []), asks: plan?.asks ?? [], who: b?.agent ?? "michael", model: b?.model ?? null, cost: plan?.cost ?? null, time: plan?.time ?? null, touches: plan?.touches ?? null,
        canStart: !!r.start?.ok, why: r.status === "failed" ? (l?.error ?? "It did not start.") : (r.start?.why ?? null), build: built?.build ?? (r.action.kind === "watch" ? r.action.build : (l?.build_id ?? null)),
      };
    });
    const open = list.filter((i) => i.state !== "built");
    this.d.categories.sort(open.map((i) => ({ key: `idea:${i.id}`, title: i.title, text: `${i.tag ?? ""} ${i.body}`, project: i.project?.id }))).forEach((c, n) => void (open[n].category = c));
    return list;
  }
  /** What is still an idea or a plan. One that was built is a build now, and stands on the tree. */
  ideas(user: UserConfig): Idea[] {
    return this.every(user).filter((i) => i.state !== "built");
  }
  /** What left the list, and where it went. */
  private left(user: UserConfig): { built: Array<{ id: string; title: string; build: string }>; away: Array<{ id: string; title: string; why: string | null }> } {
    const s = kept.read(), titles = new Map([...readIdeas(this.ideasPath).cards.map((c) => [c.id, c.title] as const), ...this.d.feed.view(user.userId).rows.map((r) => [r.id, r.what] as const)]);
    return {
      built: this.every(user).filter((i) => i.state === "built").map((i) => ({ id: i.id, title: i.title, build: i.build! })).sort((a, b) => b.build.localeCompare(a.build)),
      away: [...s.away].reverse().map((id) => ({ id, title: titles.get(id) ?? humanize(id.replace(/^(idea|brief)-/, "")), why: s.why?.[id] ?? null })),
    };
  }
  private projects(): Array<{ id: string; title: string; category: string | null }> {
    const all = readRegistry(this.root).projects, at = this.d.categories.sort(all.map((p) => ({ key: `project:${p.id}`, title: p.title, text: p.why, project: p.id })));
    return all.map((p, n) => ({ id: p.id, title: p.title, category: at[n] }));
  }
  private brief = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  };
  idea(user: UserConfig, id: string): Idea {
    const i = this.every(user).find((x) => x.id === id);
    if (!i) throw new AppError(404, "That idea is no longer there.");
    return i;
  }
  /** A new card at the end of the vault, in his words. Lines that would read as a heading or a field are set in a step, so words never become structure. */
  add(user: UserConfig, words: string, from: string | null): { id: string } {
    const first = words.split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "", date = localIsoDate(new Date(), this.d.review.cfg.tz);
    if (!first) throw new AppError(400, "There are no words in it to make a job from.");
    const text = existsSync(this.ideasPath) ? readFileSync(this.ideasPath, "utf8") : "# Ideas\n", taken = new Set(readIdeas(this.ideasPath).cards.map((c) => c.id));
    const base = first.length > 70 ? `${first.slice(0, 69).replace(/\s+\S*$/, "")}…` : first;
    let title = base;
    for (let n = 2; taken.has(`idea-${date}-${ideaSlug(title)}`); n++) title = `${base.slice(0, 30).trim()} ${n}`;
    const body = words.split("\n").map((l) => (/^\s*(#|\*\*(Tag|Status):|-\s*\[)/.test(l) ? `  ${l.replace(/^\s*[#*\-]+\s*/, "")}` : l)).join("\n").trim();
    atomicWriteFile(this.ideasPath, `${text.trimEnd()}\n\n## ${date} — ${title}\n**Tag:** job\n**Status:** parked\n${from ? `From ${from}.\n` : ""}${body}\n`);
    console.log(`[work] ${user.userId} filed a job from the app`);
    return { id: `idea-${date}-${ideaSlug(title)}` };
  }
  pick(user: UserConfig, id: string, q: number, k: number): Idea {
    const i = this.idea(user, id), path = this.d.feed.row(user.userId, id)?.start?.brief?.path;
    if (!path || !i.asks[q]?.opts[k]) throw new AppError(400, "That isn't one of the choices.");
    if (i.state === "starting" || i.state === "started" || i.state === "built" || i.state === "stopped") throw new AppError(409, "It has started already. Tell the builder in the chat instead.");
    i.asks[q].pick = k;
    atomicWriteFile(path, writePicks(this.brief(path), i.asks));
    return i;
  }
  file(user: UserConfig, id: string, project: string | null): Idea {
    this.idea(user, id);
    if (project && !readRegistry(this.root).projects.some((p) => p.id === project)) throw new AppError(404, "That project isn't there.");
    // The project says where it belongs now.
    if (project) this.d.categories.put(`idea:${id}`, null);
    kept.change((s) => void (project ? (s.project[id] = project) : delete s.project[id]));
    return this.idea(user, id);
  }
  remove(user: UserConfig, id: string, back: boolean): void {
    if (!back) this.idea(user, id);
    const c = readIdeas(this.ideasPath).cards.find((x) => x.id === id), s = kept.read();
    if (back && !s.away.includes(id)) throw new AppError(404, "That idea can no longer be brought back.");
    if (c) {
      const text = readFileSync(this.ideasPath, "utf8"), out = setIdeaStatus(text, c.date, c.title, back ? (s.was[id] ?? null) : "dropped");
      if (!out) throw new AppError(404, "That idea is no longer there.");
      kept.change((k) => void (back ? delete k.was[id] : (k.was[id] = out.was)));
      atomicWriteFile(this.ideasPath, out.text);
    }
    kept.change((k) => {
      k.away = back ? k.away.filter((x) => x !== id) : [...new Set([...k.away, id])];
      if (back && k.why) delete k.why[id];
    });
  }

  /** What was finished on a day, by whom, newest first: the builders' own reports and his decisions. */
  activity(user: UserConfig, day: string): Act[] {
    const tz = this.d.review.cfg.tz, out: Act[] = [], on = (at: string) => localIsoDate(new Date(at), tz) === day;
    const runs = new Map(readWorkRuns(this.d.buildsDir).map((r) => [r.id, r]));
    for (const { build, updated } of this.d.timeline.builds()) {
      if (localIsoDate(new Date(updated), tz) < day) break;
      const run = runs.get(build);
      timelineItems(this.d.timeline.read(build)).forEach((e, n) => {
        if (!e.finished || !on(e.at)) return;
        out.push({ id: `${build}-${n}`, at: e.at, who: e.kind === "note" || e.kind === "ship" ? "michael" : (run?.agent ?? ""), text: e.finished, card: `bld-${build}` });
      });
    }
    for (const i of this.d.review.itemsFor(user.userId)) {
      if (on(i.created)) out.push({ id: `${i.id}-asked`, at: i.created, who: i.created_by, text: `Asked for your yes: ${i.title}` });
      if (i.done_at && on(i.done_at)) out.push({ id: `${i.id}-done`, at: i.done_at, who: i.created_by, text: `Done: ${i.title}` });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }

  routes(on: Route): void {
    const ids = (v: unknown) => {
      if (!Array.isArray(v) || !v.length || v.length > 12 || v.some((x) => typeof x !== "string" || !x || x.length > 200)) throw new AppError(400, "Nothing to start was named.");
      return v as string[];
    };
    const done = <T extends { ok: boolean }>(r: T): T => {
      if (!r.ok) throw new AppError((r as unknown as { status: 404 | 409 }).status, (r as unknown as { reason: string }).reason);
      return r;
    };
    on("post", "/app/work/say", "owner", ({ user, body }) => this.say(user, str(body.id, "The piece of work"), str(body.text, "What to say", 2000)));
    on("get", "/app/work/node", "admin", ({ c, user }) => this.node(user, str(c.req.query("id"), "The piece of work"), c.req.query("log") === "1"));
    on("post", "/app/work/act", "owner", ({ user, body }) => this.act(user, str(body.id, "The piece of work"), oneOf(body.do, ["pause", "resume", "stop"] as const, "That")));
    on("post", "/app/work/plan/challenge", "owner", async ({ user, body }) => done(await this.d.feed.planChallenge(user.userId, ids(body.ids))));
    on("post", "/app/work/plan/start", "owner", async ({ user, body }) => done(await this.d.feed.startPlan(user.userId, ids(body.ids), body.webauthn, user.userId)));
    on("get", "/app/ideas", "admin", ({ c, user }) => ({
      ideas: this.ideas(user), projects: this.projects(), ...this.d.categories.list(),
      ...(c.req.query("all") === "1" ? { left: this.left(user) } : {}),
    }));
    on("post", "/app/ideas", "owner", ({ user, body }) => ({ idea: this.add(user, str(body.text, "The job", 8_000), typeof body.from === "string" ? body.from.replace(/\s+/g, " ").slice(0, 80) : null) }));
    on("post", "/app/ideas/pick", "owner", ({ user, body }) => this.pick(user, str(body.id, "The idea"), Number(body.q), Number(body.k)));
    on("post", "/app/ideas/file", "owner", ({ user, body }) => this.file(user, str(body.id, "The idea"), body.project ? str(body.project, "The project") : null));
    on("post", "/app/ideas/delete", "owner", ({ user, body }) => this.remove(user, str(body.id, "The idea"), false));
    on("post", "/app/ideas/restore", "owner", ({ user, body }) => this.remove(user, str(body.id, "The idea"), true));
    on("get", "/app/activity", "admin", ({ c, user }) => {
      const day = c.req.query("day") ?? localIsoDate(new Date(), this.d.review.cfg.tz);
      if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new AppError(400, "That isn't a day.");
      return { day, items: this.activity(user, day) };
    });
  }

  /** What a message about one of these carries. */
  describeWork(user: UserConfig, id: string): string | null {
    if (!user.admin) return null;
    try {
      const n = this.node(user, id, false), c = n.card, said = c.timeline.flatMap((t) => t.entries).slice(0, 6).map((e) => `- ${e.at}: ${[e.finished, e.now && `now: ${e.now}`, e.question && `asks: ${e.question}`].filter(Boolean).join(" ")}`);
      return [`${n.kind === "fix" ? "Fix" : "Build"} “${c.title}”${n.short ? `, ${n.short}` : ""} (${n.run ?? c.runs.at(-1)?.build ?? c.id}).`, `State: ${n.paused ? "paused" : c.section.replace("_", " ")}.`, n.stop && `How it ended: ${n.stop.why}`, n.stop?.hold && `The hold note left on it: ${n.stop.hold}`, n.project && `Project: ${n.project.title}.`, n.why && `Why: ${n.why}`, c.now && `Now: ${c.now.text}`, c.ask && `It asks: ${c.ask}`, c.close_note && `Closing note: ${c.close_note}`, c.checks && `Checks: ${c.checks.passed} of ${c.checks.total}.`, said.length ? `Its last reports:\n${said.join("\n")}` : ""].filter(Boolean).join("\n");
    } catch (err) {
      if (err instanceof AppError) return null;
      throw err;
    }
  }
  describeIdea(user: UserConfig, id: string): string | null {
    const i = user.admin ? this.every(user).find((x) => x.id === id) : null;
    if (!i) return null;
    return [`Idea “${i.title}” (${i.id}), ${i.state}.`, i.project && `Filed under: ${i.project.title}.`, i.body, i.plan.length ? `The plan:\n${i.plan.map((p, n) => `${n + 1}. ${p}`).join("\n")}` : "It has no plan yet.", ...i.asks.map((a) => `${a.q} Picked: ${a.opts[a.pick]}.`), i.build && `It became the build ${i.build}.`].filter(Boolean).join("\n");
  }
  /** For Search: what is on the board first, then what left it long ago. */
  find(user: UserConfig, match: Match): Found[] {
    if (!user.admin) return [];
    const reg = readRegistry(this.root), seen = new Set<string>(), out: Found[] = [], coded: Found[] = [], runs = readWorkRuns(this.d.buildsDir).reverse(), byId = new Map(runs.map((r) => [r.id, r]));
    // "12", "B-12" and "b12" are all its code; what has that code comes first.
    const code = (r: WorkRun | undefined) => (r?.short ? `${r.short} ${r.short.replace("-", "")}` : null), put = (f: Found, codes: Array<string | null>) => void (codes.some((x) => x && match(x)) ? coded : out).push(f);
    const sub = (short: string | null | undefined, word: string) => [short, word].filter(Boolean).join("\u00a0· ");
    for (const p of reg.projects) if (match(p.title, p.why)) out.push({ kind: "project", id: p.id, title: p.title, sub: "Project" });
    for (const [part, cards] of Object.entries(this.d.review.buildsView(user.userId).sections)) for (const c of cards) {
      c.runs.forEach((r) => seen.add(r.build));
      const mine = c.runs.map((r) => byId.get(r.build)), codes = mine.map(code);
      if (match(c.title, c.now?.text, ...codes, ...c.runs.map((r) => r.build))) put({ kind: "work", id: c.id, title: c.title, sub: sub(mine.filter((r) => r?.short).at(-1)?.short, FOUND_IN[part] ?? "Work"), at: c.last_activity_at ?? undefined }, codes);
    }
    for (const i of this.ideas(user)) if (match(i.title, i.body)) out.push({ kind: "idea", id: i.id, title: i.title, sub: i.plan.length ? "Idea with a plan" : "Idea" });
    for (const r of runs) if (!seen.has(r.id) && match(r.title ?? r.name, r.id, code(r))) put({ kind: "work", id: `bld-${r.id}`, title: withoutCode(r.title ?? "") || r.name, sub: sub(r.short, "Closed") }, [code(r)]);
    return [...coded, ...out];
  }
  describeProject(user: UserConfig, id: string): string | null {
    const p = user.admin ? readRegistry(this.root).projects.find((x) => x.id === id) : null;
    if (!p) return null;
    const runs = readWorkRuns(this.d.buildsDir).filter((r) => r.project === p.id || (!r.project && matches(p.match, r.name.replace(/-\d{8}$/, "")))).slice(-15).reverse();
    return [`Project “${p.title}” (${p.id}).`, p.why && `Why: ${p.why}`, p.doneWhen && `Done when: ${p.doneWhen}`, `Its latest builds:\n${runs.map((r) => `- ${r.title ?? r.name} (${r.id}): ${r.state}`).join("\n") || "none"}`].filter(Boolean).join("\n");
  }
}
