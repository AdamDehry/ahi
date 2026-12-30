/**
 * How an agent got to its answer: every remark it made on the way and every tool it turned to, as one plain
 * line each. The chat shows the newest while it works, and the finished message keeps the list behind
 * "How I got here".
 *
 * What may be in a step: what was done, in words; for the owner also the command itself or the reason it did
 * not work. What never is: anything typed into a page or handed to an app, what a tool answered when it
 * worked, and anything that looks like a key, a password or an account number. Everything is masked before
 * it is shortened, sent or stored.
 *
 *   GET  /app/steps?id=     the steps of one of his own messages
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { defaultRedactor } from "../codex-live/redact.js";
import { atomicWriteJson, gatewayStateRoot } from "../multi-user-paths.js";
import { AppError, cut, type Route } from "./kit.js";
import type { Step } from "./shapes.js";

/** What a brain reports about its own work, as it comes. Never sent anywhere like this. */
export type RawStep = { kind: "tool"; id?: string; name: string; input?: unknown } | { kind: "result"; id: string; failed: boolean; text: string };

const redactor = defaultRedactor();
const HIDDEN = "[hidden]";
/** Ways a command, or what came back from one, carries a secret that the shapes and names in the redactor do not cover. The first group stays. */
const CARRIES: RegExp[] = [
  /\b(\w*(?:PASS|PASSWD|PASSWORD|PWD|SECRET|TOKEN|APIKEY|API_KEY)\w*=)(?!\$)(?:"[^"]*"|'[^']*'|\S+)/gi,
  /((?:^|\s)--?(?:password|passwd|pass|pw|token|secret|api-?key|auth|otp|pin|code)(?:=|\s+))(?!\$)(?:"[^"]*"|'[^']*'|\S+)/gi,
  /(\bsshpass\s+-p\s*)(?:"[^"]*"|'[^']*'|\S+)/gi,
  /((?:^|\s)(?:-u|--user)(?:=|\s*)["']?[^\s:"']+:)[^\s"']+/g,
  /(\b(?:mysql|mysqldump|mariadb)\b[^\n|;]*?\s-p)[^\s]+/gi,
  /(\b(?:cookie|authorization|x-api-key)\s*:\s*)[^"'\n]+/gi,
  /(["'](?:password|passwd|pass|token|secret|otp|pin|code|api_?key)["']\s*:\s*)(?:"[^"]*"|'[^']*'|[^\s,}]+)/gi,
  /(\b(?:password|passcode|passphrase|pin|otp|secret|token)s?\b(?:\s+(?:is|was|of|for))?\s*:?\s+["'“]?)[^\s"'”,;]*\d[^\s"'”,;]*/gi,
];
const NUMBERS = /\b(?:\d{4}[ -]){3}\d{1,7}\b|\b\d{3}-\d{2}-\d{4}\b|\b\d{9,}\b/g;
/** A short one, the three digits of a card for instance, only where it stands by itself: "12" must not blot out half of "2026-12-28". */
const alone = (v: string) => new RegExp(`(?<![\\w.:/-])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-]|[.:]\\d)`, "g");
/**
 * Safe to show. Whole first, shortened after: a cut could leave half of something the rules know only whole.
 * `known`: secrets already met in this turn; one that was in a command is hidden wherever it comes back.
 */
export function clean(text: string, known: Set<string> = new Set()): string {
  let out = text;
  for (const re of CARRIES) out = out.replace(re, (whole: string, head: string) => {
    const v = whole.slice(head.length).replace(/^["']|["']$/g, "");
    if (v) known.add(v);
    return `${head}${HIDDEN}`;
  });
  for (const v of [...known].sort((a, b) => b.length - a.length)) out = v.length >= 4 ? out.split(v).join(HIDDEN) : out.replace(alone(v), HIDDEN);
  return redactor.redact(out).replace(NUMBERS, HIDDEN);
}
/** What was typed into a field that asks for a secret. */
function typed(input: unknown): string[] {
  const i = (input ?? {}) as Record<string, unknown>, fields = Array.isArray(i.fields) ? (i.fields as Array<Record<string, unknown>>) : [i];
  return fields.filter((f) => /pass|pin\b|code|secret|token|card|cvv|security|social|ssn/i.test(`${f?.element ?? ""} ${f?.name ?? ""} ${f?.type ?? ""}`)).flatMap((f) => [f.text, f.value]).filter((v): v is string => typeof v === "string" && v.trim() !== "");
}

const base = (p: unknown) => String(p ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
const words = (s: string) => s.replace(/[_-]+/g, " ").trim();
const host = (u: unknown) => {
  try {
    return new URL(String(u)).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
const quoted = (v: unknown) => (typeof v === "string" && v.trim() ? `“${cut(v.trim().replace(/\s+/g, " "), 80)}”` : "");
const BROWSER: Array<[RegExp, string]> = [[/navigate_back/, "Went back a page"], [/navigate|open|goto/, "Opened a page in the browser"], [/click|tap/, "Pressed something on the page"], [/type|fill|select|press_key/, "Filled something in on the page"], [/snapshot|screenshot|look/, "Looked at the page"], [/wait/, "Waited for the page"]];

/** One tool, in words. `plain` = what anyone may read; `more` and `code` are the owner's. */
export function describeTool(name: string, input: unknown): { plain: string; line: string; more?: string; code?: string } {
  const i = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>, s = (k: string) => (typeof i[k] === "string" ? (i[k] as string) : "");
  const say = (plain: string, tail = "", more = "", code = "") => ({ plain, line: tail ? `${plain}\u00a0· ${tail}` : plain, ...(more ? { more } : {}), ...(code ? { code } : {}) });
  const file = s("file_path") || s("notebook_path") || s("path");
  switch (name) {
    case "Bash": return say("Ran a command", s("description"), "", Array.isArray(i.command) ? i.command.join(" ") : s("command"));
    case "BashOutput": case "TaskOutput": return say("Checked on something still running");
    case "KillShell": case "KillBash": case "TaskStop": return say("Stopped something that was running");
    case "Read": case "NotebookRead": return say("Read a file", base(file), file);
    case "Edit": case "MultiEdit": case "NotebookEdit": return say("Changed a file", base(file), file);
    case "Write": return say("Wrote a file", base(file), file);
    case "Grep": return say("Searched the files", quoted(i.pattern), file && `In ${file}`);
    case "Glob": case "LS": return say("Looked for files", quoted(i.pattern), file && `In ${file}`);
    case "WebSearch": return say("Searched the web", quoted(i.query));
    case "WebFetch": return say("Read a page", host(i.url));
    case "Task": case "Agent": return say("Handed part of it on", s("description"));
    case "TodoWrite": case "TaskCreate": case "TaskUpdate": return say("Planned the next steps");
    case "Skill": return say("Opened a guide", words(s("skill")));
    case "ToolSearch": return say("Looked for the right tool");
  }
  const m = /^mcp(?:__|:)(.+?)(?:__|\.)(.+)$/.exec(name);
  if (!m) return say(`Used ${words(name)}`);
  const app = m[1].replace(/^ahiapp_/, ""), tool = m[2].startsWith(`${app}-`) ? m[2].slice(app.length + 1) : m[2];
  if (m[1] === "ahiapp_show") return say("Got something ready to show", s("title") || base(s("path")) || host(i.url));
  if (/playwright|browser|chrome/i.test(app) || /^browser_/.test(tool)) return say(BROWSER.find(([re]) => re.test(tool))?.[1] ?? "Used the browser", host(i.url));
  return say(`Used ${words(app).replace(/^claude ai /i, "").replace(/^./, (c) => c.toUpperCase())}`, words(tool));
}

const MOST = 400;
/** A search that finds nothing ends "badly" for the shell; it is not something that went wrong. */
const NOTHING = /^\s*(?:Error: )?Exit code 1\s*$/;

/** The steps of one turn. `tell` hears each as it comes, and again when it turns out not to have worked. */
export class Steps {
  private readonly list: Step[] = [];
  private readonly byTool = new Map<string, Step>();
  private readonly known = new Set<string>();
  private readonly clean = (s: string) => clean(s, this.known);
  constructor(private readonly full: boolean, private readonly tell: (s: Step) => void = () => {}) {}

  all(): Step[] {
    return this.list;
  }
  private add(s: Omit<Step, "n" | "at">): Step | null {
    if (this.list.length >= MOST) return null;
    const step = { n: this.list.length, at: new Date().toISOString(), ...s };
    this.list.push(step);
    this.tell(step);
    return step;
  }
  /** Words it wrote before it turned to the next tool. */
  said(text: string): void {
    const t = this.clean(text).trim();
    if (t) this.add({ kind: "said", line: cut(t, 2000) });
  }
  took(r: RawStep): void {
    if (r.kind === "tool") {
      for (const v of typed(r.input)) this.known.add(v);
      const d = describeTool(r.name, r.input);
      const code = d.code ? this.clean(d.code) : ""; // first: what it hides is hidden in the words about it too
      const s = this.add({ kind: "did", line: this.full ? cut(this.clean(d.line).replace(/[ \t\r\n]+/g, " "), 200) : d.plain, ...(this.full && d.more ? { more: cut(this.clean(d.more), 400) } : {}), ...(this.full && code ? { code: cut(code, 1500) } : {}) });
      if (s && r.id) this.byTool.set(r.id, s);
      return;
    }
    const s = this.byTool.get(r.id);
    if (!s || !r.failed || NOTHING.test(r.text)) return;
    s.failed = this.full ? cut(this.clean(r.text.replace(/<\/?[a-z_]+>/g, "")).trim(), 500) || true : true;
    this.tell(s);
  }

  /** Kept beside the message it led to; what the message carries is only this. Null when there is nothing to tell. */
  save(userId: string): { id: string; n: number } | null {
    if (!this.list.some((s) => s.kind === "did")) return null;
    const id = randomUUID(), dir = dirOf(userId);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      atomicWriteJson(join(dir, `${id}.json`), this.list);
      trim(dir);
      return { id, n: this.list.length };
    } catch (e) {
      console.warn(`[steps] not kept: ${(e as Error).message}`);
      return null; // the answer matters more than how it came about
    }
  }
}

/** One folder for one person: what cannot stand in a folder name is spelled out, so no two ids share one. */
const folder = (userId: string) => userId.replace(/[^\w-]/gu, (c) => `=${c.codePointAt(0)!.toString(16)}=`);
const dirOf = (userId: string) => join(gatewayStateRoot(), "app", "steps", folder(userId));
/** The newest answers keep theirs. */
const KEPT = 600;
function trim(dir: string): void {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  if (files.length <= KEPT + 50) return;
  for (const f of files.map((f) => ({ f, at: statSync(join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at).slice(KEPT)) rmSync(join(dir, f.f), { force: true });
}

export function stepRoutes(on: Route): void {
  on("get", "/app/steps", "user", ({ c, user }): { steps: Step[] } => {
    const id = String(c.req.query("id") ?? ""), p = join(dirOf(user.userId), `${id}.json`);
    if (!/^[0-9a-f-]{36}$/.test(id) || !existsSync(p)) throw new AppError(404, "The steps of this one are not kept any more.");
    return { steps: JSON.parse(readFileSync(p, "utf8")) as Step[] };
  });
}
