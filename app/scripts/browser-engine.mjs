#!/usr/bin/env node
/**
 * The browser itself: Google's own headless build of Chrome, the two libraries it lacks here, and fonts so pages
 * look as they should. No root: packages are downloaded and unpacked, never installed.
 *
 *   node scripts/browser-engine.mjs update [--to <folder>]    the newest stable build, if it is not here yet
 *   node scripts/browser-engine.mjs status [--to <folder>]
 *
 * It is taken from Google over https and nowhere else (no redirect is followed), and becomes the one that is used
 * only after it has run once in its room, with every wall looked at. Google publishes no signature for it.
 *
 * The gateway runs `update` once a week by itself (src/browser/live.ts). The version before stays, for going back:
 * delete the newest folder and the one before it is used.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const LIST = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
const PACKAGES = ["libnspr4", "libnss3", "fonts-liberation", "fonts-roboto-unhinted", "fonts-noto-core", "fonts-noto-color-emoji"];
/** Latin, Hebrew, Arabic and symbols; the rest of the world's scripts would only slow each start. */
const FONTS = /\/(Liberation[^/]*|Roboto-[^/]*|NotoColorEmoji|Noto(Sans|Serif)(Display)?-[^/]*|Noto(Sans|Serif)Hebrew-[^/]*|NotoNaskhArabic-[^/]*|NotoSans(Math|Symbols2?)-[^/]*)\.(ttf|otf)$/;
const CONF = `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>
<dir>/fonts</dir><dir>/usr/share/fonts</dir><cachedir>/tmp/fonts</cachedir>
${[["Arial", "Liberation Sans"], ["Helvetica", "Liberation Sans"], ["Times New Roman", "Liberation Serif"], ["Courier New", "Liberation Mono"], ["Segoe UI", "Roboto"], ["system-ui", "Roboto"], ["sans-serif", "Liberation Sans"], ["serif", "Liberation Serif"], ["monospace", "Liberation Mono"]].map(([a, b]) => `<alias binding="same"><family>${a}</family><prefer><family>${b}</family></prefer></alias>`).join("\n")}
</fontconfig>`;

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
/** Where it goes: the same place the gateway looks in (src/browser/live.ts), unless the command names one. */
export const place = (to, env = process.env) => resolve(to || env.APP_BROWSER_ENGINE || join(env.AHI_GATEWAY_STATE_DIR || join(env.AHI_AI_ROOT || join(homedir(), "ai"), "state"), "app/browser/engine"));
const newer = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; };
const here = (root) => (existsSync(root) ? readdirSync(root).filter((v) => /^\d+(\.\d+){3}$/.test(v) && existsSync(join(root, v, "ready"))).sort(newer) : []);

/** From this very address, or not. */
export async function get(url, ms) {
  const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return r;
}
async function make(url, tmp) {
  const at = (...p) => join(tmp, ...p);
  for (const d of ["zip", "debs", "tree", "out/fonts", "out/libs"]) mkdirSync(at(d), { recursive: true });
  await pipeline(Readable.fromWeb((await get(url, 300_000)).body), createWriteStream(at("browser.zip")));
  execFileSync("python3", ["-I", "-m", "zipfile", "-e", at("browser.zip"), at("zip")]);
  renameSync(at("zip/chrome-headless-shell-linux64"), at("out/chrome"));
  execFileSync("chmod", ["-R", "u=rwX,go=", at("out/chrome")]);
  execFileSync("chmod", ["700", at("out/chrome/chrome-headless-shell")]);
  execFileSync("apt-get", ["download", ...PACKAGES], { cwd: at("debs"), stdio: ["ignore", "ignore", "inherit"] });
  for (const deb of readdirSync(at("debs"))) execFileSync("dpkg-deb", ["-x", at("debs", deb), at("tree")]);
  for (const e of readdirSync(at("tree"), { recursive: true, withFileTypes: true })) {
    const p = join(e.parentPath, e.name);
    if (/\.so(\.\d+)*$/.test(e.name)) cpSync(p, at("out/libs", e.name));
    else if (e.isFile() && FONTS.test(p)) cpSync(p, at("out/fonts", e.name));
  }
  writeFileSync(at("out/fonts/fonts.conf"), CONF);
}
/** Everything it needs is there; where that cannot be said, it is not. */
export function fits(dir) {
  const r = spawnSync("ldd", [join(dir, "chrome/chrome-headless-shell")], { env: { PATH: "/usr/bin:/bin", LD_LIBRARY_PATH: join(dir, "libs") }, encoding: "utf8" });
  if (r.status !== 0 || !/ => \//.test(r.stdout)) throw new Error("it could not be told what it needs on this server");
  const lacks = r.stdout.split("\n").filter((l) => l.includes("not found")).map((l) => l.trim().split(" ")[0]);
  if (lacks.length) throw new Error(`the browser lacks ${lacks.join(", ")} on this server`);
}
/** Once in the very room it is for (src/browser/host.ts), with a profile of its own: `start` answers only when every wall stands. */
export async function trial(dir, version) {
  const top = resolve(dirname(fileURLToPath(import.meta.url)), ".."), host = join(top, "dist/browser/host.js"), run = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "ahi-browser-try-"));
  if (!existsSync(host)) throw new Error("the gateway is not built yet, so it could not be tried");
  const p = spawn("systemd-run", ["--user", "--scope", "-q", "--collect", "-p", "MemoryMax=1500M", "-p", "MemorySwapMax=0", "-p", "TasksMax=500", process.execPath, host], { env: { PATH: "/usr/bin:/bin", XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }, stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", cwd: "/" });
  const gone = new Promise((ok) => { p.once("exit", ok); p.once("error", ok); });
  try {
    const said = await new Promise((ok) => {
      const no = (why) => ok({ ok: false, why });
      p.on("message", (m) => m?.re === 1 && ok(m));
      void gone.then(() => no("it ended"));
      setTimeout(() => no("it took too long"), 30_000).unref();
      p.send({ id: 1, do: "start", c: { run, engine: dir, profile: join(run, "profile"), downloads: join(run, "files"), jail: join(top, "scripts/browser-jail.py"), sight: join(top, "scripts/browser-sight.js"), tz: "UTC", names: [], allow: [], pages: 1, fileMax: 1, diskMax: 1e9 } }, () => {});
    });
    if (!said.ok) throw new Error(`it did not start in its room: ${said.why}`);
    if (said.v?.version !== version) throw new Error(`it says it is ${said.v?.version}, not ${version}`);
  } finally {
    if (p.connected) p.disconnect();
    await Promise.race([gone, new Promise((ok) => setTimeout(ok, 5000))]);
    p.kill("SIGKILL");
    rmSync(run, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function update(root, o = {}) {
  const the = { get, make, check: fits, trial, ...o };
  const { version, downloads } = (await (await the.get(LIST, 30_000)).json()).channels.Stable, url = downloads["chrome-headless-shell"].find((d) => d.platform === "linux64").url;
  if (!/^\d+(\.\d+){3}$/.test(version) || !url.startsWith("https://storage.googleapis.com/chrome-for-testing-public/")) throw new Error("the list of versions is not what it was; nothing was changed");
  if (here(root).includes(version)) {
    await the.trial(join(root, version), version);
    const now = new Date();
    utimesSync(join(root, version, "ready"), now, now); // it was looked at today
    return `${version} is the newest, and it is here`;
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const d of readdirSync(root)) if (d.startsWith(".new-") && Date.now() - statSync(join(root, d)).mtimeMs > 3_600_000) rmSync(join(root, d), { recursive: true, force: true }); // cut off in the middle
  const tmp = mkdtempSync(join(root, ".new-")), out = join(tmp, "out");
  try {
    await the.make(url, tmp);
    the.check(out);
    await the.trial(out, version);
    writeFileSync(join(out, "ready"), `${version}\n`);
    rmSync(join(root, version), { recursive: true, force: true }); // a half one of the same number
    renameSync(out, join(root, version));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  for (const old of here(root).slice(2)) rmSync(join(root, old), { recursive: true, force: true });
  return `${version} is here`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = place(arg("--to"));
  if (process.argv[2] === "update") console.log(`${await update(root)}, in ${root}`);
  else if (process.argv[2] === "status") for (const v of here(root)) console.log(v, `${readFileSync(join(root, v, "ready"), "utf8").trim() === v ? "ready" : "?"}, last checked ${statSync(join(root, v, "ready")).mtime.toISOString().slice(0, 10)}`);
  else throw new Error("update or status?");
}
