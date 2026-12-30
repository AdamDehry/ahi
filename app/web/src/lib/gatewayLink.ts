import { actions, handleServerEvent } from "../store";
import type { ServerEvent } from "./types";
import { callAnswered } from "./call-outbox";
import { stillSignedIn } from "./session";
import { confirmVoiceReceipt } from "./voice-outbox";
import { dispatchVoiceEvent, hasVoiceListeners, pushVoiceFrame, registerVoiceWs } from "./voicebus";
import { WsClient, type ConnectionStatus } from "./ws";

/**
 * The app's one connection to the gateway, while someone is signed in: chat events to the store, the voice
 * family to the call, acks for replayed messages, reconnects. Returns its own teardown.
 * `also` hears every event after the store has (the new app refreshes its pages with it).
 */
export function startGatewayLink(also?: (ev: ServerEvent) => void): () => void {
  let seenOpen = false;
  let lastStatus: ConnectionStatus | null = null;
  // It speaks for the person who was signed in when it opened. Once taken down, nothing it still says counts.
  let live = true;
  const ws = new WsClient({
    onEvent: (ev) => {
      if (!live) return;
      // ACK/replay protocol (AUDIT.md §2.4): confirm queued deliveries so
      // the server stops replaying them on reconnect.
      const deliveryId = (ev as { deliveryId?: string }).deliveryId;
      if (ev.type === "message" && deliveryId) ws.send({ type: "ack", deliveryId });
      // A stored message echoing its clientMessageId back is PROOF the
      // gateway holds it — the second of the voice outbox's two confirmation
      // channels, and the one that covers an upload whose HTTP response
      // never arrived (the gateway broadcasts before it responds).
      // Not while the gateway is still transcribing it: until the words are in, the device keeps its copy,
      // so a gateway that stops mid-way is simply sent the note again and picks it up.
      if (ev.type === "message") {
        const meta = (ev as { meta?: { clientMessageId?: string; transcribing?: boolean } }).meta;
        if (meta?.clientMessageId && !meta.transcribing) void confirmVoiceReceipt(meta.clientMessageId);
      }
      if (ev.type.startsWith("voice-record-")) callAnswered(ev as { type: string; voiceStreamId?: string });
      // Voice family → the recorder/TTS bus (3d2#6). `stream-` rides along
      // because the voice layer needs the agent's text as it generates: the
      // karaoke line takes its TIMING from the synthesiser but its
      // punctuation and capitalisation from what the agent actually wrote.
      // handleServerEvent still runs, so the chat thread is unaffected.
      if (
        typeof ev.type === "string" &&
        (ev.type.startsWith("voice-") ||
          ev.type.startsWith("stt-") ||
          // `stream-` only while a call is actually listening: these fire for
          // every token of every ordinary chat reply, and with voice mode off
          // this path must stay exactly as cheap as it was before.
          (ev.type.startsWith("stream-") && hasVoiceListeners()))
      ) {
        dispatchVoiceEvent(ev as Parameters<typeof dispatchVoiceEvent>[0]);
      }
      const meta = (ev as { meta?: { turnId?: string; voiceSession?: unknown } }).meta;
      const isLiveVoiceTurnMessage =
        ev.type === "message" && !!meta?.turnId && !meta.voiceSession && hasVoiceListeners();
      if (!isLiveVoiceTurnMessage) handleServerEvent(ev);
      also?.(ev);
    },
    // Voice-mode TTS PCM. Straight to the audio scheduler — no state, no
    // render. A frame that waited on React would already be late.
    onBinary: (data) => {
      if (live && data instanceof ArrayBuffer) pushVoiceFrame(data);
    },
    onRestart: () => live && actions.setRestarting(Date.now()),
    // A live call reconnects on a short backoff.
    urgent: () => hasVoiceListeners(),
    onStatus: (status) => {
      if (!live) return;
      const isReconnectOpen = status === "open" && seenOpen && lastStatus !== "open";
      actions.setConnection(status);
      if (isReconnectOpen) actions.reconcileStreamsAfterReconnect();
      if (status === "open") seenOpen = true;
      lastStatus = status;
      if (status === "closed") void stillSignedIn();
      // A live call cannot outlive its socket: the gateway tears the voice
      // session down on close, so a reconnect lands on a socket with no
      // call on it and the screen would wait for a reply that can never
      // arrive. Tell the voice layer, which ends the call honestly.
      // Gated on there being a call at all, so ordinary reconnects on the
      // chat path stay exactly as cheap as they were.
      if (status !== "open" && hasVoiceListeners()) {
        dispatchVoiceEvent({ type: "voice-connection-lost" });
      }
      // Back: the voice layer resumes its call by id.
      if (isReconnectOpen && hasVoiceListeners()) {
        dispatchVoiceEvent({ type: "voice-connection-open" });
      }
    },
  });
  registerVoiceWs(ws);
  ws.connect();
  return () => {
    live = false;
    registerVoiceWs(null);
    ws.close();
    actions.setConnection("closed");
  };
}
