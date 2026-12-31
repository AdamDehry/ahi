# AHI for developers

The front page ([README](../README.md)) is for people using AHI. This page is for people building it.

## Repo layout

```
app/            the AHI server (TypeScript, Node 22) and its web app (app/web, React + Vite)
app/onboarding/ AHI Setup (Electron): the installer, setup screens and the launcher
agents/         the agents' souls (copied into AHI_OS by setup)
mission-control/ starter files for Michael's workspace
skills/         the skills shelf: skills/<category>/<skill>/SKILL.md, plus MANIFEST.json
foreman/        supervised build sessions (Linux; copied into AHI_OS by setup) — see foreman/README.md
docs/           this page, the real browser in the panel (docs/BROWSER.md), hold to talk (docs/HOLD-TO-TALK.md) and the README's screenshots (docs/images)
```

## Build

Build the server and web app:

```sh
cd app && npm ci --include=dev && npm run build
cd web && npm ci --include=dev && npm run build
```

Run AHI Setup from source: `cd app/onboarding && npm ci --include=dev && npm run stage:runtime && npm start`. Installers are built for every platform by the **Build AHI Setup installers** workflow; pushing a `v*` tag publishes them as a release.

The README's setup screenshots come from AHI Setup's loopback preview with sample data:
`cd app/onboarding && node scripts/readme-shots.cjs` (writes `docs/images/setup-*.png`; needs Playwright's Chromium,
set `CHROMIUM_PATH` to use a specific one). Shrink them below ~400 KB each before committing.

## What an update does to an owner's home

`app/onboarding/src/home-update.cjs` runs before a new version's server first starts on a home. It copies everything
the server saves to `AHI_OS/backups/`, runs the migrations that have not run there yet (each once, each safe to run
again), and starts the server. If it cannot start, the copy goes back and the last release's server, shipped inside the
installer (`npm run stage:previous`; `previousRelease` in `app/package.json`), opens the home. A new migration is one
entry in that file.

What makes it safe to cut off anywhere:

- `AHI_OS/state/update.json` says what is about to happen before it does: `migrating`, `starting`, `rolling-back`,
  `rolled-back`, `done`. Once putting back has begun, every later start finishes it before any server opens the home.
- The first server after an update takes nothing from the owner until the update is on record: `/health` answers and
  everything else waits (`app/src/update-gate.ts`). AHI Setup sees it answer, writes the new version down, then lets it go.
  If that cannot be written, the server stops. So a home at `starting` holds no work done since the backup: found like that
  later (the power went), it is put back and updated afresh, whatever the first new server had begun to change.
- Every attempt at an update has an id of its own in `update.json`. The first server is started with it
  (`AHI_UPDATE_PENDING`), and only the attempt that is open now can start its server, be recorded or be undone: a slow server
  or a second AHI left over from an earlier attempt at the same version cannot.
- Every server from 0.3.0 reads those records itself, right after taking the lock and before it opens anything. It leaves a
  home whose update is open, or that a newer AHI has used, to the AHI app, and exits. Finishing Setup again on such a home
  finishes the update's way back first. A new sign-in key is made only for a home no AHI has run on.
  `setup-handoff.json` is written after the key, so a home that has it once had a key. So did a setup that was
  ever finished: `everCompleted` in `setup.json` is only ever turned on, also when a changed answer asks for a new Finish. If
  `users.json` is gone then, Setup says so and writes nothing. A first Finish that was cut off anywhere can simply be pressed again.
- AHI Setup holds the home's server lock while it changes anything, and looks again once it has it. The lock is a file
  with a process id, taken and cleared by the same rules in `app/src/singleton.ts` and `ahi-runtime.cjs`: change both.
- A backup counts only when every byte is on the disk (its manifest is written last, and its sha256 is in the journal),
  and each saved file is checked against its sha256 before it replaces anything. What it replaces is moved to `replaced`
  in the backup, never deleted. The newest two backups are kept whole; older ones keep only what is nowhere else, and
  whatever the owner put there.
- Putting back means exactly the old files: a file made since, such as a database's `-wal`, is set aside too. Only large
  finished media (photos, sound, video, over 4 MB) is not copied: it is cloned where the disk can, else hard-linked, so
  write such a file under a new name and rename it in, never in place.
- Only a missing file counts as missing. Anything else that cannot be read stops the update and leaves the home as it is.
- An app older than the home does not open it, and says to install the newer one.

The owner's own settings are `AHI_OS/state/server.env`. They win over the install folder's `.env`, which an update may
replace; a blank line there means "off". Names that change how Node or a program it starts runs (`NODE_*`, `LD_*`,
`DEBUG`…) are ignored. On Windows the installer keeps a checked copy of that `.env` in `%LOCALAPPDATA%\AHI kept settings`
and stops before changing anything if it cannot make one, or if that folder is inside one about to be removed, or if
Windows cannot say where one of them really is. A copy gets the name the app reads only once it is checked. It never
writes settings into an app folder. The app adds what is in the copies to `server.env` and removes them once the update is
done. One order everywhere, the last one wins: the copies from the lowest number to the highest, the app folder's `.env`,
`server.env`.

`npm run rig:update` (in `app/onboarding`) proves it on made-up homes: each earlier public version is built from its
tag, lives a little, and is updated, with Windows, Mac and Linux folder shapes: cut off at 72 steps spread over the update
and the way back; with a new version that damages the home and dies; with the power gone right after it did; with the disk
full when the update is recorded; with
two AHIs opened at once; and for real. It takes about two minutes. Run it before every release and add the last version to
its list. `test/update-cuts.test.cjs` cuts a small home at every step; `test/update-safety.test.cjs` covers the rest.

What an install has, and how menus read it: [CAPABILITIES.md](../CAPABILITIES.md).

## Supervised builds (Linux)

On Linux, AHI Setup also installs the foreman, which lets Michael start, watch and close Zali's and Avi's longer
build sessions in the background. It needs `tmux`, `git` and `python3`; see `AHI_OS/foreman/README.md`. On a Mac
or Windows it is not installed.

## Hold to talk

It lives in the desktop app (`app/onboarding/src/talk/`), not in AHI's pages: they are a website and have no line to the app.

- `native/hold-key-mac.c` and `hold-key-win.c` watch one key and print a word when it goes down or up. `npm run stage:runtime`
  builds the one for the system it runs on, with the compiler that is there (Xcode's `cc`; `gcc` or `clang` on Windows), and
  packing stops without it. `hold.cjs` decides what a press means.
- `stage.cjs` and `ui/mark.*` are one small window that never takes the keyboard. The mark, the microphone and the
  loudspeaker are all in it. It may open the microphone only while the key is held.
- `talker.cjs` and `outbox.cjs` record, send and play. A recording is a file from its first moment.
- The server's half is `app/src/aloud.ts`. The computer signs in with a one-time code and gets a key that opens
  `/ui/voice-send` and `/ui/aloud*` and nothing else.
- `app/src/aloud-voice.ts` says an answer while it is still being written, with the voice a call uses. The sound goes to the
  computer as server-sent events, and the note in the chat is made as always. `ALOUD_LIVE=off` turns this off.
- `ui/mark.js` alone says whether an answer is sounding, waiting or over. The mark and Escape both follow that.

`node --test app/onboarding/test/talk.test.cjs` covers the rules, and `npm run test:talk` runs the real windows with a stand-in
microphone, key and AHI, and takes pictures. What only a real computer can show is in
`app/onboarding/NATIVE-CHECKLIST.md`.

## Skills

Skills are the agents' step-by-step know-how, one shelf per category (`video`, `design`, `code-quality`,
`ops-infra`, `research`, `torah`, …). Every `SKILL.md` starts with frontmatter the app and the release read:

```yaml
name: oom-safe-test-runs      # = folder name
description: …                # when to use it (the trigger text)
version: 1.0.0                # bump on every change
category: code-quality        # = shelf folder
private: false                # only private: false skills are published
last_verified: 2026-11-05
verified_by: <who checked it>
sources: [ … ]                # where each step came from
```

`skills/MANIFEST.json` lists every skill's version and the release they ship in. A release keeps three
numbers in step — the `v*` tag, `app/package.json` `version` and `skills/MANIFEST.json` `release` — and the
workflow refuses to publish if they differ. Publishing attaches `ahi-skills.json` (every skill's files with
their sha256, built by `app/scripts/skills-bundle.mjs`); **Settings → Status** compares it with the installed
`MANIFEST.json` and installs the newer skills.

## What an agent may do without asking

`app/scripts/ask-gate.mjs` stands in front of every tool in a chat turn. `app/scripts/ask-start.mjs` starts it and
makes a no of every check that breaks, runs out of memory or takes too long. In "Ask first" only what is known to look runs by
itself, and in "Only look" everything else is refused. Nothing becomes a look by its name.

- **Connected apps.** A look is an app, a tool and the fields it is given, all three on the list in
  `app/scripts/ask-apps.mjs`. What the app says of its own tools (`readOnlyHint`) counts for nothing, and one field that is
  not listed takes the tool off it. To add a row, read the tool in the app's published list, put it in
  `app/test/fixtures/connected-app-tools.json`, and run the tests. A tool of a server somebody added by hand is never a look,
  and neither is a query (SQL, GraphQL) to any of them.
- **A message to somebody** asks, every time, also the second one to the same person. What an app answers after a send counts
  for nothing: none of the apps with a list gives back a record that says for certain whom it reached. The one exception is
  in "Act": somebody the owner wrote to himself, found in the sent mail of a Gmail account linked in AHI.
- **Commands.** A list of words is opened up only for `sh`, `bash` and `zsh`, by that name or in `/bin` and `/usr/bin`. Any
  other program is judged as itself.
- **`git status` and `git diff`** may write down in git's own index (`.git/index`) which files they have just compared. No
  file, branch or setting of the owner's changes, so for us that is a look.
- **Programs a repository starts.** Git can be told in a repository's own settings to run a program when it only looks (a
  text conversion, an outside diff, a filter, a file watcher, a signature check), and a `post-index-change` hook runs too. A
  look in such a repository asks. So does one in a folder that cannot be told for certain: one that is not there, or a link
  followed by `..`, which a shell and git read differently. Known limits: the settings of a submodule inside it are not looked at, and the owner's own
  settings (`~/.gitconfig`) are taken as theirs.
- **"Act" asks for a short list** (`GRAVE` in `app/scripts/ask-lines.mjs`): money, a message, putting something live, and
  what it does in the owner's name on a web page. Everything else runs, commands too. "Ask first" and "Only look" read the
  same line by a stricter list.
- **A go-ahead for a whole job** (`app/src/app-next/go-ahead.ts`). In "Act", an agent may ask once to publish for a job to
  its end, with `app/scripts/job-yes.mjs`. It needs two things an agent cannot make: words the owner wrote or said to that
  same agent, found in AHI's own record, and the owner's passkey on a card that names each place. The places it knows are
  a GitHub repository, a Vercel project and the functions of a Supabase project. It never covers money, a message, a turn
  nobody sits with, another agent or another person. It lasts three days, seven at most, and is taken back in Review.
- **Money and a go-ahead need a passkey**, always. Where a person has none, the answer is no, with what to do there.
- **What this guards against is an ordinary mistake.** In "Act", a send, a payment or a publish made from inside a script it
  runs is not seen, so an agent that hides what it does is not stopped by it.
- An address where being opened does something (a vote, a list left, a thing confirmed or deleted) is asked about however
  it is fetched, and "Only look" refuses it (`app/scripts/deeds.mjs`). Known limit: where a fetched page leads on to by
  itself is not seen before it is fetched. In AHI's own browser and page reader it is.

## Known limits

- **Open AHI, on a server.** Setup opens the browser signed in, with a code in the address. While it does, another program
  on the same computer could read that address. The code lives one minute, is good once, and every new device is said to
  the others. The code shown for the phone is another one and stays good.
