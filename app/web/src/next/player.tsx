/**
 * A recording or a video he opened as a file: play, his place in it, the time, the speed, and full screen for a video.
 * It starts only when he taps play. One file is one player wherever it is shown, so from its window to the side panel
 * it goes on where it was; when it is shown nowhere it stops, and is there again from the same second.
 */
import { useLayoutEffect, useReducer, useRef } from "react";
import { claimPlayback } from "../lib/nowplaying";
import { mmss, onUserLeaves } from "./core";
import { Icon } from "./icons";
import { tr } from "./tr";

interface Held { el: HTMLMediaElement; /** Where it is shown; a video's picture is in the last of them. */ in: Array<{ box: HTMLElement | null; draw: () => void }>; fault: "" | "cannot" | "lost" }
const held = new Map<string, Held>();
/** Where he was in each, and how fast it went, for the next time it is opened. */
const left = new Map<string, { at: number; rate: number }>();
const SPEEDS = [1, 1.25, 1.5, 2];
onUserLeaves(() => {
  for (const h of held.values()) h.el.pause();
  held.clear();
  left.clear();
});

const said = (sec: number) => { const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60); return [h && tr("{0} hours", h), m && tr("{0} minutes", m), tr("{0} seconds", s)].filter(Boolean).join(" "); };

function hold(id: string, url: string, video: boolean, sec: number): Held {
  const was = held.get(id);
  if (was) return was;
  const el = document.createElement(video ? "video" : "audio"), h: Held = { el, in: [], fault: "" }, draw = () => h.in.forEach((x) => x.draw()), before = left.get(id);
  el.preload = video || !sec ? "metadata" : "none";
  if (el instanceof HTMLVideoElement) el.playsInline = true;
  for (const e of ["play", "pause", "ended", "timeupdate", "durationchange", "ratechange", "waiting", "playing", "seeked"]) el.addEventListener(e, draw);
  el.addEventListener("play", () => claimPlayback(el)); // one thing is heard at a time, voice notes included
  if (before) el.addEventListener("loadedmetadata", () => {
    el.currentTime = before.at < el.duration - 1 ? before.at : 0;
    el.playbackRate = before.rate;
  }, { once: true });
  el.addEventListener("error", () => {
    // A file that is there but cannot be played, or one that did not come: he can do something different about each.
    void fetch(url, { headers: { Range: "bytes=0-0" } }).then((r) => r.ok, () => false).then((there) => {
      h.fault = there ? "cannot" : "lost";
      draw();
    });
  });
  // The first picture of a video is drawn before it is played, on an iPhone too.
  el.src = video ? `${url}#t=0.001` : url;
  held.set(id, h);
  return h;
}
function letGo(id: string, h: Held): void {
  if (h.in.length || held.get(id) !== h) return;
  // Closed in its first second it starts at the start again. One that never came keeps the place it had.
  if (h.el.readyState) left.set(id, { at: h.el.currentTime > 1 ? h.el.currentTime : 0, rate: h.el.playbackRate });
  held.delete(id);
  h.el.pause();
  h.el.removeAttribute("src");
  h.el.load();
}
/** The picture goes to where he sees it now. Moving it stops it for a moment, which is not him stopping it. */
function put(h: Held): void {
  const box = h.in.findLast((x) => x.box)?.box;
  if (!box || h.el.parentNode === box) return;
  const on = !h.el.paused;
  box.prepend(h.el);
  if (on && h.el.paused) void h.el.play().catch(() => {});
}
type FullScreen = HTMLVideoElement & { webkitEnterFullscreen?: () => void };
function fill(v: FullScreen): void {
  if (!v.requestFullscreen) return v.webkitEnterFullscreen?.();
  const out = () => { if (document.fullscreenElement !== v) { v.controls = false; document.removeEventListener("fullscreenchange", out); } };
  void v.requestFullscreen().then(() => { v.controls = true; document.addEventListener("fullscreenchange", out); }, () => v.webkitEnterFullscreen?.());
}

/** `id` = the file, whichever way it was opened; `save` puts it on this device; `sec` = its length, when that is known before it is loaded. */
export function Player({ id, url, name, video = false, sec = 0, save }: { id: string; url: string; name: string; video?: boolean; sec?: number; save: React.ReactNode }) {
  const [, draw] = useReducer((n: number) => n + 1, 0), box = useRef<HTMLDivElement>(null), at = useRef<{ h: Held; me: Held["in"][number] } | null>(null);
  useLayoutEffect(() => {
    const h = hold(id, url, video, sec), me = { box: box.current, draw };
    at.current = { h, me };
    h.in.push(me);
    put(h);
    draw();
    return () => {
      h.in.splice(h.in.indexOf(me), 1);
      put(h);
      // Shown again within the same step (window to panel), it goes on; otherwise it is over.
      queueMicrotask(() => letGo(id, h));
    };
  }, [id, url, video]);
  // The place for its picture comes and goes with what is said instead of it.
  useLayoutEffect(() => {
    if (!at.current || at.current.me.box === box.current) return;
    at.current.me.box = box.current;
    put(at.current.h);
  });
  const h = at.current?.h, el = h?.el, dur = Number.isFinite(el?.duration) ? el!.duration : sec, now = el?.currentTime ?? 0, on = !!el && !el.paused, rate = el?.playbackRate ?? 1;
  const again = () => { h!.fault = ""; el!.load(); draw(); };
  if (h?.fault === "cannot") return <div className="vdoc" role="alert"><Icon name="file" size={30} /><p className="t-meta">{tr("This browser cannot play this kind of file. Save it and open it on this device.")}</p>{save}</div>;
  if (h?.fault === "lost") return <div className="vdoc" role="alert"><Icon name="alert" size={30} /><p className="t-meta">{tr("It did not load. The connection may be down, or the file is gone.")}</p><button className="btn quiet" onClick={again}>{tr("Try again")}</button></div>;
  const toggle = () => { if (!el) return; if (on) el.pause(); else void el.play().catch(() => {}); };
  const blind = video && !!el && el.readyState > 0 && !(el as HTMLVideoElement).videoWidth;
  return (
    <div className={`player${video ? " video" : ""}`} role="group" aria-label={name}>
      {video && <div className="pscreen" ref={box} onClick={toggle} />}
      {blind && <p className="t-meta">{tr("Only the sound of this one plays here. Save it to see the picture.")}</p>}
      <div className="pbar">
        <button className="play" onClick={toggle} aria-label={on ? tr("Pause") : tr("Play")}><Icon name={on ? "pause" : "play"} size={18} /></button>
        <input type="range" min={0} max={Math.max(1, dur)} step={1} value={Math.min(now, dur || 1)} disabled={!dur} style={{ "--at": `${dur ? (now / dur) * 100 : 0}%` } as React.CSSProperties} onChange={(e) => { el!.currentTime = Number(e.target.value); draw(); }} aria-label={tr("Position")} aria-valuetext={tr("{0} of {1}", said(now), said(dur))} />
        <span className="t num">{mmss(now)} / {dur ? mmss(dur) : "–:––"}</span>
        <button className="speed" onClick={() => { el!.playbackRate = SPEEDS[(SPEEDS.indexOf(rate) + 1) % SPEEDS.length]; }} aria-label={tr("Speed, {0} times", rate)}>{rate}×</button>
        {video && <button className="ib sm" onClick={() => fill(el as FullScreen)} aria-label={tr("Full screen")} title={tr("Full screen")}><Icon name="expand" size={17} /></button>}
      </div>
    </div>
  );
}
