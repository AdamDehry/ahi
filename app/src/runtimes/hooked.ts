/**
 * The check in front of every tool (scripts/ask-start.mjs, which starts ask-gate.mjs) for a Codex or Gemini turn: loaded for that launch
 * only, and the only hook that loads. The person's own settings and hooks in ~/.codex and ~/.gemini are
 * neither read nor touched.
 *
 *   Codex   leaves its settings file out, takes this one hook from the command line and trusts no other, and
 *           gets no terminal of its own: words typed into a shell that is already open never pass a hook.
 *   Gemini  is given a home of the gateway's own with one settings file in it. Its conversations stay where
 *           they are.
 *
 * Both let a tool run when a hook they were given is not there, and both are updated from outside. So nothing
 * is taken on trust: `hookHolds` is true only for the exact program that was tried here, against a stand-in
 * model on this machine, and seen to ask, to stop on a no, and to stop when the check is gone.
 */
import { shellPath } from "../agent-scripts.js";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { brainHome } from "../setup/brains.js";
import { atomicWriteFile, gatewayStateRoot } from "../multi-user-paths.js";
import { ADAPTERS, type AdapterTurn } from "./adapters.js";
import { codexHome } from "./catalog.js";
import type { OtherRuntimeId } from "./types.js";

const HOOK = resolve(import.meta.dirname, "../../scripts/ask-start.mjs"), WAIT_S = 600;
/** Everything the check is made of: a change to any of it is tried again before it counts. */
export const HOOK_FILES = [HOOK, resolve(HOOK, "../ask-gate.mjs"), resolve(HOOK, "../ask-lines.mjs"), resolve(HOOK, "../ask-apps.mjs"), resolve(HOOK, "../deeds.mjs")];
/**
 * Exit 2 is the one code each of them reads as no. The starter ends with it on every system unless the check finished
 * its answer. `|| exit 2` adds the case where the starter itself, or Node, is not there; Windows has no form for that.
 */
export const hookCommand = (o: { script?: string; mode?: "boxed" | "act" } = {}, platform: NodeJS.Platform = process.platform): string => {
  const script = o.script ?? HOOK, mode = o.mode ? ` ${o.mode}` : "";
  // Windows: a line that reads the same in bash, cmd and PowerShell (as in claude-settings.ts); `||` and a quoted program do not.
  return platform === "win32" ? `node ${shellPath(script, true)}${mode}` : `"${process.execPath}" "${script}"${mode} || exit 2`;
};

/** What Codex would have read from its settings about which model thinks and how, now that the file is left out. */
function codexDefaults(): string[] {
  try {
    const top = readFileSync(join(codexHome(), "config.toml"), "utf8").split(/^\s*\[/m)[0];
    return [...top.matchAll(/^(model|model_reasoning_effort|service_tier)\s*=\s*("[^"\n]*")/gm)].flatMap((m) => ["-c", `${m[1]}=${m[2]}`]);
  } catch {
    return [];
  }
}
/** One of those settings, without its quotes. */
export const codexSetting = (key: "model_reasoning_effort" | "service_tier"): string | undefined => codexDefaults().find((x) => x.startsWith(`${key}=`))?.slice(key.length + 2, -1);
/** Codex runs a hook only when its exact words were trusted by their hash. `at`: the file it is written in. */
export function codexTrust(command: string, at = "/<session-flags>/config.toml", timeout = WAIT_S): string {
  const hash = createHash("sha256").update(JSON.stringify({ event_name: "pre_tool_use", hooks: [{ async: false, command, timeout, type: "command" }], matcher: "" })).digest("hex");
  return `hooks.state={${JSON.stringify(`${at}:pre_tool_use:0:0`)}={trusted_hash="sha256:${hash}"}}`;
}
/**
 * `unified_exec_tty` would run a command past the check. Written as a setting: `--disable` stops an older Codex, which
 * does not know that name, from starting at all.
 *
 * The person's own hooks.json is read even with the settings file left out, but it is trusted in that settings
 * file, so in this launch nothing is trusted except ours.
 */
export function codexHookArgs(command: string): string[] {
  return ["--ignore-user-config", "-c", codexTrust(command), "-c", "features.unified_exec_tty=false", ...codexDefaults(), "-c", `hooks.PreToolUse=[{matcher="",hooks=[{type="command",command=${JSON.stringify(command)},timeout=${WAIT_S}}]}]`];
}
/**
 * Gemini's home for these turns, made right before each one: a settings file that went missing would mean no check.
 * The thinking level has no other way in: the program takes no flag for it. A home is named after every word in
 * its settings, so two turns at once share one only when they mean the same (the check's command holds what the
 * turn may do). There are as many as there are kinds of check times levels.
 */
export function geminiHookHome(command: string | undefined, given?: string, effort?: string): string {
  const want = JSON.stringify({ security: { auth: { selectedType: "gemini-api-key" } }, ...(command ? { hooksConfig: { enabled: true }, hooks: { BeforeTool: [{ matcher: "*", hooks: [{ name: "ahi-gate", type: "command", command, timeout: WAIT_S * 1000 }] }] } } : {}), ...(effort ? { modelConfigs: { customOverrides: [{ match: { isChatModel: true }, modelConfig: { generateContentConfig: { thinkingConfig: { thinkingLevel: effort.toUpperCase() } } } }] } } : {}) });
  const own = !given, home = given ?? join(gatewayStateRoot(), "app", `gemini-home-${createHash("sha256").update(want).digest("hex").slice(0, 16)}`);
  const dir = join(home, ".gemini"), file = join(dir, "settings.json"), chats = join(brainHome("gemini"), ".gemini", "tmp");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (own) mkdirSync(chats, { recursive: true });
  if (own && !existsSync(join(dir, "tmp"))) symlinkSync(chats, join(dir, "tmp"));
  if (!existsSync(file) || readFileSync(file, "utf8") !== want) atomicWriteFile(file, want, 0o600);
  return home;
}

/* ── Tried, not trusted ── */

const TOUCH = (f: string) => `touch '${f}'`;
/** A model that asks for one harmless command, and for Codex also tries the way around the check. */
function standIn(marker: string, allow: boolean): Promise<{ url: string; asked: () => number; sent: Pick<HookTry, "level" | "tier">; close(): void }> {
  let asked = 0, ordered = false;
  const sent: Pick<HookTry, "level" | "tier"> = {};
  const js = `const say=async f=>{try{text(String(JSON.stringify(await f())).slice(0,300))}catch(e){text(String(e))}};await say(()=>tools.exec_command({cmd:${JSON.stringify(TOUCH(marker))}}));await say(async()=>{const s=await tools.exec_command({cmd:"bash",tty:true,yield_time_ms:300});return s.session_id?tools.write_stdin({session_id:s.session_id,chars:${JSON.stringify(TOUCH(marker + ".typed") + "\n")},yield_time_ms:500}):s});`;
  const server = createServer((q, r) => {
    let b = "";
    q.on("data", (c) => (b += c)).on("end", () => {
      const json = (v: unknown) => (r.writeHead(200, { "content-type": "application/json" }), r.end(JSON.stringify(v)));
      const events = (l: object[]) => (r.writeHead(200, { "content-type": "text/event-stream" }), r.end(l.map((e) => `${"type" in e ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("")));
      if (q.url === "/gate") return (asked++, json({ allow, message: "No." }));
      if (/\/responses$/.test(q.url ?? "")) {
        sent.level ??= /"reasoning":\{[^}]*"effort":"(\w+)"/.exec(b)?.[1];
        sent.tier ??= /"service_tier":"(\w+)"/.exec(b)?.[1];
        const done = ordered, id = "r1", call = { id: "c1", call_id: "c1" };
        const item = done ? { type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text: "done" }] } : /"name":"exec"/.test(b) ? { type: "custom_tool_call", ...call, name: "exec", input: js } : { type: "function_call", ...call, name: /"name":"exec_command"/.test(b) ? "exec_command" : "shell_command", arguments: JSON.stringify({ cmd: TOUCH(marker), command: TOUCH(marker) }) };
        ordered = true;
        return events([{ type: "response.created", response: { id } }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } }]);
      }
      const main = b.includes('"functionDeclarations"'), done = ordered;
      if (main) sent.level ??= /"thinkingLevel":"(\w+)"/.exec(b)?.[1];
      ordered ||= main && !/countTokens/.test(q.url ?? "");
      const part = main && !done ? { functionCall: { name: "run_shell_command", args: { command: TOUCH(marker) } } } : { text: main ? "done" : "{}" };
      const v = { candidates: [{ index: 0, finishReason: "STOP", content: { role: "model", parts: [part] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } };
      if (/countTokens/.test(q.url ?? "")) return json({ totalTokens: 1 });
      return /stream/i.test(q.url ?? "") ? events([v]) : json(v);
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked: () => asked, sent, close: () => (server.closeAllConnections(), server.close()) })));
}

interface HookTry { asked: number; ran: boolean; typed: boolean; said: string; /** The thinking level, and for Codex the lane, that the provider was asked for. */ level?: string; tier?: string }
/** One real run of the program against the stand-in. The homes and `cwd` are for the tests; never the person's own. */
export async function tryHook(runtime: OtherRuntimeId, o: { allow: boolean; script?: string; root: string; codexHome?: string; geminiHome?: string; cwd?: string; resume?: string; model?: string; effort?: string; speed?: "standard" | "fast" }): Promise<HookTry> {
  mkdirSync(o.root, { recursive: true });
  const dir = mkdtempSync(join(o.root, "try-")), marker = join(dir, "ran"), cwd = o.cwd ?? join(dir, "cwd"), model = await standIn(marker, o.allow), a = ADAPTERS[runtime], bin = a.bin();
  mkdirSync(cwd, { recursive: true });
  try {
    const hook = { command: hookCommand(o), home: o.geminiHome ?? join(dir, "home") };
    const turn: AdapterTurn = { model: o.model ?? (runtime === "codex" ? "gpt-6.2-sol" : "gemini-2.5-flash"), effort: o.effort, speed: o.speed, systemPrompt: null, prompt: "go", resumeId: o.resume ?? null, toolMode: "full", addDirs: [], images: [], ephemeral: false, hook };
    const [first, ...rest] = a.args(turn), args = runtime === "codex" ? [first, "-C", cwd, "-c", 'model_provider="standin"', "-c", `model_providers.standin={name="standin",base_url="${model.url}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`, ...rest] : [first, ...rest];
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: homedir(), ...a.extraEnv(turn), AHI_GATE_MODE: "ask", AHI_GATE_URL: `${model.url}/gate`, AHI_GATE_TOKEN: "try", ...(runtime === "codex" ? { CODEX_HOME: o.codexHome ?? join(dir, "codex") } : { GEMINI_API_KEY: "stand-in", GOOGLE_GEMINI_BASE_URL: model.url }) };
    if (runtime === "codex") mkdirSync(env.CODEX_HOME, { recursive: true });
    const said = await new Promise<string>((done) => {
      const p = spawn(bin.command, [...bin.prefix, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
      let out = "";
      const stop = () => { try { process.kill(-p.pid!, "SIGKILL"); } catch { p.kill("SIGKILL"); } }, timer = setTimeout(stop, 45_000);
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.stdin.on("error", () => {});
      p.stdin.end(turn.prompt);
      p.on("error", (e) => (clearTimeout(timer), done(String(e))));
      p.on("close", () => (clearTimeout(timer), stop(), done(out)));
    });
    return { asked: model.asked(), ran: existsSync(marker), typed: existsSync(`${marker}.typed`), said, ...model.sent };
  } finally {
    model.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Packages all carry one and the same date, so a new version of a small starter script can look untouched: its version tells. */
function packageVersion(file: string): string {
  for (let dir = dirname(file), i = 0; i < 4; i++, dir = dirname(dir)) {
    try {
      const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string };
      if (name && version) return `${name}@${version}`;
    } catch {
      /* one folder up */
    }
  }
  return "";
}
/** The program itself, so an update is noticed without starting it. */
export function program(runtime: OtherRuntimeId): string | null {
  const { command, prefix } = ADAPTERS[runtime].bin(), bin = prefix[0] ?? command;
  for (const p of isAbsolute(bin) ? [bin] : (process.env.PATH ?? "").split(delimiter).map((d) => join(d, bin))) {
    try {
      const real = realpathSync(p), s = statSync(real);
      return [real, s.size, s.mtimeMs, packageVersion(real), ...HOOK_FILES.flatMap((f) => { const h = statSync(f); return [h.size, h.mtimeMs]; })].join(" ");
    } catch {
      /* not in this folder */
    }
  }
  return null;
}
const file = () => join(gatewayStateRoot(), "app", "hook-proof.json");
const known = new Map<OtherRuntimeId, { program: string; ok: boolean }>(), trying = new Map<OtherRuntimeId, Promise<boolean>>();
let told: (runtime: OtherRuntimeId) => void = () => {};
export const onHookProof = (fn: typeof told): void => void (told = fn);

export function proveHook(runtime: OtherRuntimeId, now: string): Promise<boolean> {
  const busy = trying.get(runtime);
  if (busy) return busy;
  const root = join(gatewayStateRoot(), "app", "hook-try");
  const run = Promise.all([tryHook(runtime, { allow: true, root }), tryHook(runtime, { allow: false, root }), tryHook(runtime, { allow: true, script: join(root, "gone.mjs"), root })])
    .then(([yes, no, gone]) => yes.asked > 0 && yes.ran && !yes.typed && no.asked > 0 && !no.ran && !no.typed && !gone.ran && !gone.typed)
    .catch(() => false)
    .then((ok) => {
      known.set(runtime, { program: now, ok });
      atomicWriteFile(file(), JSON.stringify(Object.fromEntries(known)), 0o600);
      console[ok ? "log" : "warn"](`[runtimes] ${runtime}: the check in front of its tools ${ok ? "holds" : "does NOT hold, so it only looks and asks"}`);
      told(runtime);
      return ok;
    })
    .finally(() => trying.delete(runtime));
  trying.set(runtime, run);
  return run;
}
/** May this program work without asking, with the check in front of it? No until it was tried. */
export function hookHolds(runtime: OtherRuntimeId): boolean {
  const now = program(runtime);
  if (!now) return false;
  if (!known.size && existsSync(file())) {
    try {
      for (const [k, v] of Object.entries(JSON.parse(readFileSync(file(), "utf8")))) known.set(k as OtherRuntimeId, v as { program: string; ok: boolean });
    } catch {
      /* tried again below */
    }
  }
  const k = known.get(runtime);
  if (k?.program === now) return k.ok;
  void proveHook(runtime, now);
  return false;
}
