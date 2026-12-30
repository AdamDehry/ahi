/** One message, however it came: words, a voice note, files, a card, the record of a call. */
import { memo, useLayoutEffect, useRef, useState } from "react";
import StudioCard from "../components/studio/StudioCard";
import { copyableText, copyText, filesOf, prefetchVoiceFile, saveFiles, saveVoice, shareFiles, shareText, shareVoice, voiceMediaOf, voiceNoteBase } from "../lib/messageActions";
import { formatSize, sharpenOnLoad, thumbSrc } from "../lib/mediaFormat";
import { renderStreamingMarkdown } from "../lib/markdown";
import { flushOutbox } from "../lib/outbox";
import { subscribeVoice, voiceProgress } from "../lib/nowplaying";
import type { LocalMessage, MediaRef } from "../lib/types";
import { discardVoiceNote, retryVoiceNote } from "../lib/voice-outbox";
import { actions, getState, localMessageId, type DeliveryStatus, type StreamState } from "../store";
import { FileCard, FileCards, PageCard, linkedHtml } from "./addresses";
import { RoutineAnswer } from "./routines";
import { HowIGotHere, LiveSteps } from "./steps";
import { S, act, closeSheet, focus, mmss, openSheet, phone, sheets, showLine, time, toast, type MenuItem } from "./core";
import { Icon } from "./icons";
import { era, post, reload } from "./net";
import { Av, Dots, Mi } from "./parts";
import { isHeard, makingVoice, play, playing, showsWords, speed } from "./playing";
import { Found } from "./results";
import { agent, agents, can, setup, unset, whenReady } from "./setup";
import { talkName, talkOf } from "./calls";
import { MediaPlayer, isGone } from "./files";
import { replyAside } from "./desk";
import { fromStart, said, tr, trx } from "./tr";

export type Standing = "waiting" | "choice" | "sending" | "failed" | DeliveryStatus;
const STATUS: Record<Standing, [string, string]> = { waiting: [tr("Waiting to send"), ""], choice: [tr("Waiting for you"), ""], sending: [tr("Sending"), ""], failed: [tr("Not sent"), "bad"], sent: [tr("Sent"), ""], received: [tr("has it"), "go"], answering: [tr("is answering"), "go"] };

/* ── Finding a message by its id, for every action ── */
export const msgId = (m: LocalMessage) => m.meta?.messageId ?? localMessageId(m);
/** The conversation on screen is asked first; a message in the side chat is in another one, and carries its own agent (`bot`). */
export function findMsg(id: string, bot?: string): LocalMessage | undefined {
  const { threads } = getState(), is = (m: LocalMessage) => msgId(m) === id || localMessageId(m) === id;
  if (bot) return threads[bot]?.find(is);
  return threads[S.chat]?.find(is) ?? Object.values(threads).flat().find(is);
}
const words = (m: LocalMessage) => (m.meta?.voiceSession ? talkName(m.meta.voiceSession) : m.text?.trim()) || filesOf(m).map((f) => f.originalName).join(", ") || tr("A message");
const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/* ── Written words ── */
/** Markdown, cleaned. `data-words` tells the click listener that nothing in here is a control of ours. */
export const Words = ({ text, html, id, cls = "" }: { text: string; html?: string; id?: string; cls?: string }) => <div className={`md ${cls}`} id={id} data-words="" dir="auto" dangerouslySetInnerHTML={{ __html: html ?? linkedHtml(text) }} />;

const LINES = 10;
const opened = new Set<string>();
/** What he pasted can run to hundreds of lines: a long one of his own folds to ten. */
function Mine({ id, text }: { id: string; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(opened.has(id)), [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    setLong(el.scrollHeight > (parseFloat(getComputedStyle(el).lineHeight) || 24) * (LINES + 1.5));
  }, [text]);
  return (
    <>
      <div ref={ref} className={long && !open ? "fold10" : ""}><Words text={text} /></div>
      {long && <button className="more10" aria-expanded={open} onClick={() => { open ? opened.delete(id) : opened.add(id); setOpen(!open); }}>{open ? tr("Show less") : tr("Show all of it")}</button>}
    </>
  );
}

/* ── Voice notes ── */
/** Speech comes in bursts with pauses, so the picture does too. It is drawn from the note's id, not measured. */
const waves = new Map<string, Array<[number, number]>>();
function wave(id: string): Array<[number, number]> {
  let w = waves.get(id);
  if (w) return w;
  let s = 7, run = 0, quiet = false;
  for (const ch of id) s = (s * 31 + ch.charCodeAt(0)) % 9973;
  w = Array.from({ length: 56 }, (_, i) => {
    s = (s * 73 + 17) % 9973;
    if (run <= 0) {
      quiet = !quiet && s % 3 === 0;
      run = quiet ? 1 + (s % 3) : 4 + (s % 9);
    }
    run--;
    return [i * 4, quiet ? 3 : 7 + (s % 23)] as [number, number];
  });
  waves.set(id, w);
  return w;
}
/** The voice leaves out links, code and tables, and long answers are spoken short: true when the text holds something he would not hear. */
const unsaid = (text: string, sec: number) => /https?:\/\/|```|^\s*\|.*\|\s*$|`[^`\n]{30,}`/m.test(text) || (sec > 0 && text.split(/\s+/).length > 12 + sec * 4.5);
export function VoiceNote({ media, text, msg, bot, from, writing }: { media: MediaRef; text: string; msg: string; bot: string; from: string; writing?: boolean }) {
  const [, tick] = useState(0);
  useLayoutEffect(() => subscribeVoice(() => tick((n) => n + 1)), []);
  const p = playing(), on = p?.media === media.id ? p : null, dur = media.durationSec || on?.dur || 0;
  const at = on ? voiceProgress(media.id) : 0, open = showsWords(msg), more = from !== "me" && unsaid(text, dur), fresh = from !== "me" && !isHeard(msg);
  const pct = `${(at * 100).toFixed(1)}%`, id = `g-${media.id}`;
  const start = (to?: number) => play({ media: media.id, msg, bot, from, dur }, to);
  return (
    <div className="vn" id={`vn-${msg}`}>
      <div className="vn-row">
        <button className="play" onClick={() => start()} aria-label={tr("{0} voice note, {1}", on && !on.paused ? tr("Pause") : tr("Play"), mmss(dur))}><Icon name={on && !on.paused ? "pause" : "play"} size={18} /></button>
        <div className="wave">
          <svg viewBox="0 0 224 32" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" x2="224"><stop offset={pct} stopColor="currentColor" /><stop offset={pct} stopColor="currentColor" stopOpacity=".5" /></linearGradient></defs>
            <g fill={`url(#${id})`}>{wave(media.id).map(([x, h]) => <rect key={x} x={x} y={(32 - h) / 2} width="2.4" height={h} rx="1.2" />)}</g>
          </svg>
          <input type="range" min={0} max={Math.max(1, dur)} step={1} value={Math.round(at * dur)} onChange={(e) => start(Math.min(0.999, Number(e.target.value) / Math.max(1, dur)))} aria-label={tr("Position in the voice note")} aria-valuetext={tr("{0} of {1} seconds", Math.round(at * dur), dur)} />
        </div>
        <span className="t num">{on ? `−${mmss(dur - at * dur)}` : dur ? mmss(dur) : ""}</span>{fresh && <i className="dot new" title={tr("Not played yet")} />}
        <button className="speed" data-a="vn-speed" aria-label={tr("Playback speed, {0} times", speed())}>{speed()}×</button>
        {text ? <button className="tr-toggle" data-a="words" data-x={msg} aria-expanded={open} aria-label={tr("Transcript")} title={open ? tr("Hide the transcript") : tr("Transcript")}><Icon name={open ? "up" : "down"} size={16} /></button> : null}
      </div>
      {open && text ? <Words text={text} id={`tr-${msg}`} cls={`tr read${on ? " playing" : ""}`} /> : null}
      {!text && writing ? <span className="more">{tr("Writing down your words")}<Dots /></span> : more && !open ? <button className="more" data-a="words" data-x={msg}>{tr("More in the text")}</button> : null}
    </div>
  );
}

/* ── Files ── */
const fileIcon = (m: MediaRef) => (m.type === "audio" ? "mic" : m.type === "video" ? "play" : m.type === "image" ? "image" : "file");
export function Media({ list, msg, bot, from }: { list: MediaRef[]; msg: string; bot: string; from: string }) {
  const there = list.filter((m) => !isGone(m.id)), pics = there.filter((m) => m.type === "image"), rest = there.filter((m) => m.type !== "image");
  return (
    <>
      {pics.length === 1 ? (
        <button className="pic" data-a="file" data-x={pics[0].id} data-k={msg} aria-label={tr("Open picture: {0}", pics[0].originalName)}><img src={thumbSrc(pics[0])} alt="" loading="lazy" onLoad={(e) => sharpenOnLoad(e, pics[0].id)} /></button>
      ) : pics.length > 1 ? (
        <div className="picgrid">{pics.map((p, i) => <button key={p.id} className="gcell" data-a="file" data-x={p.id} data-k={msg} aria-label={tr("Open picture {0} of {1}: {2}", i + 1, pics.length, p.originalName)}><img src={thumbSrc(p)} alt="" loading="lazy" onLoad={(e) => sharpenOnLoad(e, p.id)} /></button>)}</div>
      ) : null}
      {list.filter((m) => isGone(m.id)).map((m) => <p key={m.id} className="t-meta gonefile"><Icon name="trash" size={13} /> {trx("{0} was deleted", m.originalName)}</p>)}
      {rest.map((f) =>
        f.type === "voice" ? <VoiceNote key={f.id} media={f} text="" msg={`${msg}-${f.id}`} bot={bot} from={from} />
        : f.type === "video" || f.type === "audio" ? <div key={f.id} className={`plays${f.type === "video" ? " vid" : ""}`}><button className="pname" data-a="file" data-x={f.id} data-k={msg} aria-label={tr("Open {0}", f.originalName)}><Icon name={fileIcon(f)} size={16} /><b>{f.originalName}</b><span className="t-meta">{formatSize(f.size)}</span></button><MediaPlayer m={f} /></div>
        : <button key={f.id} className="file" data-a="file" data-x={f.id} data-k={msg}><span className="ic"><Icon name={fileIcon(f)} /></span><span style={{ minWidth: 0 }}><b>{f.originalName}</b><span className="t-meta">{[formatSize(f.size), f.durationSec ? mmss(f.durationSec) : ""].filter(Boolean).join("\u00a0· ")}</span></span></button>,
      )}
    </>
  );
}

/* ── What a message is about, or answers ── */
export const aboutIcon = (kind: string) => ({ message: "reply", build: "work", fix: "work", idea: "bolt", project: "work", routine: "routines", email: "inbox", event: "calendar", page: "globe", preview: "screen", goal: "money", file: "file", item: "review", agent: "user", start: "bolt" })[kind] ?? "link";
const Quote = ({ about }: { about: NonNullable<NonNullable<LocalMessage["meta"]>["about"]> }) =>
  about.kind === "message" ? <button className="quote" data-a="jump" data-x={about.id.split("/").slice(1).join("/")} data-k={about.id.split("/")[0]} title={tr("Show that message")}>{about.label}</button> : <span className="quote src"><Icon name={aboutIcon(about.kind)} size={13} /> {about.label}</span>;

export interface MsgProps {
  m: LocalMessage;
  joined: boolean;
  st?: Standing;
  /** Changes when something outside the message shows in it: playing, being read, the transcript open. */
  live: string;
}
export const Msg = memo(function Msg({ m, joined, st }: MsgProps) {
  const id = msgId(m), me = m.direction === "in", who = agent(m.bot).name, talk = m.meta?.voiceSession;
  if (talk) return talkOf(m, talk);
  const search = m.meta?.search, studio = m.meta?.studio;
  if (m.meta?.messageId && (search || studio)) {
    return (
      <div className="msg them" id={`msg-${id}`} data-m={id}><Av id={m.bot} /><div className="col wide">
        <div className="meta"><b>{who}</b><span>{time(m.timestamp)}</span></div>
        {search ? <Found card={search} id={m.meta.messageId!} bot={m.bot} /> : <StudioCard card={studio!} messageId={m.meta.messageId} bot={m.bot} byLabel={who} />}
      </div></div>
    );
  }
  const voice = m.media?.type === "voice" && !(m.mediaList && m.mediaList.length > 1) ? m.media : null;
  const files = voice ? [] : filesOf(m).length ? filesOf(m) : m.media ? [m.media] : [];
  const failed = st === "failed", about = m.meta?.about, ended = m.cancelled || m.meta?.turnStatus === "cancelled" ? tr("Stopped. This was not finished") : m.steered || m.meta?.turnStatus === "steered" ? tr("You changed course here") : "";
  const reading = playing()?.read && playing()!.msg === id, making = makingVoice() === id, can1 = !!m.meta?.messageId;
  const acts = failed || m.pending ? null : (
    <div className="acts">
      {can1 && <button data-a="reply" data-x={id} aria-label={tr("Reply")} title={tr("Reply")}><Icon name="reply" size={17} /></button>}
      {copyableText(m) && <button data-a="copy" data-x={id} aria-label={voice ? tr("Copy the words") : tr("Copy")} title={tr("Copy")}><Icon name="copy" size={17} /></button>}
      {!me && !voice && !m.meta?.shown && !m.meta?.page && can1 && can("speak") && m.text?.trim() ? <button data-a="read" data-x={id} className={reading ? "on" : ""} disabled={making} aria-label={reading ? tr("Stop reading") : tr("Read aloud in {0}’s voice", who)} title={tr("Read aloud in {0}’s voice", who)}><Icon name={reading ? "stop" : "speaker"} size={17} />{making ? <Dots /> : reading ? tr("Stop") : tr("Listen")}</button> : null}
      <button data-a="msg-menu" data-x={id} aria-label={tr("More")} title={tr("More")} aria-haspopup="menu"><Icon name="more" size={17} /></button>
    </div>
  );
  // A picture or a file dropped into a call has no words of its own: the server keeps its name there.
  const named = !!m.meta?.fromCall && !!m.media && (m.text === "[image]" || m.text === m.media.originalName);
  const shown = !me ? m.meta?.shown : undefined, page = !me ? m.meta?.page : undefined;
  const body = m.text?.trim() && !voice && !named && !shown && !page ? (me ? <div className="bub">{about && <Quote about={about} />}<Mine id={id} text={m.text} /></div> : <Words text={m.text} id={`rd-${id}`} cls={`text read${reading ? " playing" : ""}`} />) : null;
  // What a routine brought is that routine's card; the words it wrote under the card stand in it.
  const from = !me ? m.meta?.routine : undefined, under = from?.card ? (from.rest ? <Words text={from.rest} id={`rd-${id}`} cls={`text read${reading ? " playing" : ""}`} /> : null) : body;
  return (
    <div className={`msg ${me ? "me" : "them"}${joined ? " joined" : ""}`} id={`msg-${id}`} data-m={id}>
      {!me && (joined ? <span className="av gap" /> : <Av id={m.bot} />)}
      <div className="col">
        {joined ? acts : <div className="meta">{me ? acts : <b>{who}</b>}<span>{time(m.timestamp)}</span>{me ? null : acts}</div>}
        {me && about && !body ? <Quote about={about} /> : null}
        {files.length ? <Media list={files} msg={id} bot={m.bot} from={me ? "me" : m.bot} /> : null}
        {voice ? <VoiceNote media={voice} text={m.text?.trim() || voice.transcript || ""} msg={id} bot={m.bot} from={me ? "me" : m.bot} writing={!!m.meta?.transcribing} /> : null}
        {from ? <RoutineAnswer from={from} at={m.timestamp}>{under}</RoutineAnswer> : body}
        {shown ? <FileCard f={shown} /> : page ? <PageCard url={page.url} /> : !me && m.text ? <FileCards text={m.text} /> : null}
        {!me && m.meta?.steps && <HowIGotHere id={id} kept={m.meta.steps} />}
        {failed ? (
          <div className="vn-fail" role="alert"><Icon name="alert" size={16} /><span className="grow">{m.meta?.transcriptFailed ? tr("The words could not be written down.") : m.why ? said(m.why) : tr("Not sent. Saved on this device.")}</span><button className="btn sm" data-a="retry" data-x={id}>{tr("Retry")}</button><button className="btn ghost sm" data-a="drop-unsent" data-x={id}>{tr("Delete")}</button>{!voice && <button className="btn ghost sm" data-a="edit-unsent" data-x={id}>{tr("Edit")}</button>}</div>
        ) : st === "choice" ? (
          <div className="vn-fail" role="alert"><Icon name="alert" size={16} /><span className="grow">{trx("Not sent yet: {0}.", unset(m.bot))}</span><button className="btn sm" data-a="wish-again" data-x={m.bot}>{tr("Set it again")}</button><button className="btn ghost sm" data-a="wish-drop" data-x={m.bot}>{tr("Send anyway")}</button></div>
        ) : st ? (
          <div className={`status ${STATUS[st][1]}`} data-st={st}>{STATUS[st][1] ? `${who} ` : ""}{STATUS[st][0]}{st === "answering" || st === "sending" ? <Dots /> : st === "sent" ? <Icon name="check" size={13} /> : null}</div>
        ) : ended ? <div className="status">{ended}</div> : null}
      </div>
    </div>
  );
});

const DOING: Array<[RegExp, string]> = [[/^(Read|Grep|Glob|LS|NotebookRead)/, tr("Reading")], [/^Bash/, tr("Working in the terminal")], [/^(Edit|Write|MultiEdit|NotebookEdit)/, tr("Writing")], [/^WebSearch/, tr("Searching the web")], [/^WebFetch/, tr("Reading a page")], [/^(Task|Agent)/, tr("Handing part of it on")], [/^TodoWrite/, tr("Planning")], [/^mcp__/, tr("Using a connected app")]];
const doing = (t: string) => DOING.find(([re]) => re.test(t))?.[1] ?? tr("Working");
/** An answer as it is being written. */
export function Live({ s }: { s: StreamState }) {
  // Only the message being written now: what it said before turning to a tool is a step by then.
  const now = s.text.slice(s.messageStart).trimStart(), { stableHtml, tailHtml } = renderStreamingMarkdown(now), last = s.tools[s.tools.length - 1];
  return (
    <div className="msg them live" id={`msg-${s.streamId}`}>
      <Av id={s.bot} />
      <div className="col">
        <div className="meta"><b>{agent(s.bot).name}</b><span>{tr("now")}</span></div>
        {now.trim() ? <div className="text md" data-words="" dir="auto"><span dangerouslySetInnerHTML={{ __html: stableHtml }} /><span dangerouslySetInnerHTML={{ __html: tailHtml }} /></div> : null}
        <LiveSteps list={s.steps} of={s.streamId} writing={!!now.trim()} />
        {s.error ? <div className="status bad">{s.error}</div> : !s.done ? <div className="status go">{last && !now.trim() ? doing(last) : tr("Writing")}<Dots /></div> : null}
      </div>
    </div>
  );
}

/* ── What he can do with a message ── */
const menuFor = (m: LocalMessage): Array<MenuItem | "-"> => {
  const id = msgId(m), me = m.direction === "in", voice = voiceMediaOf(m), files = filesOf(m), text = copyableText(m), kept = !!m.meta?.messageId, here = kept;
  const out: Array<MenuItem | "-" | false> = [
    here && { icon: "reply", label: tr("Reply"), a: "reply", x: id },
    !!text && { icon: "copy", label: voice ? tr("Copy the words") : tr("Copy"), a: "copy", x: id },
    phone() && !!text && !voice && { icon: "edit", label: tr("Select some of it"), a: "select-msg", x: id },
    here && !me && !voice && !!text && can("speak") && { icon: "speaker", label: tr("Read aloud"), a: "read", x: id },
    "-",
    { icon: "share", label: voice ? tr("Share the recording") : files.length ? tr("Share the file") : tr("Share"), a: "share-msg", x: id },
    (!!voice || files.length > 0) && { icon: "download", label: tr("Save to this device"), a: "download-msg", x: id },
    kept && { icon: "bookmark", label: tr("Save to Library"), a: "save-msg", x: id },
    kept && can("ideas") && !!setup()?.user.owner && { icon: "bolt", label: tr("Make it a job"), a: "job-from", x: id },
    kept && agents().length > 1 && { icon: "sendto", label: tr("Send to an agent"), a: "sheet-sendto", x: id },
    here && "-",
    here && { icon: "trash", label: tr("Delete"), a: "del-msg", x: id, bad: true },
  ];
  return out.filter((x): x is MenuItem | "-" => !!x);
};
sheets.msgmenu = (s) => {
  const m = findMsg(s.id);
  return m ? { title: tr("Message"), body: menuFor(m).map((it, i) => (it === "-" ? <div key={i} className="sep" /> : <Mi key={i} {...it} />)) } : null;
};
act["msg-menu"] = (d, el, ev) => {
  const m = findMsg(d.x);
  if (!m) return false;
  // Made ready now, so Share still counts as part of this tap when it is pressed.
  const v = voiceMediaOf(m);
  if (v) void prefetchVoiceFile(v, voiceNoteBase(m)).catch(() => {});
  if (phone()) return openSheet("msgmenu", { id: d.x });
  const r = el!.getBoundingClientRect(), at = ev?.type === "contextmenu" ? (ev as MouseEvent) : null;
  S.menu = { x: Math.max(8, Math.min(at ? fromStart(at.clientX) : fromStart(r.left, r.right), innerWidth - 250)), y: Math.max(8, Math.min(at ? at.clientY : r.bottom + 4, innerHeight - 420)), items: menuFor(m) };
};
const shut = () => void (S.sheet = S.menu = null);
act.reply = (d) => {
  const m = findMsg(d.x);
  shut();
  if (!m?.meta?.messageId) return;
  const about = { kind: "message", id: `${m.bot}/${m.meta.messageId}`, label: short(words(m)), action: "reply" } as const;
  if (m.bot !== S.chat) return replyAside(m.bot, about);
  actions.setAbout(m.bot, about);
  document.getElementById("draft")?.focus();
};
act.copy = async (d) => {
  const m = findMsg(d.x);
  shut();
  if (m) toast((await copyText(copyableText(m))) ? (voiceMediaOf(m) ? tr("The words are copied") : tr("Copied")) : tr("This device did not allow copying."));
};
act["select-msg"] = (d) => {
  shut();
  setTimeout(() => {
    const el = document.querySelector(`#msg-${CSS.escape(d.x)} .md`);
    if (el) getSelection()?.selectAllChildren(el);
  }, 60);
};
act["share-msg"] = async (d) => {
  const m = findMsg(d.x);
  shut();
  if (!m) return;
  const v = voiceMediaOf(m), f = filesOf(m);
  if (v) return shareVoice(v, voiceNoteBase(m));
  return f.length ? shareFiles(f) : shareText(copyableText(m));
};
act["download-msg"] = async (d) => {
  const m = findMsg(d.x);
  shut();
  const v = m && voiceMediaOf(m);
  return v ? saveVoice(v, voiceNoteBase(m)) : m && saveFiles(filesOf(m));
};
act["save-msg"] = async (d) => {
  shut();
  const { id } = await post<{ id: string }>("/app/saved", { kind: "message", bot: findMsg(d.x)?.bot ?? S.chat, id: d.x });
  toast(tr("Saved to Library"), () => void post("/app/saved/remove", { id }).then(() => toast(tr("Undone"))));
};
act["job-from"] = async (d) => {
  const m = findMsg(d.x);
  shut();
  if (!m) return;
  const { idea } = await post<{ idea: { id: string } }>("/app/ideas", { text: words(m), from: `${m.direction === "in" ? "my message to" : "a message from"} ${agent(m.bot).name}` });
  reload("/app/ideas");
  toast(tr("Filed as a job. It is under Work, in Ideas."), () => void post("/app/ideas/delete", { id: idea.id }).then(() => (reload("/app/ideas"), toast(tr("Undone")))));
};
act["sheet-sendto"] = (d) => openSheet("sendto", { id: d.x });
sheets.sendto = (s) => ({ title: tr("Send to an agent"), body: <div className="list flush">{agents().filter((a) => a.id !== (findMsg(s.id)?.bot ?? S.chat)).map((a) => <button key={a.id} className="row" data-a="sendto" data-x={a.id} data-k={s.id}><Av id={a.id} size="l" /><span className="grow"><b>{a.name}</b><span className="t-meta">{a.role}</span></span><Icon name="sendto" size={16} /></button>)}</div> });
act.sendto = (d) => {
  const m = findMsg(d.k), user = getState().user;
  closeSheet();
  if (!m || !user) return;
  return whenReady(`sendto ${d.x} ${d.k}`, d.x, () => {
    actions.enqueueSend(d.x, m.direction === "in" ? tr("From my conversation with {0}: {1}", agent(m.bot).name, words(m)) : tr("{0} wrote this to me: {1}", agent(m.bot).name, words(m)), user, filesOf(m).map((f) => f.id), [], { about: { kind: "message", id: `${m.bot}/${m.meta?.messageId}`, label: short(words(m)), action: "reply" } });
    flushOutbox();
    toast(tr("Sent to {0}", agent(d.x).name));
  });
};
act["del-msg"] = async (d) => {
  const bot = findMsg(d.x)?.bot ?? S.chat, mine = era();
  shut();
  await post("/app/messages/delete", { bot, id: d.x });
  actions.dropMessage(bot, d.x);
  toast(tr("Deleted"), () => void post("/app/messages/restore", { bot, id: d.x }).then((r) => mine === era() && (actions.mergeMessages([r.message]), toast(tr("Undone"))), (e) => toast(e.message)));
};
act.retry = (d) => {
  const m = findMsg(d.x) ?? null, id = m ? localMessageId(m) : d.x;
  const voice = id.startsWith("voice-"), bot = m?.bot ?? (voice ? getState().voiceOutbox.find((v) => v.id === id)?.bot : undefined) ?? S.chat;
  return whenReady(`retry ${id}`, bot, () => {
    if (voice) return retryVoiceNote(id);
    actions.retrySend(bot, id);
    flushOutbox();
  });
};
/** Its words go back in the box, before what is there now, to be sent another way. */
act["edit-unsent"] = (d) => {
  const m = findMsg(d.x), bot = m?.bot ?? S.chat, words = m?.text ?? "", now = getState().drafts[bot] ?? "";
  if (!m) return;
  actions.setDraft(bot, now.trim() ? `${words}\n\n${now}` : words);
  if (getState().outbox.find((e) => e.localId === localMessageId(m))?.attachmentIds?.length) toast(tr("Attach its files again, then send."));
  actions.dropUnsent(bot, localMessageId(m));
  showLine(bot);
  focus("draft");
};
act["drop-unsent"] = (d) => {
  const m = findMsg(d.x), id = m ? localMessageId(m) : d.x, voice = id.startsWith("voice-");
  if (voice && S.sub[`sure-${id}`] !== true) {
    S.sub[`sure-${id}`] = true;
    return toast(tr("This recording exists only on this device. Tap Delete again to remove it."));
  }
  if (voice) return discardVoiceNote(id);
  actions.dropUnsent(m?.bot ?? S.chat, id);
};
