#!/usr/bin/env node
/**
 * One yes for a whole job, asked for by the agent he told to finish it (src/app-next/go-ahead.ts). Works only inside
 * a turn of the gateway, with that turn's own key. It opens one card for him and returns at once.
 *
 *   node scripts/job-yes.mjs ask --job "The new version" --to github:owner/repository [--to vercel:/the/project/folder] --words "his own words, exactly" [--days 3]
 *   node scripts/job-yes.mjs list
 *   node scripts/job-yes.mjs end --job "The new version"
 */
import { parseArgs } from "node:util";
import { vercelAt } from "./ask-lines.mjs";

const say = (text, code = 0) => { console[code ? "error" : "log"](text); process.exitCode = code; };
const text = { type: "string" };
try {
  const { positionals: [what = ""], values } = parseArgs({ allowPositionals: true, options: { job: text, words: text, days: text, to: { ...text, multiple: true } } });
  if (!["ask", "list", "end"].includes(what)) throw new Error("Say ask, list or end.");
  if (!process.env.AHI_GATE_URL || !process.env.AHI_GATE_TOKEN) throw new Error("This works only in a conversation of the app, and this is not one.");
  // Vercel goes by numbers nobody types: they are read from the project's own folder, and its name comes along for his card.
  const names = {};
  values.to = values.to?.map((to) => {
    if (!to.startsWith("vercel:") || /^vercel:\w+\/prj_\w+$/.test(to)) return to;
    const at = vercelAt(to.slice(7));
    if (!at) throw new Error(`${to.slice(7)} is not a folder tied to one Vercel project that can be read for certain, so nothing was asked.`);
    if (at.name) names[at.id] = at.name;
    return at.id;
  });
  const res = await fetch(`${process.env.AHI_GATE_URL}/job`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.AHI_GATE_TOKEN}` }, body: JSON.stringify({ do: what, ...values, names }), signal: AbortSignal.timeout(20_000) });
  const answer = await res.json();
  if (answer.jobs) say(answer.jobs.length ? answer.jobs.map((j) => `${j.job}: until ${j.until}, allowed ${j.used} times without asking\n${j.places.map((p) => `  ${p}`).join("\n")}`).join("\n") : "No go-ahead is running.");
  else say(answer.message, res.ok ? 0 : 1);
} catch (err) {
  say(err.message, 1);
}
