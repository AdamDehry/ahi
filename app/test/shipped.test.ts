/** What the server uses besides its own code is in the installer too: an installed AHI has only what is listed there. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { agentScript, folderRefused, shellPath, shellText, shellWord } from "../src/agent-scripts.js";
import { claudeSettings } from "../src/claude-settings.js";
import { hookCommand } from "../src/runtimes/hooked.js";
import { PasskeyService } from "../src/review/passkeys.js";

const APP = resolve(import.meta.dirname, "..");
const code = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? code(join(dir, e.name)) : e.name.endsWith(".ts") ? [readFileSync(join(dir, e.name), "utf8")] : []));

test("every script the server loads, or tells an agent to run, exists and is packed beside it", () => {
  const src = code(join(APP, "src")).join("\n"), named = new Set<string>();
  for (const m of src.matchAll(/\.\.\/scripts\/([\w-]+\.mjs)|agentScript\("([\w-]+\.mjs)"\)/g)) named.add(m[1] ?? m[2]);
  assert.ok(named.size >= 6, [...named].join(" "));
  const packed = (JSON.parse(readFileSync(join(APP, "onboarding/package.json"), "utf8")) as { build: { extraResources: Array<{ from: string; to: string; filter?: string[] }> } }).build.extraResources.find((r) => r.from === "../scripts");
  assert.equal(packed?.to, "ahi-server/scripts");
  assert.ok(packed.filter?.includes("**/*"), "all of them, not one kind");
  for (const f of named) {
    assert.ok(existsSync(join(APP, "scripts", f)), f);
    assert.ok(!packed.filter.includes(`!${f}`), `${f} is left out of the installer`);
    // What it needs of its own is beside it, or comes with Node.
    for (const m of readFileSync(join(APP, "scripts", f), "utf8").matchAll(/from "(\.[^"]+)"/g)) assert.ok(existsSync(resolve(APP, "scripts", m[1])), `${f} needs ${m[1]}`);
  }
});

test("the first passkey: open for fifteen minutes from this computer, for that person only, and never for longer than an hour", () => {
  const root = mkdtempSync(join(tmpdir(), "passkey-")), keys = new PasskeyService(root, { rpID: "localhost", rpName: "AHI", origins: [] } as never);
  assert.equal(keys.enrollmentOpenUntil("omer"), null);
  const file = keys.windowFile("omer"), said = execFileSync("/bin/sh", ["-c", `${agentScript("passkey-window.mjs")} "${file}"`], { encoding: "utf8" });
  assert.match(said, /Add this device/);
  const left = keys.enrollmentOpenUntil("omer")!.getTime() - Date.now();
  assert.ok(left > 14 * 60_000 && left <= 15 * 60_000);
  assert.equal(keys.enrollmentOpenUntil("dana"), null);
  writeFileSync(file, JSON.stringify({ until: new Date(Date.now() + 3 * 3_600_000).toISOString() }));
  assert.equal(keys.enrollmentOpenUntil("omer"), null);
  writeFileSync(file, JSON.stringify({ until: new Date(Date.now() - 1000).toISOString() }));
  assert.equal(keys.enrollmentOpenUntil("omer"), null);
  assert.throws(() => execFileSync("/bin/sh", ["-c", `${agentScript("passkey-window.mjs")} "${join(root, "users.json")}"`], { stdio: "pipe" }));
  assert.ok(!existsSync(join(root, "users.json")));
});

test("a path given to an agent stays one word in its command, whatever the folder is called", () => {
  const root = mkdtempSync(join(tmpdir(), "words-"));
  for (const name of ["plain", "two words", "it's $HOME", "a\"b", "`touch gone`", "$(touch gone)", "bang!", "הבית שלי"]) {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "print.mjs"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
    const said = execFileSync("bash", ["-c", `node ${shellPath(join(dir, "print.mjs"))} ${shellWord(name)} --last`], { cwd: root, encoding: "utf8" });
    assert.deepEqual(JSON.parse(said), [name, "--last"], name);
  }
  assert.ok(!existsSync(join(root, "gone")), "nothing in a name is run");
  // No other line in the server puts a path of this computer into an agent's command as it is.
  assert.deepEqual(code(join(APP, "src")).flatMap((t) => t.split("\n").filter((l) => /\b(?:node|python3|bash) (?:-B )?\$\{(?!shellPath|shellWord|agentScript)/.test(l))), []);
});

/**
 * What cmd.exe makes of a line, and then node's own start: %NAME% is filled in first, inside quotes too, when there is
 * such a name; then & | < > ( ) ^ count unless they stand in double quotes; then the C library parts the words, and
 * knows double quotes only.
 */
function cmd(line: string, env: Record<string, string>): string[] {
  const filled = line.replace(/%([^%]+)%/g, (m, n: string) => env[n.split(":")[0].toUpperCase()] ?? m);
  let q = false;
  for (const c of filled) { if (c === '"') q = !q; else assert.ok(q || !/[&|<>()^]/.test(c), `cmd acts on ${c}: ${filled}`); }
  const out: string[] = [];
  let word: string | null = null, inside = false;
  for (let i = 0; i < filled.length; i++) {
    const c = filled[i];
    assert.notEqual(c === "\\" && filled[i + 1] === '"', true, "a slash before a quote changes it");
    if (c === '"' && inside && filled[i + 1] === '"') { word += '"'; i++; } // two in a row are one that is meant
    else if (c === '"') { inside = !inside; word ??= ""; }
    else if (/\s/.test(c) && !inside) { if (word !== null) out.push(word); word = null; }
    else word = (word ?? "") + c;
  }
  return word === null ? out : [...out, word];
}
/** PowerShell: a word that begins with a quote ends with it; in double quotes $name and \` are worked out. */
function powershell(line: string): string[] {
  const out: string[] = [];
  for (let rest = line.trim(); rest; rest = rest.trimStart()) {
    const m = /^"[^"]*"/.exec(rest) ?? /^(?:[^\s"',;(){}|&<>@$`]|"[^"]*")+/.exec(rest);
    assert.ok(m, `PowerShell acts on ${rest}`);
    for (const [part] of m[0].matchAll(/"[^"]*"/g)) assert.ok(!/`|\$[\p{L}\d_({?$^]/u.test(part.slice(0, -1)), `PowerShell works out ${part}`);
    out.push(m[0].replaceAll('"', ""));
    rest = rest.slice(m[0].length);
  }
  return out;
}
test("on Windows a path is one word to cmd, to PowerShell and to bash alike, and no name in it is filled in", () => {
  const env = { USERPROFILE: "C:\\Users\\x", TEMP: "C:\\T", OS: "Windows_NT", A: "1" };
  const bash = (line: string) => JSON.parse(execFileSync("bash", ["-c", `"$NODE" -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- ${line}`], { env: { ...env, NODE: process.execPath }, encoding: "utf8" })) as string[];
  for (const [name, read] of [["cmd", cmd], ["powershell", powershell], ["bash", bash]] as const) assert.throws(() => assert.deepEqual(name === "bash" ? bash(`"C:/$TEMP/x"`) : read(name === "cmd" ? '"C:/%TEMP%/x"' : '"C:/$TEMP/x"', env), ["C:/%TEMP%/x"]), undefined, `${name} does fill it in when it is not taken apart`);
  for (const dir of ["plain", "Program Files", "O'Brien", "Dana & Co (2)", "50% off", "100%", "%TEMP%", "%OS%%A%", "a %USERPROFILE% b", "%TEMP:~0,2%", "$TEMP", "$A $OS", "cost $ 5", "a$", "it's $TEMP & %TEMP%", "x^y", "a;b,c=d@e", "bang!", "~x", "{a}[b]#", "הבית שלי"]) {
    const path = `C:\\${dir}\\ahi-server\\scripts\\passkey-window.mjs`, want = path.replaceAll("\\", "/"), word = shellPath(path, true), line = `${word} ${shellWord("dana", true)} --last`;
    for (const [name, read] of [["cmd", cmd], ["PowerShell", powershell], ["bash", bash]] as const) assert.deepEqual(read(line, env), [want, "dana", "--last"], `${name}: ${line}`);
    assert.deepEqual(cmd(shellPath(`C:\\${dir}`, true), env), [`C:/${dir}`], "at the end too");
  }
  // The lines that start the check and the memory go through the same quoting.
  for (const line of [hookCommand({ script: "C:\\%TEMP%\\$TEMP\\a b\\ask-start.mjs", mode: "act" }, "win32"), claudeSettings({ gatewayRoot: "C:\\%TEMP%\\$TEMP\\a b", aiRoot: "C:\\x", platform: "win32" }).hooks.UserPromptSubmit[0].hooks[0].command]) for (const [name, read] of [["cmd", cmd], ["PowerShell", powershell], ["bash", bash]] as const) assert.match(read(line, env)[1], /^C:\/%TEMP%\/\$TEMP\/a b\/(?:ask-start|hooks\/ahi-retrieval)\.mjs$/, `${name}: ${line}`);
});
test("on Windows no line is written for a folder that one of the three shells would act on: AHI says to move it", () => {
  for (const dir of ["`touch gone`", "a`b & calc & c", "$(touch gone)", "$(x) & calc", "${x}", "$$", "$-", "$é", 'a"b & calc']) {
    // In single quotes, as it once was, cmd takes the & for the end of the command.
    if (/^[^"]*&/.test(dir)) assert.throws(() => cmd(`'C:/${dir}/x.mjs'`, {}), /cmd acts on [&(]/, dir);
    const path = `C:\\${dir}\\ahi-server\\scripts\\x.mjs`;
    for (const write of [() => shellPath(path, true), () => shellWord(path, true), () => hookCommand({ script: path }, "win32")]) assert.throws(write, /Move AHI to a folder without those characters/, dir);
    assert.match(folderRefused([`C:\\AHI`, path], true) ?? "", /Move AHI to a folder without those characters\.$/, dir);
    assert.equal(folderRefused([path], false), null, "elsewhere there is one kind of shell, and it has a form for each");
  }
  assert.equal(folderRefused(["C:\\Users\\Dana & Co\\100% $TEMP", "D:\\הבית שלי"], true), null);
});

test("a title goes to our own script whole, whatever is in it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "titles-")), id = "2027-01-05@09:00";
  for (const title of ["Lunch", 'Call "Dana" & Co', "100% %TEMP% $HOME", "$(touch gone)", "it's on!", "פגישה עם \"דנה\""]) {
    const text = shellText("title", title), line = `event move ${shellWord(id, true)} --date 2027-01-05 --start 10:00 --why "the reason" ${text} --was 09:00-09:30`;
    assert.ok(cmd(line, { TEMP: "x" }).length === powershell(line).length, line);
    execFileSync("bash", ["-c", `${agentScript("schedule.mjs")} ${line}`], { cwd: dir, env: { ...process.env, SCHEDULE_DIR: join(dir, "s") }, stdio: "pipe" });
    const last = JSON.parse(readFileSync(join(dir, "s", "events.jsonl"), "utf8").trim().split("\n").at(-1)!);
    assert.equal(last.title, title);
  }
  assert.ok(!existsSync(join(dir, "gone")));
});

test("a build's page is offered only in that build's own folder: not in the folder above, and not through a link", () => {
  const top = mkdtempSync(join(tmpdir(), "builds-")), builds = join(top, "builds"), out = join(top, "elsewhere");
  for (const d of [builds, join(builds, "b-1"), out]) mkdirSync(d);
  symlinkSync(out, join(builds, "linked"));
  const run = (id: string) => { try { execFileSync(process.execPath, [join(APP, "scripts/build-preview.mjs"), id, "--gone"], { env: { ...process.env, REVIEW_FOREMAN_BUILDS_DIR: builds }, stdio: "pipe" }); return 0; } catch (e) { return (e as { status: number }).status; } };
  assert.equal(run("b-1"), 0);
  assert.ok(existsSync(join(builds, "b-1", "preview.json")));
  // A link left where it would write, or at the page's own name, is not written through.
  const mine = join(out, "mine.txt");
  for (const at of ["preview.json.tmp", "preview.json"]) {
    writeFileSync(mine, "mine"), rmSync(join(builds, "b-1", at), { force: true }), symlinkSync(mine, join(builds, "b-1", at));
    assert.equal(run("b-1"), 0, at);
    assert.equal(readFileSync(mine, "utf8"), "mine", at);
  }
  assert.deepEqual(readdirSync(join(builds, "b-1")).sort(), ["preview.json", "preview.json.tmp"], "and nothing half-written stays");
  for (const id of [".", "..", "", "linked", "b-1/..", "../elsewhere"]) assert.equal(run(id), 1, id);
  assert.deepEqual([top, builds, out].filter((d) => existsSync(join(d, "preview.json"))), []);
});

test("what someone said stays out of the server's log, and nothing in its instructions counts another home's files", () => {
  const lines = code(join(APP, "src")).flatMap((t) => t.split("\n"));
  assert.deepEqual(lines.filter((l) => /console\.\w+\(/.test(l) && /(?:\$\{|JSON\.stringify\()(?:\w+\.)*(?:sentence|text|transcript|said|against|heard|reply)(?:\.trim\(\))?(?:\.(?:slice|substring)\([^)]*\))?[})]/.test(l)), []);
  assert.deepEqual(lines.filter((l) => /console\.\w+\(.*\$\{message\.s/.test(l) && !/error/.test(l)), []);
  assert.deepEqual(lines.filter((l) => /\d+\+ entries/.test(l)), []);
});
