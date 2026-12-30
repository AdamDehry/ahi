#!/usr/bin/env node
/**
 * vault.mjs — the agents' side of the vault (read-only, plus a figure the owner
 * dictates). Talks to the RUNNING gateway's service API (/api/vault/*); it
 * never opens the vault's files (they are encrypted, and the gateway owns
 * them).
 *
 * Auth: VAULT_SERVICE_TOKEN from the environment, else from the gateway's
 * .env next to this script. Read in-process — never on a command line, and
 * this script never prints it.
 *
 *   summary                      plain lines: per-owner totals, expensive debts, cash-flow pressure, staleness
 *   picture                      the full masked picture (JSON)
 *   plan                         every liability with balance, rate, minimum, owner (JSON) — the payoff plan's input
 *   flags                        open "needs you" rows
 *   goal                         what the owner is working toward, how far, and the short list the app shows
 *   suggest --text "…" --why "…"  put one thing worth doing on that short list (10 days; the owner can put it away)
 *   refresh                      pull every connected feed now (cron runs this weekly)
 *   say --owner owner --name "…" --amount N [--as-of YYYY-MM-DD] [--kind …] [--side asset|liability|contingent] [--note "…"]
 *   say --account <id> --amount N [--as-of YYYY-MM-DD] [--note "…"]
 *   key-init                     create the encryption key file (once)
 *
 * Env: VAULT_GATEWAY_URL (default http://127.0.0.1:$GATEWAY_PORT, port 18789).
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

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) opts[key] = true;
    else {
      opts[key] = next;
      i++;
    }
  }
  return { pos, opts };
}

const base = process.env.VAULT_GATEWAY_URL || `http://127.0.0.1:${envValue("GATEWAY_PORT") || 18789}`;

async function call(path, method = "GET", body) {
  const token = envValue("VAULT_SERVICE_TOKEN");
  if (!token) {
    console.error("VAULT_SERVICE_TOKEN is not set (env or the gateway's .env)");
    process.exit(2);
  }
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    console.error(`${res.status}: ${json.error ?? text}`);
    process.exit(1);
  }
  return json;
}

const { pos, opts } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

switch (cmd) {
  case "summary": {
    const r = await call("/api/vault/summary");
    for (const l of r.lines) console.log(l);
    break;
  }
  case "picture":
    console.log(JSON.stringify(await call("/api/vault/picture"), null, 2));
    break;
  case "plan":
    console.log(JSON.stringify(await call("/api/vault/plan"), null, 2));
    break;
  case "flags": {
    const r = await call("/api/vault/flags");
    if (!r.flags.length) console.log("Nothing needs the owner.");
    for (const f of r.flags) console.log(`- [${f.kind}] ${f.title} — ${f.detail} (${f.raised_at.slice(0, 10)}, owner ${f.owner})`);
    break;
  }
  case "goal":
    console.log(JSON.stringify(await call("/api/vault/goal"), null, 2));
    break;
  case "suggest": {
    const r = await call("/api/vault/suggest", "POST", { text: opts.text, why: opts.why });
    console.log(`On the list: ${r.suggestion.text}`);
    break;
  }
  case "refresh": {
    const r = await call("/api/vault/refresh", "POST", {});
    console.log(`${r.refreshed} connection(s) refreshed, ${r.failed} failed, ${r.flags.length} new flag(s)${r.needs_relink.length ? `, ${r.needs_relink.length} need the owner to sign in again` : ""}`);
    break;
  }
  case "say": {
    if (opts.amount === undefined) {
      console.error("say needs --amount");
      process.exit(2);
    }
    const body = { amount: opts.amount, as_of: opts["as-of"], note: opts.note };
    if (opts.account) body.account = opts.account;
    else {
      if (!opts.owner || !opts.name) {
        console.error("say needs --account <id>, or --owner and --name");
        process.exit(2);
      }
      Object.assign(body, { owner: opts.owner, name: opts.name, kind: opts.kind, side: opts.side });
    }
    const r = await call("/api/vault/say", "POST", body);
    const x = r.account ?? r.item;
    console.log(`Recorded: ${x.institution ?? x.name} [${x.owner}] = ${x.figure.amount} as of ${x.figure.as_of} (${x.figure.entered_by})`);
    break;
  }
  case "key-init": {
    const { createKeyFile, defaultKeyPath } = await import("../dist/vault/crypto.js");
    const p = createKeyFile(opts.path ? resolve(opts.path) : defaultKeyPath());
    console.log(`Key created at ${p} (mode 600). Copy its contents to a password manager now; it is not in any backup.`);
    break;
  }
  default:
    console.error("usage: vault.mjs summary|picture|plan|flags|goal|suggest|refresh|say|key-init  (see header)");
    process.exit(2);
}
