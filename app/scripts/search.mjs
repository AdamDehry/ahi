#!/usr/bin/env node
/**
 * search.mjs — an agent runs a web or image search and (by default) puts the
 * results card in a user's app chat.
 *
 *   search.mjs --to <user> [--bot michael] (--images | --web) [--no-post] "<query>"
 *
 * Prints the results as JSON on stdout (titles, links, picture URLs) so the
 * agent can talk about them; the card lands in the chat unless --no-post.
 * Every run counts against the shared search budget (30 an hour per user;
 * a repeat within 24 h is free).
 *
 * Talks to the RUNNING gateway (POST /api/search). The search key lives only
 * in the gateway's env — this script never sees it.
 *
 * Auth: REVIEW_DESK_TOKEN from the environment, else from the gateway's .env
 * next to this script. Read
 * in-process: never put the token on a command line, and this script never
 * prints it.
 *
 * Env: SEARCH_GATEWAY_URL, else REVIEW_GATEWAY_URL, else
 * http://127.0.0.1:$GATEWAY_PORT (port 18789).
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENV_FILE = resolve(HERE, "../.env");

function envValue(key) {
  if (process.env[key]) return process.env[key];
  if (!existsSync(ENV_FILE)) return undefined;
  for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*(.*)\\s*$`).exec(line);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, "$2");
  }
  return undefined;
}

function die(msg, code = 2) {
  console.error(`search: ${msg}`);
  process.exit(code);
}

const USAGE = 'usage: search.mjs --to <user> [--bot michael] (--images | --web) [--no-post] "<query>"';

const words = [];
const opts = { kind: null, post: true };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--help" || a === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  if (a === "--images") opts.kind = "images";
  else if (a === "--web") opts.kind = "web";
  else if (a === "--no-post") opts.post = false;
  else if (a === "--to" || a === "--bot") {
    const v = argv[i + 1];
    if (v === undefined) die(`${a} needs a value\n${USAGE}`);
    opts[a.slice(2)] = v;
    i++;
  } else if (a === "--") {
    words.push(...argv.slice(i + 1));
    break;
  } else if (a.startsWith("--")) die(`unknown option ${a}\n${USAGE}`);
  else words.push(a);
}
const q = words.join(" ").trim();
if (!opts.to) die(`--to is required\n${USAGE}`);
if (!opts.kind) die(`--images or --web is required\n${USAGE}`);
if (!q) die(`a query is required\n${USAGE}`);

const token = envValue("REVIEW_DESK_TOKEN");
if (!token) die("REVIEW_DESK_TOKEN is not set (env or gateway .env) — the service API is closed", 3);
const base = (
  envValue("SEARCH_GATEWAY_URL") ||
  envValue("REVIEW_GATEWAY_URL") ||
  `http://127.0.0.1:${envValue("GATEWAY_PORT") || 18789}`
).replace(/\/$/, "");

let res;
try {
  res = await fetch(`${base}/api/search`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ to: opts.to, ...(opts.bot ? { bot: opts.bot } : {}), kind: opts.kind, q, post: opts.post }),
    signal: AbortSignal.timeout(30_000),
  });
} catch (err) {
  die(`gateway unreachable at ${base} (${err.message})`, 4);
}
const text = await res.text();
let json;
try {
  json = JSON.parse(text);
} catch {
  json = { error: text.slice(0, 300) };
}
if (!res.ok) die(`${res.status}: ${json.error ?? "failed"}`, 1);
console.log(JSON.stringify({ messageId: json.messageId, cached: json.cached, usage: json.usage, ...json.results }, null, 2));
