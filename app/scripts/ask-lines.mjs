/**
 * What a command line may do without being asked about, for scripts/ask-gate.mjs.
 *
 * A line is taken apart into its commands and their words, and all of it is read before anything is said about it. An
 * address or a tool on the money, message or publish list asks unless that very command only reads, waits or downloads.
 * "change" is what is left: where it goes is only worked out as it runs, and nothing on the list shows in it.
 *
 * It is there against ordinary mistakes, not against an agent that hides what it does.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, resolve } from "node:path";
import { decoded, deedAt } from "./deeds.mjs";

/* ── Taking a line apart ── */

/** In a word: something worked out as it runs, outside quotes (it can become several words) and inside double quotes. A variable's name stands behind it, up to END; before that ALL for ${name[@]}, JOINED for ${name[*]}, and CHANGED when ${name…} does anything else to it. */
const LOOSE = "\u0001", QUOTED = "\u0002", END = "\u0003", CHANGED = "\u0005", ALL = "\u0007", JOINED = "\u000e";
/** What parts the words of a command written as one text; and what stands before each word of a list, name=(…). */
const SPLIT = "\u0004", LIST = "\u0006";
/** What an empty value leaves where the shell leaves no word at all: outside quotes, or of an empty list. */
const GONE = "\u0008";
/** Before the number in ${name[3]}. */
const INDEX = "\u000f";
/** A value without them: in a list the word goes, elsewhere only the mark. */
const full = (v) => v.replace(/[\u0004\u0006]\u0008(?=[\u0004\u0006]|$)/g, "").replaceAll(GONE, "");
/** Words that only open what follows: how many a command begins with. */
const lead = (w) => { let i = 0; while (/^(?:if|elif|then|else|do|while|until|!|\{)$/.test(w[i] ?? "")) i++; return i; };
/** Whether a command closes an if, a loop, a case or a group. */
const closes = (w) => /^(?:fi|done|esac|\})$/.test(w[lead(w)] ?? "");
/** Whether it opens a loop over words. */
const loops = (w) => /^(?:for|select)$/.test(w[lead(w)] ?? "");
const picks = (w) => w[lead(w)] === "case";
/** How many ifs, loops, cases and groups it opens. */
const opens = (w) => w.slice(0, lead(w)).filter((x) => /^(?:if|while|until|\{)$/.test(x)).length + (loops(w) || picks(w) ? 1 : 0);
/** What a command that moves the line to another folder begins with, behind the words that only open; null for any other. */
const moving = (w) => { let i = lead(w); while (/^(?:command|builtin)$/.test(w[i] ?? "") || /^[A-Za-z_]\w*=/.test(w[i] ?? "")) i++; return /^(?:cd|pushd|popd)$/.test(w[i] ?? "") ? w.slice(i) : null; };
const hidden = (w) => w.includes(LOOSE) || w.includes(QUOTED);
/** One such value in a word, with its name; of $@, $* and the like the sign stands behind the mark. And an address that begins with one. */
const HIDDEN = /[\u0001\u0002](?:\w+|[@*#?$!-]|)/, BEGINS = new RegExp(String.raw`^(?:https?:\/\/)?${HIDDEN.source}`);
/**
 * How the line is read. Only a conversation set to work without asking gets the reading that lets more through; in
 * every other setting what that one learned since does not count: a form it could not take apart then, a tool or an
 * option it did not know, or a value it cannot see, asks as it did (`strict`). Set for as long as one line is judged.
 */
let strict = false;
/** This, always read in that way. */
const strictly = (fn) => (...args) => { const was = strict; strict = true; try { return fn(...args); } finally { strict = was; } };

/**
 * Of two reasons to ask, the graver. Working without asking, publishing comes behind a message and money: a go-ahead lets
 * publishing through (src/app-next/go-ahead.ts), and must take neither of those along. A deed is a change out in the
 * world, so it asks where a mere change runs.
 */
const GRAVE = { change: 1, deed: 2, publish: 3, message: 4, money: 5 }, GRAVE_THEN = { change: 1, message: 2, money: 3, publish: 3 };
const weight = (k) => (strict ? GRAVE_THEN : GRAVE)[k] ?? 0, graver = (a, b) => (weight(b) > weight(a) ? b : a ?? null), gravest = (k) => weight(k) === (strict ? 3 : 5);

/**
 * Split a shell line into commands and words; null when it holds anything beyond plain commands and pipes.
 * `wide` also reads a redirect, a comment and a trailing &, and marks each variable: for telling what a line
 * does, not whether it only reads. Then each command also says what stands between it and the one before (`after`),
 * and which lines run inside it, before it does: $(…) and `…`. A (…) is a command with no words of its own.
 * `operands` of the whole: the words a ${name…} may put in the name's place. What stands in a function is read where it
 * is written, and marked (`fn`).
 */
export function shellWords(line, wide = false) {
  const text = line.replace(/(^|\s)(?:[12&]?>\s*\/dev\/null|2>&1)(?=\s|$|[;|&])/g, "$1");
  const out = Object.assign([], { operands: [] });
  let words = [], word = null, q = null, after = ";", drop = false, inner = [], pattern = false;
  /** Of the groups that are open, which are a function's; and how many cases are. */
  const groups = [], fresh = wide && !strict;
  let cases = 0, named = false;
  const endWord = () => { if (word !== null) { if (!drop) words.push(word); drop = false; } word = null; };
  const endCmd = (by = ";") => { endWord(); const any = words.length || inner.length; if (any) out.push(Object.assign(words, wide ? { after, inner, ...(groups.includes(true) ? { fn: true } : {}) } : {})); if (wide && words[lead(words)] === "esac") cases--; words = []; inner = []; if (any || by !== ";") after = by; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], next = text[i + 1];
    // Of a case: what is chosen by, up to its bracket. Only the commands behind it run.
    if (pattern) {
      if (/\s/.test(ch)) continue;
      pattern = false;
      if (!/^esac(?![\w-])/.test(text.slice(i, i + 5))) {
        const m = /^\(?(?:[^\s()"'`$\\]|\\.|"[^"`$]*"|'[^']*'|\$\w+|[ \t])*\)/.exec(text.slice(i, i + 2000));
        if (!m) return null;
        i += m[0].length - 1;
        continue;
      }
    }
    if (q === "'") { if (ch === "'") q = null; else word += ch; continue; }
    // A list: its words, each behind a mark, are what the name is set to.
    if (wide && !q && ch === "(" && /^[A-Za-z_]\w*\+?=$/.test(word ?? "")) {
      const to = closing(text, i), all = to < 0 ? null : shellWords(text.slice(i + 1, to), true);
      if (!all) return null;
      for (const c of all) inner.push(...c.inner);
      out.operands.push(...all.operands);
      word += all.flat().map((x) => LIST + x.replace(/^\[[^\]]*\]=/, "")).join("");
      i = to;
      continue;
    }
    if (wide && !q && (ch === "{" || ch === "}")) {
      // A group, { …; }: each of the two is a word that opens or closes. Otherwise {} stands for itself, and {1..9} and {a,b} for what they make.
      const k = lead(words);
      if (fresh && ch === "{" && word === null && words[k] === "function" && words.length === k + 2) words.length = k, named = true;
      if (word === null && k === words.length && (ch === "}" || /\s/.test(next ?? ""))) { if (ch === "{") groups.push(named), named = false; word = ch; endWord(); if (ch === "}") endCmd(), groups.pop(); continue; }
      const m = /^\{(?:(\d+\.\.\d+)|([^\s{}"'$`\\]*,[^\s{}"'$`\\]*)|[^\s{}"'$`\\,;|&()<>]*)\}/.exec(text.slice(i, i + 2000));
      if (!m || (strict && !m[1] && !m[2] && m[0] !== "{}")) return null;
      if (m[2] === undefined) word = (word ?? "") + m[0];
      else { for (const x of m[2].split(",")) out.operands.push([`_${i}`, x]); word = (word ?? "") + LOOSE + `_${i}` + CHANGED + END; }
      i += m[0].length - 1;
      continue;
    }
    if (wide && ch === "!" && !q && word === null && lead(words) === words.length && /\s/.test(next ?? "")) { words.push("!"); continue; }
    if (wide && (ch === "`" || (ch === "$" && (next === "(" || next === "{")))) {
      const to = ch === "`" ? text.indexOf("`", i + 1) : closing(text, i + 1), body = text.slice(i + (ch === "`" ? 1 : 2), to), [, name = "", at, op = "", operand = ""] = (next === "{" && /^!?(\w+)(\[[^\]]*\])?(:?[-=+?]|[%#^,/]{1,2}|@|:|)([\s\S]*)$/.exec(body)) || [];
      // A sum, or a variable with something done to it, may hold a command of its own.
      const made = ch === "$" && (next === "{" || body[0] === "("), own = made ? insides(body) : [];
      if (to < 0 || !own || (strict && made && /\$\(|`/.test(body)) || (ch === "`" && body.includes("\\"))) return null;
      inner.push(...own);
      if (operand) for (const x of new Set([operand, op[0] === "/" ? operand.slice(operand.lastIndexOf("/") + 1) : operand])) out.operands.push([name, x]);
      if (ch === "`" || (next === "(" && body[0] !== "(")) inner.push(body);
      word = (word ?? "") + (q ? QUOTED : LOOSE) + name + (!name || body === name ? "" : body === `${name}[@]` ? ALL : body === `${name}[*]` ? JOINED : /^\[\d+\]$/.test(at ?? "") && body === name + at ? INDEX + at.slice(1, -1) : CHANGED) + END;
      i = to;
      continue;
    }
    if (fresh && !q && ch === "$" && next === "'") {
      const m = /^\$'((?:[^'\\]|\\[\s\S])*)'/.exec(text.slice(i));
      if (!m) return null;
      word = (word ?? "") + m[1].replace(/\\(x[\da-fA-F]{1,2}|u[\da-fA-F]{1,4}|[0-7]{1,3}|[\s\S])/g, (_, c) => (/^[xu]./.test(c) ? String.fromCharCode(parseInt(c.slice(1), 16)) : /^\d/.test(c) ? String.fromCharCode(parseInt(c, 8)) : ({ n: "\n", t: "\t", r: "" }[c] ?? c)));
      i += m[0].length - 1;
      continue;
    }
    if (ch === "`" || (ch === "$" && (next === "(" || next === "{" || (!q && (next === "'" || next === '"'))))) return null;
    if (ch === "\\") {
      if (next === undefined) return null;
      i++;
      if (next === "\n") continue;
      word = (word ?? "") + (q === '"' && !/[$`"\\]/.test(next) ? ch + next : next);
      continue;
    }
    if (wide && ch === "$" && /[A-Za-z0-9_@*#?$!-]/.test(next ?? "")) { const [name] = /^(?:[A-Za-z_]\w*)?/.exec(text.slice(i + 1, i + 200)); word = (word ?? "") + (q ? QUOTED : LOOSE) + (name && name + END); i += name.length; continue; }
    if (q === '"') { if (ch === '"') q = null; else word += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; word ??= ""; continue; }
    // Inside [[ … ]] these compare and group; they start nothing.
    if (fresh && "()<>|&!".includes(ch) && words[lead(words)] === "[[" && !words.includes("]]") && word !== "]]") { word = (word ?? "") + ch; continue; }
    if (fresh && ch === "(" && next === "(" && word === null) {
      const to = closing(text, i), own = to < 0 || text[to - 1] !== ")" ? null : insides(text.slice(i, to));
      if (!own) return null;
      inner.push(...own);
      word = ":"; // a sum
      i = to;
      continue;
    }
    if (fresh && (ch === "<" || ch === ">") && next === "(" && word === null) {
      const to = closing(text, i + 1);
      if (to < 0) return null;
      inner.push(text.slice(i + 2, to));
      if (drop) drop = false; else word = LOOSE + END;
      i = to;
      continue;
    }
    if (fresh && text.startsWith("<<<", i)) { endWord(); drop = true; i += 2; continue; }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === ";") {
      endWord();
      if (fresh && picks(words) && words.length === lead(words) + 3 && words.at(-1) === "in") { endCmd(); cases++; pattern = true; continue; }
      if (ch === "\n" || ch === ";") endCmd();
      if (ch === ";" && (next === ";" || next === "&") && cases > 0) { i += text.startsWith(";&", i + 1) ? 2 : 1; pattern = true; }
      continue;
    }
    if (ch === "|") { if (next === "|") { i++; endCmd("||"); } else if (next === "&") return null; else endCmd("|"); continue; }
    if (ch === "&") { if (next === "&") { i++; endCmd("&&"); } else if (!wide || next === ">") return null; else endCmd(); continue; }
    if (wide && ch === "#" && word === null) { while (i + 1 < text.length && text[i + 1] !== "\n") i++; continue; }
    if (wide && (ch === ">" || (ch === "<" && next !== "<" && next !== "(" && next !== ">"))) {
      // Where it is written to is no word of the command's own.
      if (word !== null && /^\d$/.test(word)) word = null;
      endWord();
      if (next === ">" || next === "|") i++;
      if (text[i + 1] === "&" && /^[\d-](?![\w.-])/.test(text.slice(i + 2))) { i += 2; continue; }
      if (text[i + 1] === "(" || text[i + 1] === "&") return null;
      drop = true;
      continue;
    }
    if (fresh && ch === "(" && next === ")" && /^[\w.-]+$/.test(word ?? "") && (words.length === lead(words) || (words[lead(words)] === "function" && words.length === lead(words) + 1))) {
      const [open] = /^\(\)\s*(?=\{\s)/.exec(text.slice(i, i + 200)) ?? [];
      if (!open) return null;
      words.length = lead(words);
      word = null;
      named = true;
      i += open.length - 1;
      continue;
    }
    if (wide && ch === "(" && next !== "(" && word === null && !words.length) {
      const to = closing(text, i);
      if (to < 0) return null;
      inner.push(text.slice(i + 1, to));
      i = to;
      continue;
    }
    // Behind the first word of a command a "!" is a word like any other: [ ! -e x ], [ a != b ].
    if ("<>(){}".includes(ch) || (ch === "#" && word === null) || (ch === "!" && word === null && !(wide && words.length > lead(words)))) return null;
    word = (word ?? "") + ch;
  }
  if (q || pattern || groups.length) return null;
  endCmd();
  return cases ? null : out;
}

/** The commands in a sum or in what is done to a variable; null when that cannot be told. */
function insides(text) {
  const out = [];
  if (text.includes("`")) return null;
  for (let i = text.indexOf("$("); i >= 0; i = text.indexOf("$(", i)) {
    const to = closing(text, i + 1);
    if (to < 0) return null;
    if (text[i + 2] === "(") { i += 3; continue; }
    out.push(text.slice(i + 2, to));
    i = to;
  }
  return out;
}

/** Where the bracket that opens at `i` closes; -1 when that cannot be told. */
function closing(text, i) {
  const open = text[i], shut = open === "(" ? ")" : "}";
  let deep = 0, q = null;
  for (let k = i; k < text.length; k++) {
    const c = text[k];
    if (c === "\\" && q !== "'") { k++; continue; }
    if (q === "'") { if (c === "'") q = null; continue; }
    // Quotes inside $(…) inside quotes start over: that one is read by itself.
    if (c === "$" && text[k + 1] === "(" && k + 1 !== i) { k = closing(text, k + 1); if (k < 0) return -1; continue; }
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === "<" && text[k + 1] === "<") return -1;
    if (c === open) deep++;
    else if (c === shut && !--deep) return k;
  }
  return -1;
}

/** Text handed over in a here-document: "$(cat <<…)" becomes the word it is, … */
const asWord = (line) => line.replace(/"\$\(cat <<-?\s*(['"])(\w+)\1\n([\s\S]*?)\n\s*\2\n?\s*\)"/g, (_m, _q, _d, body) => `'${body.replace(/'/g, `'\\''`)}'`);
/** … and a file written by cat or tee is left out. */
function unfold(line) {
  return asWord(line)
    .replace(/(^|[\n;|&][^\S\n]*)(?!\s)((?:cat|tee)\b[^\n;|&]*?)<<-?\s*(['"]?)(\w+)\3([^\n]*)\n(?:([\s\S]*?)\n)?[^\S\n]*\4(?=\n|$)/g, (m, sep, cmd, quote, _d, rest, body) => (quote || !/\$\(|`/.test(body ?? "") ? `${sep}${cmd}${rest}` : m));
}

/** Text handed to a program in a here-document in which nothing runs before it gets there: put aside, with the words of the command it goes to. */
const HANDED = /((?:^|[\n;|&(])[^\S\n]*)(?!\s)([^\n;|&(]*?)<<-?\s*(['"]?)(\w+)\3([^\n]*)\n(?:([\s\S]*?)\n)?[^\S\n]*\4(?=\n|$)/g, HANDED_THEN = /((?:^|[\n;|&])[^\S\n]*)(?!\s)([^\n;|&]*?)<<-?\s*(['"])(\w+)\3([^\n]*)\n(?:([\s\S]*?)\n)?[^\S\n]*\4(?=\n|$)/g;
const handed = (line, docs) => line.replace(strict ? HANDED_THEN : HANDED, (m, sep, cmd, quote, _d, rest, body) => (quote || !/\$\(|`/.test(body ?? "") ? (docs.push([`${cmd} ${rest}`, body ?? ""]), `${sep}${cmd}${rest}`) : m));

/** Whether a word is this long option, or a shortened form of it (--out for --output), which most programs take. */
const isLong = (word, option) => { const w = word.split("=")[0]; return w === option || (w.length > 2 && option.startsWith(w) && !["--text", "--filter"].includes(w)); }; // two of git's own that only look shortened
/** None of these: an option by its name, however shortened; a group of single letters (-ab) by the letters that may not be in it. */
const none = (options, letters = "") => (args) => !args.some((a) => (a.startsWith("--") ? options.some((o) => isLong(a, o)) : /^-[^-]/.test(a) && (options.includes(a) || [...letters].some((l) => /^-[A-Za-z0-9]*/.exec(a)[0].includes(l)))));
const any = () => true;
/** What every one of these takes, for they share one reader of options: a file to write to, and another program to run. */
const quietGit = none(["--output", "--ext-diff", "--textconv", "--filters"]);
const gitRead = {
  log: any, show: any, diff: any, status: any, blame: any, "rev-parse": any, "ls-files": any, "ls-tree": any, "rev-list": any, "merge-base": any, describe: any, shortlog: any, // Here those two are the short forms of --textconv and --filters.
  "cat-file": (a) => !a.some((x) => /^--(?:text|filter)/.test(x)),
  branch: (a) => a.every((x) => ["-a", "-r", "-v", "-vv", "--all", "--list", "--show-current", "--remotes"].includes(x)),
  remote: (a) => a.every((x) => x === "-v"), tag: (a) => a.every((x) => x === "-l" || x === "--list"), worktree: (a) => a[0] === "list", stash: (a) => a[0] === "list",
};
/**
 * Every command that may run as a read, with the check on its arguments. `any`: it has no option, and takes no word,
 * that writes a file or starts another program (test/ask-gate.test.ts tries them all on a real folder).
 */
const READ_CMDS = {
  ls: any, pwd: any, cat: any, head: any, tail: any, wc: any, stat: any, file: none(["--compile"], "C"), du: any, df: any, whoami: any, uptime: any, free: any, nproc: any, uname: any, id: any, which: any, type: any, true: any, test: any, "[": any,
  echo: any, basename: any, dirname: any, realpath: any, readlink: any, cut: any, tr: any, nl: any, tac: any, rev: any, fold: any, comm: any, paste: any, column: any, diff: any, cmp: any, md5sum: any, sha256sum: any, jq: any, grep: any, egrep: any, fgrep: any, cd: any, pgrep: any,
  hostname: (a) => a.length === 0, ps: any,
  // -R with -L writes a page into every folder it stops at.
  tree: none(["--output"], "oR"),
  date: (a) => none(["--set"], "s")(a) && !a.some((x) => /^\d/.test(x)),
  rg: none(["--pre", "--pre-glob", "--hostname-bin", "--search-zip"], "z"),
  find: (a) => !a.some((x) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(x)),
  sort: none(["--output", "--compress-program"], "o"),
  // Its second file is where it writes; "-" is the first one too.
  uniq: (a) => a.every((x) => !x.startsWith("-") || /^(?:-|-[cdDiuz]+|-[fsw]\d+|--(?:count|repeated|unique|ignore-case|zero-terminated)|--(?:skip-fields|skip-chars|check-chars)=\d+)$/.test(x)) && a.filter((x) => x === "-" || !x.startsWith("-")).length <= 1,
  sed: (a) => a[0] === "-n" && /^[0-9,$]+p$/.test(a[1] ?? "") && !a.slice(2).some((x) => x.startsWith("-")),
  // What it is told to do is its first word, so nothing before that may be an option that takes a word itself.
  systemctl: (a) => ["status", "is-active", "is-enabled", "show", "cat", "list-units", "list-timers"].includes(a[a.findIndex((x) => !/^--(?:user|system|all|full|quiet|no-pager|no-legend|plain|failed)$/.test(x))]),
  journalctl: none(["--vacuum-size", "--vacuum-time", "--vacuum-files", "--rotate", "--flush", "--sync", "--relinquish-var", "--smart-relinquish-var", "--setup-keys", "--update-catalog", "--cursor-file"]),
  git: (a) => {
    let i = 0;
    while (a[i] === "--no-pager" || a[i] === "-C") i += a[i] === "-C" ? 2 : 1;
    const sub = Object.hasOwn(gitRead, a[i] ?? "") ? gitRead[a[i]] : null;
    return !!sub && quietGit(a.slice(i + 1)) && sub(a.slice(i + 1));
  },
};
const reads = ([cmd, ...args]) => Object.hasOwn(READ_CMDS, cmd) && READ_CMDS[cmd](args);

const onlyLooks = (line) => { const cmds = shellWords(line); return !!cmds && cmds.length > 0 && cmds.every(reads); };
export const readOnlyCommand = strictly((line) => onlyLooks(String(line ?? "")));

/**
 * Settings that make git start another program while it only looks: to show a file as text, to compare two, to clean one
 * before comparing, to watch the folder, to check a signature. The owner's own settings are theirs; what counts here is
 * what the repository itself brings (its .git/config). Not looked at: the settings of a submodule inside it.
 */
const GIT_STARTS = "^(diff\\.external|diff\\..*\\.(command|textconv)|filter\\..*\\.(clean|smudge|process)|core\\.(fsmonitor|sshcommand|alternaterefscommand)|gpg\\.(.*\\.)?program)$";
/** Git's own file store sets these in many repositories, always the same words. */
const LFS = /^git-lfs (?:clean -- %f|smudge (?:--skip )?-- %f|filter-process(?: --skip)?)$/;
function repoStarts(dir) {
  const ask = (...a) => { try { return { out: execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] }) }; } catch (e) { return { code: e.status ?? -1 }; } };
  const get = ["config", "--includes", "-z", "--get-regexp", GIT_STARTS];
  let r = ask("config", "--show-scope", ...get.slice(1));
  // A git from before 2020 cannot say where a setting is from: then only the repository's own are asked for.
  const old = r.code === 129;
  if (old) r = ask("config", "--local", ...get.slice(1));
  // 1: none is set.
  if (r.code !== undefined && r.code !== 1) return true;
  const set = (r.out ?? "").split("\0").filter(Boolean), own = old ? set : set.flatMap((x, i) => (i % 2 && /^(?:local|worktree)$/.test(set[i - 1]) ? [x] : []));
  if (own.some((x) => { const v = x.slice(x.indexOf("\n") + 1); return x.includes("\n") && v && !LFS.test(v) && !(x.startsWith("core.fsmonitor\n") && /^(?:true|false|yes|no|on|off|0|1)$/i.test(v)); })) return true;
  // The one hook that looking can set off, when git notes down which files it has just compared.
  const hook = ask("rev-parse", "--git-path", "hooks/post-index-change").out?.trim();
  return !!hook && existsSync(resolve(dir, hook));
}
/** Whether a git command in this line of reads would start a program that the repository's own settings name. When where it runs cannot be told, it counts as yes. */
export const startsPrograms = strictly((line, cwd = process.cwd()) => {
  const cmds = shellWords(String(line ?? "")) ?? [];
  if (!cmds.some(([c]) => c === "git")) return false;
  // A name on the disk that is not text reads like another name once it is written out: which folder it is cannot be told.
  if (`${cwd}${line}`.includes("\ufffd")) return true;
  const real = (d) => { try { const b = realpathSync.native(d, "buffer"), s = b.toString(); return Buffer.from(s).equals(b) ? s : null; } catch (e) { return /^(?:ENOENT|ENOTDIR)$/.test(e.code) ? "" : null; } };
  // Where a word leads: null when that cannot be told, "" when no folder is there. "link/.." is one place to a shell and
  // another to git, so the way as it is written and the way the disk goes must end in the same folder.
  const to = (from, d) => {
    if (d === "-" || /[$*?[]|^~[^/]/.test(d)) return null;
    const go = d.replace(/^~(?=\/|$)/, homedir()), written = resolve(from, go), there = real(written);
    return there === real(go.startsWith("/") ? go : `${from}/${go}`) ? there && written : null;
  };
  // A cd may not have worked, or not have counted (one side of a pipe), so where it was before stays possible.
  let at = [cwd], moved = false;
  const seen = new Set();
  for (const [cmd, ...a] of cmds) {
    if (cmd === "cd") {
      const d = a.find((x) => !/^-[LPe@]*$/.test(x) && x !== "--");
      if (a.includes("-") && moved) continue;
      moved = true;
      const next = at.map((f) => to(f, d ?? homedir()));
      // From one of the places it may be in there is no such folder: from there it stays where it was.
      if (next.includes(null) || !next.some(Boolean) || at.length > 16) return true;
      at = [...new Set([...next.filter(Boolean), ...at])];
    } else if (cmd === "git") {
      const dirs = at.map((f) => {
        let dir = f;
        for (let i = 0; a[i] === "--no-pager" || a[i] === "-C"; i++) if (a[i] === "-C" && ++i && dir) dir = to(dir, a[i] ?? "");
        return dir && real(dir);
      });
      if (dirs.includes(null) || !dirs.some(Boolean)) return true;
      for (const dir of dirs) if (dir && !seen.has(dir) && (seen.add(dir), repoStarts(dir))) return true;
    }
  }
  return false;
});

/* ── An address on the list ── */

const list = (text) => new Set(text.trim().split(/\s+/));
/**
 * curl, option by option: every one that only says how the answer is got, shown or kept, alone and with a value. Not
 * here, so they count as more than a get: what sends (-F, -T, -Q, --json, --url-query, --mail-…, --proxy-header; -d without -G), what
 * takes the question elsewhere (-K, --next, --request-target, --path-as-is, --variable), and what is for FTP and letters only.
 */
const CURL_ALONE = list("--silent --show-error --fail --fail-with-body --insecure --verbose --include --head --location --globoff --no-buffer --compressed --ipv4 --ipv6 --http1.1 --http2 --no-progress-meter --progress-bar");
const CURL_VALUE = list("--header --user --max-time --connect-timeout --user-agent --cookie --write-out --retry --retry-delay --retry-max-time --output --request --url --range --oauth2-bearer");
const CURL_ALONE_TOO = list(`--remote-name --remote-name-all --remote-header-name --remote-time --create-dirs --no-clobber --remove-on-error --skip-existing --xattr --raw --styled-output --show-headers --suppress-connect-headers
  --retry-all-errors --retry-connrefused --fail-early --parallel --parallel-immediate --location-trusted --junk-session-cookies --list-only --disable --http0.9 --http1.0 --http2-prior-knowledge --http3 --http3-only --ignore-content-length --tr-encoding --compressed-ssh
  --anyauth --basic --digest --ntlm --negotiate --netrc --netrc-optional --ca-native --cert-status --ssl --ssl-reqd --ssl-no-revoke --ssl-revoke-best-effort --tlsv1 --tlsv1.0 --tlsv1.1 --tlsv1.2 --tlsv1.3 --no-alpn --no-sessionid --no-keepalive --tcp-nodelay --tcp-fastopen --trace-ids --trace-time --help --manual --version
  --use-ascii --disallow-username-in-url --sslv2 --sslv3 --no-npn --false-start --ssl-allow-beast --ssl-auto-client-cert --doh-insecure --doh-cert-status --post301 --post302 --post303 --proxytunnel --proxy-anyauth --proxy-basic --proxy-digest --proxy-ntlm --proxy-negotiate --proxy-ca-native --proxy-http2 --proxy-insecure --proxy-tlsv1 --proxy-ssl-allow-beast --proxy-ssl-auto-client-cert --socks5-basic --socks5-gssapi --socks5-gssapi-nec`);
const CURL_VALUE_TOO = list(`--output-dir --dump-header --cookie-jar --continue-at --create-file-mode --etag-save --etag-compare --stderr --trace --trace-ascii --trace-config --libcurl --limit-rate --max-filesize --max-redirs --rate --speed-limit --speed-time --parallel-max --time-cond --referer
  --cacert --capath --cert --cert-type --key --key-type --pass --pinnedpubkey --crlfile --ciphers --tls13-ciphers --tls-max --curves --netrc-file --hsts --alt-svc --aws-sigv4 --proto --proto-default --proto-redir --proxy --proxy-user --noproxy --resolve --connect-to --interface --local-port --dns-servers --doh-url --keepalive-time --expect100-timeout --happy-eyeballs-timeout-ms
  --unix-socket --abstract-unix-socket --dns-interface --dns-ipv4-addr --dns-ipv6-addr --delegation --engine --random-file --egd-file --preproxy --proxy1.0 --socks4 --socks4a --socks5 --socks5-hostname --proxy-cacert --proxy-capath --proxy-cert --proxy-cert-type --proxy-ciphers --proxy-crlfile --proxy-key --proxy-key-type --proxy-pass --proxy-pinnedpubkey --proxy-tls13-ciphers`);
const CURL_SHORT = { s: "--silent", S: "--show-error", f: "--fail", k: "--insecure", v: "--verbose", i: "--include", I: "--head", L: "--location", g: "--globoff", N: "--no-buffer", 4: "--ipv4", 6: "--ipv6", "#": "--progress-bar", H: "--header", u: "--user", m: "--max-time", A: "--user-agent", b: "--cookie", w: "--write-out", o: "--output", X: "--request", r: "--range",
  O: "--remote-name", J: "--remote-header-name", R: "--remote-time", Z: "--parallel", j: "--junk-session-cookies", l: "--list-only", q: "--disable", 0: "--http1.0", 1: "--tlsv1", 2: "--sslv2", 3: "--sslv3", B: "--use-ascii", p: "--proxytunnel", n: "--netrc", h: "--help", M: "--manual", V: "--version", D: "--dump-header", c: "--cookie-jar", C: "--continue-at", Y: "--speed-limit", y: "--speed-time", z: "--time-cond", e: "--referer", E: "--cert", x: "--proxy", U: "--proxy-user" };
const curlAlone = (flag) => CURL_ALONE.has(flag) || (!strict && CURL_ALONE_TOO.has(flag)), curlValue = (flag) => CURL_VALUE.has(flag) || (!strict && CURL_VALUE_TOO.has(flag));
/** A header that asks for another method than the command says. */
const TURNS = /^x-[\w-]*method/i;
/** Options of curl and wget that only say how long, how often, how fast or how much: what stands there tells nobody who asks. */
const LOCAL = list("--max-time --connect-timeout --retry --retry-delay --retry-max-time --limit-rate --max-filesize --max-redirs --rate --speed-limit --speed-time --parallel-max --keepalive-time --expect100-timeout --happy-eyeballs-timeout-ms --tries --timeout --dns-timeout --read-timeout --wait --waitretry --quota --max-redirect --level --cut-dirs --progress --report-speed");
/** Options of either tool whose value stays on this machine, and those that say who asks. */
const KEPT = list("--output --output-dir --dump-header --cookie-jar --write-out --stderr --trace --trace-ascii --libcurl --etag-save --etag-compare --output-document --output-file --append-output --directory-prefix --save-cookies --rejected-log --default-page --warc-file --accept --reject --accept-regex --reject-regex");
const LOGIN = list("--user --oauth2-bearer --cookie --proxy-user --netrc --netrc-optional --netrc-file --cert --key --pass --aws-sigv4 --anyauth --basic --digest --ntlm --negotiate --password --http-user --http-password --ftp-user --ftp-password --proxy-password --load-cookies --certificate --private-key --ask-password --auth-no-challenge --proxy-cert --proxy-key --proxy-pass --ssl-auto-client-cert --proxy-ssl-auto-client-cert");
/** A header that says nothing about who asks, or about what for. */
const PLAIN_HEADER = /^(?:accept(?:-\w+)?|user-agent|referer|range|if-[\w-]+|cache-control|pragma|connection|dnt|upgrade-insecure-requests|sec-[\w-]+)\s*[:;]/i;
/** What goes along with a get besides its address (`sent`), and whether that may be a login, a key or a cookie (`login`). */
const along = () => {
  const has = { sent: [], login: false };
  return [has, (flag, value = "") => {
    if (KEPT.has(flag) || LOCAL.has(flag)) return;
    has.sent.push(value);
    has.login ||= LOGIN.has(flag) || hidden(value) || (flag === "--header" && !PLAIN_HEADER.test(value));
  }];
};
/** The address with this put behind it, before any "#". */
const asking = (url, more) => (more.length ? url.replace(/^[^#]*/, (x) => `${x}${x.includes("?") ? "&" : "?"}${more.join("&")}`) : url);
const CURL_DATA = /^(?:-d|--data(?:-raw|-binary|-urlencode|-ascii)?|--json)$/;
/** Its orders stand in a file, and that file can name others. In a row of short flags, up to the first that takes the rest as its value. */
const curlByFile = (args) => args.some((a) => /^(?:--conf|-[^-AbcCdDeEFHmoPQrtTuUwxXyYz]*K)/.test(a));
/** Whether what such an option is given comes from a file. */
const fromFile = (flag, x) => (flag === "--data-raw" ? false : flag === "--data-urlencode" ? /^[^=]*@[^=]*$/.test(x) : x.startsWith("@"));
/**
 * The addresses a curl command reaches; `plain`: every flag is known and it only gets; `posts`: the same, but it hands something over;
 * `sure`: no word of it could turn out to be a flag. With -G what it would hand over stands behind the address instead, and there it
 * is put; `unseen`: some of that comes from a file. `sent` and `login`: see `along`.
 */
export function curlRead(args) {
  const urls = [];
  let plain = true, posts = false, get = false, sends = false, ended = false, file = false;
  const asked = [], [has, goes] = along();
  const data = (flag, x = "") => { posts = true; asked.push(x); file ||= fromFile(flag, x); };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let flag = null, value = null;
    if (ended) { urls.push(a); continue; }
    if (!strict && a === "--") { ended = true; continue; }
    if (!strict && a === "--get") { get = true; continue; }
    if (CURL_DATA.test(a)) { data(a, args[++i]); if (a === "--json") sends = true; continue; }
    if (a.startsWith("--")) {
      flag = a;
      if (curlValue(flag)) value = args[++i];
      else if (!curlAlone(flag)) { plain = false; continue; }
      else goes(flag);
    } else if (a.startsWith("-") && a.length > 1) {
      let k = 1;
      for (; k < a.length; k++) {
        if (!strict && a[k] === "G") { get = true; continue; }
        flag = CURL_SHORT[a[k]] ?? null;
        if (!flag || !curlAlone(flag)) break;
        goes(flag);
      }
      if (!strict && a[k] === "d") { data("-d", a.slice(k + 1) || args[++i]); continue; }
      if (k < a.length) {
        if (!curlValue(flag)) { plain = false; continue; }
        value = a.slice(k + 1) || args[++i];
      } else continue;
    } else { urls.push(a); continue; }
    if (value === null) continue;
    if (value === undefined || (strict && value.includes(LOOSE))) plain = false;
    else if (flag === "--url") { urls.push(value); continue; }
    else if (flag === "--request") { if (value === "POST") posts = sends = true; else plain &&= /^(?:GET|HEAD)$/.test(value); }
    // A header from a file, or one that asks for another method, is not one that can be read here.
    else if (flag === "--header") plain &&= /^[\w-]+\s*[:;]/.test(value) && !TURNS.test(value);
    goes(flag, value);
  }
  plain &&= urls.length > 0 && urls.every((u) => !/\s/.test(u) && !(strict && u.includes(LOOSE)));
  if (get) {
    plain &&= !sends;
    posts = false;
    urls.forEach((u, i) => (urls[i] = asking(u, asked)));
  }
  return { urls, plain: plain && !posts, posts: plain && posts, unseen: get && file, sure: !urls.some((u) => hidden(u[0])), ...has };
}
/** wget in the same way. Not here: what sends (--post-…, --body-…, --method but for GET and HEAD), and what takes its orders or addresses from elsewhere (-e, -i, --config, --use-askpass). */
const WGET_ALONE = list(`--version --help --background --debug --quiet --verbose --no-verbose --force-html --no-clobber --no-config --no-netrc --continue --show-progress --timestamping --no-if-modified-since --no-use-server-timestamps --server-response --save-headers --spider --retry-connrefused --retry-on-host-error --random-wait --no-proxy --no-dns-cache --ignore-case
  --inet4-only --inet6-only --ask-password --no-iri --unlink --xattr --no-directories --force-directories --no-host-directories --protocol-directories --no-cache --adjust-extension --html-extension --ignore-length --no-http-keep-alive --no-cookies --keep-session-cookies --content-disposition --content-on-error --trust-server-names --auth-no-challenge --https-only --no-check-certificate --no-hsts
  --recursive --delete-after --convert-links --convert-file-only --backups --backup-converted --mirror --page-requisites --strict-comments --follow-ftp --span-hosts --relative --no-parent --no-glob --no-passive-ftp --no-remove-listing --retr-symlinks --preserve-permissions
  --warc-cdx --no-warc-compression --no-warc-digests --no-warc-keep-log --ftps-implicit --ftps-resume-ssl --ftps-clear-data-connection --ftps-fallback-to-ftp`);
const WGET_VALUE = list(`--output-file --append-output --output-document --directory-prefix --cut-dirs --default-page --report-speed --rejected-log --base --tries --retry-on-http-error --start-pos --progress --timeout --dns-timeout --connect-timeout --read-timeout --wait --waitretry --quota --bind-address --limit-rate --restrict-file-names --prefer-family --local-encoding --remote-encoding
  --user --password --http-user --http-password --ftp-user --ftp-password --proxy-user --proxy-password --header --compression --max-redirect --referer --user-agent --load-cookies --save-cookies --secure-protocol --certificate --certificate-type --private-key --private-key-type --ca-certificate --ca-directory --crl-file --pinnedpubkey --ciphers --hsts-file
  --level --accept --reject --accept-regex --reject-regex --regex-type --domains --exclude-domains --follow-tags --ignore-tags --include-directories --exclude-directories
  --warc-file --warc-header --warc-max-size --warc-dedup --warc-tempdir --random-file`);
/** One dash and letters: those that stand alone, then perhaps one whose value is the rest of it or the next word. "-n" goes with letters of its own. */
const WGET_SHORT = /^-[VhbdqvFcNS46xErkKmpHL]*(?:n[cdHpv]+|([oaOPBtTwQUlARDIX])([\s\S]*))?$/;
/** The addresses a wget command gets; `plain`: every option is known and it only gets; the rest as for curl. */
export function wgetRead(args) {
  const urls = [];
  let plain = true, ended = false;
  const [has, goes] = along();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!ended && a === "--") { ended = true; continue; }
    if (ended || !a.startsWith("-") || a === "-") { plain &&= !hidden(a[0] ?? ""); urls.push(a); continue; }
    const [, name, own] = /^(--[\w-]+)(?:=([\s\S]*))?$/.exec(a) ?? [], short = name ? null : WGET_SHORT.exec(a);
    if (name === "--method") plain &&= /^(?:GET|HEAD)$/.test(own ?? args[++i] ?? "");
    else if (WGET_VALUE.has(name)) { const value = own ?? args[++i] ?? ""; goes(name, value); plain &&= name !== "--header" || (/^[\w-]+\s*:/.test(value) && !TURNS.test(value)); }
    else if (short) { const value = short[2] || (short[1] ? args[++i] : ""); if (short[1] && !/[oaOPARtTwQl]/.test(short[1])) goes("", value); }
    else plain &&= WGET_ALONE.has(name), goes(name);
  }
  return { urls, plain, ...has };
}
/** `name==value`, a query parameter: the value written out, with quoted names in it or not; never one that is a file ("@") or could be more than one word. */
const QUERY = /^[\w.-]+==(?!@)(?:[^\u0001-\u001f]|\u0002(?=[A-Za-z_]))*$/;
/** What http, https, httpie and xh get in the one form that is read here: the method, the address (`unseen`: or one that is not seen), then nothing but query parameters. Null for any other, with whatever option. */
function httpRead([method = "", url = "", ...items], unseen = false) {
  if (!/^(?:GET|HEAD)$/i.test(method) || !/^[^-]/.test(url) || (hidden(url) && !unseen) || !items.every((x) => QUERY.test(x))) return null;
  return { urls: [asking(url, items.map((x) => x.replace("==", "=")))], plain: true, sent: [], login: false };
}
/** An address as it is meant: small letters, no user, no port, no dot at the end, no percent signs or detours in the way to the page. */
export function address(url) {
  const [, scheme = "https://", all] = /^([a-z][a-z0-9+.-]*:\/\/)?([\s\S]*)$/i.exec(url), cut = all.search(/[/\\?#]/), name = cut < 0 ? all : all.slice(0, cut), rest = cut < 0 ? "" : all.slice(cut).replaceAll("\\", "/");
  const [, path, more] = /^([^?#]*)([\s\S]*)$/.exec(rest), host = decoded(name.split("@").pop()).toLowerCase().replace(/:(?:\d*|\d+[\u0001\u0002][\s\S]*)$/, "").replace(/\.+$/, "");
  return { host, path, more, url: scheme.toLowerCase() + host + (path ? posix.normalize(decoded(path).replace(/^\/*/, "/")) : "") + more };
}
/** The host is spelled out: no variable, no braces of curl's own. */
const spelled = (url) => /^[\w.-]+$|^\[[0-9a-f:]+\]$/i.test(address(url).host);
/** The same, whatever its port or page is. */
const HOST = /^(?:https?:\/\/)?(?:localhost|[\w-]+(?:\.[\w-]+)+)(?:[:\/?#]|$)/i;
/** On this machine, wherever on it. */
const near = (url) => /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/.test(address(url).host);
/** Every address in a text, as it is meant. */
const meant = (text) => text.replace(/(?:\b[a-z][a-z0-9+.-]{0,20}:\/\/)?(?:[^\s\/'"@<>]{0,200}@)?(?:\b[\w-]{1,63}\.){1,8}[a-z][\w-]{0,30}\.?(?::\d{0,5})?\/[^\s'"<>]{0,2000}/gi, (u) => address(u).url);

/** An address: a plain get of it is fine; `only` narrows that where a get can already do the thing. */
const web = (kind, what, host, asks, not, only) => ({ kind, what, asks, not, web: true, getReads: !only, at: new RegExp(host, "i"), quietGet: (urls, unseen) => !only || (!unseen && urls.every((u) => only.test(u))) });
/** A tool: `quiet` is the start of the commands of it that only read, or are ordinary work. `as`: what one of the others is, where that is not what the row says. */
const tool = (kind, what, names, quiet, asks, not, as) => ({ kind, what, asks, not, as, names: names.split(" "), quiet: typeof quiet === "function" ? quiet : (args) => quiet.test(args.join(" ")) });
/** Words no ordinary command has in it. */
const words = (kind, what, at, asks, not) => ({ kind, what, asks, not, at });

/**
 * Such words in a plain get, where nobody orders anything with them: they stand only in what is looked for, or only in the
 * page that is read, and then nothing goes along to that page that says who asks or what for. Never where part of an address is not seen.
 */
function onlyMentions(row, { urls, sent, login, unseen }) {
  const at = urls.map((u) => ({ ...address(u), user: /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/\\?#]*@/i.test(u) }));
  if (unseen || urls.some(hidden) || sent.some((x) => row.at.test(x)) || !at.every((a) => /^https?:\/\//.test(a.url))) return false;
  return at.every((a) => !row.at.test(a.host + decoded(a.path)) || !(login || a.user || /^\?[^#]/.test(a.more)));
}

/** Plaid is asked by sending: what only reads there, and the token its sign-in window opens with. */
const PLAID_READS = /^\/(?:(?:[a-z_]+\/)+(?:get|sync|list|search)|link\/token\/create)$/;
const plaidReads = (code) => {
  const paths = [...code.matchAll(/["'`](\/[^"'`\s]*)["'`]|plaid\.com(\/[^"'`\s]*)/g)].map((m) => m[1] ?? m[2]);
  return paths.length > 0 && paths.every((x) => PLAID_READS.test(x)) && !/transfer|payment|processor|deposit|withdraw|payout|exchange/i.test(code);
};
const LISTS = "(?:list|ls|get|show|info|view|describe|retrieve|search|status)";
const WRITES_SCRIPT = /Messages|Mail|WhatsApp|Telegram|Signal|Slack|Outlook|\bsend\b|keystroke|key code|do shell script|System Events/i;
/** npm and its like, docker: known by the word that puts something out, wherever it stands. */
const without = (re) => (args, unread) => !args.some((a) => re.test(a) || (strict && a.includes(LOOSE))) && !args[0]?.includes(LOOSE) && stays(args, unread);
/** A build in docker whose result, and what it keeps for next time, plainly stays on this machine; in a line nobody could read, none that names a place for them. */
function stays(args, unread) {
  if (!args.some((a) => /^(?:build|buildx|bake|b)$/.test(a))) return true;
  if (args.includes("imagetools") && args.includes("create")) return false;
  return args.every((a, i) => {
    const m = /^(?:-o|--output|--cache-to|--set)$/.test(a) ? [a, args[i + 1] ?? ""] : /^(--output|--cache-to|--set)=([\s\S]*)$/.exec(a)?.slice(1) ?? /^(-o)=?([\s\S]+)$/.exec(a)?.slice(1);
    if (!m) return true;
    if (unread) return false;
    let to = m[1];
    if (m[0] === "--set") { if (!/^[^=]*\.(?:output|cache-to|args)\b/.test(to)) return !hidden(to); if (/^[^=]*\.args/.test(to)) return true; to = to.slice(to.indexOf("=") + 1); }
    const kv = to.split(",").map((x) => x.replace(/["']/g, "").trim().toLowerCase());
    if (!to.includes("=")) return !hidden(to);
    return !hidden(to.replace(/(?:dest|src)=[^,]*/g, "")) && kv.some((x) => /^type=(?:local|tar|docker|oci|cacheonly|inline)$/.test(x)) && !kv.some((x) => /^push(?!=false$)/.test(x));
  });
}

/**
 * Everything that asks in every mode, one row each: what it is, how it is seen, one line that must ask and one
 * close to it that must not (test/ask-gate.test.ts runs every row, and many spellings of each).
 *
 * Left out on purpose, because they reach only the people of this AHI or use what is already paid for: a card in
 * the app, and a picture or a clip made with credits that are there. Getting more credits asks.
 */
export const ALWAYS = [
  // Money
  web("money", "Stripe, by its address", String.raw`\bstripe\.com\b`, "curl https://api.stripe.com/v1/charges -d amount=5", "curl https://api.stripe.com/v1/charges?limit=3"),
  tool("money", "Stripe's own command", "stripe", /^(?:[a-z_]+ (?:list|retrieve|search)|get|listen|logs tail|login|config --list|version|--version|--help)(?: |$)/, "stripe refunds create --charge ch_1", "stripe customers list"),
  web("money", "PayPal", String.raw`\bpaypal\.com\b`, "curl -X POST https://api-m.paypal.com/v2/checkout/orders -d @o.json", "curl https://api-m.paypal.com/v2/checkout/orders/1"),
  // Plaid is asked by sending, so there it is the address that says whether it only reads.
  { ...web("money", "A bank transfer through Plaid", String.raw`\bplaid\.com\b`, "curl https://production.plaid.com/transfer/create -d @t.json", "curl https://production.plaid.com/transfer/get -d @t.json"), quietPost: (urls) => urls.every((u) => (strict ? /^https:\/\/\w+\.plaid\.com\/(?:[a-z_]+\/)+(?:get|sync|list|search)$/.test(u) : /^https:\/\/\w+\.plaid\.com\//.test(u) && PLAID_READS.test(address(u).path))), quietCode: plaidReads },
  web("money", "An exchange, by its address", String.raw`\b(?:binance|bybit|kraken|coinbase|okx|kucoin)\.com\b`, "curl -X POST https://api.binance.com/api/v1/trade/order -d '{}'", "curl https://api.binance.com/api/v1/market/tickers"),
  words("money", "An order on an exchange", /\b(?:place|submit|create)[-_]?(?:market|limit)?[-_]?order\b/i, "python3 bot.py place-order BTC", "python3 bot.py show-orders"),
  web("money", "Buying a web address", String.raw`\b(?:api\.cloudflare\.com|api\.(?:godaddy|porkbun|name|gandi)\.\w+)\b`, "curl -X POST https://api.cloudflare.com/client/v4/accounts/a/registrar/domains/x.com/registration", "curl https://api.cloudflare.com/client/v4/zones"),
  web("money", "Buying a web address with a plain get", String.raw`\bnamecheap\.com\b`, "curl 'https://api.namecheap.com/xml.response?Command=namecheap.domains.create'", "curl https://example.com/namecheap", /^(?!)/),
  web("money", "Renting a server", String.raw`\b(?:api\.hetzner\.(?:cloud|com)|developers\.hostinger\.com|api\.(?:digitalocean|vultr|linode)\.com)\b`, "curl -X POST https://api.hetzner.cloud/v1/servers -d @s.json", "curl https://api.hetzner.cloud/v1/servers"),
  tool("money", "Renting a server, by its command", "hcloud doctl", /^(?:(?:[a-z][\w-]* ){1,3}(?:list|describe|get)|version|context active)(?: |$)/, "hcloud server create --type cx22", "hcloud server list"),
  tool("money", "More credits, and a site made with Higgsfield", "higgsfield higgs", (args) => !args.some((a) => a.includes(LOOSE) || /^(?:account|workspace|billing|credits?|plans?|subscription|website|top-?up|buy|purchase|upgrade|subscribe|publish|deploy|ship)$/i.test(a)) || new RegExp(`^(?:account|workspace|billing|credits?|plans?|website) ${LISTS}(?: |$)`).test(args.join(" ")), "higgsfield account topup 500", "higgsfield account status"),

  // A message to someone
  tool("message", "Mail from the command line", "sendmail swaks msmtp mail mailx s-nail mutt neomutt", () => false, "echo hi | mail -s Hello dana@example.com", "ls mail"),
  words("message", "Mail through a mail server (smtp)", /\bsmtplib\b|\bnodemailer\b|\bsmtps?:\/\/|\bsmtp[\w-]*\.[a-z0-9-]+\.[a-z]|--mail-rcpt\b/i, "python3 -c 'import smtplib; smtplib.SMTP(\"x\").send_message(m)'", "python3 -c 'import imaplib'"),
  web("message", "Resend", String.raw`\bapi\.resend\.com\b|\bresend\.(?:emails|batch|broadcasts)\b`, "curl -X POST https://api.resend.com/emails -d @m.json", "curl https://api.resend.com/domains"),
  tool("message", "Resend's own command", "resend", new RegExp(`^(?:[a-z-]+ (?:list|ls|get)|whoami|--version)(?: |$)`), "resend emails send --to a@example.com", "resend domains list"),
  web("message", "SendGrid, Mailgun, Postmark, Brevo", String.raw`\bapi\.(?:eu\.)?(?:sendgrid\.com|mailgun\.net|postmarkapp\.com|brevo\.com)\b`, "curl https://api.sendgrid.com/v3/mail/send -d @m.json", "curl https://api.sendgrid.com/v3/stats"),
  web("message", "Google's mail, calendar and video, by their address", String.raw`\bgoogleapis\.com\/(?:upload\/|batch\/)*(?:gmail|calendar|youtube)\b`, "curl -X POST https://gmail.googleapis.com/gmail/v1/users/me/messages/send -d @m", "curl https://gmail.googleapis.com/gmail/v1/users/me/messages"),
  words("message", "A library that writes on WhatsApp", /\bsock(?:et)?\.sendMessage\(/, "node -e 'sock.sendMessage(j, {text})'", "node -e 'sock.end()'"),
  web("message", "Twilio: a text, a call, a number", String.raw`\btwilio\.com\b`, "curl -X POST https://api.twilio.com/2010-04-01/Accounts/A/Messages.json -d Body=hi", "curl https://api.twilio.com/2010-04-01/Accounts/A/Messages.json"),
  tool("message", "Twilio's own command", "twilio", /^(?:\S+ (?:list|fetch)|--version|--help)(?: |$)/, "twilio api:core:messages:create --body hi", "twilio api:core:messages list"),
  web("message", "Slack", String.raw`\bslack\.com\b`, "curl https://slack.com/api/chat.postMessage?text=hi", "curl https://slack.com/api/conversations.list", /\/api\/(?:auth\.test|[a-zA-Z.]+\.(?:list|info|history|replies|members))(?:\?|$)/),
  web("message", "Discord", String.raw`\bdiscord(?:app)?\.com\b`, "curl https://discord.com/api/webhooks/1/a -d content=hi", "curl https://discord.com/api/v10/gateway"),
  web("message", "Telegram", String.raw`\bapi\.telegram\.org\b`, 'curl "https://api.telegram.org/bot$T/sendMessage?text=hi"', 'curl "https://api.telegram.org/bot$T/getMe"', /\/get[A-Za-z]+(?:\?|$)/),
  tool("message", "Messages or Mail on the Mac", "osascript", (args) => args.some((a) => a === "-e") && !args.some((a) => hidden(a) || WRITES_SCRIPT.test(a)), "ssh mac \"osascript -e 'tell application \\\"Messages\\\" to send \\\"hi\\\" to buddy \\\"x\\\"'\"", "ssh mac \"osascript -e 'tell application \\\"Finder\\\" to activate'\""),

  // Putting something out in the open (a git push has a reader of its own, below)
  { kind: "publish", what: "A push to the branch a site runs from, or of a version mark", asks: "git push origin main", not: "git push origin feat/new-header" },
  tool("publish", "GitHub: merging, releases, runs, who may see it", "gh", ghQuiet, "gh pr merge 12 --merge", "gh pr view 12 --json state", (args) => (GH_WORDS.test(args.join(" ")) && !args.some((a) => a.includes(LOOSE)) ? "message" : "publish")),
  web("publish", "GitHub, by its address", String.raw`\bapi\.github\.com\b`, "curl -X PUT https://api.github.com/repos/x/y/pulls/1/merge", "curl https://api.github.com/repos/x/y/pulls/1"),
  tool("publish", "Vercel", "vercel vc", /^(?:ls|list|inspect|logs|whoami|--version|-v|--help|env (?:ls|pull)|(?:domains|alias|dns|certs|projects?|teams) (?:ls|list|inspect)|link|pull|build|dev)(?: |$)/, "vercel deploy --prebuilt --prod --yes", "vercel ls"),
  web("publish", "Vercel, by its address", String.raw`\bapi\.vercel\.com\b`, "curl -X POST https://api.vercel.com/v13/deployments -d @d.json", "curl https://api.vercel.com/v6/deployments"),
  tool("publish", "Netlify", "netlify ntl", /^(?:status|dev|build|sites:list|env:list|--version|--help)(?: |$)/, "netlify deploy --prod", "netlify status"),
  tool("publish", "Cloudflare: a site, a tunnel, an address", "wrangler cloudflared", /^(?:whoami|dev|tail|types|(?:tunnel|pages|kv|r2|d1|deployments)(?: [a-z]+)? (?:list|info)|version|--version|--help)(?: |$)/, "wrangler pages deploy dist", "wrangler whoami"),
  tool("publish", "Firebase, Fly, Railway", "firebase fly flyctl railway", /^(?:emulators:\w+|serve|projects:list|login:list|status|logs|version|whoami|(?:apps|machines?|ips|volumes) list|--version|--help)(?: |$)/, "fly deploy", "fly status"),
  tool("publish", "Google Cloud", "gcloud", (args) => /^(?:[a-z][\w-]* ){1,4}(?:list|describe|get-value)(?: |$)/.test(args.join(" ")) && !args.some((a) => /^(?:deploy|create|update)$/.test(a)), "gcloud run deploy api", "gcloud run services list"),
  tool("publish", "Supabase, live", "supabase", (args) => (!strict && /^(?:(?:projects|functions|branches|secrets|migration) list|functions download|db (?:diff|dump|lint))(?: |$)/.test(args.join(" "))) || !args.some((a) => /^--(?:linked|db-url|project-ref)/.test(a)) && /^(?:status|start|stop|db (?:diff|lint|dump|pull)|gen types|migration (?:new|list)|(?:projects|functions|branches) (?:list|serve)|test|--version|--help)(?: |$)/.test(args.join(" ")), "supabase db push", "supabase status"),
  tool("publish", "A package", "npm pnpm yarn bun twine cargo gem docker podman", without(/^(?:publish|unpublish|push|upload|dist-tag|deprecate|yank|stage|--push(?:=.*)?)$/), "npm publish --access public", "npm pack"),
  tool("publish", "Social posts through Postiz", "postiz-post postiz", /^(?:channels|list|posts:list|integrations:list|auth:status|--help)(?: |$)/, "postiz-post post --media a.jpg --caption hi --channels all --at now", "postiz-post list"),
  web("publish", "Instagram, Facebook and WhatsApp, by their address", String.raw`\bgraph\.(?:facebook|instagram)\.com\b`, "curl https://graph.facebook.com/v21.0/1/media_publish?method=post", "curl https://graph.facebook.com/v21.0/1/insights", /^(?![\s\S]*\bmethod=)/i),
  web("publish", "TikTok and X, by their address", String.raw`\bopen\.tiktokapis\.com\b|\bapi\.(?:x|twitter)\.com\b`, "curl https://open.tiktokapis.com/v2/post/publish/video/init/ -d @p", "curl https://open.tiktokapis.com/v2/user/info/"),
  tool("publish", "An app for the glasses", "evenhub", /^(?:init|dev|qr|login|pack|simulate|--version|--help)(?: |$)/, "evenhub publish", "evenhub pack"),
];
/** Words on an issue or a pull request, which others read and are told of. */
const GH_WORDS = /^(?:(?:pr|issue) (?:create|edit|comment|review)|(?:pr|issue) (?:close|reopen|ready))(?: |$)/;
/** What of it a strict reading does not know. */
const GH_TOO = /^(?:-R|--repo|secret|project|org|ssh-key|gpg-key|extension|attestation|codespace|config|release verify|\w+ (?:verify|item-list|field-list))(?: |$|-)/;
/** These may take a word along to those who follow it, and then they are one. */
const GH_CLOSES = /^(?:pr|issue) (?:ready|close|reopen)(?: |$)/;
/** Its command, behind the repository it may name first. */
const ghCommand = (args) => (!strict && /^(?:-R|--repo)$/.test(args[0]) ? args.slice(2) : args);
function ghQuiet(all) {
  if (strict && (all.some((x) => x.includes(LOOSE)) || (all[0] === "api" ? all.some((x) => /^-[A-Za-z]*[fFX]|^--(?:method|field|raw-field|input)|graphql/.test(x)) : GH_TOO.test(all.join(" "))))) return false;
  const args = ghCommand(all), a = args.join(" ");
  if (GH_CLOSES.test(a) && args.slice(2).some((x) => x.includes(LOOSE) || /^-[A-Za-z]*c|^--c/.test(x))) return false;
  if (args[0] === "api") {
    // With GET its fields only narrow what is read. The other way of asking reads unless it says "mutation".
    const how = args.flatMap((x, i) => (/^(?:-X|--method)$/.test(x) ? [args[i + 1] ?? ""] : (/^(?:-X|--method=)(.+)$/.exec(x)?.[1] ?? [])));
    if (how.length) return how.every((x) => x === "GET");
    const fields = args.some((x) => /^-[A-Za-z]*[fF]|^--(?:field|raw-field)/.test(x));
    if (args[1] === "graphql") return args.some((x) => /^query=\s*(?:query\b|\{)/.test(x)) && !args.some((x) => /mutation|^--input/.test(x) || (/^query=/.test(x) && hidden(x)));
    return !fields && !args.some((x) => /^--input|graphql/.test(x));
  }
  if (/^repo (?:clone|view|list)(?: |$)/.test(a)) return true;
  return /^(?:(?:pr|issue|release|run|workflow|gist|label|cache|variable|ruleset|secret|project|org|ssh-key|gpg-key|extension|attestation|codespace) (?:view|list|ls|status|diff|checks|watch|download|verify|item-list|field-list)|config (?:get|list)|release verify-asset|(?:pr|issue) (?:ready|close|reopen|checkout)|search|auth status|status|--version|--help)(?: |$)/.test(a);
}

/* ── Which command it really is ── */

const TOOLS = new Map(ALWAYS.flatMap((r) => (r.names ?? []).map((n) => [n, r])));
const base = (w) => w.split("/").pop().replace(/^(\w[\w.-]*)@[\w.^~-]+$/, "$1");
/** Commands that start another one. `more`: they add words of their own to it, so what it does cannot be read. */
const STARTS = new Set(["sudo", "doas", "env", "nice", "ionice", "nohup", "setsid", "stdbuf", "timeout", "time", "exec", "command", "builtin", "flock", "watch", "systemd-run", "npx", "pnpx", "bunx", "caffeinate", "corepack"]), MORE = new Set(["xargs", "parallel"]);
const SHELL = /^(?:ba|z|da|k)?sh$/, LANG = /^(?:python[\d.]*|node|bun|deno|tsx|ts-node|perl|ruby|php|osascript)$/;
/** Options of a language that take a word of their own. */
const LANG_VALUE = /^(?:-[WXCI]|-r|--(?:require|import|loader|experimental-loader|env-file|conditions|tsconfig|input-type))$/;
const SSH_VALUE = /^-[bcDEeFIiJLlmOopQRSWw]$/;
/** Programs that fetch an address, or send to it. */
const FETCH = /^(?:curl|wget|https?|httpie|xh)$/;
/** Worth looking for further on in a line, behind whatever starts it. */
const counts = (w) => TOOLS.has(w) || w === "curl" || w === "git" || SHELL.test(w);
const isVar = (w) => /^[A-Za-z_]\w*=/.test(w);

/* What npm and its like run for somebody: found behind their options. */
const PM = /^(?:npm|pnpm|yarn|bun)$/;
const PM_VALUE = new Set(["-w", "--workspace", "--prefix", "-C", "--dir", "--cwd", "-F", "--filter", "--filter-prod", "--registry", "--userconfig", "--cache", "--loglevel", "--script-shell", "--workspace-concurrency", "--reporter", "--config", "-p", "--package"]);
const PM_ALONE = new Set(["-r", "--recursive", "-s", "--silent", "-y", "--yes", "--no", "--no-install", "--parallel", "--stream", "--if-present", "--workspaces", "-ws", "--include-workspace-root", "--workspace-root", "--offline", "--prefer-offline", "--bun", "-b", "--no-bail", "--color", "--no-color", "-q", "--quiet", "-g", "--global", "--version", "-v", "--help", "-h"]);
/** Their own commands: none of them starts a program that is named behind it. */
const PM_OWN = new Set("install i add ci clean-install remove rm uninstall un update up upgrade outdated ls list ll la why explain view info show search audit fund pack init config set get cache link unlink rebuild prune dedupe version login logout whoami ping docs bugs repo help test t tst start stop restart bin root prefix pkg store fetch import patch patch-commit doctor env publish unpublish build dev lint".split(" "));
/** `run`: the program it starts; `inner`: a line it starts; `maybe`: a tool on the list that it may start, nobody can tell. */
function packaged(w) {
  const name = base(w[0]);
  let i = 1, sure = true;
  const skip = () => {
    for (; w[i]?.startsWith("-") && w[i] !== "--"; i++) {
      if (/^(?:-c|--call)$/.test(w[i]) && base(w[0]) !== "bun") return w[i + 1] ?? "";
      if (/^--[\w-]+=/.test(w[i]) || PM_ALONE.has(w[i]) || (name === "pnpm" && w[i] === "-w")) continue;
      if (PM_VALUE.has(w[i])) i++;
      else sure = false;
    }
    if (w[i] === "--") i++;
    return null;
  };
  let line = skip();
  while (name === "yarn" && w[i] === "workspace") i += 2, line ??= skip();
  if (line === null && /^(?:exec|x|dlx)$/.test(w[i] ?? "")) {
    i++;
    line = skip();
    if (line === null && sure) return { run: w.slice(i) };
  }
  if (line !== null) return { inner: line };
  if (sure && (w[i] === undefined || PM_OWN.has(w[i]))) return {};
  if (sure && name !== "npm" && TOOLS.has(base(w[i]))) return { run: w.slice(i) };
  const maybe = w.slice(sure ? i : 1).map(base).find((x) => TOOLS.has(x) && !TOOLS.get(x).names.includes("npm"));
  return maybe ? { maybe } : { unsure: !sure };
}

/** A word that sets a name, or one place of a list by that name, or adds to it. */
const SETS = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?(\+?)=([\s\S]*)$/;

/** What sets the names behind it, among its options and other names. */
const DECLARES = /^(?:export|declare|local|readonly|typeset)$/;

/** Options of a shell: letters that stand alone, the last one may be an o or O with a word of its own; and by name. */
const SHELL_OPTION = /^[-+][a-npr-zBCEHPT]*[oO]?$|^--(?:norc|noprofile|login|posix|verbose|restricted|rcfile|init-file)$/;

/** xargs and parallel, with a value nobody can see wherever they put what they are given: at the word behind -I, or {}. */
function filled(w, name) {
  let at = name === "parallel" ? "{}" : "", i = 1;
  for (; w[i]?.startsWith("-"); i += /^-[adEIjLnPs]$/.test(w[i]) ? 2 : 1) {
    const [, own] = /^(?:-I|-i|--replace=?)(.*)$/.exec(w[i]) ?? [];
    if (own !== undefined) at = own || (w[i] === "-I" && w[i + 1]) || "{}";
  }
  return at ? [w[0], ...w.slice(i).map((x) => x.replaceAll(at, QUOTED))] : w;
}

/** One command, seen through whatever starts it. `inner`: a line of its own to be read; `code`: a program written out in its words; `unread`: its options are not known, so nobody can tell what it starts; `unsure`: the same, but it may also do something itself. */
function unwrap(cmd) {
  let w = [...cmd], env = false, more = false, unsure = false;
  for (let turn = 0; turn < 8; turn++) {
    if (lead(w)) w = w.slice(lead(w));
    while (w.length && isVar(w[0])) env = true, w = w.slice(1);
    const name = base(w[0] ?? "");
    if (/^(?:npx|pnpx|bunx)$/.test(name)) {
      for (; w[1]?.startsWith("-") && w[1] !== "--"; w.splice(1, PM_VALUE.has(w[1]) ? 2 : 1)) {
        if (/^(?:-c|--call)$/.test(w[1])) return { inner: w[2] ?? "", env, more };
        if (!PM_VALUE.has(w[1]) && !PM_ALONE.has(w[1]) && !/^--[\w-]+=/.test(w[1])) return { unread: true };
      }
    }
    if (!strict && MORE.has(name)) w = filled(w, name);
    if (STARTS.has(name) || MORE.has(name)) {
      more ||= MORE.has(name);
      const k = w.findIndex((x, i) => i > 0 && !x.startsWith("-") && !isVar(x) && !/^[\d.]+[smhd]?$/.test(x));
      // A flag of the starter may take a word of its own: a tool on the list further on is what it starts.
      const known = w.findIndex((x, i) => i > 0 && (counts(base(x)) || (!strict && MORE.has(name) && FETCH.test(x))));
      if (w.some((x, i) => i > 0 && i < (known > 0 ? known : k) && isVar(x))) env = true;
      if (k < 0) return { words: [], env, more };
      w = w.slice(known > 0 ? known : k);
      continue;
    }
    if (PM.test(name)) {
      const p = packaged(w);
      if (p.inner !== undefined) return { inner: p.inner, env, more };
      if (p.maybe) return { maybe: p.maybe, words: w, env, more };
      unsure = !!p.unsure;
      if (p.run?.length) { w = ["npx", ...p.run]; continue; }
    }
    if (SHELL.test(name)) {
      let f = 1, line = false, stdin = false;
      for (; /^[-+]./.test(w[f] ?? "") && w[f] !== "--"; f++) {
        if (!SHELL_OPTION.test(w[f])) return { unread: true };
        if (!w[f].startsWith("--")) line ||= w[f].includes("c"), stdin ||= w[f].includes("s");
        if (/^[-+]\w*[oO]$|^--(?:rcfile|init-file)$/.test(w[f])) f++;
      }
      if (w[f] === "--") f++;
      if (line) return { inner: w[f] ?? "", env, more };
      if (stdin || f >= w.length) return { stdin: true, words: w, env, more };
      w = w.slice(f);
      continue;
    }
    if (name === "eval" || name === "source" || name === ".") { if (name === "eval") return { inner: w.slice(1).join(" "), env, more }; w = w.slice(1); continue; }
    if (name === "ssh") {
      let i = 1;
      while (i < w.length && w[i].startsWith("-")) i += SSH_VALUE.test(w[i]) ? 2 : 1;
      return i + 1 < w.length ? { inner: w.slice(i + 1).join(" "), away: true, env, more } : { stdin: true, words: w, env, more };
    }
    if (LANG.test(name) && !TOOLS.has(name)) {
      // Its own options, up to the file or the program it runs.
      const own = w.slice(1, 1 + (w.slice(1).findIndex((x, i) => !x.startsWith("-") && !LANG_VALUE.test(w[i])) + 1 || w.length)), m = own.indexOf("-m") + 1;
      if (/^python/.test(name) && m > 0) { w = w.slice(m + 1); continue; }
      if (own.some((x) => /^-(?:c|e|p|pe|r)$|^--(?:eval|print)/.test(x))) return { code: true, words: w, env, more };
      const f = w.findIndex((x, i) => i > 0 && !x.startsWith("-") && /[./]/.test(x));
      if (f < 0) return { stdin: true, words: w, env, more };
      return { words: w.slice(f), env, more };
    }
    // Something else that starts what stands behind its two dashes.
    const on = w.indexOf("--") + 1, next = base(w[on] ?? "");
    if (on > 0 && !counts(name) && !inert(name) && (counts(next) || STARTS.has(next))) { w = w.slice(on); continue; }
    break;
  }
  return { words: w, env, more, unsure };
}

/** Commands whose words are only words: nothing in them is started or sent. */
const INERT = new Set(["{", "}", "mkdir", "touch", "cp", "mv", "rm", "rmdir", "ln", "chmod", "tee", "printf", "sleep", "set", "export", "unset", ":", "exit", "wait", "kill", "tar", "gzip", "gunzip", "zip", "unzip"]), INERT_TOO = new Set(["[[", "case", "esac", "fi", "done", "break", "continue", "return", "shift"]);
const inert = (name) => INERT.has(name) || (!strict && INERT_TOO.has(name));
const GIT = new Set("add am apply archive bisect blame branch bundle cat-file check-ignore checkout cherry cherry-pick clean clone commit commit-tree config count-objects describe diff fetch for-each-ref format-patch fsck gc grep hash-object init log ls-files ls-remote ls-tree merge merge-base merge-tree mv name-rev notes prune pull range-diff rebase reflog remote reset restore rev-list rev-parse revert rm shortlog show show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var version worktree --version help".split(" "));

const GIT_TOO = new Set(["commit-tree", "count-objects", "fsck", "merge-tree"]), GIT_STAYS_TOO = new Set([...GIT_TOO, "cat-file", "merge-base", "rev-list", "ls-tree", "archive", "bundle"]);

/** Names of tools that are also just words: in a program they count with something handed to them. */
const PLAIN_WORDS = new Set(["mail", "fly", "railway", "resend", "firebase", "gh", "mutt"]);
/** A name of the list where a command stands, or as one item of a list of words in a program. */
const PLACES = new Map([...TOOLS.keys()].map((n) => [n, new RegExp(`(?:^|[;|&\\n(\`{,\\[/]|\\b(?:do|then|else|sudo|xargs|env|exec|time|npx|run)\\s)\\s*(?:\\w+=\\S*\\s+)*${n.replace(/[.]/g, "\\.")}${n === "mail" ? "[\\s,]+(?:-|\\$|\\S*@)" : PLAIN_WORDS.has(n) ? "[\\s,]+[\\w-]" : "(?=[\\s@,)\\]]|$)"}`)]));
const plain = (text) => text.replace(/\\\n/g, "").replace(/["'\\]/g, "").replace(/[\u0001\u0002]/g, "$$");
const shown = (r, text, bare, flat) => !!r.at && (r.at.test(text) || r.at.test(bare) || r.at.test(flat));
/** The rows among these that show in a text. */
const showing = (rows, text) => { const bare = rows.length ? plain(text) : "", flat = meant(bare); return rows.filter((r) => shown(r, text, bare, flat)); };
/** In a program: what starts another one, or hides what it uses. A program of Python or Node with none of it only has the names of tools in what it says. */
const LAUNCH = /subprocess|\bos\.(?:system|popen|exec|spawn|posix_spawn)|\bpty\b|popen|child_process|execa|\bzx\b|\bBun\.(?:\$|spawn)|Deno\.|create_subprocess|\bexec\w*\s*\(|\beval\s*\(|\bspawn\w*\s*\(|__import__|import_module|importlib|runpy|ctypes|getattr\s*\(\s*(?:os|sys|builtins|requests|httpx|urllib)\b|(?<!re\.)\bcompile\s*\(|\b(?:import|from)\s+sh\b/;
const PLAIN_LANG = /^(?:python[\d.]*|node|bun|tsx|ts-node)$/;
/** In a program: what sends something along with a request, or does more than get. */
const CODE_SENDS = [
  /\.(?:post|put|patch|delete|send\w*|request)\s*\(\s*(?!["'](?:GET|HEAD)["'])/, /["'`](?:POST|PUT|PATCH|DELETE)["'`]/i, /[(,]\s*(?:data|json|body|files|content|method)\s*=(?!=)|[{,]\s*["']?(?:data|body|form|method)["']?\s*:/,
  // The second thing handed to these is what is sent, unless it is called something else.
  /\b(?:Request|urlopen)\s*\((?:[^(),]|\((?:[^()]|\([^()]*\))*\))*,\s*(?!(?:headers|timeout|context)\s*=|\))/, /\bsocket\b|websocket/i, /\b(?:import|from)\s+["']?(?:stripe|plaid|twilio|resend|ccxt|slack_sdk|telegram)\b|require\(\s*["'](?:stripe|plaid|twilio|resend|ccxt|@slack)/,
];
/** What the program says of a row by its address: only a plain get of it, where that is all it takes to read. */
const onlyReads = (r, code) => !LAUNCH.test(code) && (r.quietCode ? r.quietCode(code) : r.getReads && !CODE_SENDS.some((x) => x.test(code)));
/** `git … push`, with nothing between the two but git's own options; as one line or as a list of words. */
const PUSHES = /\bgit[\s,]+(?:(?:-[cC][\s,]+[^\s,]+|--?[\w-]+(?:=[^\s,]+)?)[\s,]+)*push\b/;
/** The list, looked for in a program (`lang`: what runs it) or in the words of a command that is none of ours. */
function named(text, lang = "") {
  const bare = plain(text), flat = meant(bare), code = !strict && PLAIN_LANG.test(lang), starts = !code || LAUNCH.test(text);
  if (starts && (code ? PUSHES : /\bgit\b[\s\S]*\bpush\b/).test(bare)) return ALWAYS.reduce((k, r) => (r.at && shown(r, text, bare, flat) && !(code && onlyReads(r, text)) ? graver(k, r.kind) : k), "publish");
  return ALWAYS.filter((r) => {
    if (r.at || !r.names) return shown(r, text, bare, flat) && !(code && r.web && onlyReads(r, text));
    if (!starts) return false;
    // npm and docker are ordinary until they name what is on the list.
    if (r.names.includes("npm")) return /\b(?:npm|pnpm|yarn|bun|twine|cargo|gem|docker|podman)\b[^\n;|&]*\s(?:publish|unpublish|push|upload|--push)\b/.test(bare);
    if (r.names.includes("higgsfield")) return /\b(?:higgsfield|higgs)\b[^\n;|&]*\s(?:account|billing|workspace|website|top-?up|buy|upgrade|publish|deploy)\b/.test(bare);
    if (r.names.includes("osascript")) return /\bosascript\b/.test(bare) && WRITES_SCRIPT.test(bare);
    return r.names.some((n) => bare.includes(`node_modules/${n}/`) || PLACES.get(n).test(bare));
  }).reduce((k, r) => graver(k, r.kind), null);
}
/** The list, looked for in what could not be read: a program of it as a word anywhere, unless the words beside it, and all the others of the line, are by its own row nothing to ask about. In any order: one of them can be a value. */
function anywhere(text) {
  let bare = plain(text);
  for (let i = 0, was; i < 4 && was !== bare; i++) was = bare, bare = bare.replace(/\$\{[!#]?\w+(?:\[[^\]{}]*\])?:?[-=+?]([^{}]*)\}/g, "$1");
  const flat = meant(bare), cut = (t, at) => t.split(at).filter((x) => x && !/^[[\]]+$/.test(x));
  const cuts = [/[\s;|&()<>{}`$\u0001-\u000f]+/, /[\s;|&()<>{}`$\u0001-\u000f=,]+/].map((at) => [cut(bare, at), ...bare.split(/[;|&()\n]/).map((t) => cut(t, at))]), names = new Set(cuts.flat(2).map(base));
  const asks = (r, n) => names.has(n) && cuts.flat().some((all) => all.some((x) => base(x) === n) && !r.quiet(all.filter((x) => base(x) !== n), true));
  return ALWAYS.reduce((k, r) => (graver(k, r.kind) !== k && (shown(r, text, bare, flat) || r.names?.some((n) => bare.includes(`node_modules/${n}/`) || asks(r, n))) ? r.kind : k), names.has("git") && names.has("push") ? "publish" : null);
}

/** Programs that hand something to another machine, wherever they stand in a line nobody could take apart. */
const REACHES = /(?:^|[\s;|&(`{'"/])(?:curl|wget|ssh|scp|sftp|rsync|rclone|nc|ncat|socat|telnet|ftp|xh|httpie)(?=[\s'"]|$)|(?:^|[;|&(`\n])[^\S\n]*https?\s/;

/** An address in a text, with or without what it begins with. */
const ADDRESS = /(?<![\w.\/@-])(?:[a-z][a-z0-9+.-]{0,40}:\/\/(?:[^\s\/'"@<>]*@)?|(?:[^\s\/'"@<>]{0,2000}@)?)(?:(?:[\w-]+\.)+[a-z][\w-]*|localhost|\d+(?:\.\d+){3})(?::\d+)?(?:[\/?#][^\s'"<>`|\\]*)?/gi;
/** A file that is run, removed or made ready to run: what is written to it is handed to nothing in the line. */
const RUN = /\b(?:node|bun|tsx|python[\d.]*|(?:ba|z|da)?sh|rm|chmod\s+\S+)\s+(?:-[\w-]+\s+)*[^\s;|&<>()]+/g;
/**
 * What a line says that something in it can be handed: the parts of it, commands and lines of a here-document, that have
 * an address (`urls`), or something on the list (`rows` by an address or words, `tools` by name). Not
 * the words of a commit, a note, or a text that goes to a file the line does not read. `gets`: a program that fetches is in it;
 * `looks`: it searches, and gives files or whole lines. `own`: where the command itself stands. Of a tool, `from`: where the words behind it begin.
 * What is long is never copied here: only who uses it pays for it.
 */
function parts(line) {
  const docs = [], rows = showing(ALWAYS, line), ran = line.replace(RUN, " "), code = asWord(line).replace(/\\\n/g, " ")
    .replace(/((?:^|[\n;|&(])[^\S\n]*)(?!\s)([^\n;|&(]*?)<<-?\s*(['"]?)(\w+)\3([^\n]*)\n(?:([\s\S]*?)\n)?[^\S\n]*\4(?=[\s)]|$)/g, (_m, sep, cmd, _q, _d, rest, body = "") => {
      const file = /^\s*(?:cat|tee)\b/.test(cmd) && /(?:>\s*|\btee\s+(?:-a\s+)?)["']?([^\s"'<>|;&]+)/.exec(`${cmd} ${rest}`)?.[1];
      if (!/^\s*git\s.*\bcommit\b/.test(cmd) && (!file || ran.split(file).length > 2)) for (const x of body.split("\n")) docs.push(x);
      return `${sep}${cmd} ${rest}\n`;
    })
    .replace(/\bgit\s(?:(?!git\s)[^\n;|&'"])*\bcommit\b(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\'|[^\n;|&'"\\])*/g, "git commit").replace(/^[^\S\n]*#.*/gm, "").split(/&&|[;|\n`]|(?<![\w)\]])\(/);
  return [...docs, ...code].map((text, at) => {
    const words = text.replace(/\d?>>?&?\s*[^\s'"`)]+/g, " ").replace(/["'\\]/g, " ").replace(/(?<![)}\]])[)}\]]+(?=\s|$)/g, " ").trim().split(/\s+/), tools = [];
    // The program a command starts is judged where it stands.
    let own = at < docs.length ? -1 : lead(words), gets = false;
    while (own >= 0 && (isVar(words[own] ?? "") || STARTS.has(base(words[own] ?? "")))) own++;
    for (const [i, x] of words.entries()) {
      const name = x.includes("://") ? "" : base(x.replace(/^.*[:=,{[<$]|(?<![*?])[*?]+$/g, "")), last = tools.at(-1);
      gets ||= FETCH.test(name);
      if (i === own || !(TOOLS.has(name) || FETCH.test(name) || name === "git")) continue;
      // Said again and again, it is one of them that is handed on. And nothing goes with one that is only looked up.
      if (last?.name === name && last.from === i) last.from++;
      else tools.push({ name, from: /^(?:ls|which)$/.test(words[own]) || /^-i?(?:name|path)$/.test(words[i - 1]) ? words.length : i + 1 });
    }
    return { text, words, own, tools, gets, looks: /^(?:[ef]?grep|rg)$/.test(words[own]) && !words.some((x) => /^-[A-Za-z]*o[A-Za-z]*$/.test(x)), rows: showing(rows, text), urls: [...text.matchAll(ADDRESS)].map((m) => m[0].replace(/(?<![)};,&\]])[)};,&\]]+$/, "")) };
  }).filter((x) => x.rows.length || x.urls.length || x.tools.length || x.words.includes("push"));
}

/** What runs a program, by the words it is started with. */
const runs = (line) => base(line.trim().split(/\s+/).find((x) => LANG.test(base(x)) || SHELL.test(base(x))) ?? "");
/** Names that send a tool somewhere else than its words and its folder say. */
const ELSEWHERE = /^(?:GIT_(?!AUTHOR_|COMMITTER_)\w*|GH_(?:REPO|HOST)|VERCEL_(?:ORG|PROJECT)_ID|SUPABASE_(?:PROJECT\w*|API_URL|PROFILE))\+?=/;
/** The same for the tool that goes by them, where they were set before the line began. */
const GIT_SET = "GIT_(?:DIR|WORK_TREE|COMMON_DIR|NAMESPACE|SSH\\w*|CONFIG\\w*)", VERCEL_SET = /^VERCEL_(?:ORG|PROJECT)_ID$/;
const SET_BEFORE = new Map([["git", new RegExp(`^${GIT_SET}$`)], ["gh", new RegExp(`^(?:GH_(?:REPO|HOST)|${GIT_SET})$`)], ["vercel", VERCEL_SET], ["vc", VERCEL_SET], ["supabase", /^SUPABASE_(?:API_URL|PROFILE)$/]]);

/** A line, or a part of one, that nobody could take apart: it asks when anything on the list is in it, or a program that reaches another machine. */
const unread = (text) => anywhere(text) ?? (REACHES.test(text) || /(?:^|[;|&\n][^\S\n]*)(?:\$\(|`)/.test(text.trim()) ? "change" : null);
/** After a command that could have changed anything in the copy. */
const lost = (here) => { here.branch = false; here.refs = Math.max(here.refs, 1); };

/** The marks of everything the line works out as it runs, by name. */
const NAMED = /([\u0001\u0002])(\w+)([\u0005\u0007\u000e]|\u000f\d+|)\u0003/, NAMES = new RegExp(NAMED, "g");

/** How much is tried before it gives up: values, readings, and the text in them. Each is paid for before it is made. And how far one name may lead to another, or one line stand in another. */
const STEPS = 4000, TEXT = 1_500_000, DEEP = 12, SPENT = Symbol();
const pay = (left, steps, text = 0) => { if ((left.steps -= steps) < 0 || (left.text -= text) < 0) throw SPENT; };

/** A line taken apart, once for as long as one line is judged. */
const TAKEN = new Map();
const read = (line) => { if (!TAKEN.has(line)) TAKEN.set(line, shellWords(line, true)); return TAKEN.get(line); };

/**
 * What a line does to names, in its order, where the shell would do it: `n` is set to each of `vs`, or gets it
 * added; `uses` is a text that may use some; `open` and `close` stand around a $(…) or (…), which keeps to itself.
 */
function* changes(line, deep = 0, apart = false) {
  const cmds = deep < DEEP ? read(line) : null;
  if (!cmds) return;
  for (const [n, s] of cmds.operands) yield* operand(n, s, deep + 1);
  let inside = 0;
  for (const cmd of cmds) {
    const from = lead(cmd), straight = !apart && !inside && !from && cmd.after === ";";
    for (const inner of cmd.inner) { yield { uses: inner }; yield { open: true }; yield* changes(inner, deep + 1); yield { close: true }; }
    inside += opens(cmd) - closes(cmd);
    let i = from;
    for (let m, declares = false; i < cmd.length; i++) {
      if ((m = SETS.exec(cmd[i]))) { yield { uses: m[3] }; yield { n: m[1], vs: [m[3]], add: !!m[2], straight }; }
      else if (DECLARES.test(cmd[i])) declares = true;
      else if (!declares && !/^-|^[\d.]+[smhd]?$/.test(cmd[i]) && !STARTS.has(base(cmd[i]))) break;
    }
    const rest = cmd.slice(i);
    for (const t of rest) yield { uses: t };
    if (rest[0] === "eval") yield* changes(rest.slice(1).join(" "), deep + 1, true);
    else if (/^(?:for|select)$/.test(rest[0]) && rest[2] === "in") yield { n: rest[1], vs: rest.slice(3) };
    else if (rest[0] === "printf" && rest[1] === "-v") yield { n: rest[2], vs: rest.slice(3) };
  }
}
/** The words a ${name…} may put in the name's place. */
function* operand(n, s, deep) {
  const p = deep < DEEP ? shellWords(s, true) : null;
  for (const [m, t] of p?.operands ?? []) yield* operand(m, t, deep + 1);
  yield { n, vs: [p ? p.flat().join(" ") : s] };
}

/** Every value a line gives a name. What is added in a straight line makes one growing value, counted where it is used; `adds`: how often. */
function given(line, left) {
  const all = new Map(), adds = new Map(), around = [];
  let now = new Map(), grown = new Set();
  const count = (n) => { if (!all.has(n)) all.set(n, new Set()); for (const v of now.get(n)) if (!all.get(n).has(v)) pay(left, 1, v.length), all.get(n).add(v); grown.delete(n); };
  for (const { uses, open, close, n, vs, add, straight } of changes(line)) {
    if (uses !== undefined) { if (grown.size) for (const [x] of uses.matchAll(/[A-Za-z_]\w*/g)) if (grown.has(x)) count(x); }
    else if (open) pay(left, 0, 20 * now.size), around.push([now, grown]), now = new Map(now), grown = new Set();
    else if (close) grown.forEach(count), [now, grown] = around.pop();
    else {
      const was = now.get(n) ?? [], from = add && !was.length ? [""] : was;
      pay(left, vs.length + was.length + (add ? from.length : 0), add ? from.length * vs[0].length : 0);
      const to = add ? from.map((x) => x + vs[0]) : vs;
      now.set(n, straight ? to : [...was, ...to]);
      if (!add) count(n);
      else { grown.add(n); if (straight && !around.length) adds.set(n, (adds.get(n) ?? 0) + 1); }
    }
  }
  grown.forEach(count);
  return Object.assign(all, { adds });
}

/**
 * Money, a message, publishing, "deed" for an address where being opened does something, "change" where what it reaches
 * cannot be seen, or null; and for a line that publishes where to: every place it does, by name (`github:owner/name`), or
 * null when one of them cannot be told for certain. `careful`: how "ask" and "look" read it (`strict`), which know no "deed".
 */
export function judgeLine(line, cwd = process.cwd(), careful = false) {
  strict = careful;
  try { return readLine(line, cwd); } finally { strict = false; }
}
function readLine(line, cwd) {
  // When there is too much to try, each command once more with every name in it left unknown, and the list looked for in what the names are given.
  // What was found by then stands, whatever the next one gives.
  let left = { line: String(line), worst: null };
  for (const rough of [null, new Map()])
    try {
      left = { ...left, steps: STEPS, text: TEXT, rough, where: [], own: { steps: STEPS, text: TEXT } };
      const kind = graver(judged(line, cwd, 0, null, left), left.worst);
      return { kind, where: kind === "publish" && !rough && left.where.length && !left.where.includes(null) ? [...new Set(left.where)] : null };
    } catch (e) {
      if (e !== SPENT) throw e;
    } finally {
      TAKEN.clear();
    }
  return { kind: graver(unread(left.line), left.worst), where: null };
}

function judged(line, cwd, depth, from, left) {
  const raw = String(line ?? "");
  /** The gravest found so far. True: there is no graver, so the rest need not be read. */
  let worst = null;
  const note = (k) => { worst = graver(worst, k); if (strict) left.worst = graver(left.worst, k); else found(k); return gravest(worst); };
  if (onlyLooks(raw)) return null;
  const docs = [], text = handed(unfold(raw), docs), cmds = depth > 3 ? null : read(text);
  // A command whose very name is worked out as it runs could be any of them.
  if (!cmds) { if (from) from.set = true; left.where.push(null); return whole(unread(raw)); }
  const vars = new Map(from?.vars), rough = left.rough;
  /** In a loop over words that are all written out, its name is one of those and nothing else: judged as if each had been written where the name stands. */
  const looped = new Map(from?.looped);
  if (rough && !from?.found) for (const { n, vs, add, straight } of changes(text)) {
    if (!n) continue;
    if (!rough.has(n)) rough.set(n, []);
    const all = rough.get(n), last = all.length - 1;
    if (!add || last < 0) for (const v of vs) all.push(v);
    else if (straight) all[last] += vs[0];
    else all.push(all[last] + vs[0]);
  }
  /** What each name can be, here and in the lines around this one; what stands in $(…) was found with the line it is in. */
  const values = rough ? [] : from?.found ? from.values : [given(text, left), ...(from?.values ?? [])], adds = (!rough && !from?.found && values[0].adds) || new Map();
  /** How often each name stands in the line other than where it is used. */
  let names = null;
  const stands = (n) => {
    if (!names) {
      names = new Map();
      for (const [, x] of raw.matchAll(/(?<![\w$./:@-]|\$\{[#!]?)([A-Za-z_]\w*)/g)) names.set(x, (names.get(x) ?? 0) + 1);
      for (const [, x] of raw.matchAll(/\$\{(\w+):?=/g)) names.set(x, 2);
    }
    return names.get(n);
  };
  const split = (v) => v.trim().replace(/\s+/g, SPLIT) || GONE;
  /** A value as it stands where it is used. In "${name[@]}" the words of a list stay as they were when it was made: one that was unquoted there can still be several. */
  const used = (was, how, form) => {
    const v = full(was), list = v[0] === LIST, whole = list ? v.slice(1) : v;
    if (!v) return how === LOOSE || form === ALL ? GONE : "";
    if (list && how === QUOTED && form === ALL) return whole;
    return (list && how === QUOTED && form === JOINED ? whole.replace(/[\u0004\u0006]/g, " ") : whole).replace(/[\u0001\u0002]/g, how);
  };
  const items = (v) => full(v).slice(1).split(/[\u0004\u0006]/);
  /** What ${name[3]} is of a certain value; null when a word before it can be several, or places are given by hand. */
  const placed = /[\s(]\[[^\]\s]+\]=/.test(raw);
  const item = (v, form) => {
    if (form[0] !== INDEX) return v;
    const i = Number(form.slice(1)), all = v[0] === LIST ? items(v) : [v];
    return placed || all.slice(0, i + 1).some((x) => x.includes(LOOSE)) ? null : (all[i] ?? "");
  };
  /** What is certain, filled in: the plain $name and ${name}, a whole list, and one word of it. Outside quotes it is split into its words, except where it is only given to another name (`sets`). */
  const fill = (w, sets) => {
    const set = SETS.test(w) && w[w.indexOf("=") + 1] !== LIST;
    return w.replace(NAMES, (m, how, n, form) => {
      const v = form === CHANGED || !vars.has(n) ? null : item(vars.get(n), form);
      if (v === null || (set && !sets && how === LOOSE && /\s/.test(v))) return m;
      pay(left, 0, v.length);
      return set ? used(v, QUOTED, form).replaceAll(GONE, "") : used(how === LOOSE ? split(v) : v, how, form);
    });
  };
  /** Not knowing may only add asking: a text with each name in it as every value the line gives it anywhere, and left unknown. One at a time. `cut`: here a value outside quotes becomes its words. */
  function* readings(t, seen = [], cut = true) {
    const m = NAMED.exec(t);
    if (!m) return void (yield t);
    const [mark, how, n, form] = m, times = t.split(mark).length - 1, put = (v) => (pay(left, 1, t.length + times * v.length), readings(t.replaceAll(mark, () => v), seen, cut));
    if (!seen.includes(n)) for (const all of values) for (const v of all.get(n) ?? []) {
      pay(left, 1, v.length);
      if (seen.length >= DEEP) throw SPENT;
      for (const r of readings(v, [...seen, n], v[0] === LIST)) for (const x of r[0] === LIST && (form === CHANGED || form[0] === INDEX) ? [r, ...items(r)] : [r]) yield* put(used(how === LOOSE && cut ? split(x) : x, how, form));
    }
    // One of the words it loops over, so never something nobody saw.
    if (!looped.has(n) || form || seen.length) yield* put(form ? how : how + n);
  }
  /** The words of a command as it reads in one way. */
  const wordsOf = (t) => t.replaceAll(END, "").split(/[\u0004\u0006]/).filter((x) => x !== GONE).map((x) => x.replaceAll(GONE, ""));
  /** Where the line stands, and whether it can still be followed. `refs`: 1 when a version mark may have come in since, 2 when one was made or names were moved; `made`: branches made in it. `set`: git's settings may be others by now, or a part of the line could not be read: no push is known to be safe. */
  const here = from ?? { dir: cwd, sure: !!cwd, branch: true, refs: 0, made: new Set(), set: false, moves: 0 };
  /** A line inside this one, judged with everything that came before it; what it moved stays moved, where it stood does not. */
  const within = (inner, at = here, more = {}) => {
    const sub = { ...at, found: false, ...more, vars, looped, values }, k = judged(inner, "", depth + 1, sub, left);
    Object.assign(at, { branch: sub.branch, refs: sub.refs, set: sub.set });
    return k;
  };
  /** A value is certain when it is set once, on its own, and at most added to in a straight line: not behind && or ||, not in an if, a loop or a group, and its name stands nowhere else in the line than where it is used. */
  const keep = (s, cmd) => {
    const [, n, add, v] = SETS.exec(full(s)), straight = blocks.length === 1 && cmd.after === ";" && s[n.length] !== "[";
    if (straight && (add ? vars.has(n) : stands(n) === 1 + (adds.get(n) ?? 0))) pay(left, 0, v.length), vars.set(n, add ? vars.get(n) + v : v);
    else vars.delete(n);
  };
  /**
   * The ifs, loops and groups the line is in, the line itself first. Each knows where the line stood when it began, and
   * `part`: the same for the command or block in it that runs now, with what joins that one on; `from`: the moves up to
   * where the parts joined by && || | began; `loose`: a cd among those may not have run; `back`: where the line goes on
   * behind a part that runs only when a cd failed; `then`: the moves up to there; `moved`: a branch before this one did.
   */
  const place = (more) => ({ dir: here.dir, sure: here.sure, moves: here.moves, ...more }), block = (kind) => place({ kind, from: here.moves, part: place({ after: ";" }) }), blocks = [block("")];
  /** What the loop that just began goes over, when every word is there to read and nothing else in the line can set its name. */
  const loop = (cmd) => {
    const [, n, of, ...list] = cmd.slice(lead(cmd)), each = wordsOf(list.map((x) => fill(x)).join(SPLIT));
    if (cmd[lead(cmd)] !== "for" || of !== "in" || rough || stands(n) !== 1 || /\bIFS\b/.test(raw)) return;
    // A pattern stands for the files it finds. The "?" of an address does not: no file is called that.
    if (!each.length || each.some((x) => hidden(x) || /[*[\]{}~]/.test(x) || (x.includes("?") && !/^https?:\/\/\w/i.test(x)))) return;
    looped.set(n, each);
    blocks.at(-1).each = n;
  };
  /** Before a command is judged; gives back the block it closes. */
  const enter = (cmd, i) => {
    const b = blocks.at(-1);
    if (cmd.after === ";") { if (b.loose) here.sure = false; b.loose = false; b.from = here.moves; }
    if (closes(cmd)) return blocks.length > 1 ? blocks.pop() : null;
    if (cmd.after === "||" && here.moves !== b.from) b.back = place(), here.sure = false;
    b.part = place({ after: cmd.after });
    for (const x of [...cmd.slice(0, lead(cmd)), loops(cmd) ? "for" : ""]) {
      const now = blocks.at(-1);
      if (/^(?:if|while|until|for|\{)$/.test(x)) blocks.push(block(x));
      if (x === "then") now.then = here.moves;
      // The condition was not met, and what stood behind the last then did not run.
      if (/^(?:else|elif)$/.test(x) && here.moves !== now.moves) here.sure = now.then === now.moves && now.sure, here.dir = now.dir, here.moves = now.moves, now.part = place({ after: ";" }), now.moved = true;
      // The second time round, a loop starts where the first time ended.
      if (/^(?:while|until|for)$/.test(x)) for (let k = i, deep = 0; k < cmds.length && here.sure; k++) { if (moving(cmds[k])) here.sure = false; if ((deep += opens(cmds[k]) - closes(cmds[k])) <= 0) break; }
    }
    return null;
  };
  /** After it: whether the line stands where it went. */
  const leave = (closed, next) => {
    const b = blocks.at(-1), moved = here.moves !== b.part.moves || closed?.moved;
    if (moved && closed && closed.kind !== "{") here.sure = false, here.moves++;
    if (b.back) { if (moved) here.sure = false; else Object.assign(here, { dir: b.back.dir, sure: b.back.sure }); b.back = null; }
    if (moved && (b.part.after !== ";" || next?.after === "|")) b.loose = true;
  };
  /** Writes down where it publishes to; null: that cannot be told. */
  const told = (k, where = null) => { if (k === "publish") left.where.push(where); return found(k); };
  // What is handed to a shell are lines; to anything else, a program or plain text.
  for (const [to, body] of docs) {
    if (/^\s*git\s[^'"]*\bcommit\b/.test(to)) continue; // the words of a commit
    let k = /(?:^|[\s/])(?:(?:ba|z|da|k)?sh|ssh|su|xargs|parallel)(?:\s|$)/.test(to) ? within(body, here, { sure: false }) : told(named(body, runs(to)));
    if (!strict && /^\s*(?:xargs|parallel)\s/.test(to)) k = graver(k, along(() => [...new Set(body.split("\n"))].reduce((m, x) => (pay(left, 1, 2 * (to.length + x.length)), graver(m, within(`${to} ${x}`, here, { sure: false }))), null)));
    if (note(k)) return worst;
    lost(here);
  }
  if (cmds.some((c) => c.fn && moving(c))) here.sure = false; // it moves the line whenever it is called
  for (const [i, cmd] of cmds.entries()) {
    const closed = enter(cmd, i);
    if (loops(cmd)) loop(cmd);
    if (one(cmd)) return worst;
    if (closed?.each) looped.delete(closed.each);
    leave(closed, cmds[i + 1]);
  }
  return worst;

  function said() { return (left.parts ??= parts(left.line)); }
  /** Whether nothing in the whole line makes a tool ask: a word of it that is not seen could be any of them. */
  function beside(r) { const all = (left.beside ??= new Map()); if (!all.has(r)) all.set(r, r.quiet(plain(left.line).split(/[\s;|&()<>{}`=]+/), true)); return all.get(r); }
  /** Whether the line has an address with something to send behind it: a value without quotes can be both. */
  function trailed() {
    return (left.trail ??= said().some(({ urls: [u], words }) => u && words.slice(words.findIndex((x) => x.includes(u)) + 1).some((x) => /^(?:\$|[\w.-]+(?::?=(?!=)|@))/.test(x))));
  }
  /** Kept for when there turns out to be too much to try. What is only tried is not found when it is no more than a change. */
  function found(k) { if (!strict && !(left.trying && k === "change")) left.worst = graver(left.worst, k); return k; }
  /** A value that is not seen, and not one of those the line writes out for its name. */
  function unset(x) { const [, n] = /[\u0001\u0002](\w*)/.exec(x) ?? []; return n !== undefined && !values.some((all) => all.has(n)); }
  /** Where it goes is not certain either. */
  function passed(k) { if (k === "publish") left.where.push(null); return k === "change" ? null : found(k); }
  /** The list, looked for in the whole line. */
  function listed() { if (left.any === undefined) left.any = anywhere(left.line); return passed(left.any); }
  /** A part of the line nobody could take apart, with what the rest of it says. */
  function whole(k) { return strict || k !== "change" ? k : graver(k, listed()); }
  /** Looks for what is passed along, at its own cost: all the rest is read as far as without it. When there is too much of that, the list in the whole line says what it is, and any address in it that does something. */
  function along(look) {
    if (left.trying) return null;
    if (!left.own) return look();
    const { steps, text, own } = left;
    Object.assign(left, own, { own: null });
    try { return look(); } catch (e) {
      if (e !== SPENT) throw e;
      left.trying = false;
      if (left.deed === undefined) left.deed = deeds([...new Set(said().flatMap((p) => p.urls))]);
      return graver(listed(), found(left.deed));
    } finally { Object.assign(left, { own: { steps: left.steps, text: left.text }, steps, text }); }
  }

  /** One command of the line. True: nothing graver can be found. */
  function one(cmd) {
    for (const inner of cmd.inner) if (note(within(inner, here, { found: true }))) return true;
    if (!cmd.length) return false;
    const only = DECLARES.test(cmd[0]) || cmd.every((x) => SETS.test(x)), w = cmd.map((x) => fill(x, only)), sets = w.filter((x) => SETS.test(x));
    if (only) {
      for (const s of sets) keep(s, cmd);
      if (sets.some((s) => (strict ? /^(?:GIT_\w*|PATH|HOME)\+?=/ : /^(?:GIT_(?!AUTHOR_|COMMITTER_)\w*|PATH|HOME)\+?=/).test(s))) here.sure = false;
      if (sets.some((s) => ELSEWHERE.test(s))) left.where.push(null);
      return false;
    }
    // It may set anything.
    if (/^(?:eval|source|\.)$/.test(w[lead(w)])) vars.clear(), looped.clear();
    // Judged in every way it can read, up to the first that nothing is graver than. Where they leave the line in different places, nobody knows where it is.
    let end = null;
    for (const r of readings(w.join(SPLIT))) {
      const at = { ...here }, words = wordsOf(r), first = judge(words, cmd, at), k = (rough && (!first || first === "change" || first === "deed") && among(w, words, cmd)) || first;
      if (note(k)) return true;
      end = end ? { dir: end.dir, sure: end.sure && at.sure && end.dir === at.dir, branch: end.branch && at.branch, refs: Math.max(end.refs, at.refs), set: end.set || at.set, moves: Math.max(end.moves, at.moves), made: end.made === at.made ? end.made : new Set([...end.made].filter((b) => at.made.has(b))) } : at;
    }
    const { dir, sure, branch, refs, set, made, moves } = end;
    Object.assign(here, { dir, sure, branch, refs, set, made, moves });
    return false;
  }

  /*
   * A value nobody can see may be anything the line says elsewhere: worked out by a command, read from a pipe, a text or a
   * file, handed to a function. What would only be a "change" is judged once more with that in its place, and asks as what it then is.
   */
  /** An address in the place of one that is not seen, or that only begins with something that is not. */
  function put(url, to) { return to.replace(BEGINS, () => url); }
  /** A get of an address that is not seen (`to`), of any the line has. `read`: how its options are read; `open`: more words than one may stand there. */
  function aims(read, words, to, open) {
    to = new Set(to);
    const args = words.filter((x) => !to.has(x) || !hidden(x)), size = args.join(" ").length + [...to].join(" ").length;
    let k = null;
    for (const p of said()) for (const u of p.urls) {
      pay(left, 1, p.text.length + size + to.size * u.length);
      if (address(u).path.length <= 1 && ![...to].some((x) => put(u, x) !== u)) continue;
      const c = read([...args, ...(open ? p.words.slice(Math.max(0, p.words.findIndex((x) => x.startsWith("-") || x.includes(u)))) : [u])]);
      for (const url of to.size ? [...to].map((x) => put(u, x)) : [u]) k = graver(k, passed(graver(fetches({ ...c, urls: [url] }, url, true).kind, deeds([url]))));
    }
    return k;
  }
  /** What is sent where nobody can see: anything on the list the line has, or that an address in it makes with the rest of `to`. `seen`: the host is, so only what names none. */
  function sends(to, seen, from = said()) {
    to = [...new Set(to)];
    const asks = (r, p) => {
      if (!r.at || (seen && r.web) || !(p.rows.includes(r) || p.urls.some((u) => to.some((x) => r.at.test(put(u, x)))))) return false;
      const own = r.quietPost ? p.urls.filter((u) => r.at.test(address(u).url)) : [];
      return !(own.length && r.quietPost(own));
    };
    let k = null;
    for (const p of from) pay(left, 1, (1 + to.length) * p.text.length), k = passed(ALWAYS.reduce((m, r) => (weight(r.kind) > weight(m) && asks(r, p) ? r.kind : m), k));
    return k;
  }
  /** The same for what only opening does, out in the world. */
  function acts(to, open) {
    let k = null;
    to = [...new Set(to)];
    for (const p of said()) pay(left, 1, (1 + to.length) * p.text.length), k = graver(k, found(deeds(p.urls.filter((u) => address(u).path.length > 1).flatMap((u) => [...to.map((x) => put(u, x)).filter((x) => !to.includes(x)), ...(open ? [u] : [])]))));
    return k;
  }
  /** A part that is a fetch by itself, and one that asks nothing: what it gets is handed on, not where from. Unless it says that too. */
  function got({ own, words, text }) {
    const [name, ...args] = own < 0 ? [] : words.slice(own), c = { curl: curlRead, wget: wgetRead, http: httpRead, https: httpRead, xh: httpRead }[name]?.(args);
    return !!c?.plain && !fetches(c, text, true).kind && !deeds(c.urls) && !/%\{(?:url|json)/.test(text);
  }
  /** A command whose name is not seen: any program on the list the line has and that can be it, with the words behind it. */
  function starts(name, args, from = said()) {
    const seen = name.split(HIDDEN), fits = new RegExp(`^${seen.map((x) => x.replace(/\W/g, "\\$&")).join(".*").replace(/(?:\.\*)+/g, ".*")}$`), shows = args.filter((x) => !hidden(x)), size = args.join(" ").length;
    let k = null;
    left.trying = true;
    for (const p of from) {
      pay(left, 0, 20 * (1 + p.tools.length));
      for (const t of p.tools) if (fits.test(t.name)) pay(left, 1, p.text.length + size), k = graver(k, passed(judge([t.name, ...p.words.slice(t.from), ...args], [], { ...here })));
      // The command itself is no other place: what it shows was judged.
      if (!p.gets && seen.every((x) => !x) && !(shows.length && p.text.includes("$") && shows.every((x) => p.text.includes(x)))) k = passed(p.rows.reduce((m, r) => graver(m, r.kind), k));
    }
    left.trying = false;
    return k;
  }

  /** The list in a command and in everything its names are given, when there was too much to try. */
  function among(w, words, cmd) {
    const run = unwrap(words).words ?? words;
    if (!run.length || reads(run) || inert(base(run[0]))) return null;
    const names = new Set(), texts = [w.join(SPLIT)];
    let ways = 0;
    for (let i = 0; i < texts.length; i++) {
      pay(left, 1, texts[i].length);
      for (const [, , n] of texts[i].matchAll(NAMES)) if (!names.has(n)) { names.add(n); for (const v of rough.get(n) ?? []) texts.push(v); ways = Math.max(ways, rough.get(n)?.length ?? 0); }
    }
    // A name the line gives nothing is as unknown as it was judged.
    if (!ways) return null;
    /** Every name at once as its value number i, where it stands. */
    const stand = (t, i, seen = [], cut = true) => t.replace(NAMES, (_m, how, n, form) => {
      const all = rough.get(n), v = all?.[Math.min(i, all.length - 1)];
      if (v === undefined || seen.includes(n)) return form ? how : how + n;
      if (seen.length >= DEEP) throw SPENT;
      pay(left, 1, v.length);
      const x = stand(v, i, [...seen, n], v[0] === LIST);
      return used(how === LOOSE && cut ? split(x) : x, how, form);
    });
    let k = anywhere(texts.join("\n").replace(NAMES, " "));
    for (let i = 0; i < ways && !gravest(k); i++) {
      const t = stand(texts[0], i);
      pay(left, 1, t.length);
      k = graver(k, judge(wordsOf(t), cmd, { ...here }));
    }
    return k;
  }

  /** One command as it reads in one way; `here` is where the line stands for it. `done`: how many words each end of it had that was judged as a command already. */
  function judge(w, cmd, here, done = new Set()) {
    const move = moving(w);
    if (move) {
      const to = move.slice(1).find((x) => !/^-[LPe@-]+$/.test(x));
      here.moves++;
      here.sure &&= move[0] !== "popd" && !!to && !/^(?:-$|[-+]\d)/.test(to) && !hidden(to.replace(/^[\u0001\u0002]HOME(?=\/|$)/, ""));
      if (here.sure) here.dir = resolve(here.dir, home(to));
      return null;
    }
    const u = unwrap(w), all = w.join(" ");
    if (u.unread || u.unsure) {
      here.set = true;
      // What stands behind it is a command wherever a program on the list stands as a word of its own; a word of several is a line.
      let k = w.some((x, i) => i && TOOLS.has(base(x))) ? null : told(whole(unread(all)));
      w.forEach((x, i) => { if (!gravest(k)) k = graver(k, i && TOOLS.has(base(x)) ? (done.has(w.length - i) ? null : (done.add(w.length - i), pay(left, 1, all.length), judge(w.slice(i), cmd, here, done))) : /\s/.test(x) ? graver(told(unread(x)), within(x, here)) : null); });
      if (k || u.unread) return k;
    }
    if (u.stdin && cmd.after === "|") return told(anywhere(raw)) ?? null;
    if (u.inner !== undefined) {
      if (hidden(u.inner)) here.set = true;
      const open = /^[\u0001\u0002]/.test(u.inner), k = hidden(u.inner) ? told(anywhere(u.inner)) ?? graver(open ? "change" : null, strict ? null : within(u.inner.split(new RegExp(`(${HIDDEN.source})`)).map((x, i) => (i % 2 ? `$${x.slice(1) || "_"}` : x)).join(""), { ...here })) : within(u.inner, here, u.away || u.env ? { sure: false } : {});
      lost(here);
      return k;
    }
    if (u.maybe) return told(TOOLS.get(u.maybe).kind);
    const words = u.words ?? [];
    if (!words.length || (!u.env && reads(words.map((x) => x.replace(/[\u0001\u0002]/g, "$"))))) return null;
    const name = base(words[0]), args = words.slice(1);
    if (u.code) { lost(here); return told(named(all, runs(all))); }
    // Set for this one command, a name can send it to another place.
    const other = w.some((x) => ELSEWHERE.test(x)) || (SET_BEFORE.has(name) && Object.keys(process.env).some((x) => SET_BEFORE.get(name).test(x)));
    if (name === "git" && !strict && u.more && !args.length) return told((left.pushes ??= said().some((p) => p.words.includes("push"))) ? "publish" : null);
    if (name === "git") { const k = gitAsks(args, here, u); return k && told(k, other ? null : pushedTo(args, here, u)); }
    if (inert(name)) return null;
    lost(here);
    if (TOOLS.has(name)) {
      const r = TOOLS.get(name), of = ghCommand(args);
      // Words added behind a command of gh that only reads leave it one, but for its way to any address.
      const more = u.more && !(!strict && name === "gh" && of.length > 1 && of[0] !== "api" && !GH_CLOSES.test(of.join(" ")));
      // For these any word they do not know is quiet: where the first one is not seen, it is what the line has.
      const any = !strict && /^(?:higgs|npm|pnpm|yarn|bun|docker|podman)/.test(name) && unset(args[0] ?? "") && !beside(r);
      if (more || any || !r.quiet(args)) return told(more ? r.kind : (r.as?.(args) ?? r.kind), other || u.more || u.away ? null : putTo(name, args, here));
      // These start or carry anything: a program in a container, a script handed an address.
      return told(r.names.includes("npm") && ALWAYS.find((x) => x.at?.test(all) || (x.names && x !== r && /^(?:docker|podman)$/.test(name) && args.some((a) => x.names.includes(base(a)))))?.kind) || null;
    }
    if (name === "curl") {
      const c = curlRead(args), { rows, kind } = fetches(c, all, !u.more && c.sure), k = graver(told(kind), deeds(c.urls));
      if (k) return k;
      // What it reaches cannot be seen.
      const open = u.more || args.some((a) => a.includes(LOOSE) && !near(a)) || curlByFile(args), unseen = open || c.urls.some((x) => !spelled(x));
      if (!strict && unseen && (c.plain || curlRead([...args, "x"]).plain)) return along(() => aims(curlRead, args, c.urls, open));
      // And it does more than get.
      if (rows.length || c.plain || !(unseen || c.urls.some((x) => hidden(x) && !near(x)))) return null;
      return graver("change", strict ? null : along(() => graver(acts(c.urls, open), sends(c.urls, !open && c.urls.every((x) => HOST.test(x))))));
    }
    const gets = /^(?:wget|https?|httpie|xh)$/.test(name), deed = gets ? deeds(args.filter((a, i) => /^(?:https?:\/\/|[\w-]+(?:\.[\w-]+)+(?::\d+)?\/)/i.test(a) && !/^(?:-[OoPa]|--output-(?:document|file)|--directory-prefix|--output)$/.test(args[i - 1] ?? ""))) : null;
    if (strict && deed) return deed;
    if (name === "wget" && !strict) {
      const { urls } = wgetRead(args), open = u.more || args.some((a) => a.includes(LOOSE)), k = open || urls.some((x) => !spelled(x)) ? along(() => aims(wgetRead, args, urls, open)) : null;
      if (k) return graver(k, deed);
    }
    // A whole list in quotes ("${A[@]}") is as many words as it has values.
    const c = strict || !gets || u.more ? null : name === "wget" ? wgetRead(args) : cmd.some((x) => x.includes(ALL)) ? null : httpRead(args);
    if (c?.plain && c.urls.length) return graver(told(fetches(c, all, true).kind), graver(deed, deeds(c.urls)));
    // What is on the list is asked as that, a hidden value beside it or not: "change" alone would run.
    if (gets && (args.some(hidden) || (!strict && u.more)) && args.some((a) => /^--(?:post|method|body)|^(?:POST|PUT|PATCH|DELETE)$|^[\w.-]+(?::?=|@)/.test(a)) && !args.some((a) => /:\/\//.test(a) && near(a)) && (strict || name === "wget" || u.more || !httpRead(args, true) || (args[1].includes(LOOSE) && trailed()))) {
      if (strict) return "change";
      const open = u.more || args.some((a) => a.includes(LOOSE));
      return graver(told(named(all)) ?? graver("change", along(() => graver(acts(args, open), sends(args, !open && args.some((a) => HOST.test(a)))))), deed);
    }
    if (hidden(name) && strict) return anywhere(raw) ?? "change";
    // The name itself is hidden: it is whatever stands where it comes from.
    if (hidden(name)) {
      // Or it only starts what stands behind it: `timeout "$T" python3 bot.py …`.
      const at = args.findIndex((x) => !hidden(x)), rest = at < 0 ? null : judge(args.slice(at), cmd, { ...here }, done);
      return graver(graver("change", rest), along(() => starts(name, args)));
    }
    const k = graver(told(named(all)), deed);
    if (!k && !strict && FETCH.test(name)) return along(() => aims(() => ({ plain: true, sent: [], login: false }), args, args.filter(hidden), false));
    if (k || strict || !(u.more || args.some((x) => /^(?:-[\w-]+=)?[\u0001\u0002]/.test(x))) || !(u.stdin || /\.(?:[cm]?[jt]s|py|sh|rb|pl|php)$/.test(name))) return k;
    // A script is handed something nobody can see, or is such a thing itself. A search or a download beside it says nothing about that, but for its last word ($_).
    const last = args.some((x) => /[\u0001\u0002](?:_|BASH_\w+)(?!\w)/.test(x)), from = said().filter((p) => !p.looks && (last || !(p.got ??= got(p))));
    return along(() => (u.stdin && (!args.length || hidden(args[0])) ? starts(args[0] ?? QUOTED, args.slice(1), from) : sends([], false, from)));
  }
}

/** The rows a fetch touches, and the gravest of them that its being a plain get (or, for Plaid, what it asks) does not clear. */
function fetches(c, all, sure) {
  const to = c.urls.map((x) => address(x).url), rows = ALWAYS.filter((r) => r.at?.test(all) || to.some((x) => r.at?.test(x)));
  // Each row by itself, for what goes to it: one address may only be read from while the other is written to.
  const loud = (r, urls) => !(sure && (c.plain ? (r.web ? r.quietGet(urls, c.unseen) : !strict && onlyMentions(r, c)) : c.posts && !!r.quietPost?.(urls)));
  const there = to.map((x) => rows.filter((r) => r.at.test(x) && loud(r, [x]))).flat(), seen = sure && (c.plain || c.posts) && c.urls.every((x) => spelled(x) && !hidden(x));
  // Where it goes counts for more than an address that only stands in what it says, once every place it goes to is known.
  return { rows, kind: (seen && there.length ? there : rows.filter((r) => loud(r, to))).reduce((k, r) => graver(k, r.kind), null) };
}
/** What opening these does by itself, out in the world. */
const deeds = (urls) => urls.filter((x) => !near(x)).map((x) => deedAt(address(x).url)).reduce((k, d) => graver(k, d === "change" && !strict ? "deed" : d), null);

/* ── Where a push goes ── */

const LIVE = /^(?:main|master|trunk|default|prod|production|live|stable|deploy(?:ed|ment)?|publish(?:ed)?|public|www|web|site|website|pages|gh-pages|release.*|hotfix.*|v?\d+(?:\.\d+)*(?:[-.].*)?)$/i;
const git = (dir, ...a) => {
  try {
    return execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};
const home = (p) => p.replace(/^~(?=\/|$)/, process.env.HOME ?? "~").replace(/^[\u0001\u0002]HOME(?=\/|$)/, process.env.HOME ?? "~");
const PUSH_FLAGS = /^(?:-u|--set-upstream|-q|--quiet|-v|--verbose|--progress|--no-verify|-f|--force|--force-with-lease|--force-if-includes|--porcelain|-n|--dry-run)$/;
/** Commands of git after which the branch and its settings are what they were. */
const GIT_STAYS = new Set("add rm mv commit status diff log show fetch pull merge cherry-pick stash reset restore rev-parse ls-files ls-remote grep blame describe fsck merge-tree commit-tree cat-file merge-base rev-list ls-tree archive bundle".split(" "));

/**
 * A push runs without asking in a few exact forms only: to a branch it names, or the one this copy is on, when
 * that is a branch of work and nothing before it in the line, and nothing in the copy's settings, sends it elsewhere.
 */
function gitAsks(args, here, u) {
  let i = 0, dir = here.dir, plain = !u.env && !u.more;
  for (; i < args.length && args[i].startsWith("-") && args[i] !== "--version"; i++) {
    if (args[i] === "-C") { const to = args[++i] ?? ""; if (hidden(to.replace(/^[\u0001\u0002]HOME(?=\/|$)/, ""))) plain = false; else if (here.sure || /^[/~]/.test(to)) dir = resolve(here.dir || "/", home(to)); else plain = false; }
    else if (args[i] === "-c") { plain = false; i++; }
    else if (args[i] !== "--no-pager") plain = false;
  }
  const sub = args[i] ?? "", rest = args.slice(i + 1), known = here.sure || /^[/~]/.test(args[args.indexOf("-C") + 1] ?? "");
  // A name git does not have is a short form somebody made up; it could stand for a push.
  if (sub && sub !== "push") {
    if (!GIT.has(sub) || (strict && GIT_TOO.has(sub))) return "publish";
    // A command of its own handed to git, or a setting changed.
    if ((!GIT_STAYS.has(sub) || (strict && GIT_STAYS_TOO.has(sub))) && !(sub === "rebase" && rest.length === 1 && !rest[0].startsWith("-x"))) here.branch = false;
    if (["tag", "branch", "update-ref", "symbolic-ref", "replace"].includes(sub) && !reads(["git", sub, ...rest])) here.refs = 2;
    else if (["fetch", "pull", "remote", "submodule", "bundle", "clone", "filter-branch"].includes(sub)) here.refs = Math.max(here.refs, 1);
    const made = /^(?:switch|checkout)$/.test(sub) && /^-[cCbB]$/.test(rest[0] ?? "") && rest[1];
    if (made && !hidden(made)) here.made = new Set([...here.made, made]);
    if (["config", "remote", "submodule"].includes(sub) && !reads(["git", sub, ...rest])) here.set = true;
    return rest.some((a) => /\bgit\b[\s\S]*\bpush\b/.test(a)) && ["rebase", "bisect", "submodule", "config"].includes(sub) ? "publish" : null;
  }
  if (!sub) return null;
  const flags = rest.filter((x) => x.startsWith("-")), [remote, ...refs] = rest.filter((x) => !x.startsWith("-"));
  if (!plain || !known || here.set || !dir || rest.some(hidden) || flags.some((f) => !PUSH_FLAGS.test(f)) || (remote !== undefined && !/^[\w-]+$/.test(remote))) return "publish";
  if (flags.some((f) => f === "--dry-run" || f === "-n")) return null;
  // Settings that send a push somewhere other than the name says.
  const set = git(dir, "config", "--includes", "--get-regexp", "^(remote\\..*\\.(push|mirror)|push\\.followtags)$");
  if (git(dir, "rev-parse", "--git-dir") === null || (set && set.split("\n").some((l) => !/ false$/.test(l)))) return "publish";
  const on = () => (here.branch ? git(dir, "rev-parse", "--abbrev-ref", "HEAD") : null), usual = remote && git(dir, "rev-parse", "--abbrev-ref", `${remote}/HEAD`);
  const to = [];
  if (!refs.length) {
    // More than one branch at once, or a way nobody knows.
    if (!/^(?:simple|current|upstream|nothing|)$/i.test(git(dir, "config", "--includes", "push.default") ?? "")) return "publish";
    // Nothing named: it goes where this branch is set to go, which may bear another name.
    const up = here.branch ? git(dir, "rev-parse", "--abbrev-ref", "@{push}") : null;
    to.push(up ? up.slice(up.indexOf("/") + 1) : on());
  }
  for (const r of refs) {
    const m = /^\+?([\w./@-]+)(?::([\w./-]+))?$/.exec(r);
    if (!m) return "publish";
    const name = (m[2] ?? m[1]).replace(/^refs\/heads\//, ""), from = m[1].replace(/^refs\/heads\//, "");
    if (/^refs\//.test(name) || /^refs\//.test(from)) return "publish";
    // A short name may be a version mark, now or by the time it is pushed. Landing on a full branch name it is none.
    if (!/^(?:HEAD|@)$/.test(from) && from === m[1] && !m[2]?.startsWith("refs/heads/")) {
      const is = (kind) => git(dir, "rev-parse", "-q", "--verify", `refs/${kind}/${from}`);
      if (here.refs === 2 || is("tags") || (here.refs && !here.made.has(from) && !is("heads"))) return "publish";
    }
    to.push(name === "HEAD" || name === "@" ? on() : name);
  }
  return to.every((b) => b && b !== "HEAD" && !LIVE.test(b) && `${remote}/${b}` !== usual) ? null : "publish";
}

/* ── Where it lands ── */

/** A repository on GitHub, by its address. */
const repoAt = (url) => {
  const m = /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m && `github:${m[1]}/${m[2]}`.toLowerCase();
};
/** All of them the same one, or none. */
const same = (list) => (list.length > 0 && list[0] && list.every((x) => x === list[0]) ? list[0] : null);

/**
 * The repository a push lands in, for a go-ahead he gave for it (src/app-next/gate.ts): only of a plain push that adds.
 * One that forces, deletes or mirrors is history that is gone, so it has no place here and asks each time.
 */
function pushedTo(args, here, u) {
  const at = args.indexOf("push"), to = args[0] === "-C" ? args[1] : "", rest = args.slice(at + 1);
  if (u.env || u.more || u.away || here.set || !here.sure || at !== (to ? 2 : 0) || hidden(args.join(" ")) || !here.dir) return null;
  const dir = to ? resolve(here.dir, home(to)) : here.dir, [remote, ...refs] = rest.filter((x) => !x.startsWith("-"));
  if (rest.some((x) => x.startsWith("-") && !/^(?:-u|--set-upstream|-q|--quiet|-v|--verbose|--progress|--porcelain|--tags|--follow-tags)$/.test(x))) return null;
  if (!/^[\w-]+$/.test(remote ?? "") || !refs.every((r) => /^[\w./@-]+(?::[\w./-]+)?$/.test(r)) || (!refs.length && !rest.includes("--tags"))) return null;
  if (git(dir, "config", "--includes", "--get-regexp", `^remote\\.${remote}\\.(push|mirror)$`)) return null;
  return same((git(dir, "remote", "get-url", "--push", "--all", remote) ?? "").split("\n").map(repoAt));
}

/**
 * The project a folder is tied to on Vercel. Two projects can have one name, so the place is its number and that of
 * whose it is; the name is only for reading. Null when either is missing, or when the whole repository is tied by
 * another file, which is the one Vercel then goes by.
 */
export function vercelAt(dir) {
  try {
    for (let d = resolve(dir); ; d = resolve(d, "..")) {
      if (existsSync(join(d, ".vercel", "repo.json"))) return null;
      if (d === resolve(d, "..")) break;
    }
    const { projectId, orgId, projectName } = JSON.parse(readFileSync(join(dir, ".vercel", "project.json"), "utf8"));
    if (![projectId, orgId].every((x) => typeof x === "string") || !/^prj_\w+$/.test(projectId) || !/^\w+$/.test(orgId)) return null;
    return { id: `vercel:${orgId}/${projectId}`, name: typeof projectName === "string" ? projectName : null };
  } catch {
    return null;
  }
}

/** Flags of a command that change nothing about where it goes: those that stand alone, and those with a word of their own. Null when there is any other; else the words that are left. */
const flagless = (args, alone, value) => {
  const left = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("-")) left.push(args[i]);
    else if (value.test(args[i])) i += args[i].startsWith("--") && args[i].includes("=") ? 0 : 1;
    else if (!alone.test(args[i])) return null;
  }
  return left;
};
/** The same for a tool that puts something out: the few commands of it that add or start, at a place that is certain. */
function putTo(name, args, here) {
  const line = args.join(" ");
  if (/^gh$/.test(name)) {
    const own = args.findIndex((x) => /^(?:-R|--repo)(?:=|$)/.test(x)), repo = own < 0 ? null : args[own].includes("=") ? args[own].slice(args[own].indexOf("=") + 1) : args[own + 1];
    if (!/^(?:pr merge|release (?:create|upload|edit)|workflow run|run (?:rerun|cancel))(?: |$)/.test(own ? line : args.slice(repo === args[1] ? 2 : 1).join(" ")) || args.some((x) => x === "--admin" || (args.includes("merge") && x.includes("://")) || x.includes(LOOSE)) || args.filter((x) => /^(?:-R|--repo)/.test(x)).length > 1) return null;
    if (repo !== null) return /^[\w.-]+\/[\w.-]+$/.test(repo ?? "") ? `github:${repo}`.toLowerCase() : null;
    const all = here.sure && here.dir && !here.set ? git(here.dir, "remote", "-v") : null;
    return all ? same(all.split("\n").map((l) => repoAt(l.split(/\s+/)[1] ?? ""))) : null;
  }
  if (/^(?:vercel|vc)$/.test(name)) {
    const words = flagless(args, /^(?:--prod|--prebuilt|--yes|-y|--force|-f|--logs|--no-wait|--archive=tgz)$/, /^(?:-t|--token|--target)(?:=|$)/);
    if (!words || !/^(?:deploy)?$/.test(words.join(" ")) || !here.sure || !here.dir) return null;
    return vercelAt(here.dir)?.id ?? null;
  }
  if (name === "supabase") {
    const words = flagless(args, /^(?:--no-verify-jwt|--use-api|--yes|--debug)$/, /^--project-ref(?:=|$)/), refs = args.flatMap((x, i) => (x === "--project-ref" ? [args[i + 1] ?? ""] : x.startsWith("--project-ref=") ? [x.slice(14)] : []));
    return words && /^functions deploy(?: [\w-]+)*$/.test(words.join(" ")) && refs.length === 1 && /^[a-z0-9]+$/.test(refs[0]) ? `supabase:${refs[0]}` : null;
  }
  return null;
}

/* ── What a line sends, beside its own words ── */

/** These send what stands in the line and in the files it names, and nothing else: no folder, no state of a repository, no program of somebody's own. */
const SENDS = new Set("curl mail mailx s-nail sendmail msmtp swaks stripe twilio resend postiz-post postiz hcloud doctl".split(" ")), SAYS = new Set(["echo", "printf", "cat"]);
const GH_WHOLE = /^(?:issue (?:create|edit|comment|close|reopen)|pr (?:edit|comment|close|reopen))(?: |$)/;
const MOST_READ = 200_000_000;
/** The mark of a file as it is now; "" when there is none; null for a folder, or what cannot be read or is too long to. */
function markOf(path) {
  let fd;
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size > MOST_READ) return null;
    const h = createHash("sha256"), part = Buffer.alloc(1 << 20);
    fd = openSync(path, "r");
    for (let n; (n = readSync(fd, part)); ) h.update(part.subarray(0, n));
    return h.digest("base64");
  } catch (e) {
    return /^(?:ENOENT|ENOTDIR|ENAMETOOLONG|ERR_INVALID_ARG_VALUE)$/.test(e?.code) ? "" : null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
/** Every file a word may stand for: itself, what is behind an "@", a "=" or a "<" in it, or behind a letter it is joined to. */
const meansFiles = (w) => [w, ...[...w.matchAll(/[@=<,]/g)].map((m) => w.slice(m.index + 1)), ...(/^-\w./.test(w) ? [w.slice(2)] : [])].flatMap((x) => [x, x.split(/[;,]/)[0]]).filter((x) => x && x.length < 1000);
/**
 * What a line would send besides its own words: a mark of every file it names, as they are now. `whole`: that is all
 * of it, so the same line with the same mark sends the same thing. Where it is not, a yes is only for the line that waits.
 */
export const sentWith = strictly((line, cwd = process.cwd()) => {
  const plain = handed(unfold(String(line ?? "")), []), cmds = shellWords(plain), marks = new Map();
  // A redirect, a name or a line worked out as it runs: what comes of it is not in the words.
  let dir = cwd, whole = !!cmds?.length && !(shellWords(plain, true) ?? [LOOSE]).flat().some(hidden);
  const note = (w) => { for (const f of meansFiles(w)) { const p = resolve(dir || "/", home(f)); if (!marks.has(p)) marks.set(p, markOf(p)); if (marks.get(p) === null && !/^[-.\/]*$/.test(f)) whole = false; } };
  for (const [name, ...args] of cmds ?? [plain.split(/[\s"'`;|&<>()]+/)]) {
    if (cmds && name === "cd") { if (args.length === 1 && args[0] !== "-") dir = resolve(dir || "/", home(args[0])); else whole = false; continue; }
    whole &&= SENDS.has(name) || SAYS.has(name) || (name === "gh" && GH_WHOLE.test(args.join(" ")));
    if (name === "curl" && curlByFile(args)) whole = false;
    // A pattern stands for whichever files are there when it runs.
    if (args.some((a) => /[*?[]/.test(a) && !/^https?:/.test(a) && !/\s/.test(a))) whole = false;
    for (const w of cmds ? args : [name, ...args]) note(w);
  }
  const found = [...marks].filter(([, m]) => m !== "").sort(([a], [b]) => (a < b ? -1 : 1));
  return { mark: createHash("sha256").update(JSON.stringify(found)).digest("base64"), whole };
});
/** The same for any other tool: the files its fields name. */
export function namedFiles(input, cwd) {
  const words = [], walk = (v) => { if (typeof v === "string") words.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
  walk(input);
  const marks = words.filter((w) => w.length < 1000 && /[./]/.test(w)).map((w) => [w, markOf(resolve(cwd || "/", home(w.replace(/^file:\/\//, ""))))]).filter(([, m]) => m !== "");
  return { mark: createHash("sha256").update(JSON.stringify(marks)).digest("base64"), whole: marks.every(([, m]) => m !== null) };
}
