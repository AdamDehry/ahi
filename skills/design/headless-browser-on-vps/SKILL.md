---
name: headless-browser-on-vps
description: Get a headless Chromium (Playwright) and poppler working on a Linux server where you have no sudo, then screenshot pages, render components, or read PDFs and slide decks as images. Use for UI screenshots, visual checks of a built page, or reading a PDF/design deck the agent can't parse as text. Not for driving a logged-in browser session (use browser-control).
version: 1.9.1
category: design
private: false
last_verified: 2026-12-23
verified_by: zali
---

# headless-browser-on-vps

Unpack the missing system libraries into your home, point `LD_LIBRARY_PATH` at them, and Playwright's cached headless shell runs without root.

## When to use

- Screenshot a page or a built web app on a server.
- Read a PDF or a multi-column design deck by rendering pages to PNG and looking at them.
- Preview one React component without starting the app.

## Steps

1. One-time: get the libraries Chromium needs without sudo:
   `mkdir -p ~/.local/chrome-deps && cd ~/.local/chrome-deps && apt-get download libnspr4 libnss3 [other missing libs] && for d in *.deb; do dpkg-deb -x "$d" root; done`
   then record the library path once: `echo "$HOME/.local/chrome-deps/root/usr/lib/x86_64-linux-gnu" > ~/.local/chrome-deps/libpath.txt`
   (Find what's missing with `ldd <chrome binary> | grep "not found"`.)
2. Every run: `export LD_LIBRARY_PATH=$(cat ~/.local/chrome-deps/libpath.txt)`.
3. Launch Playwright with the cached shell: `chromium.launch({ executablePath: '<~/.cache/ms-playwright/chromium_headless_shell-NNNN/...>' })`.
4. PWAs: warm each new context until a service worker controls the page (the app reloads once), then screenshot.
5. PDFs and decks: `pdftoppm -r 120 -png in.pdf out` (poppler libs from the same libpath), then read every PNG. Render EVERY page of multi-column design decks; text extraction scrambles them.
6. One component, static: render it with `react-dom/server` inside the same rig; with tsx set `globalThis.React` first (tsx emits classic JSX).
7. Real components with effects, data and the app's CSS (no gateway, no login): a throwaway Vite harness OUTSIDE the repo.
   - `index.html` + `main.tsx` that import the app's global CSS files in `main.tsx` order, wrap the component in the
     same shell classes the app uses (e.g. `.rd-app`, `.rd-app.phone` under 700px), and stub `window.fetch` for the
     endpoints it calls (return sample JSON). Pick the scene from `?view=…&n=…&theme=…`.
   - `vite.config.mjs`: `root` = harness dir, `esbuild: { jsx: "automatic" }` (NOT `@vitejs/plugin-react` — loaded from
     outside the project it can't resolve `react-refresh`), `resolve.alias` + `dedupe` for react/react-dom pointing at the
     project's `web/node_modules`, `server.fs.allow` = [harness, web], `hmr: false`.
   - Serve it as a named unit so it can be stopped exactly: `systemd-run --user --unit <name> --collect -p MemoryMax=900M
     bash -lc 'env -u NODE_ENV node <web>/node_modules/vite/bin/vite.js --config <harness>/vite.config.mjs > <log> 2>&1'`.
   - Screenshot per scene with `newPage({ viewport, reducedMotion })`; for layout bugs also log each element's
     `getBoundingClientRect()` and computed `animationName`, so before/after is measured, not eyeballed.
   - Feed sample data in the SAME shape production sends (e.g. newline-ended stream lines) — a tidy sample hid a real parsing bug once.
8. The WHOLE web app with demo data (marketing or README screenshots), from a worktree with no `node_modules`:
   - In the harness dir symlink `src -> <worktree>/app/web/src` and `node_modules -> <an install of the same package.json>`
     (read-only use), entry `import "./stubs"; import "./src/main.tsx";`, and set `resolve.preserveSymlinks: true` —
     otherwise every bare import ("marked", "@simplewebauthn/browser") fails, because Vite resolves from the REAL file path.
     Alias `virtual:pwa-register` to a stub exporting `registerSW(){}`.
   - `stubs.ts` replaces `window.fetch` (`/ui/session` → a demo owner, `/ui/messages` → sample thread, `/app/builds` → an
     empty view so cards don't sit on "Loading…", everything else 404) and `window.WebSocket` with a class that opens and
     sends `{type:"session"}` then `{type:"history",messages}` (give it the static CONNECTING/OPEN/CLOSING/CLOSED).
   - Pin sample timestamps to a fixed local hour so "Good morning" isn't stamped 4:47 PM.
   - README app shots (`docs/images/app-home.png`, `app-chat.png`) match the originals only with: viewport 1440x900,
     `deviceScaleFactor: 1.5`, `reducedMotion: "reduce"`, wait 3 s, then click the nav text first — `Home` for the home
     shot (the app opens on Messages, not Home), `Messages` for the chat shot — wait 2 s and shoot. Then with PIL:
     `.convert("RGB").resize((1600, 1000), LANCZOS).quantize(256, method=MEDIANCUT, dither=NONE)`, saved `optimize=True`
     (the originals are 1600x1000, 256-colour palette, ~85 KB). The demo user's `agents` list in `stubs.ts` must use the
     current agent ids — the rail and team strip draw each agent's initial from it.
   - Setup (Electron) screens: drive `app/onboarding/scripts/readme-shots.cjs` — it wraps the loopback preview and swaps in a
     sample owner, home path and fake key.

9. Before/after and "desktop unchanged" proof:
   - BEFORE code without touching the worktree: `git archive HEAD web/src web/public | tar -x -C /tmp/<x>-before`, a
     second harness on another port pointing at it.
   - Layout bugs: in the page, list every element whose `getBoundingClientRect().right > innerWidth` and every
     element with `scrollWidth > clientWidth` and overflow-x auto/scroll — a number before and after, not a picture.
   - Desktop unchanged: same scenes on both harnesses with `reducedMotion: "reduce"`, diff with PIL
     `ImageChops.difference(a, b).getbbox()`. Hover and caret leave a few-pixel diff: run the ORIGINAL twice and
     show the same bbox differs orig-vs-orig before calling it noise.
   - Media in a harness: `<img src="/ui/media/<id>">` never goes through the stubbed `fetch`. Serve it from a tiny
     Vite plugin in the harness config (`configureServer` → `server.middlewares.use`, `/ui/media/<id>[/thumb]` → a
     generated PNG and a 320 px JPEG thumb, as the gateway makes). Vite only reloads on a config change if it notices;
     after adding the plugin, restart the server (exact pid) and check with curl that the image, not index.html, comes back.
   - Chat threads are virtualized (react-virtuoso): rows off screen are not in the DOM. Scroll every scrollable element
     to the bottom before measuring the newest rows. A click that a banner or overlay intercepts: `locator.evaluate(e => e.click())`.
   - Measure image sharpness as `max(shownW/naturalW, shownH/naturalH) × devicePixelRatio` per `<img>` — > 2 is visibly blurry.
   - Media in a harness: `<img src="/ui/media/<id>">` never goes through the stubbed `fetch`. Serve it from a tiny
     Vite plugin in the harness config (`configureServer` → `server.middlewares.use`, `/ui/media/<id>[/thumb]` → a
     generated PNG and a 320 px JPEG thumb, as the gateway makes). After adding the plugin restart the server (exact pid)
     and curl an image: getting index.html back means the config didn't reload.
   - Chat threads are virtualized (react-virtuoso): off-screen rows are not in the DOM. Scroll every scrollable element
     to the bottom before measuring the newest rows. A click a banner or overlay intercepts: `locator.evaluate(e => e.click())`.
   - Image sharpness per `<img>`: `max(shownW/naturalW, shownH/naturalH) × devicePixelRatio`; above 2 is visibly blurry.
   - Playwright: `/tmp/pwc/node_modules/playwright-core` (1.64) runs with the cached
     `chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell`.

10. A real Electron desktop app (main process, windows, IPC — not just its pages), driven by Playwright's `_electron`:
   - The binary: a `node_modules` built from a hardlink cache usually has no `electron/dist`. Run
     `node node_modules/electron/install.js` in that folder (~275 MB download into the worktree only; delete
     `node_modules/electron/dist` when done), then `ldd node_modules/electron/dist/electron | grep "not found"` with the
     libpath exported — the chrome-deps libraries cover it.
   - Launch: `_electron.launch({executablePath: require('electron'), args: [appDir, '--no-sandbox',
     '--ozone-platform=headless', '--disable-gpu'], env})`. Give the app its own HOME / data folder in `env`.
   - Set `TMPDIR` in `env` to a SHORT folder (`mktemp -d /tmp/x-XXXX`). An app that calls `requestSingleInstanceLock()`
     puts a Unix socket there; under a deep worktree path it aborts with "Socket path too long" before any window.
   - There is no display: creating a `Tray` (and GTK menus with it) aborts the process ("Can't create a GtkStyleContext
     without a display connection"). Skip the tray when `app.commandLine.getSwitchValue('ozone-platform') === 'headless'`
     and say the tray itself was not exercised.
   - Drive it with `electron.firstWindow()`, `electron.waitForEvent('window', {predicate})` for a window that replaces
     another, and `electron.evaluate(({app, BrowserWindow}) => …)` to close/hide windows, emit `second-instance` or
     `app.quit()`. Watch `electron.process()` for `exit` to prove a real quit.
   - Output: when a run hangs, write the script's output to a file (`> out.txt 2>&1`) and add `DEBUG=pw:browser`; piping
     a killed run through grep/head can show nothing at all.
   - A stand-in server is a few lines of Node: it can reproduce the real login cookie's exact attributes (here a Secure,
     HttpOnly, SameSite=None cookie on http://localhost, which Chromium keeps) so the sign-in path is tested for real.
11. A full-page screenshot with NO Playwright module anywhere (plain static or server-rendered site):
    `LD_LIBRARY_PATH=$(cat ~/.local/chrome-deps/libpath.txt) node --experimental-websocket scripts/fullshot.mjs <url> <out.png> [width]`
    (Node 20 needs the flag; 22+ has WebSocket built in). It starts the cached headless shell with a DevTools port,
    loads the page, waits 3.5 s for scripts and fonts, and captures the whole content height. Wrap it in a capped
    scope (oom-safe-test-runs). Crop long pages with PIL before reading them. To prove a script-built element exists
    on several pages, `chrome-headless-shell --virtual-time-budget=4000 --dump-dom <url> | grep` is enough.

12. A Next.js (app router) page whose client calls SERVER ACTIONS that need a database or login, proven with real
    mouse AND touch (puppeteer-core from the project):
    - Run `next dev` with the app's dev-only harness flag and dummy public env (no `.env` file, so no live keys load).
    - Answer the actions in the browser, not on the server: `setRequestInterception(true)`; a POST with a `next-action`
      header gets `respond({ status: 200, contentType: "text/x-component", body: '0:{"a":<json result>,"f":"","b":"x"}\n' })`.
      `"a":"$undefined"` is a void return. Tell actions apart by body (`fetchPostData()`; JSON args) or multipart content type.
    - DevTools does not carry a File inside a multipart body. To check what was saved, wrap `window.fetch` in
      `evaluateOnNewDocument` and read the FormData there. React re-encodes an action's FormData argument under prefixed
      keys (`1_document_id`), so scan `entries()` for the File and match keys with `endsWith`.
    - Touch: `newPage` + `setViewport({ isMobile: true, hasTouch: true })`, `handle.tap()`, and drags via
      `page.touchscreen.touchStart/touchMove/touchEnd`. Mouse drags: `mouse.down` → `mouse.move(x, y, { steps: 8 })` → `mouse.up`.
    - Check "still open" after EVERY step and screenshot each step. The bug class this catches is a modal mounted by a
      menu that closes on outside `pointerdown`: the modal dies on the first touch.
    - Handles a library draws on a canvas (konva crop corners) are not in the DOM. Find them by scanning the canvases'
      `getImageData` for the handle colour, then drag from there. Assert the result (saved image smaller than the original), not just the drag.

11. A CSS-only fix, with no Playwright module installed anywhere: run the cached shell binary directly.
    - Write a static HTML file that links the app's REAL stylesheet(s) and copies the component's markup and shell
      classes (e.g. `.ap.app.rail`). Make a second copy pointing at the old stylesheet (`git show origin/main:<css> > /tmp/x.css`).
    - Measure inside the page and write the result into `document.title`; `--dump-dom` then returns it:
      `chrome-headless-shell --no-sandbox --disable-gpu --allow-file-access-from-files --window-size=390,844 --dump-dom file://…`
      (`--screenshot=<abs path>.png` for the picture; one run per viewport). Before/after counts, not eyeballing.
    - Lock the rule in a node:test with `postcss.parse(css).walkRules` asserting on `rule.selectors` (fails on main, passes fixed).

13. Prove mobile layout and touch behavior of a Next.js client screen without a database or live credentials:
    - If the project already has esbuild and puppeteer-core, bundle the actual shell/screens and React with automatic JSX.
      Resolve project aliases against the source tree (use a git archive of the base commit for the before version).
      Stub Next navigation, links and images at the bundle boundary; stub server actions as explicitly read-only. Supply
      fixture responses in window.fetch with the actual API shapes. Serve only the fixture bundle, styles, and public assets
      on loopback with connect-src 'none'; start with a clean environment and a capped scope. Check the browser console
      for errors before trusting a screenshot. A unit started with systemd-run needs an explicit working directory.
    - Compile the real Tailwind globals once. Load the actual CSS in the same order as the app. A real browser emulator
      often reports zero notch insets: for both versions substitute only env(safe-area-inset-*) in the served CSS with
      test variables, set those on the root before rendering, and measure the actual device bounds. Capture portrait at
      320, 360, 375, 390 and 430 px plus a coarse-pointer landscape pass. Assert that the shell height equals innerHeight,
      the header begins inside the inset, the tab row ends at the viewport bottom, and there is no document overflow.
      Where the nav is a grid row, adding its height again to the scroll area manufactures dead space.
    - To simulate a software keyboard, reduce visualViewport.height using a test EventTarget with the expected offsets
      and emit resize (also emit window resize if replacing the object after listeners registered). Measure dropdown
      bounds against the remaining visible area. Restore the viewport and assert that selection and list state survived.
    - Puppeteer's CDP Input.dispatchTouchEvent with touchStart, several touchMove positions, then touchEnd gives a real
      scroll gesture. Assert scrollTop changed and the original screen remained mounted, then tap a result and verify
      the chosen identity downstream. Keep reduced-motion on for captures. State that a headless simulation cannot prove
      physical Safari toolbar or keyboard behavior.
    - To reproduce a tap racing asynchronous results, withhold the fixture fetch response, wait for the original row,
      send CDP touchStart, release the response, wait for the data to arrive, and assert the row key and bounds still
      match before sending touchEnd. Assert the downstream selected identity. For a form handoff, capture FormData in
      the read-only server-action stub and compare the posted fields with the rendered choice. To check responsive
      fixed bulk bars whose selection controls hide on phones, select at tablet width and resize the same touch page
      to phone width; scroll the actual list to its end and compare the last row and bar bounds with the nav bounds.

## Gotchas

- `next dev` shows an "Issues" badge bottom-left. At phone width it covers bottom tool bars and swallows taps (a tap opens
  the dev overlay instead). Hide it in the proof: `page.addStyleTag({ content: "nextjs-portal { display: none !important; }" })`.
- `next dev` recompiles when files move inside the project, even evidence folders. A request in that window can fail
  (an image load error). Write evidence under /tmp during runs, then copy it in.
- Filerobot image editor (and similar) on a narrow screen keeps its tabs in a drawer: tap `.FIE_tabs_toggle_btn` before a `.FIE_tab`.

- `chrome-headless-shell --screenshot` captures the WINDOW, not the page: a tall `--window-size` shows a blank band and
  then cuts the footer off. Use step 11 (CDP `captureBeyondViewport`) for whole pages.

- No emoji font on most servers: emoji render as tofu boxes. Don't call that a bug in the page.
- `100dvh` and other real-viewport behavior can't be proven headless; say so instead of claiming it.
- Keep screenshots out of shipped commits (evidence folders only).
- Run heavy renders under oom-safe-test-runs on small boxes.
- `playwright-core` from some other folder may expect a newer browser build than the one cached; pass
  `executablePath` to the cached `chromium_headless_shell-NNNN` instead of downloading.
- With `reducedMotion: 'reduce'`, an element that appears under the resting pointer right after a click can fail to
  paint at all when it has a delayed entrance animation plus a hover transform. `getComputedStyle` says opacity 1 and
  `elementFromPoint` finds it, yet the screenshot shows a gap. Trust pixels, not computed style: look at the shot, or read
  it back with pngjs. Move the mouse away to confirm. The page-side fix is `animation-delay: 0s !important` in the
  reduced-motion rule, so nothing is staggered when motion is off.
- Stopping a harness: if `systemctl` is denied, find the server's pid with `ss -ltnp | grep <port>` and kill that exact pid.
  Vite reloads itself when its config file changes, but NOT when symlinks or the entry change.

## Related skills

browser-control (logged-in, real Chrome) · oom-safe-test-runs
