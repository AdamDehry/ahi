# AHI Setup

A self-contained desktop setup app with an optional paired browser mode for Linux servers. All implementation lives here; gateway and redesign files are unchanged.

The setup flow names a workspace, prepares an empty AHI home, installs and signs in through official model CLIs, stores optional voice credentials, prepares optional remote access, and records requested connections. One connected AI is enough, Claude or Codex, and none is chosen beforehand: every agent starts on the one the owner connected, or picks when there are two, and it can be changed per agent inside AHI. Gemini can be linked, but agents cannot work on it yet. On finish it installs the bundled AHI server into the home (with only the public skills), makes the owner's sign-in key once, and starts AHI.

Development requires Node 22.22.2 or later:

```sh
cd onboarding
npm ci --include=dev
npm test
npm run stage:runtime
npm start
```

For the labeled browser preview, use `npm run preview`, then open `http://127.0.0.1:4189`. Its sign-ins are fixtures and it refuses API keys. `npm run test:ui` captures each screen using Playwright Chromium. `npm run probe` installs actual official CLIs into clean homes inside this directory and checks their signed-out behavior; it never logs in. `npm run test:native` exercises the real desktop bridge. Its headless display switches are test-only.

`npm run dist` builds the native platform’s review installer without publishing. `npm run stage:runtime` must run first. The manual GitHub workflow builds each architecture on a matching native runner, so the OS credential binding and bundled Node match the target. Actual Mac/Windows outputs require those runners; this Linux worktree contains the AppImage and unpacked Linux app. See root REPORT and DECISIONS for paths, measured checks and limitations.

Linux VPS owners can run `./AHI-Setup-0.3.0-linux-x86_64.AppImage --ozone-platform=headless --disable-gpu --headless-setup`. On a minimal Linux host, Electron desktop mode needs libnss3 and libnspr4. On systems without FUSE, run `--appimage-extract` in a new empty directory, then `squashfs-root/AppRun --ozone-platform=headless --disable-gpu --headless-setup`. Use an SSH local forward for port 4189 and open `http://127.0.0.1:4189` on the local computer. Enter the private pairing code from the SSH terminal. The server binds only loopback. The folder field refers to the VPS, and provider login scripts run in its SSH terminal. Stop the process to invalidate the browser’s setup session. Do not expose or proxy this setup server publicly. When setup finishes it installs and starts AHI on the VPS (port 18789, or `AHI_PORT`); forward that port the same way to open it, or set up remote access.

For a minimal VPS that cannot run Electron’s Linux libraries, the extracted artifact also has a direct server entry: `squashfs-root/resources/runtime/node squashfs-root/resources/setup-server/src/headless-runner.cjs`. It uses the same setup service and pairing protocol, with no graphical shell and no system Node dependency.

Before a tunnel is routed or started, Setup checks the port: `GET /health` must answer with this home's `home` id and an unsigned `GET /ui/session` must answer 401. On the bundled server's port, Setup starts AHI first, which it does only once setup is finished. Cloudflare setup is skippable. Domain ownership/purchases and persistent background tunnel service installation remain with the owner and installed agent.

Production sign-ins, actual OS keychain persistence, native Mac/Windows installers, full chat handoff, speech playback and authenticated phone/PWA operation still require the native checklist. The dependency audit carries npm-bundled advisories that automatic fixes cannot resolve; this is a working review preview, not a release-cleared distribution.

## The four-screen sign-up

`src/signup.cjs` is what a new install opens with: You, Where AHI lives, Your AIs, Ready. A home of an earlier version, and a setup begun in the eight steps, never see it. "Set it up step by step instead" goes to the eight steps and stays there; what comes later (a voice, phone access) is in those too. `AHI_SIGNUP=0` turns it off for one computer, `AHI_SIGNUP_SERVER=0` only the server. `src/signup-config.cjs` has every setting, the Hostinger link included. A server is offered only by a released build: it needs a `release.json`.

- **Look:** `ui/signup.js` (markup only) and `ui/signup.css`. Words are in `ui/i18n.js` under `signup.`, English and Hebrew.
- **Hostinger:** `src/hostinger.cjs` can make seven calls and no others. It cannot buy, recreate, stop or delete a server. `setup` is sent only to a server in state `initial`, read again just before. The token stays in memory and is dropped once the server is claimed.
- **The server:** `src/server-script.cjs` is its one-time script: this release's Linux app checked by its SHA-256, a firewall, and Caddy with a certificate for the server's own `srvN.hstgr.cloud` name (on the Public Suffix List, so its certificate limits are its own). The script holds only the hash of the claiming secret.
- **Claiming it:** `src/server-agent.cjs` lets in the first app that brings the secret, once, and from then on only that app's key. It takes named steps, never a path or a command.
- **AI sign-ins:** the provider's own unmodified program runs on the server and its own prompt is shown (`src/official-prompt.cjs`). What is typed goes straight to it and is not stored or logged.
- **The work on the server** is done by the server itself (`ahi-setup.service`), again after a failure or a restart, until it has worked once. Hostinger only starts it. How it goes: `journalctl -u ahi-setup`.
- **The browser** is put in after that (`ahi-browser.service`, then `app/src/browser/live.ts`), see [docs/BROWSER.md](../../docs/BROWSER.md).
- **The key to the owner's accounts** (`src/vault-key.cjs`) is made once for a new home, at `~/.config/ahi/vault/vault.key`, and never replaced. The last screen saves a copy; from a server it comes over the claimed line.
- **Not done:** an install on a real, newly bought server, updating AHI on a server, and moving a home from a computer to a server.
