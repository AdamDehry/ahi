/**
 * The two folders a browser can write in, as the gateway touches them: what it keeps, and what came down. A browser
 * that somebody broke into can put a link, a pipe or a folder where a file was, at any moment. So nothing here
 * follows a link, waits for a pipe, or looks at a name twice.
 */
import { execFile, spawn } from "node:child_process";
import { constants, lstatSync, unlinkSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";

/** The file itself, opened once; what is measured and what is sent is that one opening of it. Null when it is no plain file within `max`. */
export async function openFile(path: string, max: number): Promise<{ size: number; body: ReadableStream | null } | null> {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null), s = await f?.stat();
  if (f && s?.isFile() && s.size && s.size <= max) return { size: s.size, body: Readable.toWeb(f.createReadStream({ start: 0, end: s.size - 1 })) as ReadableStream };
  await f?.close();
  return s?.isFile() && !s.size ? { size: 0, body: null } : null;
}
/** How big a plain file is that lies there; -1 when something else does. */
export function sizeOfFile(path: string): number {
  try { const s = lstatSync(path); return s.isFile() ? s.size : -1; } catch { return -1; }
}
/** Away with it: the name itself, never what it leads to. A folder in its place stays until the browser has ended (live.ts, `sweep`). */
export function drop(path: string): void { try { unlinkSync(path); } catch { /* gone, or a folder */ } }
const run = promisify(execFile), env = { LC_ALL: "C" }, folder = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
/** What these folders take of the disk. A folder that will not be looked into may hold anything, so it counts as full. */
export async function used(dirs: string[]): Promise<number> {
  const { stdout, stderr } = await run("/usr/bin/du", ["-scxB1", "--", ...dirs], { env, maxBuffer: 1e7 }).catch((e: { stdout?: string; stderr?: string }) => ({ stdout: e.stdout ?? "", stderr: e.stderr ?? "" })); // it also complains of what went away while it looked
  return /denied/i.test(stderr) ? Number.POSITIVE_INFINITY : Number(/^(\d+)\ttotal$/m.exec(stdout)?.[1] ?? Number.POSITIVE_INFINITY);
}
const MS = 120_000;
/**
 * Away with a folder and all in it, locked or not. Only once nobody is left who could put a link into it meanwhile:
 * every caller waits for that first. There can be a million things in it, so another program goes through them; the
 * gateway reads not one name, and ends it when it takes longer than `ms`.
 */
export async function away(program: string, args: string[], ms = MS): Promise<void> {
  // A group of its own, so that what it starts ends with it. Each of them holds the other end of this pipe: it closes with the last one, and not before that is the folder anybody's again.
  const p = spawn(program, args, { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
  p.stdout.resume();
  let late = false;
  const timer = setTimeout(() => { late = true; try { process.kill(-p.pid!, "SIGKILL"); } catch { /* it just went */ } }, ms);
  const code = await new Promise<number | null>((ok, no) => p.once("error", no).once("close", ok)).finally(() => clearTimeout(timer));
  if (late || code !== 0) throw new Error(late ? "It could not be deleted in time." : "Not all of it could be deleted.");
}
const unlock = async (path: string) => { if (folder(path)) await away("/usr/bin/chmod", ["-R", "u+rwX", "--", path]).catch(() => {}); };
export async function wipe(path: string, ms = MS): Promise<void> {
  await unlock(path);
  await away("/usr/bin/rm", ["-rf", "--", path], ms);
}
/** The same for all that lies in a folder but these. */
export async function wipeBut(path: string, keep: string[], ms = MS): Promise<void> {
  if (!folder(path)) return wipe(path, ms);
  await unlock(path);
  await away("/usr/bin/find", [path, "-mindepth", "1", "-maxdepth", "1", ...keep.flatMap((x) => ["!", "-name", x]), "-exec", "/usr/bin/rm", "-rf", "--", "{}", "+"], ms);
}
/** What pages stored goes, his sign-ins stay. The same rule: nobody of the room is alive. */
export async function clear(profile: string): Promise<void> {
  const all = join(profile, "Default");
  if (!folder(all)) return wipe(all); // a link: it goes, and nothing behind it is touched
  for (const d of ["IndexedDB", "Service Worker", "Cache", "Code Cache", "File System", "WebStorage", "blob_storage"]) await wipe(join(all, d));
}
