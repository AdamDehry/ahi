---
name: safe-shell-hygiene
description: Small shell disciplines that prevent the worst agent accidents on a shared box — stop processes by exact pid never by pattern, write wait loops that cannot match themselves, verify a scripted edit by reading the lines back, and search runtime-built paths correctly. Use whenever you stop or wait on a process, or edit files with sed/python/heredocs. Not a general bash tutorial.
version: 1.4.1
category: code-quality
private: false
last_verified: 2026-12-27
verified_by: skills-audit
---

# safe-shell-hygiene

Kill exactly what you started; believe an edit only after you read it back.

## When to use

- Stopping a server, test run, preview or tunnel you started.
- Waiting for a background job to finish.
- After any scripted edit (sed, python, heredoc, codemod).

## Steps

1. **Stop by exact pid, never by pattern.** `pkill -f "node dist/index.js"` also kills the production
   process with the same command line. Instead:
   ```bash
   pgrep -c -f '<pattern>'                       # count first
   readlink /proc/<pid>/cwd                      # confirm it is yours (cwd, or a port in its environ)
   kill <pid>
   ```
   Record the pid when you start something (`echo $! > <workdir>/<name>.pid`) and stop that pid.
2. **Wait loops must not match themselves.** `pgrep -f run-all.sh` matches the shell running the loop.
   Use a bracket trick (`'run-all[.]sh'`), a pid file, or a done-marker file the job writes at the end.
3. **Hung pane with "N shells still running":** `ps --ppid <pane pid>`, then `kill -TERM -- -<pgid>` of the
   exact process group — never a pattern.
4. **Verify edits by reading them back.** A grep for an identifier proves nothing about whether the edit
   landed in the right place. After a scripted edit, `sed -n '<a>,<b>p' <file>` the target lines, and
   inside edit scripts assert the anchor exists exactly once before replacing:
   ```python
   assert s.count(old) == 1, "anchor not unique"
   s = s.replace(old, new)
   ```
5. **Runtime-built paths:** code that builds paths from `$HOME` or a root variable at runtime will not
   match a grep for the literal absolute path — grep for the bare word.
6. **Evidence searches inside subshells:** some agent shells define `find`/`grep` as shell functions that
   misbehave inside pipelines and `$( )`. Use `command find` / `command grep` (or an absolute path) when the
   output is evidence, and plant a known positive control before claiming absence.

## Gotchas

- `pgrep -a`/`-f` to stdout prints other processes' full command lines — which can include secrets. Count
  (`-c`) instead of printing.
- A clean exit status from a search pipeline is not proof of absence.
- Claude Code: a shell heredoc whose body holds JavaScript template literals or backticks can be refused by the
  harness's command safety check ("can't be sure it read this command the way the shell will"), even though it
  deletes nothing. Do not retry it. Write the script to a file with the file tool, then run the file.
- A leftover redirect in an edited command can write somewhere you did not intend; reread commands you edit.

- **`set -e` does nothing inside a function that is called on the left of `||` or `&&`, or in an `if`.**
  `step || { echo stopped; exit 1; }` runs every line of `step` even after one fails, so a failed backup is
  followed by the overwrite it was protecting. Run the step as a plain command in its own shell and test
  its status after: `set +e; ( set -e; step ); rc=$?; set -e; [ $rc = 0 ] || exit 1`.
- **`grep -q` at the end of a pipe can make the pipe "fail" under `pipefail`**: it exits at the first match
  and the writer dies of a closed pipe. Ask a question of a file with one process (`awk ... END { exit !found }`
  or `grep -q pattern file`), and never let a missing match end a script by accident (`grep ... || true`
  where "no match" is a normal answer).
- **A hold that must outlive the script that took it is not a background process.** A `setsid flock ... sleep`
  holder has three faults: its pid is saved before it has the lock, so a retry sees
  "alive" and believes "held"; a reused pid makes the release kill someone else; and its sleep ends, letting
  go into a half-finished install. Use two plain things instead. While a step runs, hold the lock in the
  script's own shell (`exec 9>>lock; flock -w 600 9 || stop`): "held" is then flock's own answer, in this
  process. Between steps, leave a marker file that the held program itself checks and obeys, and that only a
  passed check or a finished rollback removes. Prove the program obeys it by running it once under the marker.
  One run at a time: `exec 8>>run.lock; flock -n 8 || exit 1` at the top of both the installer and its rollback.
- **A script that runs once, watched, should be small, not self-healing.** For a one-time change to a live
  folder: take the lock every related script takes; refuse unless the targets are real folders (not links)
  and the input holds no link; make a full, checked copy of what is there; build the new folder beside it and
  write only bytes you have just checked against the approved record (read once, hash, write those bytes);
  print and write down where the copy is BEFORE the first move; move with `mv -T` after checking the target
  is not there. The undo acts in one case only (the change it belongs to is the one in place, and its
  originals verify) and otherwise stops and says what is where. "Recover from every state" machinery was
  reviewed twice and each round found new holes in it; the small form passed.
- **Never delete an output path a caller named.** A build script that starts with "if it exists, remove it"
  removes the caller's data the day they pass the wrong folder. Refuse a path that exists or that sits
  inside, or holds, one of the inputs.
- **Prove an install script by stopping it.** In a sandbox (its own HOME, copies of what it changes,
  stand-ins for `systemctl`, `curl` and `git`), install up to each step in turn, roll back, and compare
  every file with how it was.
- **"Test, then `mv -T`" is not a move that refuses.** Something can appear between the test and the move,
  and `mv -T` quietly replaces an empty folder. Use `mv -nT` (coreutils 9.4 here: it refuses a taken name,
  an empty folder included, and exits 1) and check afterwards that the very thing moved is at the new
  name and gone from the old one: take `stat -c %d:%i` of the source before, compare it with the target
  after. Some versions of `mv -n` skip and still exit 0, so the after-check is the real test.
- **To prove a script against "something else changed it at the worst moment", put a stand-in ahead of a
  command it calls.** A tiny `mkdir` or `mv` in the proof's PATH that does the other party's write and then
  runs the real one places the change exactly between two steps, with no test hook in the script itself.
- **`cp -a` keeps links and second names.** A copied symlink is written through, and two names of one file
  change together. Before a script copies a folder it will then write into, one `find` settles it:
  `find A B \( ! -type d ! -type f -o -type f -links +1 \) -print -quit` must print nothing.
- **Put the file that turns a safety off back last.** In a rollback, the one file whose old version ignores
  the hold (or the lock, or the flag) goes back after every other step has passed, in one step (copy
  beside it, then rename). If anything before it stops, the safe version is still the one in place.
- **Dropping a SQLite table does not take its text out of the file.** The rows stay in free pages. If the
  point is that the text must be gone, delete the file and build it again (or `VACUUM`).
- **Reordering a branch at a rebase without an interactive rebase.** Name the old tip first (`git branch
  backup/<name>-pre-rebase`), `git checkout --detach <main>`, make the commit that must come first, then
  `git cherry-pick` the rest in their old order, leaving out any commit main already has (same tree: `git diff
  --stat <mine> <theirs>` prints nothing) and the one you moved. On a conflict a cherry-pick's `--ours` is the new
  base and `--theirs` is your commit. Finish with `git branch -f <branch> HEAD` and a checkout. Then prove it: `git
  diff <backup> HEAD` must show the other side's later work and nothing else. Anything that finds a commit later
  should look for its subject (`git log -1 --format=%h --fixed-strings --grep=<subject>`), not its id, and no later
  commit message may quote that subject, or the lookup names the wrong one.

## Rulings this depends on

- The disclosure rails on process and environment listings — your gate list.

## Related skills

- `cron-job-pattern` — locks and kill files for scheduled jobs.
- `oom-safe-test-runs` — detached units with logs for long runs.
