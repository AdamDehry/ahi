/**
 * OS-level singleton enforcement via PID lockfile.
 *
 * Why this exists:
 * We already have a per-process global concurrency semaphore (see
 * `concurrency.ts`) that caps in-flight Claude invocations. That semaphore
 * works ONLY within a single Node process. If launchd, a manual start, or
 * a stale restart leaves two gateway processes running simultaneously,
 * each process has its own cap, neither knows about the other, and the
 * effective concurrency doubles — exactly the burst the cap is there to prevent.
 *
 * Fix:
 * Before ANY polling or Claude init, atomically create `~/ai/logs/gateway.pid`
 * with `O_EXCL` (`fs.openSync(path, 'wx')`). If it already exists:
 *   - Read the PID inside.
 *   - `process.kill(pid, 0)` — signal 0 only checks existence; throws
 *     ESRCH if the PID is dead, throws EPERM if alive but not ours,
 *     succeeds if alive and ours.
 *   - If alive: log loudly, drop a marker at
 *     ~/ai/logs/gateway.SINGLETON-REJECTED, and exit(1). launchd can
 *     restart us — the existing instance will still own the lock.
 *   - If dead (stale): delete the file and try again. If another process
 *     beat us in the race, it is alive now: exit(1) as above.
 *
 * Two rules keep a race from ending with two owners. AHI Setup takes the same
 * lock by the same rules (onboarding/src/ahi-runtime.cjs):
 *   - The file is complete from the first moment anyone can see it: written
 *     under another name, then linked. An empty one comes from a release that
 *     wrote its pid a moment later, so it counts as stale only after 10 s.
 *   - Two processes can find the same lock stale. Only the one holding a guard
 *     named after that very file removes it, after looking again, so the
 *     slower one never deletes the lock the faster one just took.
 *
 * On clean exit (SIGTERM, SIGINT, normal exit), we remove the lockfile.
 * Crashes skip cleanup; the next boot will detect the stale PID and reap
 * it.
 *
 * Escape hatch — AHI_GATEWAY_LOCK_PATH:
 * The one case where a second gateway is legitimate is an isolated build
 * running side by side with production for a test. That instance sets
 * AHI_GATEWAY_LOCK_PATH to its own lockfile so it never contends for
 * production's, and (because it is a different lock) it must also move its
 * state roots — see the ISOLATED INSTANCE block in .env.example. Unset,
 * everything below is the same ~/ai/logs/gateway.pid it has always been.
 */
import { AI_ROOT } from "./ai-root.js";

import { linkSync, readFileSync, rmSync, statSync, unlinkSync, existsSync, mkdirSync, writeFileSync } from "fs";
import { randomUUID } from "crypto";
import { dirname, resolve } from "path";

const DEFAULT_PID_FILE = resolve(AI_ROOT, "logs", "gateway.pid");

/**
 * Absolute path of the singleton lockfile. Exported because crash-throttle.ts
 * keys its crash log off the same directory — the two are one artifact class
 * (per-process supervision state) and must travel together.
 */
export function singletonLockPath(): string {
  const override = process.env.AHI_GATEWAY_LOCK_PATH;
  return override ? resolve(override) : DEFAULT_PID_FILE;
}

const PID_FILE = singletonLockPath();
const LOG_DIR = dirname(PID_FILE);
// The rejection marker sits next to the lock it belongs to, named after it:
// "<lock minus .pid>.SINGLETON-REJECTED". At the default lock that is exactly
// the historical ~/ai/logs/gateway.SINGLETON-REJECTED; with a moved lock each
// instance gets its own marker instead of two instances overwriting one file.
const REJECTED_MARKER = `${PID_FILE.replace(/\.pid$/, "")}.SINGLETON-REJECTED`;
// Marker prose keeps the historical "~/ai/logs/gateway.pid" wording whenever
// the lock is where it has always been, so an ordinary rejection marker reads
// byte-for-byte as it did before this knob existed.
const PID_FILE_LABEL = PID_FILE === DEFAULT_PID_FILE ? "~/ai/logs/gateway.pid" : PID_FILE;

function ensureDir(): void {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
  } catch {}
}

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    // Signal 0 is a no-op existence check. Returns normally if alive
    // (either ours or owned by another user). Throws ESRCH if no such
    // process. Throws EPERM if the process exists but we can't signal
    // it (still means alive for our purposes).
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM") return true;
    return false; // ESRCH or anything else — treat as dead
  }
}

const WRITING_MS = 10_000;

interface Lock { text: string; pid: number; mark: string; age: number }
/** Who has a lock and which file it is, or null when it is free. */
function lockNow(file: string): Lock | null {
  try {
    const { ino, mtimeNs, mtimeMs } = statSync(file, { bigint: true });
    const text = readFileSync(file, "utf-8");
    return { text, pid: parseInt(text, 10), mark: `${ino}-${mtimeNs}`, age: Date.now() - Number(mtimeMs) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Take a lock with our pid in it. False if someone has it. */
function takeLock(file: string): boolean {
  const whole = `${file}.${process.pid}.${randomUUID()}`;
  const taken = (err: unknown) => (err as NodeJS.ErrnoException).code === "EEXIST";
  try {
    writeFileSync(whole, `${process.pid}\n`, { flag: "wx" });
    try {
      linkSync(whole, file);
    } catch (err) {
      if (taken(err)) throw err;
      writeFileSync(file, `${process.pid}\n`, { flag: "wx" }); // a disk without links (exFAT)
    }
    return true;
  } catch (err) {
    if (taken(err)) return false;
    throw err;
  } finally {
    rmSync(whole, { force: true });
  }
}

/** Remove the lock we judged stale, unless it is no longer that one or another process is at it. */
function clearStale(judged: Lock): void {
  const guard = (n: number) => `${PID_FILE}.stale-${judged.mark}-${n}`;
  let n = 1;
  for (; !takeLock(guard(n)); n++) {
    const g = lockNow(guard(n));
    if (!g || (g.age < 60_000 && isPidAlive(g.pid))) return;
  }
  try {
    const now = lockNow(PID_FILE);
    if (now?.mark === judged.mark && now.text === judged.text) unlinkSync(PID_FILE);
  } finally {
    for (; n; n--) rmSync(guard(n), { force: true });
  }
}

function writeRejectedMarker(existingPid: number, ourPid: number): void {
  try {
    writeFileSync(
      REJECTED_MARKER,
      [
        `AHI Gateway singleton rejection at ${new Date().toISOString()}`,
        ``,
        `Attempted to start (our pid=${ourPid}) but another gateway is already`,
        `running with pid=${existingPid}. Aborted to avoid double-polling and`,
        `bypassing the per-process concurrency cap.`,
        ``,
        `This file is a signal — delete it after investigating. If you want to`,
        `force a fresh start, kill pid ${existingPid} first, then remove`,
        `${PID_FILE_LABEL}.`,
        ``,
      ].join("\n"),
    );
  } catch (err) {
    console.warn(`[singleton] failed to write rejected marker:`, (err as Error).message);
  }
}

/**
 * Acquire the singleton lock or exit the process.
 * MUST be called before any polling, Claude init, or side-effectful
 * startup work.
 */
export function acquireSingletonLockOrExit(): void {
  ensureDir();
  const ourPid = process.pid;

  try {
    for (let tries = 0; !takeLock(PID_FILE); tries++) {
      const held = lockNow(PID_FILE);
      if (held && (Number.isInteger(held.pid) ? isPidAlive(held.pid) : held.age < WRITING_MS)) {
        console.error(
          `[singleton] ANOTHER GATEWAY RUNNING (pid=${held.pid}, ours=${ourPid}), exiting`,
        );
        writeRejectedMarker(held.pid, ourPid);
        process.exit(1);
      }
      if (tries >= 20) {
        console.error(`[singleton] ANOTHER GATEWAY RUNNING or starting: could not claim the lockfile, exiting`);
        process.exit(1);
      }
      if (held) {
        console.warn(`[singleton] stale pid=${held.pid} reaped, claiming lock`);
        clearStale(held);
      }
      if (tries) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); // another process is at it too
    }
  } catch (err) {
    console.error(`[singleton] could not take the lockfile:`, (err as Error).message);
    process.exit(1);
  }

  console.log(`[singleton] acquired lock pid=${ourPid} path=${PID_FILE}`);

  // Best-effort cleanup on clean shutdown. Crashes won't reach these —
  // next boot will reap the stale PID.
  const release = () => {
    try {
      // Only remove if we still own it (guards against a race where
      // another instance already reaped us).
      if (existsSync(PID_FILE)) {
        const raw = readFileSync(PID_FILE, "utf-8").trim();
        if (parseInt(raw, 10) === ourPid) {
          unlinkSync(PID_FILE);
        }
      }
    } catch {}
  };

  process.on("exit", release);
  process.on("SIGTERM", () => {
    release();
    process.exit(0);
  });
  process.on("SIGINT", () => {
    release();
    process.exit(0);
  });
}
