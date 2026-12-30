import React, { Component, useLayoutEffect, useReducer, type ComponentType, type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import "./lib/install";
import { getLang, initLang, setLang } from "./i18n";
import { applyIOSFit } from "./lib/ios";
import { actions, getState, stashNav, subscribe, useAppState } from "./store";
import { holdReloads, onlyHere, reloadWhenNoCall, watchForReleases } from "./lib/releaseCheck";
import { EDITION_KEY, askEdition, keepEdition, keptEdition, type Edition } from "./lib/edition";
import { closeShown } from "./lib/push";
import { checkSession, hearSignOut, signOut } from "./lib/session";
import type { UserPublic } from "./lib/types";
import { Door, Unsent } from "./door/Door";
import { opening } from "./door/opening";
import { signingIn } from "./door/signing-in";

// Installed PWAs can resume an old process without performing a fresh
// navigation, especially on mobile. Check for an update as soon as the app
// opens, then reload exactly once when the new worker takes control so the UI
// and server cannot remain on different releases.
if ("serviceWorker" in navigator) {
  holdReloads(!!opening.scanned); // a code is read from the address once: a reload before it is used would lose it
  let installed = !!navigator.serviceWorker.controller;
  let reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadingForUpdate) return;
    // A device's first worker changes nothing on screen: no reload under someone signing in. The next one is a release.
    const first = !installed;
    installed = true;
    if (first && !getState().user) return;
    reloadingForUpdate = true;
    // Never under a live call, someone signing in, or something that is on this page only: the reload waits until that is over
    // (lib/releaseCheck.ts). The screen he is on rides across the reload
    // (store.ts NavSnapshot) — a tap in this window is not lost.
    // Nor under somebody who is signing in.
    signingIn.after(() => reloadWhenNoCall(() => {
      stashNav();
      window.location.reload();
    }));
  });

  // Registered here and not through the plugin's own registerSW: that one loads the page again by itself for
  // every release, whatever is going on in it. The listener above is the only one that may.
  if (import.meta.env.PROD) navigator.serviceWorker.register("/sw.js").then((registration) => {
    const check = () => void registration.update().catch(() => {});
    check();
    // A tab left open across a ship never navigates, so the browser never re-checks: check again when it comes back into view.
    watchForReleases(check);
  }).catch(() => {});
}

initLang();
// Before the first render: the iPhone fit is a class on <html> (lib/ios.ts).
applyIOSFit();

/**
 * Both apps share the gateway, the store and everything he has written; only the screens differ. The one this
 * device opened last opens at once, and the gateway is asked behind it: if he (or Michael) changed it, the app
 * reloads into the other, never under a live call or a recording. A signed-out device opens neither: it gets the front door,
 * and the app of whoever comes in is loaded after that.
 */
let App: ComponentType | null = null, running: Edition | null = null, leave: (() => void) | undefined;
async function load(edition: Edition): Promise<void> {
  if (edition === "new" && getLang() === "he") await import("./next/he");
  const app: { default: ComponentType; leave?: () => void } = edition === "new" ? await import("./next/App") : await import("./classic");
  App = app.default;
  leave = app.leave;
  running = edition;
}
/** `came`: somebody else than the one whose app this is came in, so theirs does not wait behind it. */
const settle = (came = false) =>
  askEdition().then((a) => {
    if (!a) return;
    keepEdition(a.edition);
    if (a.edition === running) return;
    if (came) startAgain();
    else reloadWhenNoCall(() => location.reload());
  });
/** Starts the page again, for somebody whose app is the other one. */
function startAgain(): void {
  const go = () => {
    App = null; // the app that is not theirs goes before they see it
    location.reload();
  };
  if (!onlyHere()) return go();
  // Somebody's voice note or message is on this page only. The app goes from the screen, and the page starts again once it is sent or deleted.
  leave?.();
  kept?.off();
  kept = { open: go, off: reloadWhenNoCall(go) };
  draw();
}
/** Set while the app is off the screen for something somebody else did not send yet. */
let kept: { open(): void; off(): void } | null = null, draw = (): void => {};
function show(): void {
  kept?.off();
  kept = null;
  draw();
}

/** Someone signed in at the door. The page goes on only when the app behind the door, if there is one, is theirs. */
async function comeIn(user: UserPublic): Promise<void> {
  const told = (await askEdition())?.edition;
  if (told) keepEdition(told);
  // A release came while they were at it. They are signed in now, so the page opens on it.
  if (signingIn.waiting && !onlyHere()) return location.reload();
  const other = running && told && told !== running;
  if (other && !onlyHere()) return location.reload();
  // Signed in by now. An app that fails or takes too long to load starts again behind the opening, which says how it goes.
  if (!running) {
    if (user.language) setLang(user.language); // the app is loaded once, in the language it will speak
    const late = setTimeout(() => location.reload(), 15_000);
    await load(told ?? keptEdition() ?? "new").catch(() => location.reload());
    clearTimeout(late);
  }
  if (told && !other) who = user.userId; // else it is settled below, as for somebody who came in on another tab
  actions.loggedIn(user);
}

/** The app stays mounted behind the door after a sign-out, so it lets go of what it held of that person. */
function Front() {
  const user = useAppState().user;
  draw = useReducer((n: number) => n + 1, 0)[1];
  useLayoutEffect(opening.done, []);
  if (user && kept) return <Unsent open={kept.open} out={signOut} />;
  return <>{App && <App />}{!user && <Door onIn={comeIn} />}</>;
}
/** A screen that stops while it is drawn leaves nothing behind: say so instead. */
class Stops extends Component<{ children: ReactNode }> {
  state = { stopped: false };
  static getDerivedStateFromError = () => ({ stopped: true });
  componentDidCatch = () => opening.fail();
  render = () => (this.state.stopped ? null : this.props.children);
}

let who: string | null = null;
async function start(): Promise<void> {
  // Nobody is remembered here: who it is comes before any app does.
  if (!getState().user) await checkSession();
  who = getState().user?.userId ?? null;
  const kept = keptEdition();
  if (who) {
    opening.scanned = null; // a code is for a device nobody is signed in on
    holdReloads(false);
    const edition = kept ?? (await askEdition())?.edition ?? "new";
    if (!kept) keepEdition(edition);
    await load(edition);
  }
  ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><Stops><Front /></Stops></React.StrictMode>);
  if (who && kept) void settle();
  // Somebody else on this page, from another tab: ask again for that person.
  subscribe(() => {
    const now = getState().user?.userId ?? null;
    if (now === who) return;
    who = now;
    show();
    if (!now) return void closeShown(); // what the device still shows of what was written to them
    // Here only the door was open, so there is no app to show them: start again, as whoever is signed in now.
    if (!running) return location.reload();
    void settle(true);
  });
  hearSignOut();
  // The door hears nothing from the server. Signed in on another tab, this one finds out when it is looked at again, or
  // from what that tab keeps for the next start.
  const look = () => void (!getState().user && !signingIn.busy && document.visibilityState === "visible" && checkSession());
  document.addEventListener("visibilitychange", look);
  addEventListener("focus", look);
  addEventListener("storage", (e) => e.key === EDITION_KEY && look());
}
start().catch((e) => {
  console.error("[app] did not open:", e);
  opening.fail();
});
