# What is set up: the contract

One answer says what an install really has, for the person asking. Every menu reads it and nothing else: a part that is
not in here as working is not offered. Nothing in the app keeps its own list of brains, models, voices or mail boxes.

Source: `app/src/setup/` (server), `app/web/src/next/setup.ts` (the new app), `app/web/src/lib/setup.ts` (the old view). Tests: `app/test/setup.test.ts`,
`app/test/setup-ui.test.ts`.

## Routes

| Route | Who | Answer |
|---|---|---|
| `GET /app/setup` | anyone signed in | The answer below. Never cached |
| `POST /app/setup/check` | owner | Looks at every brain again now, then the same answer |
| `POST /app/setup/open` `{"screen":"models"\|"voice"\|"talk"}` | owner | Opens that screen of AHI Setup on the computer AHI runs on (`talk`: the Hold to talk window, not on Linux). 409 where there is no Setup window |

When a person's answer changes, for any reason, their open apps get `{type:"app-update", what:"setup"}` and ask again.
A change is seen within 15 seconds at most; a sign-in, a sign-out or a refused turn is seen at once. No restart.

## The answer

| Field | Meaning |
|---|---|
| `v` | 1. Fields are only added; a changed meaning is a new number |
| `user` | `id`, `name`, `admin`, `owner` |
| `install` | `version`; `kind`: `desktop`, `server` (Setup without a window) or `manual`; `system`: `windows`, `mac`, `linux` |
| `agents[]` | `id`, `name`, `brain`, `value` (the model), `brains` (the ones it may use). Only this person's agents |
| `lead` | The agent the app opens on |
| `brains[]` | What a model menu may offer: `id`, `label`, `ready`, `why`, `models[{value,label}]`. **A brain that was never linked, or not looked at yet, is not here.** One that was linked and stopped working is, with `ready: false` and `why` |
| `mail[]` | This person's linked boxes: `id`, `email` |
| `can` | `{part: true\|false}`: may a menu show it. A name that is missing means no |
| `parts` | The same names with `state` and `why`, for a page that explains |
| `links` | For Settings, the owner only (`null` for everyone else, another admin too): every brain and voice, linked or not, and `canOpenSetup` |

**Parts:** `files` `allFiles` `calendar` `money` `banks` `vault` `review` `builds` `fingerprint` `mail` `search` `studio`
`push` `speak` `listen` `calls` `phone` `telegram` `whatsapp` `drive` `googleCalendar`. The new app adds, to `can` only: `connections` `routines` `tree`
`ideas` `devices` `terminal` `browser` `previews` `ring` `restDays` (`app/src/app-next/index.ts`).

**States:** `ready` works now · `attention` was linked and needs the owner · `off` not linked, can be ·
`unavailable` cannot be linked here.

**Reasons** (`why`, a word the app has a sentence for): `signed-out` `not-linked` `not-installed` `not-checked`
`no-answer` `needs-key` `needs-client` `needs-tools` `needs-https` `not-this-system` `not-in-this-version`.

No key, token, path or file name is ever in the answer.

## How a brain is known

By asking its own program (`claude auth status`, `codex login status`); Gemini has no such question, so its sign-in file
is the evidence. A program that does not answer is not "signed out": what was known stands. Brains that worked once are
remembered in `AHI_OS/state/brains-seen.json`, which is how "signed out" differs from "never linked".

A refused turn counts too: `turnSignedOut()` marks the brain at once, even if its program still says "signed in", and the
person gets a plain sentence as the reply. Only a turn that works, or a new sign-in, clears it: not the program's own word, a
slower look that began before, or a voice key saved in Setup.

On a Mac, Claude keeps its sign-in in the keychain, so there is no file to watch: a sign-in made outside AHI Setup is
seen at the next look (within a minute of an app asking, ten minutes otherwise).

## Rules for a menu

1. Show it if `can.<part>` is true (`isSetUp(part)`), and keep the permission check: set up is not permission.
2. Re-render on change: call `useSetup()` in the component.
3. The model menu lists `brains`, never `links`. A brain with `ready: false` is shown as needing a sign-in.
4. The only place that names an unlinked brain or voice is Settings → What is set up.
5. Before the first answer, `isSetUp` says yes, so nothing blinks out for people who have it. After it, only `true` is yes:
   a name this server does not know is off. The server still refuses what is not allowed.
6. The answer belongs to the person who asked. `forgetSetup()` drops it when someone else signs in or out.
7. What only the owner of this AHI may do (link things, open Setup) follows `links`, not `admin`. `vault` and `banks` follow
   the vault's owners. `allFiles` and `routines` are the owner's. Every other
   page of the owner's is for every admin, as its own routes are.

## Adding a part

Add its name to `Capability` and its line to `partsFor()` in `app/src/setup/index.ts`, worked out from the running part
itself and never from a setting that may be wrong. The compiler then asks for the rest. In the new app a page says when it is
there with `on: () => can("<part>")` in its own `places.<page>` (`app/web/src/next/`); in the old view, add it to `NEEDS` in
`app/web/src/redesign/nav.ts`.

## Adding a brain that agents can run on

1. Add it to `RUNS` in `app/src/setup/brains.ts` once the server can run a turn on it, and give it `models` in
   `setupFor()`; from then on it shows in the model menu wherever it is linked.
2. Choose with `pickBrain(wanted, brains, known)` before a turn. It returns the chosen brain if it works, else another
   that works (`changed: true`: say so in the reply), else the chosen one, so its own failure is said plainly.
3. Report `turnSignedOut()` and `turnWorked()` for it, as `claude-invoke.ts` does for Claude.

## Settings that reach a running server

AHI Setup sends a changed voice key to the server it started (`{type:"ahi:setup", env}` over their private channel).
Only the names in `LIVE_SETTING` (`app/src/setup/live-env.ts`) are taken. Values are never logged.
