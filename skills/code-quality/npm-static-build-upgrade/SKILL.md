---
name: npm-static-build-upgrade
description: Upgrade an npm dependency used by a static prerender while proving runtime compatibility, audit closure, baseline failures and generated HTML parity. Use for dependency-only security fixes whose output must be compared against the exact base commit.
version: 1.0.0
category: code-quality
private: false
last_verified: 2026-12-22
verified_by: zali
---

# npm-static-build-upgrade

Prove what the dependency changed, including serialization differences that tests can miss.

1. Read the brief and local rails. Confirm the exact base commit, clean worktree, requested pin and allowed commit scope. For a read-only hosting runtime check, keep authentication inside the parent process and print only selected non-secret settings.
2. Check disk and available memory; follow oom-safe-test-runs for serial capped tests and builds. Where NODE_ENV is production, installs and updates require `--include=dev`; never use npm ci in a build worktree.
3. Before upgrading, run the required tests and build on the exact clean base. Capture exit codes and failures. If npm test uses `&&` and a baseline unit failure skips browser checks, run the existing browser command separately on both versions.
4. Copy baseline generated HTML into a scratch evidence directory explicitly excluded by the site's file walker AND deployment ignore rules. Record file names and SHA-256 hashes. Keep all scratch inside the worktree. Do not assume a directory name is excluded.
5. Read the intervening major release notes. Map changes in selectors, CSSOM, resource loading, console events and minimum Node versions to actual callers. Use a release-note mirror transparently if upstream archives are missing.
6. Install the approved exact pin. Update a vulnerable transitive package only within its allowed parent range and only when permitted by the brief. Inspect the complete manifest and lockfile diff; restore incidental manifest formatting so only authorized fields change. Inventory added, removed and version-changed lockfile entries.
7. Run one simplify pass over the final diff and rerun required checks. Compare the entire HTML file set and every file's bytes; report additions, removals and differences separately.
8. For serializer-only changes, classify every difference with a narrowly specified transformation and assert zero unexplained remainder. Save per-file diffs and counts. Independently compare before/after documents parsed by Chromium's native DOMParser with scripts inert and network blocked. Parsed equivalence supplements the byte comparison; never label it byte identity. Never undo new serializer escaping merely to make an old byte snapshot match.
9. Run the existing browser suite and a local generated-output preview smoke check, including relevant routes and private-data exclusions. Record inherited failures honestly; do not change site data to make a dependency patch green.
10. Report before/after audit, runtime compatibility, changelog impact, all lockfile moves, command outcomes, every output difference and rollback. Commit only the authorized dependency files. Remove your generated output after evidence is recorded if ordered; preserve hashes and reports. Pushing, merging and deployment require their own authority.

## Verified example

jsdom 26.1.0 to 29.1.1 resolved parse5 8.1.1, and a transitive semver patch cleared the remaining moderate. All 118 HTML documents parsed identically in Chromium, while 88 differed in bytes solely because 264 onerror attributes escaped angle brackets. The same pre-existing unit assertion failed on both versions; independent browser checks passed 31/31. These are separate results and must stay separate in the report.

## Related skills

- oom-safe-test-runs
- simplify-pass
