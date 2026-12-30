import { useEffect, useRef } from "react";
import { availableBots, useAppState } from "../store";
import { useGateway } from "../lib/useGateway";
import "../components/studio/studio-card.css";
import "./css/base.css";
import "./css/screens.css";
import "./css/frame.css";
import "./css/next.css";
import { Calls } from "./calls";
import { S, render, resetForUser, useUI } from "./core";
import { Frame } from "./frame";
import { openLink } from "./links";
import { onReconnect, onServerEvent } from "./net";
import { needAgain } from "./needs";
import "./files";
import { lead } from "./setup";
import "./menus";
import "./work";
import "./today";
import "./review";
import "./library";
import "./calendar";
import "./inbox";
import "./money";
import "./routines";
import "./team";
import "./connections";
import "./settings";
import "./search";
import { handAgain, panelStep } from "./web";
import { showStep } from "./show";
import { resultsInPanel } from "./results";
import "./desk";
import { news } from "./news";
import { useCue } from "./alerts";
import { userCame } from "./recorder";
import { flushCalls } from "../lib/call-outbox";
import { reloadWhenNoCall } from "../lib/releaseCheck";
import { useLang } from "../i18n";
import { LANG } from "./tr";

resultsInPanel();
const heard: typeof onServerEvent = (ev) => {
  const e = ev as { type: string; what?: string; id?: string };
  if (e.type === "app-update" && e.what === "panel-step" && e.id) void panelStep(e.id).catch(() => {});
  else if (e.type === "app-update" && e.what === "show-step" && e.id) void showStep(e.id).catch(() => {});
  else onServerEvent(ev);
};
/** Whose the app is. Outside the screen, so that it is known when the screen was away in between. */
let was: string | null = null;
/** The screen goes while somebody else is here (main.tsx): nothing of the last person's stays open. */
export function leave(): void {
  if (was) resetForUser();
  was = null;
}
export default function App() {
  useUI();
  const state = useAppState(), user = state.user?.userId ?? null;
  const mine = availableBots(state.user);
  if (user && !mine.includes(S.chat)) S.chat = mine.includes(lead()) ? lead() : (mine[0] ?? "");
  // Somebody else on this device: nothing of the last person's stays on screen or in memory.
  if (was !== user) {
    if (was) resetForUser();
    was = user;
  }
  useEffect(() => {
    if (user) userCame();
  }, [user]);
  useGateway(user ? S.chat : null, heard);
  useCue();
  useEffect(() => void (user && news()));
  // Changed here, or on another device of the same person: the app opens again in it.
  const lang = useLang();
  useEffect(() => void (lang !== LANG && reloadWhenNoCall(() => location.reload())), [lang]);
  const gaps = useRef(state.connection);
  useEffect(() => {
    if (state.connection === "open" && gaps.current !== "open") (onReconnect(), handAgain(), flushCalls());
    gaps.current = state.connection;
    render();
  }, [state.connection]);
  useEffect(() => {
    if (!user) return;
    const url = new URL(location.href);
    if (url.search || url.hash) {
      openLink(url);
      // Kept until the page is served by the worker: the one reload after a release still lands on it.
      if (!("serviceWorker" in navigator) || navigator.serviceWorker.controller) history.replaceState(null, "", url.pathname);
    }
    const onSw = (e: MessageEvent) => e.data?.type === "ahi-open" && typeof e.data.url === "string" && openLink(new URL(e.data.url, location.origin));
    const onHash = () => location.hash && openLink(new URL(location.href));
    navigator.serviceWorker?.addEventListener("message", onSw);
    addEventListener("hashchange", onHash);
    addEventListener("focus", needAgain);
    return () => {
      navigator.serviceWorker?.removeEventListener("message", onSw);
      removeEventListener("hashchange", onHash);
      removeEventListener("focus", needAgain);
    };
  }, [user]);
  return user ? <div id="stage"><Frame /><Calls /></div> : null;
}
