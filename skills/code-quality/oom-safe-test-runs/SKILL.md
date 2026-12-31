---
name: oom-safe-test-runs
description: Run tests and builds on a small Linux box without the kernel OOM killer taking down the session, other builds or the live service. Wraps each heavy command in a memory-capped systemd scope, gates on free memory, serialises heavy suites and avoids the dependency and NODE_ENV traps that make suites fail for reasons unrelated to the code. Use before any npm test, build, e2e or render run on a shared server. Not needed on a laptop with ample RAM.
version: 1.5.0
category: code-quality
private: false
last_verified: 2026-12-22
verified_by: zali
---

# oom-safe-test-runs

An overrun kills the command, not the session.

## When to use

- Any test suite, build, e2e, renderer or bundler run on a shared server.
- Several builders active at once, or the box has crashed with OOM before.

## Steps

1. **Check memory first.** Run only when there is headroom:
   ```bash
   awk '/MemAvailable/{print int($2/1024)" MB"}' /proc/meminfo   # want >= 2500 MB
   ```
   Below that, wait or run one file at a time. Limit test workers to 2.
2. **Wrap the command in a capped scope:**
   ```bash
   systemd-run --user --scope -p MemoryMax=1800M -p MemorySwapMax=0 --quiet <cmd>
   ```
   If the command overruns, the cgroup kills it and exits non-zero — your shell and other work survive.
   Raise `MemoryMax` only after measuring.
3. **One heavy suite at a time.** Never two e2e / browser / render suites in parallel; parallel preview
   servers also collide on ports and caches.
4. **Wait in the foreground.** Backgrounding a long suite and ending the turn looks idle to supervisors and
   gets killed with the session. For suites that must outlive the session, use a detached unit with a log:
   `systemd-run --user --unit test-<name> --collect bash -lc '<cmd> > <log> 2>&1; echo EXIT=$? >> <log>'`.
   Then wait in the foreground on the log, not the unit: `for i in $(seq 1 19); do grep -q '^EXIT=' <log> && break;
   sleep 30; done` (under the tool's 10-minute limit; repeat if needed). In a foreman build `systemctl --user
   is-active` may be refused, and a log with no `EXIT=` line and no growth means the unit died: `journalctl --user
   -u test-<name>` says `oom-kill` when the cap did it.
5. **A measured cap, one large suite:** ~2,680 node:test tests in 248 files at `--test-concurrency=2` with
   `NODE_OPTIONS=--max-old-space-size=1024` was OOM-killed twice inside `MemoryMax=4G` (about 1,150 and 1,240 tests
   in); `MemoryMax=8G` finished in about 8 minutes. Gate on free memory first; run the main baseline after, not beside
   it (its DB tests share ports). Baseline copy without any `rm -rf`: `B=$(mktemp -d /tmp/<name>-XXXX); git archive
   <main sha> | tar -x -C "$B"; ln -s "$PWD/node_modules" "$B/node_modules"`.
5. **Dependencies:** if `npm config get omit` says `dev`, a plain `npm ci` skips TypeScript/tsx and the
   suite fails to start — use `npm ci --include=dev`. In throwaway build copies prefer a shared, hard-linked
   dependency cache over a fresh `npm ci` per copy (disk, not just RAM).
6. **NODE_ENV:** shells that export `NODE_ENV=production` break React `act`, `next dev` and dev-only
   assertions, and make `npm audit` prod-only. Pin it per command: `env -u NODE_ENV npm audit --include=dev`,
   `NODE_ENV=development node …`.
7. **Know the baseline.** Before calling a failure yours, run the same file on the main branch. A timeout
   under load: rerun that one file alone before judging it.
8. Restore files a suite rewrites (snapshot/screenshot dirs) with `git checkout -- <dir>` before committing.

## Gotchas

- A timeout is not a failure until it reproduces on a quiet box.
- One scope around a WHOLE `node --test` suite accumulates: the runner holds every file's output, so a
  1800M cap can OOM-kill a ~200-file suite partway through even at `--test-concurrency=1`. Loop instead:
  one capped scope PER test file, a pass/fail line per file; rerun the few heavy files (full-migration
  database replays can need ~2.6G alone) at a measured higher cap once MemAvailable allows. A file with
  no `# pass` line was killed, not failed: check `journalctl --user | grep oom-kill`.
- `MemorySwapMax=0` matters: with swap the job thrashes instead of dying cleanly.
- Watch the build's own child processes too (headless browsers, workers) — they share the scope's cap.
- **`next build` (Next 15) on ~2.3 GB free:** the compile process and its "Checking validity of
  types" worker each take the `NODE_OPTIONS` heap. A 2 GB heap gets OOM-killed by a 2.7 GB scope cap, and a 1.28 GB heap
  runs the type worker out of heap. `NODE_OPTIONS=--max-old-space-size=1600` inside `MemoryMax=2700M` passes.
  A second attempt reuses the webpack cache, so the compile takes ~45 s instead of ~2 min.
- **A "verify" script can hide a full build. Read it before you chain it.** One app's bundle check
  runs its own `next build`. Chained uncapped after a capped build, it was running when the OOM killer took the
  session. Give it the same gate, heap and cap as `next build`, or leave it to CI, which runs it on every PR.
- **Main baseline without deleting anything** (for sessions that may not `rm -rf` a tree): `git archive <base> | tar -x -C
  /tmp/<new-dir>`, then make `node_modules/` a real directory of symlinks to the worktree's entries, except the
  packages that changed, which you `npm pack <pkg>@<old>` and untar. Check that `cmp` of the lockfile matches base. Packages
  reached through a symlink still resolve their own deps from the worktree, so say so if a test could load one.

- **`next build`: the type check is the step that dies, not the compile.** On a busy box (swap full, other
  builds) `NODE_OPTIONS=--max-old-space-size=1600` inside `MemoryMax=2700M` was killed at "Checking validity of types" in
  two of the three runs that got that far; the same heap inside `MemoryMax=3100M`, started only with
  3.2 GB available, passed. A killed run still leaves the compile cache, so the next one compiles in about a minute.
  Always append `echo "build exit $?"` to the log: a kill leaves no message of its own, only exit 137.
- **`next dev` does not survive a many-screen browser run under a cap** (2400M: killed after about ten routes had
  compiled). For a signed-in run that walks the app, build once and `next start` (a few hundred MB, answers at once).
- **Before a build that may be killed, wait for memory in a loop** (`MemAvailable` every 20 s until it clears your
  cap plus a margin) rather than starting on a reading taken minutes earlier; on this box it swung between 0.5
  and 3.4 GB inside ten minutes.
- **Rebuilding while a preview must stay up: move the preview, not the build.** A build in a copy of the tree
  starts with no webpack cache; the same `next build` that fits `MemoryMax=2900M` warm was killed cold in the
  copy (`journalctl --user | grep oom-kill` named the scope), and each copy grows its own cache (`.next/cache` is
  about 97% of `.next`, 0.75 GB on a mid-size app). Instead: `git archive <the preview's commit>` into a scratch folder
  without evidence, docs and tests, `tar -C .next --exclude=./cache -cf - . | tar -C <copy>/.next -xf -` (25 MB),
  symlink `node_modules`, and restart `next start` from the copy (a few seconds). Then build in the main folder as
  often as needed. Point the copy's unit at absolute paths for its env files, and let your stop script accept a
  listener whose folder is inside the build, not only the build's root.

## Rulings this depends on

- Your operator's memory gate (minimum free MB, worker count) if one is set — it overrides the defaults here.

## Related skills

- `cron-job-pattern` — jobs that launch heavy work.
- `simplify-pass` — rerun the suite after the simplify pass, under this wrapper.
