---
name: windows-safe-paths
description: Make Node server code that checks, stores or serves user files work on Windows too — path containment through path.relative (never a root + "/" prefix), file names Windows can store, never overwriting a same-named upload — and prove it on a Linux box by testing with path.win32. Use when code compares paths against a root, saves an uploaded or pasted file, or a bug report says "works on Mac/Linux, nothing happens on Windows" (empty bubbles, a play button that does nothing, 404s on files that exist). Not for shell quoting or Windows process spawning.
version: 1.0.0
category: code-quality
private: false
last_verified: 2026-12-30
verified_by: skills-audit
---

# windows-safe-paths

One containment check through `relative`, names any OS can store, never a silent overwrite, tested with `path.win32`.

## When to use

- Code asks "is this file inside that folder?" before reading, serving or deleting it.
- Code saves an uploaded, pasted or dragged file under the user's own name for it.
- A Windows user reports files that exist but never show, play or reach the agent, while Linux/Mac work.

## Steps

1. **Find every slash-prefix containment test.** `grep -rnE 'startsWith\([^)]*\+ *"/"\)|\+ "/"\)' src` — each is a
   Windows bug: `path.resolve` on Windows returns backslashes, so `full.startsWith(root + "/")` is false for every
   file and the check refuses everything. (`root + path.sep` works, but still misses a drive letter in another case.)
2. **Replace them with one helper**, asked through `relative`:
   ```ts
   import path from "path";
   export function isInsideDir(root: string, candidate: string, p: typeof path = path): boolean {
     const rel = p.relative(p.resolve(root), p.resolve(candidate));
     return rel === "" || (rel !== ".." && !rel.startsWith(".." + p.sep) && !p.isAbsolute(rel));
   }
   ```
   `rel.startsWith("..")` alone would wrongly refuse a file named `..notes.png`; `isAbsolute(rel)` catches another
   drive (`relative("C:\\a", "D:\\a")` returns an absolute path). `path.win32.relative` compares case-insensitively.
   Regexes over stored paths take either slash: `[\\\\/]` inside a template-literal `RegExp`.
3. **Store names Windows accepts.** Strip `\ / : * ? " < > |` and control characters, leading dots (hidden from
   listings) and trailing dots/spaces; prefix device names (`CON PRN AUX NUL COM1-9 LPT1-9`, with or without an
   extension) with `_`; fall back to `"file"`. Keep Hebrew/Unicode, spaces and the extension. A `:` left in is not
   just illegal: NTFS reads `a:b.png` as an alternate data stream of `a`.
4. **Never overwrite on save.** Every pasted screenshot is called `image.png`. Write with `{ flag: "wx" }` and on
   `EEXIST` try `name-2.ext`, `name-3.ext`… — the check and the write are one step, so two uploads can't collide.
   An earlier message keeps pointing at its own file.
5. **Test it on Linux with `path.win32`.** Pass `path.win32` into the helper and assert with real-shaped paths:
   inside (Hebrew + spaces), drive letter in lower case, `..name` inside, a sibling `files2`, a `..\..` escape,
   another drive. Add one assertion that the OLD prefix test is false for a win32 path — that line is the bug report.
   Keep a POSIX round trip too (save → register → resolve) under a temp `*_DIR` override.
6. **Check the multipart name survives.** `new Request(url, {method:"POST", body: formData}).formData()` round-trips
   a Hebrew/space filename in Node 20 — test once before blaming the upload layer.

## Gotchas

- A containment check that fails "safe" fails silently: the caller drops the file and logs one warning. The symptom
  is far away (an empty chat bubble, a play button that does nothing), so grep the server log for "blocked or missing".
- Moving collision-suffix logic to one `numbered(name, i)` helper keeps "keep both" behaviour identical everywhere
  (`extname` gives the same split as `lastIndexOf(".") > 0` once leading dots are stripped).
- Changing save from replace to keep-both is a visible behaviour change for a Files page: say so in the report.

## Related skills

`oom-safe-test-runs` (run the suite), `ahi-web-hook-tests` (the app side), `isolated-gateway-e2e` (prove it in a preview).
