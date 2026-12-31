---
name: transactional-email-threading
description: Make an app's follow-up email land IN the recipient's original thread (Gmail/Outlook bump it to the top) when sending through Resend or anything on Amazon SES, and batch several triggers into one reply on serverless with no sub-daily cron — a per-thread root id carried in References (SES replaces Message-ID), the real Message-ID read back via the provider's GET, "Re:" + the exact original subject, a database debounce queue with an atomic claim, after() to wait out the window, and a backstop sweep. Use when a feature says "reply in the same email thread", "bump the email", or "send one email for several changes". Not for inbound reply handling or marketing sequences.
version: 1.3.1
category: code-quality
private: false
last_verified: 2026-12-30
verified_by: skills-audit
---

# transactional-email-threading

Thread on an id you own, not on one the provider rewrites; batch in the database, not in memory.

## When to use

- "When X changes, email them in the same thread so it jumps to the top of their inbox."
- Several triggers within minutes must become ONE email, on Vercel/serverless.

## Steps

1. **Own the thread id.** Resend (and anything on SES) replaces any `Message-ID` you set. Derive a stable root per
   thread, e.g. `<thing.${id}@your.domain>`, and send it as `References: <root>` on the FIRST email (harmless on a
   first message). Do not try to set `Message-ID` — it is rewritten.
2. **Also learn the real Message-ID** when you can: a few seconds after the send, `resend.emails.get(id)` →
   `message_id`; store it on the send receipt. A send-only API key cannot GET, and logs age out — so this is the
   bonus, the root is the guarantee.
3. **The reply:** subject `Re: <exact original subject>` (store the subject at send time — rebuilding it from
   live data drifts), `In-Reply-To: <real id, else root>`, `References: <root> <real id>`. Validate every id as
   `<local@host>` with no whitespace before it goes in a header (header injection).
4. **No thread known** (old sends with neither id): send a fresh email with the SAME subject and say so in the log.
5. **Debounce in the database**, not in process memory: a table keyed by thread with `pending_ids[]`,
   `first_queued_at`, `due_at`; a queue function that merges ids and sets
   `due_at = LEAST(now() + debounce, first_queued_at + max_wait)` (trailing debounce that cannot starve).
   **Never empty the queue on claim** — a killed function or a provider error then loses the batch. Claim with a
   LEASE: `UPDATE … FROM (SELECT … WHERE (claimed_at IS NULL AND due_at <= now()) OR claimed_at < now() - lease
   ORDER BY … LIMIT n FOR UPDATE SKIP LOCKED)` moves pending → `claimed_ids`, stamps `claimed_at` (the lease
   token), `attempts + 1`. An `ack(id, claimed_at)` releases it only under that token.
   **A held batch never changes across retries**: merging newcomers into an expired lease spends their retry
   budget and changes the idempotency key (duplicate emails). Newcomers wait in pending until the ack.
6. **Release only when final** (sent, skipped, or out of attempts). A failed read must THROW, never read as
   "gone" (which would ack). Send with a provider idempotency key = hash(thread, sorted batch ids, recipient), so a
   retry never emails anyone twice. Write the activity log once, at the final outcome. After an ack, claim again in
   the same flush to pick up what queued meanwhile.
7. **Fire it without a cron:** in the server action, `after(async () => { await sleep(dueAt - Date.now() + 2s); await flush(); })`.
   Raise that route's `maxDuration` to cover the wait. Every later add moves `due_at`; its own `after()` sends the
   batch and the earlier one finds nothing due.
8. **Backstop:** an idempotent sweep route (CRON_SECRET or staff) on whatever schedule the plan allows, for waits
   cut short by a deploy and for lease retries — on a Hobby plan (daily crons only) add a box tick, or retries wait a day.
9. **Re-check skip rules at send time** (closed, revoked, expired, opted out) — the world changes during the window.
10. **Prove it live** with a POST-only route that can email ONLY the configured test recipients: one fake original,
   one reply, and a report of whether the key could read the Message-ID back. The key never leaves production.
11. **A manual "send it again" button** (no new content, just bump the thread) rides the SAME recipients, thread
   ids, subject, sender and log — one shared reply loop, no second mechanism. It differs in three places:
   no debounce (send at once); **idempotency key per PRESS, not per content** (identical content every time, so a
   content hash would make Resend drop every later press for 24 h); and a **double-click guard in the database**,
   because serverless runs many instances: a one-row-per-thread table and
   `INSERT … ON CONFLICT (id) DO UPDATE SET last_sent_at = now() WHERE t.last_sent_at <= now() - guard RETURNING last_sent_at`
   — NULL means a press inside the window already holds it. Build the press's idempotency keys from that returned
   time. The client may only NARROW the recipient list (intersect with the stored receipts), never add to it. An
   explicit press overrides the automatic-send skip rules (closed deal, automatic updates off) but not a dead link or an unsubscribe.

## Gotchas

- **Python `email` encodes long Message-IDs.** Outlook ids run past 78 chars; under the default policy
  In-Reply-To/References come out as `=?utf-8?q?…?=` and the reply silently stops threading. Build the
  message under the default policy (so base64 stays at 76-char lines), then write it with
  `msg.as_bytes(policy=policy.SMTP.clone(max_line_length=998))`. Test: the header block has no `=?`.
- Recipients = people the original actually reached (a "sent" receipt), never a failed or `.invalid` demo address.
- Test the SQL in PGlite: give the fixture's `service_role` `BYPASSRLS` (as on Supabase) or RLS hides your own writes.
- Share ONE PGlite across a file's SQL tests (reset tables per test): each holds a few hundred MB of WASM and
  `close()` does not free it in time — four in one file OOM'd a 1.5 GB scope.
- A pure recipients function the UI also needs (to pre-check the confirm) lives in that client-safe module too,
  re-exported from the server module — one rule for what the browser shows and what the server sends.
- Keep client-facing labels in a module with no server imports, or the email SDK lands in the browser bundle.

## Related skills

`crm-ship-and-migrate` (applying the migration), `cron-job-pattern` (a box tick for the sweep), `oom-safe-test-runs`.
