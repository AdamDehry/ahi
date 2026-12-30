#!/usr/bin/env node
/**
 * schedule.mjs — the agents' side of the calendar in the app.
 *
 * Files only, no gateway call and no credential: the gateway reads these on
 * every request, so a change shows on the owner's next look.
 *
 *   decide --tag sales --decision "…" [--why "…"]   log a call I made on my own (the owner can overrule it in the app)
 *   decisions [--days 7]                            list recent calls, overruled ones marked
 *   event list [--days 14]                          single events on the calendar, with their ids
 *   event add --title "…" --date YYYY-MM-DD --start HH:MM [--end HH:MM] [--note "…"]
 *   event move <id> --date … --start … [--end …] --why "…"     the owner sees the reason and can overrule it; for one of the
 *                                                   repeating blocks add --title "…" --was HH:MM-HH:MM (moves that day only)
 *   event remove <id>
 *   init                                            copy the seed week.json + tags.json into the folder (never overwrites)
 *   where                                           print the folder and which week file is in force
 *
 * Folder: $SCHEDULE_DIR, default <the OS folder>/mission-control/schedule.
 * decisions.jsonl and events.jsonl are APPEND-ONLY — this script never rewrites them.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { randomBytes } from "crypto";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const DIR = process.env.SCHEDULE_DIR ? resolve(process.env.SCHEDULE_DIR) : resolve(process.env.AHI_AI_ROOT || resolve(homedir(), "AHI/AHI_OS"), "mission-control/schedule");
const SEED = resolve(dirname(fileURLToPath(import.meta.url)), "../config/schedule");
const DECISIONS = join(DIR, "decisions.jsonl");
const CAP = 200;

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
      out[a.slice(2)] = v;
    } else out._.push(a);
  }
  // A title the gateway wrote into the line for the agent, where a quote or a % in it would have been worked out (src/agent-scripts.ts).
  if (out.title64) out.title = Buffer.from(out.title64, "base64").toString();
  return out;
}

/** Same rule as the gateway's plainLine: one line, no markup, capped. */
function plain(s, cap = CAP) {
  const t = String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/[<>`*_#[\]]/g, "").replace(/\s+/g, " ").trim();
  return [...t].length > cap ? `${[...t].slice(0, cap - 1).join("").trimEnd()}…` : t;
}

function knownTags() {
  for (const p of [join(DIR, "tags.json"), join(SEED, "tags.json")]) {
    try {
      return Object.keys(JSON.parse(readFileSync(p, "utf8")).tags ?? {});
    } catch {
      /* next */
    }
  }
  return [];
}

function readAll() {
  if (!existsSync(DECISIONS)) return [];
  const byId = new Map();
  for (const line of readFileSync(DECISIONS, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type === "decision" && !byId.has(r.id)) byId.set(r.id, { ...r, overruled: null });
    else if (r.type === "overrule" && byId.has(r.id) && !byId.get(r.id).overruled) byId.get(r.id).overruled = r;
  }
  return [...byId.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
}

const a = args(process.argv.slice(2));
const cmd = a._[0];

if (cmd === "decide") {
  const decision = plain(a.decision);
  if (!decision || decision === "true") {
    console.error('decide needs --decision "what I decided" (and --tag, --why)');
    process.exit(2);
  }
  const tag = a.tag && a.tag !== "true" ? plain(a.tag, 40).toLowerCase() : null;
  const tags = knownTags();
  if (tag && tags.length && !tags.includes(tag)) {
    console.error(`unknown tag "${tag}" — one of: ${tags.join(", ")} (or leave it off: the call then shows as Other)`);
    process.exit(2);
  }
  const now = new Date();
  const rec = {
    type: "decision",
    id: `d-${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z-${randomBytes(3).toString("hex")}`,
    at: now.toISOString(),
    tag,
    decision,
    why: plain(a.why === "true" ? "" : a.why ?? ""),
    by: a.by && a.by !== "true" ? plain(a.by, 20).toLowerCase() : "michael",
  };
  mkdirSync(DIR, { recursive: true });
  appendFileSync(DECISIONS, JSON.stringify(rec) + "\n");
  console.log(rec.id);
} else if (cmd === "decisions") {
  const days = Number(a.days ?? 7) || 7;
  const since = Date.now() - days * 86_400_000;
  const rows = readAll().filter((d) => Date.parse(d.at) >= since);
  if (!rows.length) console.log("no decisions");
  for (const d of rows) console.log(`${d.at}  ${d.id}  [${d.tag ?? "other"}]  ${d.decision}${d.why ? ` — ${d.why}` : ""}${d.overruled ? `  OVERRULED by ${d.overruled.by} ${d.overruled.at}${d.overruled.note ? `: ${d.overruled.note}` : ""}` : ""}`);
} else if (cmd === "event") {
  const EVENTS = join(DIR, "events.jsonl"), sub = a._[1], id = a._[2], by = a.by && a.by !== "true" ? plain(a.by, 20).toLowerCase() : "michael";
  const fail = (m) => (console.error(m), process.exit(2));
  const day = /^\d{4}-\d{2}-\d{2}$/, hour = /^([01]\d|2[0-3]):[0-5]\d$/, write = (r) => (mkdirSync(DIR, { recursive: true }), appendFileSync(EVENTS, JSON.stringify({ ...r, at: new Date().toISOString(), by }) + "\n"));
  const newId = () => `e-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const times = () => { if (!day.test(a.date ?? "")) fail("--date YYYY-MM-DD is missing"); if (!hour.test(a.start ?? "")) fail("--start HH:MM (24-hour, the owner's time) is missing"); if (a.end && (!hour.test(a.end) || a.end <= a.start)) fail("--end has to be after --start"); return { date: a.date, start: a.start, end: a.end }; };
  const known = new Map();
  for (const line of existsSync(EVENTS) ? readFileSync(EVENTS, "utf8").split("\n") : []) {
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (r.type === "add") known.set(r.id, { ...r });
    else if (r.type === "change" && known.has(r.id)) Object.assign(known.get(r.id), Object.fromEntries(Object.entries(r).filter(([k, v]) => ["date", "start", "end", "title", "note"].includes(k) && v)));
    else if (known.has(r.id)) known.get(r.id).gone = r.type === "remove" ? true : r.type === "restore" ? false : known.get(r.id).gone;
  }
  if (sub === "add") {
    const title = plain(a.title);
    if (!title || title === "true") fail('event add needs --title "…"');
    const n = newId();
    write({ type: "add", id: n, ...times(), title, note: plain(a.note === "true" ? "" : a.note ?? "", 600) });
    console.log(n);
  } else if (sub === "move") {
    const why = plain(a.why === "true" ? "" : a.why ?? "");
    if (!why) fail('event move needs --why "…": the owner is shown the reason');
    if (known.has(id) && !known.get(id).gone) (write({ type: "change", id, ...times(), why }), console.log(id));
    else if (/^\d{4}-\d{2}-\d{2}@\d{2}:\d{2}$/.test(id ?? "")) {
      const [s, e] = (a.was ?? "").split("-"), title = plain(a.title);
      if (!hour.test(s ?? "") || !hour.test(e ?? "") || !title || title === "true") fail('moving one of the repeating blocks also needs --title "…" --was HH:MM-HH:MM');
      const n = newId();
      write({ type: "remove", id });
      write({ type: "add", id: n, ...times(), title, note: "", why, from: { block: id, date: id.slice(0, 10), start: s, end: e } });
      console.log(n);
    } else fail(`no event ${id} (event list shows them)`);
  } else if (sub === "remove") {
    if (!known.has(id)) fail(`no event ${id} (event list shows them)`);
    write({ type: "remove", id });
  } else if (sub === "list") {
    const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), to = new Date(Date.now() + (Number(a.days) || 14) * 86_400_000).toISOString().slice(0, 10);
    const rows = [...known.values()].filter((e) => !e.gone && e.date >= from && e.date <= to).sort((x, y) => (x.date + x.start < y.date + y.start ? -1 : 1));
    console.log(rows.length ? rows.map((e) => `${e.date} ${e.start}${e.end ? `-${e.end}` : ""}  ${e.id}  ${e.title}${e.note ? ` — ${e.note}` : ""}`).join("\n") : "no events");
  } else fail("usage: schedule.mjs event list | add | move <id> | remove <id>");
} else if (cmd === "init") {
  mkdirSync(DIR, { recursive: true });
  for (const f of ["week.json", "tags.json"]) {
    const to = join(DIR, f);
    if (existsSync(to)) console.log(`kept ${to} (already there)`);
    else {
      copyFileSync(join(SEED, f), to);
      console.log(`wrote ${to}`);
    }
  }
} else if (cmd === "where") {
  console.log(`folder     ${DIR}`);
  console.log(`week       ${existsSync(join(DIR, "week.json")) ? join(DIR, "week.json") : `${join(SEED, "week.json")} (seed — run init to edit)`}`);
  console.log(`tags       ${existsSync(join(DIR, "tags.json")) ? join(DIR, "tags.json") : `${join(SEED, "tags.json")} (seed)`}`);
  console.log(`decisions  ${DECISIONS}`);
} else {
  console.error("usage: schedule.mjs decide --tag <tag> --decision \"…\" [--why \"…\"] | decisions [--days N] | event list|add|move|remove | init | where");
  process.exit(2);
}
