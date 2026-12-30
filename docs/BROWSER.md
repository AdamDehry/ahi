# A real browser in the app

The panel beside a conversation can show a real web page, and an agent you hand it to can press and type in it while
you watch. It is for the owner of the AHI only, and it runs on a Linux server only. On a server that AHI Setup made
("Always on") it puts itself in. Anywhere else it is not there until you add it by hand: pages are shown as words and
pictures to read, and nothing in the app mentions it.

## On a server that Setup made

- After AHI is up, the server installs the packages the browser needs from Ubuntu's own archive (`ahi-browser.service`;
  the list is `BROWSER` in `app/onboarding/src/server-script.cjs`). If that fails it is tried again every ten minutes.
- Then AHI fetches Google's own headless build of Chrome, runs it once inside its room with every wall looked at, and only
  then uses it. It takes a few minutes and holds up nothing else.
- Settings, Status, "Real pages in the panel" says how it goes. If it failed, "Try again" is there, and AHI tries by itself
  every six hours too.
- The server needs 4 GB of memory, better 8. With less it is not put in, and the same line says so. The browser never gets more
  than half of the server's memory, and never more than 2.4 GB.
- Ubuntu 24.04 lets only programs it knows by name open a room like this one. The room takes a name Ubuntu has for this work
  (`rootlesskit`), so that rule stays switched on. Nothing is loosened to make the browser run: if a wall cannot stand, there is no browser.
- By hand, on the server: `journalctl -u ahi-browser` for the packages.

## Setting it up by hand

1. A Linux server with a systemd user session, `python3` and `apt`.
   No root is needed after that. Plan for about 350 MB of disk, and up to 2.4 GB of memory while pages are open.
2. `node scripts/browser-engine.mjs update` in the app's folder. It fetches Google's own headless build of Chrome over
   https, the two libraries it needs and some fonts, runs it once inside its room, and only then puts it in use.
   It says in which folder it put it, and that must be the folder your AHI looks in:
   - AHI Setup keeps its state inside your AHI folder, so name it:
     `node scripts/browser-engine.mjs update --to "<your AHI folder>/AHI_OS/state/app/browser/engine"`
   - With `APP_BROWSER_ENGINE`, `AHI_GATEWAY_STATE_DIR` or `AHI_AI_ROOT` in the gateway's `.env`, set the same one for the command.
   - Otherwise it is `~/ai/state/app/browser/engine` for both.
3. Settings, Status, "Real pages in the panel" is the switch.

It renews itself once a week. An engine that was not checked for 60 days is not used, and one that is running then is
closed. To remove it, delete
`app/browser/engine` in the app's state folder.

## How it works

One real browser on the server, walled off, its live picture sent to the app. No page ever runs on your device or in
the gateway: only pictures come out, and your taps and letters go in.

- **The room** (`scripts/browser-jail.py`): its own users, processes, network and disk. The network has nothing in it.
  The disk holds libraries, fonts, the browser, its profile and its downloads. A kernel filter sits around the browser,
  and Chromium's own sandbox stays on inside it. If a wall is missing, the browser does not start.
- **The door** (`src/browser/egress.ts`): the only way out. It looks each name up itself, refuses every address that is
  not public, and connects to the exact address it checked.
- **The host** (`src/browser/host.ts`): starts the room and carries out orders, with an empty environment, in a process
  of its own, inside one memory, processor and process limit together with the browser. There is no debug port.
- **The gateway** (`src/browser/live.ts`, `src/app-next/panel-live.ts`): who may use it, what an agent may press, what
  waits for the owner. Each message from the host is held against its shape (`src/browser/shape.ts`).
- **The helper in the page** (`scripts/browser-sight.js`): a world of its own beside the page's. It lists what is
  there, and makes a press land on the thing that was meant or on nothing.

## What is held, and the test that shows it

| What could go wrong | What stops it | Test (`app/test/`) |
|---|---|---|
| A page reaches the gateway, the server, the home network or cloud metadata | No network in the room; the door refuses by looked-up address on every connection | browser-room "private"; browser-egress "private", "rebinding" |
| A page or an agent opens this app inside the browser and presses its own approvals | The server's own addresses and every name the app is opened by are refused | browser-egress "own"; browser-room "own" |
| A break-out reads files, keys or other programs | Nothing is there to read, no rights, kernel filter, no network | browser-room "from outside", "sandbox" |
| Words on a page give the agent orders | What must be asked is decided from the control and from what leaves, never from what the agent was told. Page words reach the agent between two marked lines | browser-told "inside the fence" |
| The agent buys, sends, posts, accepts or deletes | Three nets: the control's words, its form, and the request itself as it leaves, for as long as the agent has the page | browser-risk; browser-room "leaving", "after the step", "behind the page" |
| A yes for one thing lets out another, or is kept for later | It counts for that step, that kind and the places shown, and ends with the step | browser-asks; browser-room "a yes"; browser-told "a yes counts for" |
| The page changes between the yes and the press | What was approved is compared with what is there, with the pointer already on it | browser-room "press", "a number", "lists" |
| The agent types a password, card number or key | Refused; those fields are the owner's, and what is typed there is taken out of everything the agent reads | browser-risk "never typed"; browser-room "secrets" |
| Page words or details are carried off in an address | A made-up address with something in it asks first; one shaped like a key or card is refused | browser-risk "an address made to carry" |
| The owner takes over and a step still happens | A counter checked before every single event; what was held is dropped | browser-room "takeover" |
| A hostile download | A folder that cannot run anything, a number for a name, a size limit, never opened | browser-files; browser-room "download" |
| Sign-ins there reach somebody else | Owner only; the profile is on the server only; a live line needs a signed-in device and ends when that device is signed out | browser-door; browser-live "one each" |
| It eats the server, or gets old | Memory, processor, process, page and disk limits; it ends when idle; weekly renewal | browser-live; browser-engine |

Tests that need the real browser run when `AHI_BROWSER_ENGINE` names one version's folder; without it they are counted
as skipped.

## When it asks

One question for a step, with every kind and place in it. On a real page these questions come in every permission
mode, "Work without asking" too; "Only look" allows opening, plain links, scrolling and back. Reading, searching,
filtering and sorting pass without a question, and so does what a page loads for itself while it opens.

## Settings

| Choice | Where |
|---|---|
| Off | Settings, Status, or `APP_BROWSER=off` |
| More names it must never open | `APP_BROWSER_NOT="a.example,b.example"` |
| Where the engine lives | `APP_BROWSER_ENGINE` |
| Limits | `LIMITS` in `src/browser/live.ts` |
| Words that stop an agent, and traffic that passes | the lists at the top of `src/browser/risk.ts` |

## What it does not do

- No sound, camera, microphone, calls or uploads, and none of your saved passwords or passkeys. "Open in my own
  browser" is there for those.
- A page can tell its own site things while it only reads, and while it opens. Those pass, or no page would work. What
  an agent types the page can see letter by letter, which is why personal details and long texts ask before the first.
- A password a site shows back in another form (turned into code, or cut in half) is not known again.
- Eight frames of a page are read, those on the screen first. Buttons are judged in English, Hebrew and Spanish; in any
  other language every press asks.
- Other public sites that run on the same server are open to it as they are to everyone. Name them in `APP_BROWSER_NOT`
  if they should not be, and do the same for a tunnel the app is not opened through.
- Some sites do not let pages open from a server. The app says so and offers the text or your own browser.
