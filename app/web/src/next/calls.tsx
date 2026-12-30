/**
 * Calls: one object, three sizes. `Calls` is mounted once above every screen and owns the live call; the bar on
 * the message box, the full screen and the small pill only draw what it says, so changing size changes nothing
 * underneath. A finished talk (a call, a phone call) is one line in the conversation, and its record is
 * "In short" and then every word, with its time.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import KaraokeLine from "../components/voice/KaraokeLine";
import { useCallLayer } from "../lib/callLayer";
import { copyText } from "../lib/messageActions";
import { playHum } from "../lib/tones";
import { registerCallAnswerSink } from "../lib/studioBus";
import type { LocalMessage } from "../lib/types";
import type { AgentVoiceTurn, UserVoiceTurn, VoiceTurn } from "../lib/voicelayer";
import { keepCall, onLateCall } from "../lib/call-outbox";
import { buildTranscript, countTurns } from "../lib/voicelayer";
import { actions, getState, useAppState } from "../store";
import type { CallRecord, LiveCall, Prefs } from "../../../src/app-next/shapes";
import { callView, setCallView, type CallView } from "./callState";
import { S, act, bottom, buzz, closeSheet, count, day, level, mmss, openSheet, phone, render, run, sheets, time, toast } from "./core";
import { Icon } from "./icons";
import { findMsg, msgId } from "./message";
import { get, post, use } from "./net";
import { takeCallNext } from "../lib/voicemode";
import { Av, Dots, Fail, link, Mi, Skel, StateTag, field } from "./parts";
import { agent, setup } from "./setup";
import { LOC, tr, trx } from "./tr";

/* ── The live call ── */
const pref = (k: string) => { try { return localStorage.getItem(k) !== "0"; } catch { return true; } };
/** Captions and size are how he likes calls on this device, so they outlive one call. */
const look = { size: "bar" as CallView["size"], captions: pref("ahi-captions") };
const EXIT_MS = 120;

export const Calls = memo(function Calls() {
  const { call, voiceBots, elevenBots } = useAppState();
  return call && voiceBots.includes(call.bot) ? <Engine key={call.bot} bot={call.bot} eleven={elevenBots.includes(call.bot)} /> : null;
});
const Engine = memo(function Engine({ bot, eleven }: { bot: string; eleven: boolean }) {
  const api = useCallLayer(bot, eleven), { phase } = api, sent = useRef(false), began = useRef(false), last = useRef(api);
  last.current = api;
  const prefs = use<Prefs>("/app/prefs").data;
  const state = phase === "denied" || phase === "failed" ? "failed" : phase === "ended" ? "ended" : phase === "connecting" || phase === "off" ? "connecting" : api.link === "reconnecting" ? "reconnecting" : api.floor === "standby" ? "standby" : api.waits ? "yours" : phase === "speaking" ? "speaking" : phase === "thinking" || api.working ? "thinking" : "listening";

  // The screens read the call from here; they are drawn again whenever it changes, and never the other way round.
  useLayoutEffect(() => {
    setCallView({ bot, state, size: look.size, captions: look.captions, api });
    S.masked = api.sharing && prefs?.maskShare !== false;
    render();
  });
  useEffect(() => () => {
    setCallView(null);
    S.masked = false;
    level(0);
    render();
  }, []);
  useEffect(() => level(state === "listening" ? (api.muted ? 0 : api.provisional ? 0.6 : 0.1) : state === "speaking" ? 0.5 : 0), [state, !!api.provisional, api.muted]);

  // While a call is live, a tap on one of the agent's picture choices goes into the call.
  const live = phase === "listening" || phase === "thinking" || phase === "speaking";
  useEffect(() => (live && api.transport === "native" ? registerCallAnswerSink(bot, (a) => last.current.sendDrop({ text: a.text, image: null, mediaId: a.mediaId, preview: a.preview })) : undefined), [live, bot, api.transport]);

  // "Mm-hm" in his pauses, at most every ten seconds, for whoever wants to hear he is heard.
  const said = api.provisional, hummed = useRef(0);
  useEffect(() => {
    if (!live || api.muted || said.length < 60 || localStorage.getItem("ahi-hum") !== "1") return;
    const t = setTimeout(() => {
      if (Date.now() - hummed.current < 10_000) return;
      hummed.current = Date.now();
      playHum();
    }, 450);
    return () => clearTimeout(t);
  }, [said, live, api.muted]);

  // The screen stays awake and keeps the microphone, where he wants that and the device can.
  useEffect(() => {
    if (!live || !pref("ahi-call-awake") || !navigator.wakeLock) return;
    let lock: WakeLockSentinel | null = null, off = false;
    const take = () => void navigator.wakeLock.request("screen").then((l) => (off ? void l.release() : (lock = l)), () => {});
    const back = () => document.visibilityState === "visible" && take();
    take();
    document.addEventListener("visibilitychange", back);
    return () => {
      off = true;
      document.removeEventListener("visibilitychange", back);
      void lock?.release();
    };
  }, [live]);

  began.current ||= live;
  // The end: the record goes to the gateway, which writes the card, and the call leaves the screen.
  useEffect(() => {
    if (phase !== "ended" || sent.current) return;
    sent.current = true;
    const c = last.current, turns = countTurns(c.turns);
    const over = c.interrupted ? tr("The call was cut off.") : tr("Call ended.");
    if (c.moved) toast(tr("The call is on your other device now."));
    else if (!began.current) toast(c.errorText ?? tr("The call did not start."));
    else if (!turns || !c.voiceStreamId) toast(over);
    // The second engine's record is written by the gateway itself.
    else if (c.transport !== "native") toast(tr("{0} Its record comes into your conversation.", over));
    if (turns > 0 && c.transport === "native" && c.voiceStreamId) {
      const { kept, soon } = keepCall(c.voiceStreamId, bot, { startedAt: Date.now() - c.elapsedSec * 1000, durationSec: c.elapsedSec, turns, transcript: buildTranscript(c.turns) });
      // Said only once it is known: that it is saved, or that it still waits here.
      if (!c.moved && began.current) void soon.then((k) => toast(k === "saved" ? tr("{0} Its record is in your conversation.", over) : k === "refused" ? tr("{0} Its record could not be saved.", over) : tr("{0} Its record is kept on this device and goes to your conversation when you are back online.{1}", over, kept ? "" : tr(" Keep the app open until then."))));
    }
    if (S.chat === bot) bottom();
    setTimeout(() => actions.leaveCall(), EXIT_MS); // never taken back: an ended call that stays on screen looks like a live one
  }, [phase, bot]);
  return null;
});

onLateCall((k, bot) => toast(k === "saved" ? tr("The record of your call with {0} is in your conversation now.", agent(bot).name) : tr("The record of your call with {0} could not be saved.", agent(bot).name)));

const set = (fn: () => void) => {
  fn();
  const c = callView();
  if (c) setCallView({ ...c, size: look.size, captions: look.captions });
};
const live = (fn: (c: CallView) => unknown) => () => {
  const c = callView();
  if (c) return fn(c);
};
act["call-open"] = live((c) => {
  S.chat = c.bot;
  set(() => (look.size = "bar"));
  S.sheet = null;
  if (phone()) S.phoneView = "line";
  else S.full = false;
});
act["call-size"] = (d) => set(() => (look.size = d.x));
act["call-mute"] = live((c) => (c.api.toggleMute(), buzz(8)));
act["call-standby"] = live((c) => (c.api.toggleStandby ? c.api.toggleStandby() : toast(tr("Standby is not part of this call engine."))));
act["call-share"] = live((c) => {
  if (!c.api.canShare) return toast(phone() ? tr("Screen sharing works on a computer. Here, drop in a picture instead.") : tr("This browser does not share the screen. Use Chrome, Edge or Safari."));
  if (S.sheet) closeSheet();
  if (!c.api.sharing) set(() => (look.size = "full"));
  c.api.toggleShare();
});
act["call-record"] = live((c) => {
  if (S.sheet) closeSheet();
  if (phone()) return toast(tr("Recording the screen works on a computer."));
  if (c.api.sharing ? !c.api.canRecord : !c.api.canShare || !c.api.shareAndRecord) return toast(tr("This call cannot record the screen."));
  if (c.api.sharing) return c.api.toggleRecord();
  set(() => (look.size = "full"));
  c.api.shareAndRecord!();
});
export const captions = () => look.captions;
act["call-cc"] = () => {
  if (S.sheet) closeSheet();
  set(() => (look.captions = !look.captions));
  localStorage.setItem("ahi-captions", look.captions ? "1" : "0");
};
/** What has its own button on the screen now is not said again in the menu. */
const onScreen = (a: string) => [...document.querySelectorAll<HTMLElement>(`:is(#callbar,#stage-call) [data-a="${a}"]`)].some((e) => e.offsetParent !== null);
act["call-more"] = () => openSheet("callmore", { have: ["call-share", "call-cc", "call-record"].filter(onScreen) });
act["call-drop"] = () => openSheet("drop");
act["call-end"] = live((c) => (c.state === "failed" || c.state === "connecting" ? (c.api.end(), actions.leaveCall()) : c.api.end()));
act["call-retry"] = live((c) => c.api.retryMic());
sheets.callmore = (s) => {
  const c = callView();
  if (!c) return null;
  const a = agent(c.bot).name, have = (s.have ?? []) as string[];
  return { title: tr("Call"), body: <>
    {!have.includes("call-share") && <Mi a="call-share" icon="screen" label={tr("Share your screen")} trail={<small>{phone() ? tr("On a computer") : c.api.sharing ? tr("On") : tr("Off")}</small>} />}
    {!have.includes("call-cc") && <Mi a="call-cc" icon="cc" label={tr("Captions")} trail={<small>{c.captions ? tr("On") : tr("Off")}</small>} />}
    <Mi a="call-drop" icon="link" label={tr("Drop a link, a note or a picture")} />
    {!have.includes("call-record") && <Mi a="call-record" icon="rec" label={tr("Record the screen for {0}", a)} trail={<small>{phone() ? tr("On a computer") : c.api.recording ? tr("On") : c.api.sharing ? tr("Off") : tr("Pick a screen")}</small>} />}
    <Mi a="call-move" icon={phone() ? "laptop" : "phone"} label={tr("Move this call to my {0}", phone() ? tr("computer") : tr("phone"))} />
    <Mi a="call-words" icon="file" label={tr("Everything said so far")} />
    <Mi a="set-open" x="calls" icon="gear" label={tr("Call settings")} />
  </> };
};
/* A call moves by being picked up: the other device needs his tap there before it may open its microphone. */
const elsewhere = () => {
  const l = use<LiveCall>("/app/call").data?.live;
  return l && !callView() ? l : null;
};
act["call-move"] = live(async (c) => {
  if (c.api.transport !== "native") return toast(tr("A call on the second engine stays on the device it began on."));
  const { told } = await post<{ told: boolean }>("/app/call/move");
  closeSheet();
  toast(tr("Open AHI on your {0} and tap Take it here.{1} The call goes on here until you do.", phone() ? tr("computer") : tr("phone"), told ? tr(" An alert is there too.") : ""));
});
act["call-take"] = (d) => {
  if (link() !== "open") return toast(tr("A call needs the connection. Try again when you are back online."));
  takeCallNext(d.x);
  run("call-start", { x: d.k });
};
/** His call is live on another device: one row, here, until he takes it or it ends. */
export function Elsewhere() {
  const l = elsewhere();
  return l ? (
    <div className="mini" id="elsewhere"><Av id={l.bot} size="s" /><span className="grow">{trx("On a call with {0}{1}", agent(l.bot).name, l.on ? tr(", on your {0}", l.on) : "")}</span><button className="btn sm primary" data-a="call-take" data-x={l.id} data-k={l.bot}>{tr("Take it here")}</button></div>
  ) : null;
}
export const callElsewhere = () => !!elsewhere();
/** The full written conversation of the live call: kept one tap away beside the full screen. */
act["call-words"] = () => openSheet("callwords");
sheets.callwords = () => {
  const c = callView();
  return c ? { title: tr("Said so far"), wide: true, tall: true, body: <Lines lines={buildTranscript(c.api.turns)} bot={c.bot} /> } : null;
};
sheets.drop = (s) => {
  const c = callView();
  return c ? {
    title: tr("Drop into the call"),
    body: <><input className="field" id="drop-in" placeholder={tr("Paste a link or type a note")} aria-label={tr("Link or note")} autoComplete="off" />
      {s.image ? <div className="staged"><button className="chip" data-a="drop-clear"><Icon name={s.image.type.startsWith("image/") ? "image" : "file"} size={14} /> {s.image.name} <Icon name="x" size={12} /></button></div> : <><Mi a="drop-pick" x="image/*" icon="image" label={tr("A picture")} /><Mi a="drop-pick" x="" icon="file" label={tr("A file")} /></>}</>,
    foot: <button className="btn primary" data-a="drop-add">{tr("Add to the call")}</button>,
  } : null;
};
act["drop-pick"] = async (d) => {
  const s = S.sheet, { pickFiles } = await import("./composer");
  pickFiles(d.x ?? "", false, ([f]) => { if (s && f) { s.image = f; render(); } });
};
act["drop-clear"] = () => void (S.sheet && delete S.sheet.image);
act["drop-add"] = async () => {
  const c = callView(), text = field("drop-in"), image = S.sheet?.image ?? null;
  if (!c) return closeSheet();
  if (!text && !image) return toast(tr("Paste a link, write a note or choose something first."));
  c.api.sendDrop({ text, image });
  closeSheet();
  toast(tr("Added to the call"));
};

/* ── What the three sizes draw ── */
/** The light's colour. Petrol means he is being heard, so while he is muted it is not lit. */
export const hue = (c: CallView) => (c.state !== "listening" && c.state !== "yours" ? c.state : c.api.muted ? "standby" : "listening");
/** The least the small card shows of the conversation, and the room of the line that keeps his last answer in sight. */
const CARD = 88, KEPT = 46;
/**
 * The conversation stays on its newest line until he scrolls up; from then on it is left alone, whoever speaks, until he is
 * back at the end. `away`: he is reading above. `past`: what the agent said last is out of sight above the words.
 */
function useNewest(his: boolean) {
  const box = useRef<HTMLDivElement>(null), at = useRef({ stuck: true, top: 0, tall: 0 }), [away, setAway] = useState(false), [past, setPast] = useState(false);
  const look = () => {
    setAway(!at.current.stuck);
    box.current!.toggleAttribute("data-over", box.current!.scrollTop > 4);
  };
  const down = () => {
    const el = box.current, a = at.current;
    if (!el) return;
    // The small card is as tall as what is said now, up to its limit. While he reads back it only ever grows.
    const cur = el.querySelector<HTMLElement>(".cur"), from = [...(cur?.querySelectorAll<HTMLElement>(":scope>.m") ?? [])].find((m) => m.offsetParent) ?? cur, end = cur ? cur.offsetTop + cur.offsetHeight : 0, now = end - (from?.offsetTop ?? 0);
    // Measured against the card without the line that keeps it in sight, or that line would push itself out again.
    const last = el.querySelector<HTMLElement>("[data-last]"), gone = !!last && end - last.offsetTop - last.offsetHeight > (el.closest(".callbar") ? Math.min(el.clientHeight, Math.max(now, CARD)) : el.clientHeight) - 20;
    const tall = Math.max(CARD, now + (his && gone ? KEPT : 0));
    setPast(gone);
    if (a.stuck || tall > a.tall) el.style.setProperty("--now", `${(a.tall = tall)}px`);
    if (a.stuck) a.top = el.scrollTop = el.scrollHeight;
    look();
  };
  const onScroll = () => {
    const el = box.current!, a = at.current, up = el.scrollTop < a.top - 1;
    a.stuck = el.scrollHeight - el.scrollTop - el.clientHeight < 12 || (a.stuck && !up);
    a.top = el.scrollTop;
    look();
  };
  const toLast = () => { const el = box.current!, last = el.querySelector<HTMLElement>("[data-last]"); if (last) el.scrollTop = last.offsetTop - 12; };
  const newest = () => { at.current.stuck = true; down(); };
  // Every draw, and every time the card itself changes height (the keyboard opening).
  useLayoutEffect(() => {
    down();
    const el = box.current; if (!el) return;
    const seen = new ResizeObserver(down); seen.observe(el);
    return () => seen.disconnect();
  });
  return { box, down, onScroll, newest, toLast, away, past };
}
const spokenOf = (t: AgentVoiceTurn) => t.committedText || t.karaoke.committedText;
/** The end of what was said, for one or two lines: the last sentence, or its last words when it is a long one. */
const ending = (text: string, n = 90) => {
  const end = text.trim().split(/(?<=[.!?])\s+/).pop() ?? "";
  return end.length <= n ? end : `…${end.slice(-n).replace(/^\S*\s/, "")}`;
};
/**
 * Everything said on this call, in order, and where "now" begins: his last words and what the agent answers to them.
 * What was cut before it was heard, and a reply that came to nothing, is not in it.
 */
function conversation(turns: VoiceTurn[], live: string) {
  const said = turns.filter((t): t is UserVoiceTurn | AgentVoiceTurn => t.kind === "user" || (t.kind === "agent" && t.cutAt === undefined && (!t.settled || !!t.failed || !!spokenOf(t))));
  const going = said.findLastIndex((t) => t.kind === "agent" && !t.settled);
  // A small "mm-hm" over a reply that goes on does not end the reply.
  const end = going < 0 || said.slice(going + 1).some((t) => t.kind === "agent") ? said.length : going + 1;
  const from = live ? (going < 0 ? said.length : going) : Math.max(0, said.slice(0, end).findLastIndex((t) => t.kind === "user"));
  return { before: said.slice(0, from), now: said.slice(from) };
}
/** Something said earlier. Only plain values, so a long call does not draw all of itself again with every new word. */
const Said = memo(function Said({ mine, text, bad, image, dropped, last }: { mine: boolean; text: string; bad?: boolean; image?: string; dropped?: boolean; last?: boolean }) {
  return <div className={`${mine ? "u" : "m"}${bad ? " bad" : ""}`} dir="auto" data-last={last || undefined}>{dropped && <small>{tr("Dropped in")}</small>}{image && <img src={image} alt={tr("The picture you dropped into the call")} />}{text}</div>;
});
const said = (t: UserVoiceTurn | AgentVoiceTurn, last?: boolean) => t.kind === "user" ? <Said key={t.id} mine text={t.text} image={t.image ?? undefined} dropped={t.dropped} /> : <Said key={t.id} mine={false} text={t.failed ?? spokenOf(t)} bad={!!t.failed} last={last} />;
const LONG = 260;
/** Why nobody is heard right now, in place of the words when there are none yet and under them when there are. */
const standing = (c: CallView, live: string, name: string) =>
  c.api.hearing !== "ok" && c.state !== "ended" ? (c.api.hearing === "lost" ? tr("The line that hears you dropped. Hang up and call again.") : c.api.hearing === "gap" ? tr("A few seconds were missed. Say that again.") : tr("Getting the microphone line back."))
  : c.state === "connecting" ? tr("Connecting. Allow the microphone if you are asked.")
  : c.state === "reconnecting" ? tr("The connection dropped. Holding your call and trying again.")
  : c.state === "standby" && !live && c.captions ? tr("On standby. Nothing is acted on until you say “{0}” or tap Resume.", name) : "";
/** The call as a conversation: the agent on the left, he on the right, what is being said now large and lit, everything before it above. */
const Cap = ({ c }: { c: CallView }) => {
  const { api } = c, name = agent(c.bot).name, live = api.muted ? "" : api.provisional, note = standing(c, live, name), unheard = c.state === "reconnecting" || api.hearing !== "ok", { before, now } = conversation(api.turns, live);
  const { box, down, onScroll, newest, toLast, away, past } = useNewest(!!live || !now.some((t) => t.kind === "agent" && t.settled));
  if (!c.captions || (!live && !before.length && !now.length)) return note ? <div className="cap" role="status">{note}</div> : c.captions ? <div className="cap">{api.muted ? tr("Nothing said yet.") : tr("Go ahead. I am listening.")}</div> : null;
  const back = now.filter((t) => t.kind === "agent"), his = now.find((t) => t.kind === "user"), last = before.findLast((t): t is AgentVoiceTurn => t.kind === "agent" && !t.failed);
  const size = live ? live.length : back.length ? back.reduce((n, t) => n + (t.committedText || t.karaoke.displayText).length, 0) : (his?.text.length ?? 0);
  return (
    <div className="words">
      {/* While he speaks at length, what he is answering stays in sight. */}
      {last && past && !away && (live || !back.some((t) => t.settled)) && <button className="kept" onClick={toLast} aria-label={tr("{0} said last: {1} Go to it", name, ending(spokenOf(last)))} dir="auto">{ending(spokenOf(last))}</button>}
      <div className="cap talk" ref={box} onScroll={onScroll} tabIndex={0} role="group" aria-label={tr("What is said on this call")}>
        {before.map((t) => said(t, t === last))}
        <div className={`cur${size > LONG ? " long" : ""}${live ? " his" : ""}`}>
          {now.map((t) => t.kind === "user" || t.failed ? said(t) : <div key={t.id} className={`m${pref("ahi-follow") ? "" : " still"}`} dir="auto"><KaraokeLine state={t.karaoke} settled={t.settled} interrupted={t.interrupted} onGrow={down} /></div>)}
          {live && <div className="u" dir="auto">{live}</div>}
          {api.working && !api.waits && !live && <span className="t-meta">{trx("Working, {0}{1}", mmss(api.working.sec), api.working.steps ? `\u00a0· ${count(api.working.steps, "step")}` : "")}</span>}
          {note && !unheard && <p className="note" role="status">{note}</p>}
        </div>
      </div>
      {/* That he is not heard stays in view wherever he is reading. */}
      {note && unheard && <p className="note" role="status">{note}</p>}
      {away && <button className="tolast" onClick={newest} aria-label={tr("Go to what is being said now")}><Icon name="down" size={18} /></button>}
    </div>
  );
};
const Cb = ({ a, icon, label, on, menu }: { a: string; icon: string; label: string; on?: boolean; menu?: boolean }) => <button className={`cb${on ? " on" : ""}`} data-a={a} aria-haspopup={menu ? "dialog" : undefined} aria-pressed={menu ? undefined : !!on} aria-label={label}><Icon name={icon} size={20} /><span>{label}</span></button>;
/** The pressed button is all that says he is muted, so it is the loudest thing on the card. */
const MuteBtn = ({ c, pill }: { c: CallView; pill?: boolean }) => {
  const m = c.api.muted, icon = <Icon name={m ? "micoff" : "mic"} size={pill ? 17 : 20} />, say = m ? tr("Muted. Tap to unmute") : tr("Mute");
  return <button className={`${pill ? "ib sm" : "cb"}${m ? " mutedon" : ""}`} data-a="call-mute" aria-pressed={m} aria-label={say} title={say}>{icon}{!pill && <span>{m ? tr("Muted") : tr("Mute")}</span>}</button>;
};
const Ctls = ({ c, full }: { c: CallView; full?: boolean }) => (
  <>
    <MuteBtn c={c} />
    {c.api.toggleStandby && <Cb a="call-standby" icon="standby" label={c.api.floor === "standby" ? tr("Resume") : tr("Standby")} on={c.api.floor === "standby"} />}
    {!phone() && c.api.canShare && <Cb a="call-share" icon="screen" label={c.api.sharing ? tr("Stop sharing") : tr("Share screen")} on={c.api.sharing} />}
    {!phone() && c.api.sharing && c.api.canRecord && <Cb a="call-record" icon="rec" label={c.api.recording ? tr("Stop recording") : tr("Record")} on={!!c.api.recording} />}
    {(full || phone()) && <Cb a="call-cc" icon="cc" label={tr("Captions")} on={c.captions} />}
    <Cb a="call-more" icon="more" label={tr("More")} menu />
  </>
);
const End = () => <button className="cb end" data-a="call-end" aria-label={tr("End the call")}><Icon name="handset" size={20} /><span>{tr("End")}</span></button>;
const Flags = ({ c }: { c: CallView }) => <>{c.api.recording && <span className="tag bad"><i className="dot" />{trx("Recording {0}", mmss((Date.now() - c.api.recording.since) / 1000))}</span>}{c.api.sharing && <span className="tag petrol">{tr("Sharing your screen")}</span>}</>;
const Failed = ({ c }: { c: CallView }) => (
  <div className="cfail" role="alert"><b>{c.api.phase === "denied" ? tr("The microphone is blocked") : tr("The call did not start")}</b><p>{c.api.phase === "denied" ? tr("Allow the microphone for AHI in this device’s settings, then try again.") : (c.api.errorText ?? tr("Something went wrong starting it."))}</p><div className="card-acts"><button className="btn primary" data-a="call-retry">{tr("Try again")}</button><button className="btn quiet" data-a="call-end">{tr("Close")}</button></div></div>
);
/** How tall the words may get: a quarter of the conversation's height always stays with the messages above, so the controls and the message box never leave the screen. */
function useRoom() {
  const bar = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = bar.current!, line = el.closest<HTMLElement>(".line")!, thread = line.querySelector<HTMLElement>(".threadwrap")!;
    const fit = () => {
      const words = el.querySelector<HTMLElement>(".cap");
      if (words) el.style.setProperty("--words", `${Math.max(42, Math.floor(words.offsetHeight + thread.offsetHeight - line.offsetHeight / 4))}px`);
    };
    const ro = new ResizeObserver(fit);
    for (const x of [line, thread, el]) ro.observe(x);
    return () => ro.disconnect();
  }, []);
  return bar;
}
/** The call sits on the message box, where the talking already happens: the words, then the controls. */
export const CallBar = ({ c }: { c: CallView }) => (
  <section className="callbar" id="callbar" ref={useRoom()} aria-label={tr("Call with {0}", agent(c.bot).name)}>
    {c.state === "failed" ? <Failed c={c} /> : <>
      <div className="r1"><StateTag st={c.state} />{phone() && <time className="num">{mmss(c.api.elapsedSec)}</time>}<Flags c={c} /><span className="grow" />
        {phone() && <button className="ib sm" data-a="call-size" data-x="pill" aria-label={tr("Shrink the call")} title={tr("Shrink")}><Icon name="shrink" size={17} /></button>}<button className="ib sm" data-a="call-size" data-x="full" aria-label={tr("Open the call full size")} title={tr("Full size")}><Icon name="expand" size={17} /></button></div>
      <Cap c={c} />
      <div className="ctl"><div className="grp"><Ctls c={c} /></div><End /></div>
    </>}
  </section>
);
export const CallPill = ({ c }: { c: CallView }) => (
  <div className="callpill" id="callpill" style={{ "--pc": hue(c) === "listening" ? "var(--fill-live)" : hue(c) === "standby" ? "var(--ink-3)" : c.state === "reconnecting" || c.state === "failed" ? "var(--bad)" : "var(--gold)" } as React.CSSProperties}>
    <button className="grow" data-a="call-open" aria-label={tr("Back to the call")}><Av id={c.bot} size="s" /><span className="lv" aria-hidden="true"><i /><i /><i /></span><StateTag st={c.state} dot={false} /><time className="num">{mmss(c.api.elapsedSec)}</time></button>
    <MuteBtn c={c} pill />
    <button className="ib sm red" data-a="call-end" aria-label={tr("End the call")}><Icon name="handset" size={17} /></button>
  </div>
);
export const Stage = ({ c }: { c: CallView }) => {
  const a = agent(c.bot), hz = hue(c), share = c.api.sharing;
  return (
    <section className={`stage${share ? " sharing" : ""}`} id="stage-call" data-st={hz} role="dialog" aria-modal="true" aria-label={tr("Call with {0}", a.name)}>
      <div className="stage-top"><button className="ib" data-a="call-size" data-x="bar" aria-label={tr("Back to the conversation")}><Icon name="down" /></button><span className="rowx grow">{share && <Av id={a.id} size="s" />}<b>{a.name}</b><StateTag st={c.state} /><time className="num">{mmss(c.api.elapsedSec)}</time></span><Flags c={c} /></div>
      <div className="stage-up">{share ? <div className="share"><div className="bar2"><Icon name="screen" size={16} /><span className="grow">{trx("{0} sees what you chose to share", a.name)}</span></div><SharePreview /></div> : <Av id={a.id} size="l" st={c.state === "listening" ? "listening" : c.state === "speaking" || c.state === "thinking" ? "speaking" : ""} />}</div>
      <div className="hz-wrap"><i className="up" /><div className="horizon" data-st={hz} /></div>
      <div className="stage-down">
        <div className="bigcap">{c.state === "failed" ? <Failed c={c} /> : <Cap c={c} />}{!c.captions && c.state !== "failed" && <span className="t-meta">{tr("Captions are off.")}</span>}</div>
        {!share && c.state !== "failed" && <button className="dropbar" data-a="call-drop"><Icon name="link" size={16} />{" "}{tr("Drop a link, a note or a picture into the call")}</button>}
      </div>
      <div className="stage-ctl"><Ctls c={c} full /><End /></div>
    </section>
  );
};
/** What is really being shared, small. */
function SharePreview() {
  const v = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    void import("../lib/screenshare").then((m) => {
      const s = m.sharedStream();
      if (v.current && s) v.current.srcObject = s;
    });
  }, []);
  return <video ref={v} autoPlay muted playsInline aria-label={tr("What you are sharing")} />;
}

/* ── A finished talk, in the conversation ── */
type Talk = NonNullable<NonNullable<LocalMessage["meta"]>["voiceSession"]> & { short?: string; live?: boolean };
const KIND = { app: [tr("Call"), "handset"], phone: [tr("Phone call"), "phone"] } as const;
const kindOf = (t: { channel?: string }) => KIND[t.channel === "phone" ? "phone" : "app"];
const long = (sec: number) => (sec < 60 ? tr("{0} sec", Math.max(1, Math.round(sec))) : sec < 3600 ? tr("{0} min", Math.round(sec / 60)) : tr("{0} h {1} min", Math.floor(sec / 3600), Math.round((sec % 3600) / 60)));
/** “Phone call, 12 min”: how a talk is called where only its name fits. */
export const talkName = (t: { channel?: string; durationSec: number }) => `${kindOf(t)[0]}, ${long(t.durationSec)}`;
export function talkOf(m: LocalMessage, talk: NonNullable<NonNullable<LocalMessage["meta"]>["voiceSession"]>) {
  const t = talk as Talk, [name, icon] = kindOf(t), id = msgId(m);
  const line = t.live ? tr("Going on now") : (t.ending ?? t.short ?? count(t.turns, "turn"));
  return (
    <div className="record" id={`msg-${id}`} data-m={id} role="group" aria-label={name}>
      <Icon name={icon} size={16} /><span><b>{name}{"\u00a0· "}{long(t.durationSec)}</b>{"\u00a0· "}{line}</span>
      {<button className="ib sm" data-a="reply" data-x={id} data-k={m.bot} aria-label={tr("Reply about this {0}", name.toLowerCase())} title={tr("Reply")}><Icon name="reply" size={16} /></button>}
      <button className="btn ghost sm" data-a="talk" data-x={id} data-k={m.bot}>{tr("Transcript")}</button>
    </div>
  );
}
interface CallView2 { call: CallRecord; short: "ready" | "writing" | "failed" | "off" | "too-short" | "live" }
act.talk = async (d) => {
  const bot = d.k || S.chat, m = findMsg(d.x, d.k), t = m?.meta?.voiceSession as Talk | undefined;
  const s: Record<string, any> = { type: "talk", bot, msg: d.x, ref: t?.recordId, at: m?.timestamp };
  S.sheet = s as typeof S.sheet;
  if (s.ref) return;
  // Saved before whole records were kept: open what its card holds as a record.
  try {
    s.ref = (await post<CallView2>("/app/calls/from-message", { bot, messageId: m?.meta?.messageId ?? d.x })).call.id;
  } catch (e) {
    s.error = (e as Error).message;
  }
};
const talkUrl = (s: Record<string, any>) => s.ref && `/app/calls/${encodeURIComponent(s.ref)}`;
const Lines = ({ lines, bot }: { lines: Array<{ role: string; text: string; at?: number }>; bot: string }) => (
  <div className="tscript">{lines.map((l, i) => (
    <p key={i} dir="auto"><span className="tw"><b>{l.role === "user" ? (setup()?.user.name ?? tr("You")) : agent(bot).name}</b>{l.at ? <time className="num">{new Date(l.at).toLocaleTimeString(LOC, { hour: "numeric", minute: "2-digit", second: "2-digit" })}</time> : null}</span> {l.text}</p>
  ))}{!lines.length && <p className="t-meta">{tr("No words were kept.")}</p>}</div>
);
const Record = ({ s }: { s: Record<string, any> }) => {
  const r = use<CallView2>(talkUrl(s)), d = r.data;
  if (!d) return s.error || r.error ? <Fail sub={s.error ?? r.error} /> : <Skel n={6} />;
  const { call, short } = d;
  return <>
    <div className="card short"><span className="label">{tr("In short")}</span>
      {short === "ready" ? <p dir="auto">{call.summary?.text}</p> : short === "writing" ? <p className="t-2">{tr("Being written")}<Dots /></p> : short === "live" ? <p className="t-2">{tr("Still going on. It is written when the talk ends.")}</p> : short === "failed" ? <p className="t-2">{tr("It could not be written. The whole conversation is below.")}{" "}<button className="btn ghost sm" data-a="talk-short" data-x={s.ref}>{tr("Try again")}</button></p> : <p className="t-2">{short === "off" ? tr("Short versions are switched off on this server.") : tr("Short enough to read whole.")}</p>}
    </div>
    {call.ending && <p className="quiet-line"><Icon name="alert" size={15} /> {call.ending}</p>}
    {call.cut > 0 && <p className="quiet-line">{trx("{0} did not fit in the record.", count(call.cut, "line"))}</p>}
    {call.maybeCut && <p className="quiet-line">{tr("This one was saved before whole conversations were kept, so it may be missing some of what was said.")}</p>}
    <h2 className="label sec">{tr("The whole conversation")}{" "}<span className="n mono">{call.transcript.length}</span></h2>
    <Lines lines={call.transcript} bot={call.bot} />
  </>;
};
const head = (d: CallView2 | undefined, s: Record<string, any>) => (d ? `${kindOf(d.call)[0]}, ${day(d.call.startedAt)} ${time(d.call.startedAt)}\u00a0· ${long(d.call.durationSec)}` : s.at ? `${day(s.at)} ${time(s.at)}` : tr("Conversation"));
sheets.talk = (s) => {
  const d = use<CallView2>(talkUrl(s)).data;
  return {
    title: head(d, s), wide: true, tall: !!s.full, body: <Record s={s} />,
    foot: <><button className="btn quiet" data-a="talk-full" aria-pressed={!!s.full}><Icon name={s.full ? "shrink" : "expand"} size={16} /> {s.full ? tr("Smaller") : tr("Full page")}</button><button className="btn quiet" data-a="talk-copy" disabled={!d}><Icon name="copy" size={16} />{" "}{tr("Copy")}</button><button className="btn quiet" data-a="talk-save" disabled={!d}><Icon name="bookmark" size={16} />{" "}{tr("Save")}</button>{d && getState().voiceBots.includes(d.call.bot) && <button className="btn primary" data-a="call-start" data-x={d.call.bot}><Icon name="call" size={16} />{" "}{tr("Call back")}</button>}</>,
  };
};
act["talk-full"] = () => void (S.sheet && (S.sheet.full = !S.sheet.full));
act["talk-short"] = (d) => post(`/app/calls/${encodeURIComponent(d.x)}/short`).then(() => undefined);
act["talk-copy"] = async () => {
  const { call } = await get<CallView2>(talkUrl(S.sheet!));
  const me = setup()?.user.name ?? tr("You");
  const text = `${call.summary ? tr("In short: {0}\n\n", call.summary.text) : ""}${call.transcript.map((l) => `${l.at ? `${time(l.at)}  ` : ""}${l.role === "user" ? me : agent(call.bot).name}: ${l.text}`).join("\n")}`;
  toast((await copyText(text)) ? tr("The whole conversation is copied") : tr("This device did not allow copying."));
};
act["talk-save"] = async () => {
  const s = S.sheet!, { call } = await get<CallView2>(talkUrl(s)), { id } = await post<{ id: string }>("/app/saved", { kind: "call", bot: call.bot, id: s.ref });
  toast(tr("Saved to Library, under Saved"), () => void post("/app/saved/remove", { id }).then(() => toast(tr("Undone"))));
};
