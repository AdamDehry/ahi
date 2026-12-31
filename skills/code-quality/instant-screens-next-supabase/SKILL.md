---
name: instant-screens-next-supabase
description: Make a slow Next.js App Router + Supabase (PostgREST) app feel instant — find the hidden costs (auth calls fired by link prefetches, dependent reads, the API's connections closing after 30 idle seconds, tabs that re-run the page), measure them signed in without a production login and without loading the live database, then open screens from an in-memory view store that refreshes behind. Use when screens or clicks in such an app are slow, or before blaming the database. Not for the database engine's own slow queries on large tables.
version: 1.0.0
category: code-quality
private: false
last_verified: 2026-12-30
verified_by: skills-audit
---

# instant-screens-next-supabase

Count the round trips a person waits through, not the milliseconds a query takes.

## When to use

- "The app is slow / laggy" on Next.js App Router with Supabase, and the tables are small (thousands of rows).
- Someone proposes changing database to fix speed: measure first, it is usually the trips.

## When NOT to use

- One query is slow on a big table: read its plan and index it.

## Steps

1. **Time it signed in, safely.** Put a loopback proxy where the Supabase URL is (replace the URL in a COPY of
   `.next`). The proxy makes an ES256 key, signs one throwaway session, serves the matching JWKS, swaps that token
   for the server key, and refuses everything but reads. No production login is minted.
2. **Replay, do not hammer.** Let the proxy read each distinct request from the live database once, then answer from
   memory with latencies you measured while it was healthy. Repeating a heavy page against a small live database slows it
   for real users for minutes, and ruins your numbers too.
3. **Log per page: reads, depth, bytes.** Depth is the longest chain of calls that each waited for the last. Depth × one
   round trip is the floor, whatever the database is.
4. **Look for these, in this order** (each was real, and large):
   - Auth calls: every visible `<Link>` is prefetched, each prefetch runs middleware, and `auth.getUser()` there is a
     network call. A 50-row list = 50 auth calls. Use `auth.getClaims()` (local with asymmetric keys).
   - The same identity asked again in the layout, the page and a helper, one after another.
   - A stray `await` inside `Promise.all([...])`: silently serial.
   - "In batches of 50 ids" loops: ask by join instead (`documents` with its customer and deals embedded).
   - `router.replace("?tab=…")` for a tab the browser could switch itself: it re-runs the page. Use
     `history.replaceState`; Next keeps `useSearchParams` in step.
   - A read that always fails (a column or table not migrated yet) and retries on every page.
   - Full-size photos in thumbnails; a data table in the browser bundle because a helper shares its file.
5. **Idle is the worst case.** PostgREST closes pooled connections after 30 idle seconds. Test after 10, 35 and 75 s of
   silence, one read and a burst of ten. A tiny request every 20 s while the tab is visible keeps it awake.
   Node's fetch also drops idle connections after 4 s: raise `keepAliveTimeout`.
6. **Pages without data.** Let the page be an empty shell and the screen read `/api/view/<name>` through a small
   in-memory store (`useSyncExternalStore`): show what is held, ask again behind it with an ETag, warm on
   hover/pointerdown and after load. On a full load, an inline script starts the same request before the app's code lands.
7. **Prove nothing changed.** Run old and new loaders side by side on real data and diff field by field, printing
   counts and field names only. Widen thin cases (if nothing is open today, treat closed as open in both).

## Gotchas

- `router.refresh()` empties Next's whole prefetch cache: stale-while-refresh cannot be built on the router cache.
- A page that re-renders after a server action needs to tell the store: render a timestamp prop; when it changes, refetch.
- Never keep a page ahead in full (`router.prefetch`) if it carries data: it is served for `staleTimes.static`.
- Forms that take initial values from data must remount when a newer answer replaces a remembered one, unless the person
  has already touched them. Otherwise an old value can be saved back.
- An answer that set out before a save must not overwrite the change on screen: count writes, compare, ask again.
- If `/login` sends signed-in people home on a locally valid token, a session ended elsewhere loops. Ask the auth server there.
- Local verification means a revoked session can read until its token expires. Read the role from the database on every
  data request, and keep asking the auth server before writes.
- PostgREST returns an object, not an array, for a one-to-one embed. It cuts lists at 1,000 rows without an error.
- A proxy in Node adds `Keep-Alive: timeout=…`, which hides reconnect costs: send your own `Connection: keep-alive`.
- Next does not compress route-handler JSON under `next start`.

## Related skills

- `read-only-real-data-preview` — the guard this preview runs behind.
- `oom-safe-test-runs` — builds and suites on a small box.
