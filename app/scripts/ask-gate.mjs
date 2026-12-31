#!/usr/bin/env node
/**
 * The gate in front of every tool an agent uses in a chat turn: a hook of Claude, Codex and Gemini alike
 * (src/app-next/gate.ts, src/runtimes/hooked.ts).
 *
 *   look  reads only; anything that could change something is refused
 *   ask   the same reads run; everything else waits for a yes in the app
 *   act   as always, except money, publishing, and a message to anybody the owner never wrote to himself, which wait
 *         for a yes. What an app answers after a send counts for nothing: no answer says for certain whom it reached.
 *         Publishing for a job the owner gave the go-ahead runs (src/app-next/go-ahead.ts)
 *   boxed the program's own sandbox lets nothing be changed; money, a message and publishing are refused here too
 *
 * What is a read is a short list of commands whose every flag is known, never a guess: a command it cannot
 * read in full counts as a change. In "act" a change runs, and an address or a tool on the money, message or publish
 * list asks unless that very command only reads (ask-lines.mjs). If the gateway cannot be asked, the answer is no.
 *
 * A connected app's tool is a read only when the app, the tool and every field it is given are on the list we ship
 * (ask-apps.mjs). A tool of any other server never is, whatever it is called or says of itself.
 *
 * An address where being opened does something (deeds.mjs: a vote, a list left, a thing confirmed or deleted) is no
 * read, whichever tool fetches it: "look" refuses it, the others ask.
 *
 * What it cannot see: in "act", a send or a payment made from inside a script it is asked to run; and where a page that
 * is fetched leads on to by itself.
 */
import { realpathSync } from "node:fs";
import { request } from "node:http";
import { pathToFileURL } from "node:url";
import { OUR_SERVERS, appReads } from "./ask-apps.mjs";
import { deedAt } from "./deeds.mjs";
import { judgeLine, namedFiles, readOnlyCommand, sentWith, startsPrograms } from "./ask-lines.mjs";

export { APP_READS } from "./ask-apps.mjs";
export { ALWAYS } from "./ask-lines.mjs";

const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "WebSearch", "WebFetch", "TodoWrite", "ToolSearch", "Skill", "Task", "Agent", "BashOutput", "TaskOutput", "TaskList", "TaskGet", "TaskCreate", "TaskUpdate", "ListMcpResourcesTool", "ReadMcpResourceTool", "ExitPlanMode", "EnterPlanMode", "AskUserQuestion"]);

/**
 * The line a shell tool was given, whatever its maker calls the field; null when none can be read, or two do not agree.
 * A list of words is a line inside a shell only for the system's own sh, bash and zsh; any other program is judged as itself.
 */
export function shellLine(input) {
  const one = [input?.command, input?.cmd].filter((v) => v !== undefined && v !== null).map((v) => {
    if (typeof v === "string") return v;
    if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === "string")) return "";
    return v.length === 3 && /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh$/.test(v[0]) && /^-l?c$/.test(v[1]) ? v[2] : v.map((x) => `'${x.replaceAll("'", `'\\''`)}'`).join(" ");
  });
  return one.length && one[0].trim() && one.every((x) => x === one[0]) ? one[0] : null;
}

export function isRead(tool, input, cwd) {
  if (tool === "Bash") {
    const line = shellLine(input) ?? "";
    return !input?.run_in_background && readOnlyCommand(line) && !startsPrograms(line, cwd);
  }
  const app = /^mcp__ahiapp_([a-z0-9]+)__(.+)$/.exec(tool);
  return app ? appReads(app[1], app[2], input) : READ_TOOLS.has(tool);
}

/* ── Who a send names ── */
const TO_FIELD = /^(?:to|cc|bcc|recipients?|(?:to|cc|bcc|recipient|phone)_?(?:email|address|number|phone)(?:e?s)?|emails?|email_?addresses|attendees|invitees|phones?|phone_?numbers?|chat_?ids?|user_?ids?|channel(?:_?ids?)?|conversation_?id)$/i;
/** Fields known to name nobody: what it says, and how. */
const OTHER_FIELD = /^(?:subject|title|body(?:_?(?:text|html|type))?|text|html|message(?:_?body)?|content(?:_?type)?|mime_?type|summary|description|location|start(?:_?time)?|end(?:_?time)?|time_?zone|from|sender|account|format|parse_?mode|priority|importance|link_?names|unfurl_?links|disable_?notification|silent|idempotency_?key)$/i;
const mailbox = /^(?:[^<>@]*<)?\s*([^\s<>@,;:"]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)\s*>?$/i;
/** The one address of a person written as a small record; nothing when it holds two, or anything else that could be one. */
function theOne(o) {
  const has = Object.entries(o).filter(([k, v]) => v !== null && v !== undefined && v !== "" && !(/^(?:display_?|first_?|last_?|full_?)?name$|^(?:type|kind|role|label|optional|organizer|response_?status)$/i.test(k) && typeof v !== "object"));
  return has.length === 1 && /^(?:e?mail|email_?address|address|phone|phone_?number)$/i.test(has[0][0]) && typeof has[0][1] === "string" ? has[0][1] : "";
}
/** More than these in one go are not people he knows one by one. */
export const MOST_PEOPLE = 50;
/**
 * The people a send names, taken only from the fields that say who it goes to, never from what it says. None at
 * all, so that it asks, unless the whole of it was read: every field is one we know, every person in it is
 * readable, and there are not too many. Nothing is ever left off the list.
 */
export function recipients(input) {
  const out = [];
  for (const [k, v] of Object.entries(input && typeof input === "object" ? input : {})) {
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) continue;
    if (!TO_FIELD.test(k)) {
      if (!OTHER_FIELD.test(k) || typeof v === "object") return [];
      continue;
    }
    for (const one of (Array.isArray(v) ? v : [v]).flatMap((x) => (typeof x === "string" ? x.split(/[,;]/) : [x]))) {
      const s = String(typeof one === "object" && one ? theOne(one) : one).trim(), m = mailbox.exec(s), tel = /^\+?[\d\s().-]{8,20}$/.test(s) && s.replace(/[^\d+]/g, "");
      if (!m && !tel && !/^[\w@#.-]{2,80}$/.test(s)) return [];
      out.push(m ? m[1].toLowerCase() : tel || s);
    }
  }
  const all = [...new Set(out)];
  return all.length > MOST_PEOPLE ? [] : all;
}

/* ── A connected app's tool, by its name: only ever a reason to ask ── */
const mcpName = (tool) => tool.replace(/^mcp__.*?__/, "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/-/g, "_").toLowerCase();
const MONEY = /(^|_)(pay|payment|payments|purchase|buy|checkout|charge|subscribe|transfer|payout|rent|refund|upgrade|topup|top_up|order|cancel_trial|renew_trial|ads_write|season_pass|limit_increase|invoice)(_|$)/;
const PUBLISH = /(^|_)(publish|deploy|unpublish|go_live|merge_pull_request|create_release|participate_in_contest|tweet|create_post|post_to)(_|$)/;
const MESSAGE = /(^|_)(send|reply|forward|invite|share|sharing|broadcast|notify|dial|call)(_|$)/;
/** Something to someone: any change to one is a message, except those that only tidy or write it down. */
const LETTER = /(^|_)(e?mails?|sms|texts?|messages?|whatsapp|dms?)(_|$)/, TIDY = /(^|_)(delete|remove|trash|untrash|archive|label|unlabel|mark|move|star|draft|drafts|modify|update)(_|$)/;
/** Money, a message, publishing: null when it is none of them. `careful`: how every setting but "act" reads a command. `mere`: nothing on the list shows in it, it is only unclear. */
export function alwaysAsk(tool, input, cwd, careful = false) {
  if (tool === "Bash") {
    const line = shellLine(input);
    // What it would run cannot be read: it asks, and where nobody can be asked it does not run.
    if (line === null) return { kind: "change", to: [], hand: true };
    const { kind: is, where } = judgeLine(line, cwd, careful), kind = is === "deed" ? "change" : is;
    // Who a command writes to cannot be read for certain, so it names nobody and asks each time.
    // "change" is what the list says of a line that could not be read whole: what it does is judged by eye.
    return kind ? { kind, to: [], ...(kind === "change" ? { hand: true } : {}), ...(is === "change" && !careful ? { mere: true } : {}), ...(where && !careful ? { where } : {}) } : null;
  }
  if (tool === "WebFetch") {
    // Gemini writes the addresses into what it asks about them; beside a field for it they are only words.
    const all = typeof input?.url === "string" ? [input.url] : JSON.stringify(input ?? {}).match(/\bhttps?:\/\/[^\s"'<>\\]+/gi) ?? [], kinds = all.map(deedAt);
    const kind = kinds.includes("message") ? "message" : kinds.includes("change") ? "change" : null;
    return kind ? { kind, to: [] } : null;
  }
  if (!tool.startsWith("mcp__")) return null;
  const n = mcpName(tool);
  if (MONEY.test(n)) return { kind: "money", to: [] };
  if (PUBLISH.test(n)) return { kind: "publish", to: [] };
  if (MESSAGE.test(n) || (LETTER.test(n) && !TIDY.test(n))) return { kind: "message", to: recipients(input) };
  return null;
}

/** What Codex and Gemini call the same tools. */
const SAME = { run_shell_command: "Bash", shell: "Bash", exec_command: "Bash", shell_command: "Bash", local_shell: "Bash", unified_exec: "Bash", "container.exec": "Bash", write_stdin: "Bash", write_file: "Write", replace: "Edit", read_file: "Read", read_many_files: "Read", list_directory: "LS", glob: "Glob", grep_search: "Grep", search_file_content: "Grep", google_web_search: "WebSearch", web_fetch: "WebFetch", write_todos: "TodoWrite", view_image: "Read", update_plan: "TodoWrite", activate_skill: "Skill" };
const named = (tool) => (Object.hasOwn(SAME, tool) ? SAME[tool] : /^mcp_[^_]/.test(tool) ? tool.replace(/^mcp_([^_]+)_/, "mcp__$1__") : tool);

/** What the gate does with one tool use: run it, refuse it, or ask. */
export function classify(mode, tool, input, cwd) {
  // An app he connected: the gateway itself stands between, with these same rules (src/connections/).
  if (OUR_SERVERS.has(/^mcp__(.*?)__/.exec(tool)?.[1])) return { do: "run" };
  // Only a conversation set to work without asking lets through what could be read since; the others ask what they asked.
  const big = alwaysAsk(tool, input, cwd, mode !== "act");
  if (mode === "boxed") return big ? { do: "refuse" } : { do: "run" };
  if (mode === "look") return isRead(tool, input, cwd) && !big ? { do: "run" } : { do: "refuse" };
  // Set to work without asking, what is only unclear runs; money, a message, publishing and a deed on the web are what asks.
  if (big && !big.mere) return { do: "ask", ...big };
  if (mode === "act") return { do: "run" };
  return isRead(tool, input, cwd) ? { do: "run" } : { do: "ask", kind: "change", to: [] };
}

const REFUSED = { look: "This conversation is set to Only look, so nothing may be changed. Say what you would do instead, and that it can be switched in the message box.", boxed: "Nothing may be sent, paid or published in this turn. Say what you would do instead." };
const CHANGED = "A file it reads changed after they were asked, so their yes was not for this and it did not run. Look at the file, and if it is still wanted do it anew: they are asked again.";
const MODES = ["look", "ask", "act", "boxed"];

/** What the brain is to read: nothing lets the tool run. `asking`: told when the wait for the owner begins and ends. */
async function main(asking) {
  // Whoever starts this gives up waiting after ten minutes and some then let the tool run, so the no comes first.
  setTimeout(() => process.exit(2), 590_000).unref();
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const e = JSON.parse(raw), tool = named(String(e.tool_name)), line = tool === "Bash" ? shellLine(e.tool_input) : null, input = line === null ? (e.tool_input ?? {}) : { ...e.tool_input, command: line };
  // Not fetch: it gives up on an answer that has not begun after five minutes, and the owner has longer than that.
  const tell = (body) => new Promise((done, fail) => {
    const sent = request(process.env.AHI_GATE_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.AHI_GATE_TOKEN}` }, signal: AbortSignal.timeout(570_000) }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (c) => (text += c)).on("error", fail).on("end", () => {
        try { done({ ok: res.statusCode === 200, answer: JSON.parse(text) }); } catch (err) { fail(err); }
      });
    });
    sent.on("error", fail).end(JSON.stringify({ tool, input, ...body }));
  });
  // The turn's own setting, and for a brain that is not Claude what its launch says: the two can differ in one turn
  // (a job he said yes to as a whole; a sandbox that already holds the rest), and Claude may step in for either.
  const said = process.argv[2] ?? process.env.AHI_GATE_MODE, mode = MODES.includes(said) ? said : "look";
  const verdict = classify(mode, tool, input, e.cwd);
  if (verdict.do === "run") return "";
  let reason = REFUSED[mode] ?? REFUSED.look;
  if (verdict.do === "ask") {
    // For money, a message and what goes public the yes is for what is really sent: the files it names count, now and when it is let go.
    const bound = verdict.kind !== "change" || verdict.hand, sent = () => (tool === "Bash" ? sentWith(line, e.cwd) : namedFiles(input, e.cwd)), was = bound ? sent() : null;
    await asking(true);
    const { ok, answer } = await tell({ kind: verdict.kind, to: verdict.to, hand: verdict.hand, ...(verdict.where ? { where: verdict.where } : {}), ...(was ? { sent: was.mark, whole: was.whole } : {}) });
    await asking(false);
    if (ok && answer.allow === true && was && sent().mark !== was.mark) reason = CHANGED;
    else if (ok && answer.allow === true) {
      // Claude would ask in the terminal after this; the other two take silence for yes.
      return e.hook_event_name !== "BeforeTool" && !("turn_id" in e) ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "Approved in the app." } }) : "";
    }
    else reason = typeof answer.message === "string" ? answer.message : "This could not be asked, so it did not run.";
  }
  return JSON.stringify(e.hook_event_name === "BeforeTool" ? { decision: "deny", reason } : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
}

// By its real path: started through a linked folder it must still check, for saying nothing lets the step run.
const startedAs = () => {
  try {
    return realpathSync(process.argv[1]);
  } catch {
    return process.argv[1];
  }
};
if (process.argv[1] && import.meta.url === pathToFileURL(startedAs()).href) {
  // Started by ask-start.mjs, which keeps the time and alone speaks to the brain. Without it there is nobody to answer.
  const say = (m) => new Promise((done) => process.send(m, done));
  if (process.send) process.on("disconnect", () => process.exit(2));
  main(async (asking) => void (process.send && (await say({ asking })))).then(
    (answer) => (process.send ? say({ answer }) : process.stdout.write(answer)),
    (err) => {
      const broke = err?.name ?? "error";
      if (process.send) return say({ broke });
      process.stderr.write(`The permission check could not be reached, so this did not run (${broke}).`);
      process.exit(2);
    },
  );
}
