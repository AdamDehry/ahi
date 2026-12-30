/** Who listens on a port of this machine: the folders its programs run in. Linux only; elsewhere nobody can be named. */
import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { sep } from "node:path";

/** One entry for each listener: the folders of the programs that hold it (none = it belongs to someone else). */
function listeners(port) {
  const want = port.toString(16).toUpperCase().padStart(4, "0"), found = new Map();
  for (const f of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let rows = [];
    try { rows = readFileSync(f, "utf8").split("\n").slice(1); } catch { /* not this system */ }
    for (const r of rows) {
      const c = r.trim().split(/\s+/);
      if (c[3] === "0A" && c[1].endsWith(`:${want}`)) found.set(`socket:[${c[9]}]`, []);
    }
  }
  if (!found.size) return [];
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        let to = "";
        try { to = readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
        found.get(to)?.push(readlinkSync(`/proc/${pid}/cwd`));
      }
    } catch { /* another person's program, or it just ended */ }
  }
  return [...found.values()];
}
/** Everything that listens on this port was started inside one of these folders. */
export function runsIn(port, folders) {
  const at = listeners(port), inside = (dir) => folders.some((f) => f.length > 1 && (dir === f || dir.startsWith(f.endsWith(sep) ? f : f + sep)));
  return at.length > 0 && at.every((dirs) => dirs.some(inside));
}
export const onThisMachine = (host) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1?\]|0\.0\.0\.0)$/.test(host);
