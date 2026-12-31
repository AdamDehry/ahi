/** Files: adding them to a message, opening one, and everything exchanged in this conversation. */
import { useState } from "react";
import { fileHtml } from "./addresses";
import { copyText, saveFiles, shareFiles } from "../lib/messageActions";
import { formatSize, mediaUrl, thumbSrc } from "../lib/mediaFormat";
import { ATTACHMENT_CAP } from "../lib/staging";
import type { MediaRef } from "../lib/types";
import { getState } from "../store";
import { pickFiles, stage, stageHeld } from "./composer";
import { DOT, S, act, closeSheet, focus, mmss, onUserLeaves, openSheet, render, sheets, showLine, toast, when, type Dict, type Tab } from "./core";
import { Icon } from "./icons";
import { again, ask, era, get, post, reload, use } from "./net";
import { ReadyFile } from "./ready";
import { Words } from "./message";
import { Empty, Loaded, confirm } from "./parts";
import { pictureReader, readText } from "./pictures";
import { Player } from "./player";
import { agent, can, setup } from "./setup";
import { TabsBtn, openTab, tools } from "./space";
import { tr, trx } from "./tr";

export interface Item { key: string; kind: "image" | "video" | "audio" | "document" | "link"; bot: string; messageId: string | null; timestamp: string; direction: "in" | "out"; sender: string; media?: Omit<MediaRef, "path">; url?: string; title?: string; snippet?: string }
export interface Page { items: Item[]; nextCursor?: string | null; total: number }
export const iconOf = (kind: string) => ({ image: "image", video: "play", audio: "mic", voice: "mic", link: "link", folder: "folder" })[kind] ?? "file";
const kindByName = (name: string) => (/\.(png|jpe?g|webp|gif)$/i.test(name) ? "image" : /\.(mp4|m4v|mov|webm)$/i.test(name) ? "video" : /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i.test(name) ? "audio" : "file");
const metaOf = (m: { size?: number; durationSec?: number; mime?: string; originalName?: string }) => [m.originalName?.includes(".") ? m.originalName.split(".").pop()!.toUpperCase() : "", m.durationSec ? mmss(m.durationSec) : "", m.size ? formatSize(m.size) : ""].filter(Boolean).join(DOT);

/** Lists that go on: each more page is added under the first. */
const more: Record<string, Page> = {};
onUserLeaves(() => {
  for (const url of Object.keys(more)) delete more[url];
  texts.clear();
  pages.clear();
  ready.clear();
});
export function paged(url: string): { items: Item[]; next: string | null; total: number; res: ReturnType<typeof use<Page>> } {
  const res = use<Page>(url), extra = more[url];
  const items = [...(res.data?.items ?? [])];
  const seen = new Set(items.map((i) => i.key));
  for (const i of extra?.items ?? []) if (!seen.has(i.key)) items.push(i);
  return { items, next: extra ? (extra.nextCursor ?? null) : (res.data?.nextCursor ?? null), total: res.data?.total ?? 0, res };
}
act["list-more"] = async (d) => {
  const was = more[d.x], cursor = d.k!, mine = era();
  const p = await get<Page>(`${d.x}${d.x.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`);
  if (mine !== era()) return;
  more[d.x] = { ...p, items: [...(was?.items ?? []), ...p.items] };
};
export const More = ({ url, next }: { url: string; next: string | null }) => (next ? <button className="btn quiet wide" data-a="list-more" data-x={url} data-k={next}>{tr("Show older")}</button> : null);

/* ── Adding to a message ── */
const DOORS: Array<[string, string, string]> = [["photos", tr("Photos and videos on this device"), "image"], ["device", tr("Files on this device"), "folder"], ["library", tr("Your Library"), "library"]];
const recentUrl = "/app/library?tab=media&limit=60", filesUrl = "/app/library?tab=recent&limit=100";
sheets.upload = (s) => {
  const src = s.src as string, sel = s.sel as string[], all = paged(src === "library" ? filesUrl : recentUrl);
  const items = src === "library" ? all.items : all.items.filter((i) => i.kind === "image").slice(0, 24);
  const tick = (id: string) => (sel.includes(id) ? <i className="tick num">{sel.indexOf(id) + 1}</i> : null);
  return {
    title: src === "library" ? tr("Your Library") : tr("Add photos and files"), wide: true,
    body: src === "recent" ? <>
      <div className="list" id="doors">{DOORS.map(([k, l, ic]) => <button key={k} className="row" data-a="up-src" data-x={k}><Icon name={ic} size={20} /><span className="grow"><b>{l}</b></span><Icon name="chev" size={16} /></button>)}{can("allFiles") && <button className="row" data-a="up-src" data-x="all"><Icon name="server" size={20} /><span className="grow"><b>{tr("All files")}</b></span><Icon name="chev" size={16} /></button>}</div>
      {items.length > 0 && <><h3 className="label sec">{tr("Pictures already here")}</h3><div className="upgrid" id="upgrid">{items.map((i) => <button key={i.key} className="upcell" data-a="up-pick" data-x={i.media!.id} aria-pressed={sel.includes(i.media!.id)} aria-label={i.media!.originalName}><img src={thumbSrc(i.media as MediaRef)} alt="" loading="lazy" />{tick(i.media!.id)}</button>)}</div></>}
    </> : <>
      <button className="btn ghost sm" data-a="up-src" data-x="recent"><Icon name="back" size={16} />{" "}{tr("Back")}</button>
      <Loaded res={all.res}>{() => (items.length ? <div className="list" id="uplist">{items.map((i) => <button key={i.key} className="row" data-a="up-pick" data-x={i.media!.id} aria-pressed={sel.includes(i.media!.id)}><Icon name={iconOf(i.kind)} size={20} /><span className="grow"><b>{i.media!.originalName}</b><span className="t-meta">{metaOf(i.media!)}{DOT}{when(i.timestamp)}</span></span><span className="pick">{tick(i.media!.id)}</span></button>)}</div> : <Empty icon="library" title={tr("Nothing here yet")} />)}</Loaded>
      <More url={filesUrl} next={all.next} />
    </>,
    foot: <><button className="btn quiet" data-a="sheet-close">{tr("Cancel")}</button><button className="btn primary" data-a="up-add" disabled={!sel.length}>{sel.length ? tr("Add {0}", sel.length) : tr("Choose")}</button></>,
  };
};
act["up-src"] = (d) => {
  if (d.x === "photos" || d.x === "device") {
    const bot = S.chat;
    pickFiles(d.x === "photos" ? "image/*,video/*" : "", false, (f) => {
      S.sheet = null;
      void stage(bot, f);
      focus("draft");
    });
    return;
  }
  if (d.x === "all") {
    S.sheet = null;
    return void openTab("files", { path: "" });
  }
  S.sheet!.src = d.x;
};
act["up-pick"] = (d) => {
  const sel = S.sheet!.sel as string[], i = sel.indexOf(d.x);
  if (i >= 0) sel.splice(i, 1);
  else if ((S.staged[S.chat]?.length ?? 0) + sel.length >= ATTACHMENT_CAP) toast(tr("Ten is the most one message can carry."));
  else sel.push(d.x);
};
act["up-add"] = () => {
  const items = [...paged(recentUrl).items, ...paged(filesUrl).items];
  for (const id of S.sheet!.sel as string[]) {
    const i = items.find((x) => x.media?.id === id);
    if (i) hold(i.media!);
  }
  S.sheet = null;
  focus("draft");
};
const hold = (m: Omit<MediaRef, "path">, bot = S.chat) => stageHeld(bot, { id: m.id, name: m.originalName, mime: m.mime, size: m.size, preview: m.type === "image" ? thumbSrc(m as MediaRef) : undefined });

/* ── Opening one. A file from the conversation is known by its id, one from All files by its path. ── */
interface Doc { kind: "text" | "image" | "pdf" | "audio" | "video" | "none"; name: string; path: string; size: number; modified: string; version: string; text?: string; truncated?: boolean; reason?: string }
const rawUrl = (path: string) => `/app/docs/raw?path=${encodeURIComponent(path)}`, downUrl = (path: string) => `/app/docs/download?path=${encodeURIComponent(path)}`;
const heldMedia = (id: string): { m: MediaRef; bot: string; msg?: string; from?: string; at?: string } | null => {
  for (const [bot, list] of Object.entries(getState().threads)) for (const x of list) for (const m of x.mediaList ?? (x.media ? [x.media] : [])) if (m.id === id) return { m, bot, msg: x.meta?.messageId, from: x.direction === "in" ? tr("You") : agent(bot).name, at: x.timestamp };
  const i = [...paged(filesUrl).items, ...paged(recentUrl).items, ...paged(`/app/library?tab=recent&bot=${S.chat}`).items, ...paged("/app/library?tab=recent").items, ...paged("/app/library?tab=files").items, ...paged("/app/library?tab=media").items, ...paged("/app/library?tab=uploads").items].find((x) => x.media?.id === id);
  return i ? { m: i.media as MediaRef, bot: i.bot, msg: i.messageId ?? undefined, from: i.sender, at: i.timestamp } : null;
};
export function View({ m }: { m: MediaRef }) {
  const url = mediaUrl(m.id), text = /^text\/|json|csv|markdown|xml/.test(m.mime ?? "") || /\.(md|txt|csv|json|log|ts|js|py|sh|yml|yaml|html|css)$/i.test(m.originalName);
  if (m.type === "image") return <a className="vimg" href={url} target="_blank" rel="noopener" aria-label={tr("Open full size")}><img src={url} alt={m.originalName} /></a>;
  if (m.type === "video" || m.type === "audio" || m.type === "voice") return <MediaPlayer m={m} />;
  if (m.mime === "application/pdf") return <Pdf url={url} name={m.originalName} />;
  return text && (m.size ?? 0) < 1_000_000 ? <Text url={url} name={m.originalName} /> : <div className="vdoc"><Icon name="file" size={30} /><p className="t-meta">{tr("This kind of file opens in its own app. Save it to this device.")}</p></div>;
}
export const MediaPlayer = ({ m }: { m: MediaRef }) => <Player id={m.id} url={mediaUrl(m.id)} name={m.originalName} video={m.type === "video"} sec={m.durationSec} save={<button className="btn quiet" onClick={() => void saveFiles([m])}><Icon name="download" size={16} />{" "}{tr("Save")}</button>} />;
/** A phone's browser does not draw a PDF inside a page, so there it opens on its own. */
const Pdf = ({ url, name }: { url: string; name: string }) => (S.os === "android" || S.os === "ios" ? <div className="vdoc"><Icon name="file" size={30} /><a className="btn primary" href={url} target="_blank" rel="noopener">{tr("Open the pages")}</a></div> : <iframe className="vpdf" src={url} title={name} />);
const texts = new Map<string, string | null>();
function Text({ url, name }: { url: string; name: string }) {
  if (!texts.has(url)) {
    const mine = era(), keep = (t: string) => { if (mine === era()) texts.set(url, t); };
    texts.set(url, null);
    void fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(new Error("no")))).then(keep, () => keep(tr("This could not be read. Try again in a moment."))).finally(render);
  }
  return <TextBody text={texts.get(url) ?? tr("Opening…")} name={name} />;
}
const TextBody = ({ text, name }: { text: string; name: string }) => (/\.(md|markdown)$/i.test(name) ? <div className="page"><Words text={text} html={fileHtml(text)} /></div> : <pre className="page plain" data-words="" dir="auto">{text}</pre>);

/** id = a file of the conversation, or "doc:<path>". */
act.file = (d, el) => {
  // In the Files tab it opens right there, beside the conversation.
  if (el?.closest("[data-kind=files] .list")) return void Object.assign(files(), d.x.startsWith("doc:") ? { doc: d.x.slice(4), media: "" } : { media: d.x, doc: "" });
  // The ones beside it in the list it was opened from: Previous and Next walk through those.
  const ids = [...(el?.closest(".list,.fgrid,.ggrid,.picgrid")?.querySelectorAll<HTMLElement>("[data-a=file]") ?? [])].map((x) => x.dataset.x!);
  openSheet("viewer", { id: d.x, ids });
};
act["viewer-nav"] = (d) => void (S.sheet!.id = d.x);
const Nav = ({ s }: { s: Dict }) => {
  const ids = (s.ids ?? []) as string[], i = ids.indexOf(s.id);
  return ids.length > 1 && i >= 0 ? <div className="rowx vnav"><button className="ib" data-a="viewer-nav" data-x={ids[i - 1]} disabled={!i} aria-label={tr("Previous")}><Icon name="back" /></button><span className="grow t-meta num">{trx("{0} of {1}", i + 1, ids.length)}</span><button className="ib" data-a="viewer-nav" data-x={ids[i + 1]} disabled={i === ids.length - 1} aria-label={tr("Next")}><Icon name="chev" /></button></div> : null;
};
/** A file he deleted keeps its place in the message and says so. */
const gone = () => use<{ ids: string[] }>("/app/files/gone").data?.ids ?? [];
export const isGone = (id: string) => gone().includes(id);
act["file-del"] = (d) => confirm({ title: tr("Delete this file?"), body: tr("It is taken out of the Library and out of the conversation it was in. A copy is kept here for 30 days, and Undo brings it back."), yes: tr("Delete"), bad: true, run: async () => {
  await post("/app/files/delete", { id: d.x });
  const fresh = () => reload("/app/files/gone", "/app/library");
  for (const t of S.tabs) if (t.media === d.x) t.media = "";
  fresh();
  toast(tr("Deleted"), () => void post("/app/files/restore", { id: d.x }).then(() => (fresh(), toast(tr("It is back"))), (e) => toast(e.message)));
} });
sheets.viewer = (s) => {
  if (String(s.id).startsWith("doc:")) return docSheet(String(s.id).slice(4), s);
  const h = isGone(s.id) ? null : heldMedia(s.id);
  if (!h) return { title: tr("File"), body: <p className="quiet-line">{tr("This file is not here any more.")}</p> };
  return {
    title: h.m.originalName, wide: true,
    body: <><div className="viewer"><View key={h.m.id} m={h.m} /></div><Nav s={s} /><p className="t-meta">{[metaOf(h.m), h.from, h.at && when(h.at)].filter(Boolean).join(DOT)}</p></>,
    foot: <><button className="btn danger" data-a="file-del" data-x={h.m.id}><Icon name="trash" size={16} />{" "}{tr("Delete")}</button>{h.msg && <button className="btn ghost" data-a="jump" data-x={h.msg} data-k={h.bot}><Icon name="reply" size={16} />{" "}{tr("Show in chat")}</button>}<button className="btn ghost" data-a="file-beside" data-x={h.m.id}><Icon name="panel" size={16} />{" "}{tr("Beside the chat")}</button><button className="btn ghost" data-a="file-save" data-x={h.m.id}><Icon name="download" size={16} />{" "}{tr("Save")}</button><button className="btn ghost" data-a="file-share" data-x={h.m.id}><Icon name="share" size={16} />{" "}{tr("Share")}</button><button className="btn primary" data-a="file-send" data-x={h.m.id}>{trx("Send to {0}", agent(S.chat).name)}</button></>,
  };
};
act["file-save"] = (d) => { const h = heldMedia(d.x); return h ? saveFiles([h.m]) : undefined; };
act["file-share"] = (d) => { const h = heldMedia(d.x); return h ? shareFiles([h.m]) : undefined; };
act["file-send"] = (d) => {
  const h = heldMedia(d.x);
  if (!h || !hold(h.m)) return;
  S.sheet = null;
  showLine();
  focus("draft");
};
act["file-beside"] = (d) => void openTab("files", { media: d.x, path: "" });

/* ── All files: the real folders ── */
const treeUrl = (path: string) => `/app/docs/tree?path=${encodeURIComponent(path)}`;
interface Entry { path: string; name: string; kind: "folder" | "file"; hasChildren?: boolean; size?: number; modified?: string }
/** Where he is, every step a way back. `go` is the action that opens a path. */
export const Crumbs = ({ path, go, root = tr("All files") }: { path: string; go: string; root?: string }) => {
  const parts = path.split("/").filter(Boolean);
  return <nav className="crumbs" aria-label={tr("Folders above")}><button data-a={go} data-x="" aria-current={!parts.length}>{root}</button>{parts.map((p, i) => <span key={i}><Icon name="chev" size={12} /><button data-a={go} data-x={parts.slice(0, i + 1).join("/")} aria-current={i === parts.length - 1}>{p}</button></span>)}</nav>;
};
export function Folder({ path, go, find }: { path: string; go: string; find?: string }) {
  const q = (find ?? "").trim(), res = use<{ entries: Entry[]; more?: boolean }>(q ? `/app/docs/find?q=${encodeURIComponent(q)}` : treeUrl(path));
  return (
    <Loaded res={res}>{(d) => (
      <>
        {d.entries.length ? <div className="list">{d.entries.map((e) => {
          const up = e.path.split("/").slice(0, -1).join(" / ");
          const sub = [q ? up || tr("All files") : "", e.kind === "file" ? formatSize(e.size ?? 0) : "", e.modified ? when(e.modified) : ""].filter(Boolean).join(DOT);
          return <button key={e.path} className="row" data-a={e.kind === "folder" ? go : "file"} data-x={e.kind === "folder" ? e.path : `doc:${e.path}`}><Icon name={e.kind === "folder" ? "folder" : iconOf(kindByName(e.name))} size={20} /><span className="grow"><b>{e.name}</b>{sub && <span className="t-meta">{sub}</span>}</span><Icon name="chev" size={16} /></button>;
        })}</div> : <Empty icon="folder" title={q ? tr("Nothing named “{0}”", q) : tr("This folder is empty")} />}
        {d.more ? <p className="t-meta">{tr("There is more. Add a word to narrow it.")}</p> : !q && d.entries.length >= 400 ? <p className="t-meta">{tr("Only the first 400 are listed. Search finds the rest.")}</p> : null}
      </>
    )}</Loaded>
  );
}
export const docUrl = (path: string) => `/app/docs/preview?path=${encodeURIComponent(path)}`;
/**
 * A web page kept as a file, drawn as a page and walled off: nothing in it runs, it cannot see this app, and it can fetch
 * nothing from anywhere, so what is read from this server for it cannot leave through it. The pictures beside it are put in by us.
 */
interface Walled { html: string; runs: boolean; outside: boolean }
/** By path. Each reading of the file (`of`) reads its page anew; the page from before stands until that is there. */
interface Shown { of: Doc; now?: Walled | "failed" }
const pages = new Map<string, Shown>();
const PAGE_MAX = 12_000_000, WALL = "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
/** What the bytes are, whatever the name says. Anything but a picture is null. */
async function pictureType(b: Blob): Promise<string | null> {
  const head = String.fromCharCode(...new Uint8Array(await b.slice(0, 512).arrayBuffer()));
  return head.startsWith("\x89PNG\r\n\x1a\n") ? "image/png" : head.startsWith("\xff\xd8\xff") ? "image/jpeg" : /^GIF8[79]a/.test(head) ? "image/gif" : /^RIFF[^]{4}WEBP/.test(head) ? "image/webp" : /^[^]{4}ftypavi[fs]/.test(head) ? "image/avif" : /^(?:\xef\xbb\xbf)?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[^]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head) ? "image/svg+xml" : null;
}
const elsewhere = (u: string | null) => /^\s*(?:https?:)?\/\//i.test(u ?? "");
async function readPage(path: string): Promise<Walled> {
  // Read into a document of its own that is never shown: there nothing loads and nothing runs.
  const doc = new DOMParser().parseFromString(await readText(downUrl(path)), "text/html"), all = (q: string) => [...doc.querySelectorAll(q)];
  const runs = all("script").length > 0, outside = all("img[src], link[rel~=stylesheet i]").some((e) => elsewhere(e.getAttribute(e.localName === "img" ? "src" : "href")));
  for (const e of all("script, template, base, link, meta[http-equiv], iframe, frame, object, embed, portal")) e.remove();
  const here = `http://x/${path.split("/").map(encodeURIComponent).join("/")}`, got = new Map<string, Promise<string | null>>();
  const readPicture = pictureReader(), picture = async (at: string): Promise<string | null> => {
    try {
      const b = await readPicture(rawUrl(at)), type = b && await pictureType(b);
      return type && await new Promise<string>((ok, no) => { const f = new FileReader(); f.onload = () => ok(String(f.result)); f.onerror = no; f.readAsDataURL(b.slice(0, b.size, type)); });
    } catch {
      return null; // a picture that is not there stays a gap, as it would anywhere
    }
  };
  await Promise.all(all("img[src]").map(async (img) => {
    const src = img.getAttribute("src")!.trim();
    if (!src || /^[a-z][a-z0-9+.-]*:|^[/\\#]/i.test(src)) return;
    let at = "";
    try { at = decodeURIComponent(new URL(src, here).pathname.slice(1)); } catch { return; }
    if (!got.has(at) && got.size >= 60) return;
    if (!got.has(at)) got.set(at, picture(at));
    const data = await got.get(at);
    if (!data) return;
    img.closest("picture")?.querySelectorAll("source").forEach((s) => s.remove());
    img.removeAttribute("srcset");
    img.setAttribute("src", data);
  }));
  // A link in it opens in the browser, when it is to a page out there; one to a file beside it, or into this app, leads nowhere.
  for (const a of all("a, area")) {
    const to = a.getAttribute("href") ?? "";
    a.removeAttribute("ping");
    if (to.startsWith("#")) a.setAttribute("target", "_self");
    else if (!/^(?:https?:\/\/|mailto:|tel:)/i.test(to) || !URL.canParse(to) || new URL(to).origin === location.origin) a.removeAttribute("href");
    else (a.setAttribute("target", "_blank"), a.setAttribute("rel", "noopener noreferrer"));
  }
  const meta = (k: string, v: string, content: string) => { const m = doc.createElement("meta"); m.setAttribute(k, v); m.setAttribute("content", content); return m; };
  // The wall is the first thing in the page, so it stands before anything the page itself brings.
  doc.head.prepend(meta("http-equiv", "Content-Security-Policy", WALL), meta("name", "referrer", "no-referrer"));
  return { html: `<!doctype html>${doc.documentElement.outerHTML}`, runs, outside };
}
function PageView({ d }: { d: Doc }) {
  let shown = pages.get(d.path);
  if (shown?.of !== d) {
    const mine: Shown = (shown = { of: d, now: shown?.now === "failed" ? undefined : shown?.now });
    if (pages.size > 12) pages.clear();
    pages.set(d.path, mine);
    void readPage(d.path).then((v) => (mine.now = v), () => (mine.now = "failed")).finally(render);
  }
  const p = shown.now;
  if (p === "failed") return <div className="vdoc"><Icon name="file" size={30} /><p className="t-meta">{tr("This page could not be read.")}</p><button className="btn quiet" data-a="page-again" data-x={d.path}>{tr("Try again")}</button></div>;
  if (!p) return <p className="quiet-line">{tr("Opening…")}</p>;
  const off = [p.runs && tr("Its buttons and moving parts are off here."), p.outside && tr("Pictures and styles it takes from other sites are left out.")].filter(Boolean);
  return <><iframe className="vpdf" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={p.html} title={d.name} />{off.length > 0 && <p className="t-meta vnote">{trx("{0} Save it to open it in full.", off.join(" "))}</p>}</>;
}
act["page-again"] = (d) => void pages.delete(d.x);
/** Its bytes under an address that changes when the file does: the browser keeps a picture by its address, and an unchanged PDF keeps its page. */
const rawNow = (d: Doc) => `${rawUrl(d.path)}&v=${encodeURIComponent(d.version)}`;
const DocView = ({ d }: { d: Doc }) => (/\.html?$/i.test(d.name) && d.size < PAGE_MAX ? <PageView d={d} /> : d.kind === "text" ? <TextBody text={`${d.text}${d.truncated ? `\n\n${tr("… the rest is longer than what is shown here. Save the file to read all of it.")}` : ""}`} name={d.name} /> : d.kind === "image" ? <div className="vimg"><img src={rawNow(d)} alt={d.name} /></div> : d.kind === "pdf" ? <Pdf url={rawNow(d)} name={d.name} /> : d.kind === "audio" || d.kind === "video" ? <Player key={rawNow(d)} id={rawNow(d)} url={rawNow(d)} name={d.name} video={d.kind === "video"} save={<DocSave path={d.path} />} /> : <div className="vdoc"><Icon name="file" size={30} /><p className="t-meta">{d.reason}</p><DocSave path={d.path} /></div>);
const DocSave = ({ path }: { path: string }) => <a className="btn quiet" href={downUrl(path)} download={path.split("/").pop()}><Icon name="download" size={16} />{" "}{tr("Save")}</a>;
/** A file by its path. Coming on the screen, whichever way, reads it again. */
function DocBody({ path }: { path: string }) {
  useState(() => reread(path));
  return <Loaded res={use<Doc>(docUrl(path))}>{(d) => <DocView d={d} />}</Loaded>;
}
const reread = (path: string) => (again(docUrl(path)), ready.clear());
const docSheet = (path: string, s: Dict) => {
  const res = use<Doc>(docUrl(path)), name = path.split("/").pop()!;
  return {
    title: name, wide: true,
    body: <><div className="viewer"><DocBody key={path} path={path} /></div><Nav s={s} /><p className="t-meta">{[path.split("/").slice(0, -1).join(" / ") || tr("All files"), res.data && formatSize(res.data.size), res.data && tr("changed {0}", when(res.data.modified))].filter(Boolean).join(DOT)}</p></>,
    foot: <>{setup()?.user.owner && <button className="btn danger" data-a="doc-del" data-x={path}><Icon name="trash" size={16} />{" "}{tr("Delete")}</button>}<button className="btn ghost" data-a="doc-beside" data-x={path}><Icon name="panel" size={16} />{" "}{tr("Beside the chat")}</button><a className="btn ghost" href={downUrl(path)} download={name}><Icon name="download" size={16} />{" "}{tr("Save")}</a><button className="btn ghost" data-a="doc-share" data-x={path}><Icon name="share" size={16} />{" "}{tr("Share")}</button><button className="btn primary" data-a="doc-send" data-x={path}>{trx("Send to {0}", agent(S.chat).name)}</button></>,
  };
};
act["doc-beside"] = (d) => (reread(d.x), void openTab("files", { path: d.x.split("/").slice(0, -1).join("/"), doc: d.x, media: "" }));
act["doc-send"] = async (d) => {
  const { media } = await ask<{ media: Omit<MediaRef, "path"> }>("POST", "/app/docs/attach", { path: d.x });
  if (!hold(media)) return;
  S.sheet = null;
  showLine();
  focus("draft");
};
const ready = new ReadyFile();
act["doc-share"] = async (d) => {
  const mine = era(), win = S.sheet, id = win?.id, seen = use<Doc>(docUrl(d.x)).data;
  /** His window is closed or shows another file, or somebody else is signed in: this one is over, and says nothing. */
  const over = () => mine !== era() || S.sheet !== win || win?.id !== id;
  const had = ready.take(win, d.x, seen?.version);
  let f = had?.file, version = had?.version ?? "";
  // Asked of the server, not of the page: the file may have been replaced while it was open here, or while it is fetched.
  for (let n = 0; !f; n++) {
    try {
      const now = await get<Doc>(docUrl(d.x)), r = await fetch(downUrl(d.x));
      if (!r.ok) throw new Error(tr("That file could not be read."));
      const b = await r.blob(), name = d.x.split("/").pop()!, type = r.headers.get("x-type") ?? (/\.pdf$/i.test(name) ? "application/pdf" : /\.png$/i.test(name) ? "image/png" : /\.jpe?g$/i.test(name) ? "image/jpeg" : /\.(txt|md|csv)$/i.test(name) ? "text/plain" : b.type);
      if ((await get<Doc>(docUrl(d.x))).version === now.version) {
        f = new File([b], name, { type });
        version = now.version;
        if (seen && seen.version !== now.version) reload(docUrl(d.x));
      } else if (n) throw new Error(tr("That file could not be read."));
    } catch (e) {
      if (!over()) throw e;
    }
    if (over()) return;
  }
  if (!navigator.canShare?.({ files: [f] })) {
    const copied = await copyText(d.x);
    return void (over() || toast(copied ? tr("This device cannot share a file from here. Its place is copied; use Save to get the file.") : tr("This device cannot share a file from here. Use Save.")));
  }
  try {
    await navigator.share({ files: [f] });
  } catch (e) {
    if (!over() && (e as Error).name === "NotAllowedError") ready.keep(win, d.x, version, f, seen?.version), toast(tr("The file is ready. Tap Share again."));
  }
};
act["doc-del"] = (d) => openSheet("docdel", { path: d.x });
sheets.docdel = (s) => ({
  title: tr("Delete this file?"), body: <><p className="strong">{String(s.path).split("/").pop()}</p><p className="t-2">{tr("It is deleted from its folder. A copy is kept here for 30 days, and Undo brings it back.")}</p></>,
  foot: <><button className="btn quiet" data-a="file" data-x={`doc:${s.path}`}>{tr("Keep it")}</button><button className="btn danger" data-a="doc-del-yes" data-x={s.path}>{tr("Delete it")}</button></>,
});
act["doc-del-yes"] = async (d) => {
  ready.clear();
  const { id } = await ask<{ id: string }>("POST", "/app/docs/delete", { path: d.x, sure: true });
  const fresh = () => reload("/app/docs/");
  closeSheet();
  for (const t of S.tabs) if (t.doc === d.x) t.doc = "";
  fresh();
  toast(tr("Deleted"), () => void ask("POST", "/app/docs/restore", { id }).then(() => (fresh(), toast(tr("It is back"))), (e) => toast(e.message)));
};

/* ── The Files tab beside the conversation ── */
tools.files = {
  icon: "library", one: true, open: [tr("Files"), tr("Open a file beside the conversation")], fresh: () => ({ path: "", media: "", doc: "" }),
  title: (t) => (t.media ? (heldMedia(t.media)?.m.originalName ?? tr("File")) : t.doc ? String(t.doc).split("/").pop()! : tr("Files")),
  view: (t) => {
    const h = t.media ? heldMedia(t.media) : null, open = t.media || t.doc, all = can("allFiles"), list = paged("/app/library?tab=recent");
    return <>
      <div className="tbar">{open ? <button className="btn ghost sm" data-a="files-list"><Icon name="back" size={16} />{" "}{tr("Files")}</button> : <b className="tb-title">{tr("Files")}</b>}<b className="tb-title grow">{open ? tools.files.title(t) : ""}</b>{open ? <button className="ib sm" data-a="file" data-x={t.media || `doc:${t.doc}`} aria-label={tr("Save, share or send it")} title={tr("Save, share or send it")}><Icon name="more" size={18} /></button> : <button className="btn ghost sm" data-a="go" data-x="library">{tr("Library")}</button>}<TabsBtn /></div>
      <div className="space-body" id="space-body"><div className="pad">
        {open ? <div className="viewer">{t.media ? (h ? <View m={h.m} /> : <p className="quiet-line">{tr("This file is not here any more.")}</p>) : <DocBody key={t.doc} path={t.doc} />}</div>
          : <>{all && <div className="chips"><button className={`chip${t.sent ? "" : " on"}`} data-a="files-which" data-x="">{tr("All files")}</button><button className={`chip${t.sent ? " on" : ""}`} data-a="files-which" data-x="1">{tr("Sent in the chat")}</button></div>}
            {all && !t.sent ? <><Crumbs path={t.path} go="files-path" /><Folder path={t.path} go="files-path" /></> : <Loaded res={list.res}>{() => (list.items.length ? <><FileRows items={list.items} /><More url="/app/library?tab=recent" next={list.next} /></> : <Empty icon="library" title={tr("No files yet")} sub={tr("What you and the team send each other is kept here.")} />)}</Loaded>}</>}
      </div></div>
    </>;
  },
};
const files = (): Tab => S.tabs.find((t) => t.kind === "files")!;
act["files-list"] = () => void Object.assign(files(), { media: "", doc: "" });
act["files-path"] = (d) => void Object.assign(files(), { path: d.x, media: "", doc: "" });
act["files-which"] = (d) => void (files().sent = !!d.x);
export const FileRows = ({ items }: { items: Item[] }) => <div className="list" id="files">{items.map((i) => <button key={i.key} className="row" data-a={i.kind === "link" ? "open-url" : "file"} data-x={i.kind === "link" ? i.url : i.media!.id}>{i.kind === "image" && i.media ? <span className="thumb"><img src={thumbSrc(i.media as MediaRef)} alt="" loading="lazy" /></span> : <span className="thumb ic"><Icon name={iconOf(i.kind)} size={20} /></span>}<span className="grow"><b>{i.kind === "link" ? i.title : i.media!.originalName}</b><span className="t-meta">{[i.media ? metaOf(i.media) : "", i.sender, when(i.timestamp)].filter(Boolean).join(DOT)}</span></span><Icon name="chev" size={16} /></button>)}</div>;

/* ── Shared in this conversation ── */
const GKIND = [["media", tr("Pictures")], ["files", tr("Files")], ["links", tr("Links")]] as const;
tools.gallery = {
  icon: "image", one: true, fresh: () => ({ show: "media" }), title: () => tr("Shared with {0}", agent(S.chat).name),
  view: (t) => {
    const url = (k: string) => `/app/library?tab=${k}&bot=${S.chat}&limit=60`, l = paged(url(t.show));
    return <>
      <div className="tbar"><div className="seg sm">{GKIND.map(([k, w]) => <button key={k} data-a="gal-show" data-x={k} aria-selected={t.show === k}>{w}<span className="n mono">{use<Page>(url(k)).data?.total ?? ""}</span></button>)}</div><span className="grow" /><TabsBtn /></div>
      <div className="space-body" id="space-body"><div className="pad">
        <Loaded res={l.res}>{() => (!l.items.length ? <Empty icon="image" title={tr("Nothing here yet")} sub={tr("What you and {0} send each other is kept here.", agent(S.chat).name)} /> : <>
          {t.show === "media" ? <div className="ggrid" id="ggrid">{l.items.map((i) => <button key={i.key} className="gcell" data-a="file" data-x={i.media!.id} aria-label={tr("{0}, {1}. Open", i.media!.originalName, when(i.timestamp))}><img src={thumbSrc(i.media as MediaRef)} alt="" loading="lazy" />{i.kind === "video" && <Icon name="play" size={20} />}</button>)}</div>
            : <div className="list" id="glist">{l.items.map((i) => <div key={i.key} className="row"><Icon name={i.kind === "link" ? "link" : "file"} size={18} /><span className="grow"><b>{i.title ?? i.media?.originalName}</b><span className="t-meta">{[i.media ? metaOf(i.media) : i.sender, when(i.timestamp)].filter(Boolean).join(DOT)}</span></span><button className="btn ghost sm" data-a={i.url ? "open-url" : "file"} data-x={i.url ?? i.media!.id}>{tr("Open")}</button>{i.messageId && <button className="ib sm" data-a="jump" data-x={i.messageId} data-k={i.bot} aria-label={tr("Show “{0}” in the conversation", i.title ?? i.media?.originalName)} title={tr("Show in the conversation")}><Icon name="reply" size={16} /></button>}</div>)}</div>}
          <More url={url(t.show)} next={l.next} />
          <p className="t-meta">{tr("Open one to see it whole and to go back to its message.")}</p></>)}</Loaded>
      </div></div>
    </>;
  },
};
act["gal-show"] = (d) => void (S.tabs.find((t) => t.kind === "gallery")!.show = d.x);
act.gallery = () => void openTab("gallery");
/** A page on the web opens in the panel's browser when there is one, otherwise outside the app. */
act["open-url"] = (d) => void (tools.web ? openTab("web", { hist: ["start", d.x], i: 1 }) : window.open(d.x, "_blank", "noopener,noreferrer"));
