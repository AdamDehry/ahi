/**
 * The message box. How the conversation runs is chosen inside it: who thinks, how fast, what they may do,
 * where it runs. Call and the main button never move: the main button records, sends, or stops.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { steerMessage, stopMessage } from "../lib/api";
import { primeElevenEar } from "../lib/elevenear";
import { answersFor } from "../lib/answers";
import { flushOutbox } from "../lib/outbox";
import { onStageRequest, parseSlash, runSearch, searchStatus, type SearchKind } from "../lib/search";
import { ATTACHMENT_CAP, makeStagedItem, readyMediaIds, releaseStaged, uploadStaged, type StagedItem } from "../lib/staging";
import { primeVoiceAudio } from "../lib/voicemode";
import { actions, getState, useAppState } from "../store";
import { S, act, bottom, buzz, closePop, focus, mmss, onDraft, openSheet, phone, render, showLine, toast } from "./core";
import { callView } from "./callState";
import { Icon } from "./icons";
import { aboutIcon } from "./message";
import { effortName, effortNow, usage } from "./menus";
import { Brand, link } from "./parts";
import { drawRec, recMs, recording } from "./recorder";
import { Mute } from "./linked";
import { agent, can, lead, setup, whenReady } from "./setup";
import { rtl, tr, trx } from "./tr";
import { updateWaits } from "../lib/releaseCheck";

export const answering = (bot: string) => !!getState().awaiting[bot] || Object.values(getState().streams).some((s) => s.bot === bot && !s.done);
const staged = (bot: string) => S.staged[bot] ?? [];
const setStaged = (bot: string, fn: (was: StagedItem[]) => StagedItem[]) => {
  S.staged[bot] = fn(staged(bot));
  render();
};
/** The box is a search box while this is set (Add → Search the web, or Find a picture). */
const mode = () => S.sub.find as SearchKind | undefined;

/* ── Files on a message ── */
export async function stage(bot: string, files: File[]): Promise<void> {
  const room = ATTACHMENT_CAP - staged(bot).length;
  if (files.length > room) toast(room > 0 ? tr("Ten is the most one message can carry. The first {0} are added.", room) : tr("Ten is the most one message can carry."));
  const take = files.slice(0, Math.max(0, room)), items = take.map(makeStagedItem);
  if (!items.length) return;
  setStaged(bot, (w) => [...w, ...items]);
  await Promise.all(items.map(async (it, i) => {
    const r = await uploadStaged(take[i]);
    setStaged(bot, (w) => w.map((x) => (x.localId !== it.localId ? x : r.ok ? { ...x, state: "ready", mediaId: r.mediaId } : { ...x, state: "failed", error: r.error })));
    if (!r.ok) toast(tr("{0} did not go up. {1} Remove it and add it again.", it.name, r.error === "network" ? tr("The connection dropped.") : r.error));
  }));
}
/** Something that is already on the server (a picture from a search, a file from the library). */
export function stageHeld(bot: string, m: { id: string; name: string; mime?: string; size?: number; preview?: string }): boolean {
  if (staged(bot).some((x) => x.mediaId === m.id)) return true;
  if (staged(bot).length >= ATTACHMENT_CAP) return toast(tr("Ten is the most one message can carry.")), false;
  setStaged(bot, (w) => [...w, { localId: `held-${m.id}`, name: m.name, mime: m.mime ?? "", size: m.size ?? 0, kind: m.preview ? "image" : "doc", state: "ready", mediaId: m.id }]);
  return true;
}
onStageRequest((r) => stageHeld(r.bot, { id: r.mediaId, name: r.name, mime: r.mime, size: r.size, preview: r.previewUrl }));
/** Opens the device's own picker. `camera` goes straight to the camera on a phone. */
export function pickFiles(accept: string, camera = false, then: (f: File[]) => void = (f) => void stage(S.chat, f)): void {
  const i = document.createElement("input");
  i.type = "file";
  i.multiple = !camera;
  i.accept = accept;
  if (camera) i.setAttribute("capture", "environment");
  i.style.display = "none";
  document.body.append(i);
  i.onchange = () => {
    then([...(i.files ?? [])]);
    i.remove();
  };
  i.oncancel = () => i.remove();
  i.click();
}
act.unstage = (d) => {
  const it = staged(S.chat).find((x) => x.localId === d.x);
  if (it) releaseStaged(it);
  setStaged(S.chat, (w) => w.filter((x) => x !== it));
};
act.attach = async (d) => {
  const k = d.x;
  closePop();
  if (k === "upload") return openSheet("upload", { src: "recent", sel: [] });
  if (k === "camera") return pickFiles("image/*", true);
  if (k === "web" || k === "pic") {
    if (!(await searchStatus()).enabled) return toast(tr("Search is not set up on this server."));
    S.sub.find = k === "web" ? "web" : "images";
    return focus("draft");
  }
  try {
    for (const it of await navigator.clipboard.read()) {
      const type = it.types.find((t) => t.startsWith("image/"));
      if (type) return stage(S.chat, [new File([await it.getType(type)], `${tr("Pasted picture")}.${type.split("/")[1]}`, { type })]);
      if (it.types.includes("text/plain")) {
        const bot = S.chat, had = getState().drafts[bot] ?? "";
        actions.setDraft(bot, `${had}${had && !/\s$/.test(had) ? " " : ""}${await (await it.getType("text/plain")).text()}`);
        return focus("draft");
      }
    }
    toast(tr("There is nothing copied that can go in a message."));
  } catch {
    toast(phone() ? tr("Hold your finger in the message box and choose Paste.") : tr("Click in the message box and press Ctrl or ⌘ V."));
  }
};
act["find-off"] = () => {
  delete S.sub.find;
  focus("draft");
};

/* ── Sending ── */
let warned = false;
/** What goes out is what stood there when he pressed, also when it first waits for a choice that is being set, or goes with Send anyway. What he writes meanwhile stays. */
async function send(bot: string): Promise<string | null> {
  const { drafts, abouts, answerLinks, user } = getState(), box = drafts[bot] ?? "", text = box.trim(), files = staged(bot), about = abouts[bot], answers = answersFor(answerLinks[bot] ?? [], text);
  if (!user || (!text && !files.length)) return null;
  if (files.some((f) => f.state === "reading")) return toast(tr("A file is still going up. One moment.")), null;
  if (files.some((f) => f.state === "failed")) return toast(tr("One of the files did not go up. Remove it, or add it again.")), null;
  return whenReady(`send ${bot}`, bot, () => {
    const id = actions.enqueueSend(bot, text, user, readyMediaIds(files), answers, { about, box });
    files.forEach(releaseStaged);
    S.staged[bot] = staged(bot).filter((x) => !files.some((f) => f.localId === x.localId));
    sent();
    return id;
  });
}
function sent(): void {
  flushOutbox();
  buzz(8);
  bottom();
  if (!phone()) focus("draft");
  if (getState().sendsNotKept && !warned) {
    warned = true;
    toast(tr("This device is not keeping messages. Leave the app open until this one says Sent."));
  }
}
async function find(bot: string, kind: SearchKind, q: string): Promise<void> {
  if (S.sub.finding) return;
  S.sub.finding = true;
  render();
  const was = getState().drafts[bot] ?? "", r = await runSearch(bot, kind, q);
  delete S.sub.finding;
  if (!r.ok) return toast(r.error);
  if ((getState().drafts[bot] ?? "") === was) {
    actions.setDraft(bot, "");
    delete S.sub.find;
  }
  bottom();
}
act.send = () => {
  const bot = S.chat, text = (getState().drafts[bot] ?? "").trim(), slash = parseSlash(text);
  if (text && (mode() || slash) && !staged(bot).length) return find(bot, slash?.kind ?? mode()!, slash?.q ?? text);
  return send(bot);
};
/** Change course now: the new message is handed over first, then the answer being written stops for it. */
act.steer = async () => {
  const bot = S.chat, id = await send(bot);
  if (!id) return;
  for (let i = 0; i < 100 && getState().outbox.some((e) => e.localId === id); i++) await new Promise((r) => setTimeout(r, 100));
  if (getState().outbox.some((e) => e.localId === id)) return toast(tr("Not sent yet. It goes as soon as you are connected."));
  toast((await steerMessage(bot)) ? tr("{0} is changing course.", agent(bot).name) : tr("{0} had just finished. Your message is next.", agent(bot).name));
};
act.stop = async () => {
  const bot = S.chat;
  if (!(await stopMessage(bot))) return toast(tr("It did not stop. Check the connection and try again."));
  actions.clearAwaiting(bot);
};
act["about-clear"] = () => {
  actions.setAbout(S.chat, null);
  focus("draft");
};
onDraft((bot, words, about) => {
  const had = getState().drafts[bot] ?? "";
  // His own unsent words are never thrown away by a button.
  actions.setDraft(bot, !had.trim() ? words || had : had.includes(words.trim()) ? had : `${words}${had}`);
  actions.setAbout(bot, about);
});
act.ask = (d) => {
  showLine(d.x || lead());
  focus("draft");
};
act["call-start"] = (d) => {
  const bot = d.x || S.chat;
  S.sheet = S.pop = null;
  const c = callView();
  if (c) return act["call-open"]({});
  if (!getState().voiceBots.includes(bot)) return toast(tr("{0} does not take calls.", agent(bot).name));
  if (link() !== "open") return toast(tr("A call needs the connection. Try again when you are back online."));
  if (recording()) return toast(tr("Send or delete your recording first."));
  // Inside his tap: a phone only lets sound start from one.
  primeVoiceAudio();
  primeElevenEar();
  if (S.sheet || phone()) S.phoneView = "line";
  else S.full = false;
  S.chat = bot;
  actions.startCall(bot);
  buzz(14);
};
act["ask-call"] = act["call-agent"] = (d) => act["call-start"]({ x: d.x || lead() });

/* ── The recording row ── */
function RecRow() {
  const r = recording()!, wave = useRef<HTMLCanvasElement>(null), clock = useRef<HTMLTimeElement>(null), on = r.state === "on";
  useEffect(() => {
    const draw = () => drawRec(wave.current, clock.current);
    draw();
    const t = setInterval(draw, 100);
    return () => clearInterval(t);
  }, [r]);
  return (
    <div className="cbox">
      <div className={`rec${on ? "" : " paused"}`} id="recbox">
        <button className="ib" data-a="rec-cancel" aria-label={tr("Delete the recording")} disabled={r.state === "sending"}><Icon name="trash" /></button>
        <div className="live"><i className="recdot" /><time ref={clock} className="num">{mmss(recMs(r) / 1000)}</time><canvas ref={wave} width={400} height={72} /></div>
        {(on || r.state === "paused") && <button className="ib" data-a="rec-pause" aria-label={on ? tr("Pause") : tr("Resume")}><Icon name={on ? "pause" : "mic"} /></button>}
        <button className="sendbtn" data-a="rec-send" aria-label={tr("Send the voice note")} disabled={r.state === "sending" || r.state === "starting"}><i className="plane" /></button>
      </div>
      <div className="rec-note" role="status">{r.state === "starting" ? tr("Opening the microphone") : r.state === "sending" ? tr("Saving it") : r.state === "held" ? tr("Stopped when you left the app. What you said is kept: send it or delete it") : on ? tr("Recording. You can look around the app; it keeps going") : tr("Paused. Nothing is lost")}{updateWaits() && <>. {tr("An update is waiting: it comes in when this is sent or deleted")}</>}</div>
    </div>
  );
}

/* ── The box ── */
const MAX_H = 168;
/** When its choices do not fit, the last ones fold into one "more" button, at any width and with any label. */
function fit(f: HTMLElement | null): void {
  if (!f) return;
  const w = [...f.querySelectorAll<HTMLElement>(".w")], n = f.querySelector<HTMLElement>(".n")!, say = f.querySelector(".say"), last = f.lastElementChild!;
  const over = () => { const a = last.getBoundingClientRect(), b = f.getBoundingClientRect(); return rtl ? a.left < b.left + 7.5 : a.right > b.right - 7.5; };
  w.forEach((e) => (e.hidden = false));
  n.hidden = true;
  say?.classList.remove("tight");
  if (over()) say?.classList.add("tight");
  for (let i = w.length - 1; i >= 0 && over(); i--) {
    n.hidden = false;
    w[i].hidden = true;
  }
  if (say && !n.hidden) {
    say.classList.remove("tight");
    if (over()) say.classList.add("tight");
  }
}
/** An update waits for a voice note and no recorder row is there to say so, because it is not his or it is just going. Whose it is, is not said. */
export const UpdateWaits = () => (!recording() && updateWaits() ? <p className="rec-note upd" role="status">{tr("An update is waiting")}</p> : null);
export function Composer({ dock }: { dock: ReactNode }) {
  const { drafts, abouts, voiceBots } = useAppState(), bot = S.chat, a = agent(bot), text = drafts[bot] ?? "", files = staged(bot), about = abouts[bot], r = recording();
  const area = useRef<HTMLTextAreaElement>(null), foot = useRef<HTMLDivElement>(null), set = setup();
  const has = !!text.trim() || files.length > 0, turn = answering(bot), find = mode(), inCall = callView()?.bot === bot;
  useLayoutEffect(() => {
    const t = area.current;
    if (t) {
      t.style.height = "auto";
      t.style.height = `${Math.min(t.scrollHeight, MAX_H)}px`;
      t.style.overflowY = t.scrollHeight > MAX_H ? "auto" : "hidden";
    }
    fit(foot.current);
  });
  useEffect(() => {
    if (!foot.current) return;
    const ro = new ResizeObserver(() => fit(foot.current));
    ro.observe(foot.current);
    return () => ro.disconnect();
  }, [!!r]);
  if (r && r.bot === bot) return <div className="composer" id="composer">{dock}<RecRow /></div>;
  const main: [string, string, string, ReactNode] = turn && !has ? ["stop", "stop", tr("Stop {0}", a.name), <Icon name="stop" size={18} />] : has ? ["send", "", find ? tr("Search") : tr("Send"), find ? <Icon name="search" size={20} /> : <i className="plane" />] : can("listen") ? ["rec-start", "", tr("Record a voice note"), <Icon name="mic" size={22} />] : ["send", "", tr("Send"), <i className="plane" />];
  const idle = main[0] === "rec-start", desk = !phone(), ses = a.session, pct = usage(bot).percent, places = set?.places ?? [];
  const opt = (pop: string, what: string, label: string, lead?: ReactNode) => <button key={pop} className="copt w" data-a="pop" data-x={pop} aria-haspopup="menu" aria-label={`${what}: ${label}`} title={what}>{lead}<span>{label}</span><Icon name="down" size={13} /></button>;
  const name = (list: Array<{ id: string; label: string }> | undefined, v: string) => list?.find((x) => x.id === v)?.label ?? v;
  return (
    <div className="composer" id="composer">{dock}<Mute bot={bot} />
      <div className="cbox">
        {about && <div className="replying" id="about"><Icon name={aboutIcon(about.kind)} size={15} /><span className="grow">{about.label}</span><button className="ib sm" data-a="about-clear" aria-label={about.action === "reply" && about.kind === "message" ? tr("Cancel reply") : tr("Not about “{0}” after all", about.label)}><Icon name="x" size={15} /></button></div>}
        {find && <div className="staged"><button className="chip on" data-a="find-off" aria-label={tr("Stop searching")}><Icon name={find === "web" ? "globe" : "image"} size={14} /> {S.sub.finding ? tr("Searching") : find === "web" ? tr("Searches the web") : tr("Finds pictures")} <Icon name="x" size={12} /></button></div>}
        {files.length > 0 && <div className="staged" id="staged">{files.map((f) => <button key={f.localId} className={`chip${f.state === "failed" ? " bad" : ""}`} data-a="unstage" data-x={f.localId} data-st={f.state} aria-label={tr("Remove {0}", f.name)}><Icon name={f.kind === "image" ? "image" : "file"} size={14} /> {f.name}{f.state === "reading" ? tr(" · going up") : f.state === "failed" ? tr(" · did not go up") : ""} <Icon name="x" size={12} /></button>)}</div>}
        {turn && has && !find && <div className="staged" id="steerrow"><button className="chip on" data-a="send"><Icon name="queue" size={14} />{" "}{tr("Queue for after")}</button><button className="chip" data-a="steer"><Icon name="steer" size={14} />{" "}{trx("Steer {0} now", a.name)}</button></div>}
        <textarea id="draft" ref={area} rows={desk ? 2 : 1} dir="auto" placeholder={find === "web" ? tr("What to look up") : find ? tr("A picture of") : tr("Message {0}", a.name)} aria-label={tr("Message {0}", a.name)} enterKeyHint={find ? "search" : phone() ? "enter" : "send"} value={text}
          onChange={(e) => actions.setDraft(bot, e.target.value)}
          onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); void stage(bot, f); } }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (desk || find)) { e.preventDefault(); act.send({}); render(); } }} />
        <div className="cfoot" id="cfoot" ref={foot}>
          <button className="ib" data-a="pop" data-x="attach" aria-haspopup="menu" aria-label={tr("Add a photo, a file or a search")}><Icon name="plus" /></button>
          {opt("model", tr("Model"), a.modelLabel ?? "", <Brand id={a.brain} />)}
          {ses && !!a.effort?.levels.length && opt("effort", tr("Effort"), effortName(effortNow(bot)), desk && <Icon name="idea" size={15} /> /* a phone has room for the word only */)}
          {ses && a.fast && opt("speed", tr("Speed"), name(set?.speeds, ses.speed), <Icon name="bolt" size={15} />)}
          {ses && opt("perm", tr("What {0} may do", a.name), name(set?.perms, ses.perm), <Icon name="finger" size={15} />)}
          {places.length > 1 && opt("where", tr("Where it runs"), name(places, ses.where), <Icon name={ses.where === "server" ? "server" : "laptop"} size={15} />)}
          <button className="ib n" data-a="pop" data-x="session" aria-haspopup="menu" aria-label={tr("Every choice for this conversation: model, effort, speed, permissions, where it runs, usage")} title={tr("More choices")} hidden><Icon name="more" /></button>
          <span className="grow" />
          <button className="copt use w" data-a="pop" data-x="usage" aria-haspopup="menu" aria-label={pct === null ? tr("Usage") : tr("Usage: {0} percent of this week’s plan", pct)} title={tr("Usage")}><Icon name="gauge" size={15} />{pct !== null && <span className="num">{pct}%</span>}</button>
          {phone() && !inCall && voiceBots.includes(bot) && <button className="ib" id="callbtn" data-a="call-start" aria-label={tr("Call {0}", a.name)}><Icon name="handset" /></button>}
          <button className={`sendbtn ${main[1]}${idle && desk ? " say" : ""}`} id="mainbtn" data-a={main[0]} aria-label={main[2]} title={main[2]} disabled={main[0] === "send" && !has}>{main[3]}{idle && desk && <span>{tr("Voice note")}</span>}</button>
        </div>
      </div>
      <UpdateWaits />
    </div>
  );
}
