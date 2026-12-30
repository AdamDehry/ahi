import { useEffect } from "react";
import { actions, authStamp, availableBots, getState, stampIsCurrent, useAppState } from "../store";
import { fetchDeleted, fetchMessages } from "./api";
import { RESTART_GRACE_MS } from "./connection";
import { startGatewayLink } from "./gatewayLink";
import { flushOutbox, initOutboxTriggers } from "./outbox";
import { checkSession } from "./session";
import type { ServerEvent } from "./types";
import { drainVoiceOutbox, initVoiceOutbox } from "./voice-outbox";

/** The copy button on a code block, wherever message text is shown: message HTML is injected, so one listener serves them all. */
function onCopy(e: MouseEvent): void {
  const btn = (e.target as HTMLElement).closest?.(".code-copy");
  const pre = btn?.parentElement?.querySelector("pre");
  if (!btn || !pre) return;
  void navigator.clipboard?.writeText(pre.innerText).then(() => {
    btn.classList.add("copied");
    setTimeout(() => btn.classList.remove("copied"), 1200);
  }, () => {});
}

/** The open conversation's own history, once a session: the socket's covers the last 100 messages of all of them together. */
export async function deepen(bot: string): Promise<void> {
  actions.markDeepened(bot);
  const asked = authStamp(), had = getState().threads[bot] ?? [], msgs = await fetchMessages(bot, 200);
  if (msgs && stampIsCurrent(asked)) actions.conversationRead(bot, msgs, had, msgs.length < 200);
}
/** Connected again: what was deleted meanwhile on another device goes from this one's copy too. */
export async function takeDeleted(): Promise<void> {
  const asked = authStamp(), gone = await fetchDeleted();
  if (stampIsCurrent(asked)) for (const g of gone) actions.dropMessage(g.bot, g.id);
}

/**
 * The signed-in app's life with the gateway, the same in both apps: who is signed in, the one connection, the
 * open conversation's history, and everything waiting to be sent. `also` hears every event after the store has.
 */
export function useGateway(openBot: string | null, also?: (ev: ServerEvent) => void): void {
  const state = useAppState();
  useEffect(() => {
    void checkSession();
    document.addEventListener("click", onCopy);
    return () => document.removeEventListener("click", onCopy);
  }, []);

  // A user remembered from the last visit counts at once; the socket checks the sign-in itself, and if the
  // session check says signed out, the user goes and all of this stops with it.
  // One connection for each person: somebody else signing in, here or in another tab, gets a new one.
  const authed = state.user?.userId ?? null;
  useEffect(() => (authed ? startGatewayLink(also) : undefined), [authed]);

  // A planned restart shows as restarting for at most 90 s; then the ordinary words take over.
  useEffect(() => {
    if (state.restartingAt === null) return;
    const t = setTimeout(() => actions.setRestarting(null), Math.max(0, RESTART_GRACE_MS - (Date.now() - state.restartingAt)));
    return () => clearTimeout(t);
  }, [state.restartingAt]);

  // The socket's own history covers the last 100 messages across everyone; the open conversation gets its own.
  const bot = openBot && availableBots(state.user).includes(openBot) ? openBot : null;
  useEffect(() => {
    if (!authed || !bot || state.deepened[bot]) return;
    void deepen(bot);
  }, [authed, bot, state.deepened]);

  useEffect(() => (authed ? initOutboxTriggers() : undefined), [authed]);
  useEffect(() => {
    if (state.connection !== "open") return;
    flushOutbox();
    void takeDeleted();
  }, [state.connection]);
  // Whose voice notes are waiting is the confirmed sign-in's business, never the remembered one's.
  const confirmed = state.sessionChecked ? (state.user?.userId ?? null) : null;
  useEffect(() => (confirmed ? initVoiceOutbox() : undefined), [confirmed]);
  useEffect(() => {
    if (confirmed && state.connection === "open") void drainVoiceOutbox();
  }, [confirmed, state.connection]);
}
