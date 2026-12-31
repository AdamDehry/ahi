---
name: read-only-real-data-preview
description: Run a Next.js + Supabase app as a preview on REAL production data that cannot write or send — one egress guard on fetch (server and browser) that fails closed against an explicit allowlist, a preview flag that implies the guard by construction, a boot check that refuses to start when the browser bundle and the server disagree, every new route/action gated at its own entry point, and an optional screenshot identity that needs a real secret (never the Host header). Use when a redesign or feature must be reviewed on live data before it ships. Not for deploying (that is the app's ship skill) and not a substitute for database-level read-only credentials when those are available.
version: 1.3.0
category: code-quality
private: false
last_verified: 2026-12-22
verified_by: zali
---

# read-only-real-data-preview

A preview that reads real data and provably writes nothing: guard the one exit, fail closed, and make the
configuration unable to disagree with itself.

## When to use

- "Build it behind a preview on real data; no writes from the preview."
- A reviewer must click every button of a new screen against production data, and each write/send must stop
  at the last step and show what would have gone out.

## When NOT to use

- You can get a read-only database role: use that too (defence in depth); this guard is the app-level half.
- Production itself: none of this may be active there. Every switch defaults off.
- The change is server-side with nothing to see (an auth callback, a webhook, a route's decision): run the
  keyless route preview below instead.

## Keyless route preview (no database, no keys)

Drive the REAL route handler with the Supabase module swapped for a stand-in, so each case prints its redirect,
the calls it made and what it did to the data. Proven on a real `/auth/callback`, before and after.
- `preview/tsconfig.preview.json` extends the app's tsconfig, sets `"jsx": "react-jsx"`, `baseUrl` to the repo
  root and `paths` with the exact module first: `"@/lib/supabase/server": ["<preview>/fake-supabase-server.ts"]`,
  then `"@/*": ["./*"]`. tsx honours it via `TSX_TSCONFIG_PATH`; the exact entry wins over the wildcard.
- The stand-in exports the same `createClient` / `createServiceClient` names and reads a `globalThis.__world`
  (user, rows, call log); mimic what Postgres would do on writes (a delete's `SET NULL` / `CASCADE`).
- The driver is `.mts` (top-level `await` is refused in tsx's cjs output), imports `GET` from the route, builds a
  `Request`, and prints `location` plus the world after.
- Before/after: `git archive <main sha>` into `mktemp -d`, symlink `node_modules`, copy the preview folder in at
  the same relative path, and run the same driver there. Node 20 has no `mock.module`; this needs none.

## The rules (each one was a review finding when missing)

1. **Guard egress, not buttons.** Wrap `globalThis.fetch` in `instrumentation.ts` `register()` (both runtimes,
   installed before anything creates a client), plus `window.fetch`, `XMLHttpRequest` and the browser Supabase
   client's `global.fetch`. Check first that no app code bypasses fetch (`grep -r "from \"pg\""`).
2. **Fail closed with an explicit allowlist.** Allow only:
   - DB host: GET/HEAD under `/rest/v1/` (PostgREST runs GETs read-only) and `/storage/v1/object/`; auth only
     the exact GETs the app makes (`/auth/v1/user`, `/auth/v1/admin/users/<uuid>`) — never the whole `/auth/v1/`
     (GET `/auth/v1/verify` changes auth state); POST only `/auth/v1/token` and `/auth/v1/logout`;
     `/rest/v1/rpc/<fn>` (any verb) only for functions you checked in `pg_proc` are STABLE / write-free.
     Never `/functions/`.
   - Other hosts: GET/HEAD/OPTIONS over https only, and only hosts you listed after grepping every fetch.
   - Everything else, *including GETs to unknown hosts* (GET webhooks exist), is answered locally with a 403.
3. **Resolve URLs against the real origin.** In the browser pass `window.location.origin` and use
   `new URL(raw, origin)`; same-origin may proceed (the server guards its own egress). On the server there is no
   origin, so an unparseable URL is *stopped*, never treated as "internal". Protocol-relative `//host/x` is external.
4. **Never follow a redirect unchecked.** Server: call the base fetch with `redirect: "manual"`, judge every
   `Location` before requesting it, continue only as GET/HEAD, drop headers when the origin changes, stop a
   redirected write (307/308) and loops. Browser (opaque redirects hide `Location`): same-origin with
   `mode: "same-origin"` (the browser refuses an off-origin hop before sending), allowed cross-origin with
   `redirect: "error"`. XMLHttpRequest cannot be controlled: refuse it in the preview.
5. **Redact keys from what you record.** Paths can carry tokens (`/bot<token>/sendMessage`): replace long
   `[A-Za-z0-9:_-]{32,}` segments before logging or showing a stopped request, and record an unparseable address
   generically, never its raw text.
6. **Any read-only signal turns it ON; contradictions are refused.** One rule in a plain `.mjs` that both
   `next.config.mjs` and the server import: on if the preview flag OR the read-only variable OR its
   `NEXT_PUBLIC_` copy says so (an older deployment may set only the public one — ignoring it makes that deployment
   silently writable). An explicit `0` beside an "on", or a value that is not `1`/`0`, throws at build and at
   boot. Derive the browser's `NEXT_PUBLIC_…` into `env:`; in `register()` exit on a problem or on build ≠ runtime.
   Read variables by scanning `Object.entries(env)`, never `env.NEXT_PUBLIC_X` (see Gotchas).
7. **Gate every new entry point itself.** Layouts do not protect route handlers or server actions. Each new
   action/route calls a `requireNewUiActor()` (staff auth + flag eligibility); each new page checks the version
   and `notFound()`s. Preview-only helpers also check the preview flag, and any record they read goes through the
   same ownership rule as the real action (admin or assigned agent).
8. **Screenshot identity needs a secret.** If a loopback instance must render as a staff member without a
   password, require a header equal to a ≥32-char random secret (constant-time compare; middleware copy inline if
   tests eval middleware standalone), on top of read-only + named user id + loopback. The script must send the
   header ONLY to the preview's own origin (puppeteer request interception), not via `setExtraHTTPHeaders`,
   which leaks it to every image host. The script refuses a base URL that is not loopback before it launches.
   Keep the secret in a 600 file, pass it with `-p EnvironmentFile=`.
9. **Failed reads are not zeros, and caps are counted.** Any soft-failing read records its label; the screen shows "Unavailable" /
   "Couldn't load X, this list may be incomplete" instead of `$0` or "All clear". Page every read that feeds a
   total (a fee sum included); where a source keeps a cap, report what it dropped, and never show "All clear"
   while work exists that was not loaded.

## Proof to run (and put in the report)

- Unit: every verb × DB areas, unknown RPC, other hosts for GET and POST, protocol-relative, unparseable,
  redaction, `previewConfigProblem` both directions, the secret/host matrix with middleware == library.
- Live: run two real write flows through the UI (e.g. log a call, send a link); the server log shows the stops;
  a read-only DB query shows 0 new rows since the build started.
- Live auth: loopback without the header → redirect to login; wrong header → redirect; right header → 200;
  the tailnet instance with a spoofed `Host: 127.0.0.1` → redirect.
- Boot: start the preview build with the preview variables overridden off → it refuses to start with the reason.

## Gotchas

- Find EVERY auth helper before you prove a flow. Server actions often authenticate through their own
  helper (a `requireDealActionActor` beside `requireStaffActor`); a screenshot identity wired into one
  does not reach the other, and the proof fails at "Not authenticated" before any write — which proves
  nothing about the guard. Extend each helper under the same gated rule, and say so in the report.

- `NEXT_PUBLIC_X` is inlined at build in server bundles too, and a dynamic `env[CONST]` read does NOT escape
  it: the minifier folds it to `env.NEXT_PUBLIC_X` and the define replaces it, freezing the answer to the build's
  (measured: the boot check passed with every preview variable overridden off). Scanning
  `Object.entries(env)` for the key compares strings, so nothing is inlined.
- On a small box `next build` can OOM in the type-check worker: build with `--experimental-build-mode=compile`
  then `generate`, and type-check separately with `tsc --noEmit` (see `oom-safe-test-runs`).
