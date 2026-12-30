/** Addresses inside words people and agents write: a web address opens with one tap, a file on this server gets a card. */
import { useEffect, useState } from "react";
import { addresses, brief, filePaths } from "../lib/addresses";
import { formatSize } from "../lib/mediaFormat";
import { clean, COPY_ICON_SVG, renderMarkdown } from "../lib/markdown";
import { onUserLeaves } from "./core";
import { Icon } from "./icons";
import { get } from "./net";
import { setup } from "./setup";
import { tr } from "./tr";

const Out = ({ href, said, whole }: { href: string; said: string; whole?: boolean }) => <a href={href} title={href} target="_blank" rel="noopener noreferrer">{whole ? said : brief(said, href)}</a>;

/** Plain words, with the addresses in them open to a tap. `whole`: every address letter for letter, where he reads what exactly will happen. */
export function Linked({ text, whole }: { text: string; whole?: boolean }) {
  const found = addresses(text);
  if (!found.length) return <>{text}</>;
  let from = 0;
  return <span className="linked" data-words="">{found.map((x) => { const before = text.slice(from, x.at); from = x.at + x.said.length; return <span key={x.at}>{before}<Out {...x} whole={whole} /></span>; })}{text.slice(from)}</span>;
}
/** Under a row that is itself a button, where a link cannot stand inside. */
export const Outs = ({ text }: { text: string }) => { const found = addresses(text); return found.length ? <span className="linked outs" data-words="">{found.map((x) => <Out key={x.at} {...x} />)}</span> : null; };

/** Written answers: the Markdown reader links full addresses by itself; here also the ones in code marks and the bare names. */
const withLinks = new Map<string, string>();
export function linkedHtml(text: string): string {
  const html = renderMarkdown(text);
  if (!addresses(text).length) return html;
  const kept = withLinks.get(html);
  if (kept) return kept;
  const doc = new DOMParser().parseFromString(html, "text/html"), walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT), spots: Text[] = [];
  while (walk.nextNode()) if (!walk.currentNode.parentElement!.closest("a")) spots.push(walk.currentNode as Text);
  for (const t of spots) for (const x of addresses(t.data).reverse()) {
    const a = doc.createElement("a"), rest = t.splitText(x.at);
    rest.splitText(x.said.length);
    a.href = x.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    rest.replaceWith(a);
    a.append(rest);
  }
  if (withLinks.size > 500) withLinks.clear();
  const out = clean(doc.body.innerHTML);
  withLinks.set(html, out);
  return out;
}

const asFile = new Map<string, string>();
/**
 * The words of a file, drawn. Whoever wrote it, nothing in it is fetched by itself, not from a site and not through an
 * address of ours: a picture or a recording from elsewhere is a link in its place, and only a picture held in the file is drawn.
 */
export function fileHtml(text: string): string {
  const html = linkedHtml(text), had = asFile.get(html);
  if (had !== undefined) return had;
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const el of doc.querySelectorAll("img, picture, video, audio, svg, input[type=image i]")) {
    if (!doc.contains(el)) continue; // went with the one around it
    if (el.localName === "svg") {
      if (el.closest("button.code-copy")) el.outerHTML = COPY_ICON_SVG;
      else el.remove();
      continue;
    }
    const inner = el.matches("img") ? el : (el.querySelector("img") ?? el), src = (inner.getAttribute("src") ?? el.querySelector("source[src]")?.getAttribute("src") ?? "").trim(), alt = inner.getAttribute("alt")?.trim() ?? "";
    if (inner.localName === "img" && /^data:image\//i.test(src)) {
      const own = doc.createElement("img");
      own.src = src;
      own.alt = alt;
      el.replaceWith(own);
      continue;
    }
    const url = /^(?:https?:)?\/\//i.test(src) && URL.canParse(src, "https://x/") ? new URL(src, "https://x/") : null, what = el.matches("video, audio") ? tr("Recording") : tr("Picture"), name = [alt, url ? tr("{0} on {1}", what, url.host) : alt ? "" : what].filter(Boolean).join(", ");
    if (!url || el.closest("a")) el.replaceWith(name, " ");
    else {
      const a = Object.assign(doc.createElement("a"), { href: url.href, target: "_blank", rel: "noopener noreferrer", title: url.href, textContent: name });
      el.replaceWith(a, " "); // two in a row stay two
    }
  }
  for (const el of doc.querySelectorAll("[src]:not(img)")) el.removeAttribute("src");
  if (asFile.size > 60) asFile.clear();
  // Styles can fetch too, so a file brings none.
  const out = clean(doc.body.innerHTML, { tags: ["style"], attr: ["style", "srcset", "poster", "background"] });
  asFile.set(html, out);
  return out;
}

/* ── A web page an agent offers ── */
/** The whole address, to be read before the tap. Nothing of the page is here: not its title, not its icon. */
export const PageCard = ({ url }: { url: string }) => <div className="file offer"><div className="rowx"><span className="ic"><Icon name="globe" /></span><span className="grow"><b>{new URL(url).host}</b><span className="t-meta">{tr("Opens when you tap")}</span></span></div><p className="addr mono" dir="ltr">{url}</p><button className="btn primary" data-a="open-url" data-x={url}>{tr("Open")}</button></div>;

/* ── Files on this server ── */
interface Here { path: string; name: string; size: number }
/** What each path turned out to be: null when it is not among the files he may open. */
const known = new Map<string, Here | null>();
onUserLeaves(() => known.clear());
export const FileCard = ({ f }: { f: Here }) => <button className="file here" data-a="file" data-x={`doc:${f.path}`}><span className="ic"><Icon name={/\.(png|jpe?g|webp|gif)$/i.test(f.name) ? "image" : /\.html?$/i.test(f.name) ? "globe" : "file"} /></span><span className="grow"><b>{f.name}</b><span className="t-meta">{formatSize(f.size)}</span></span><span className="open">{tr("Open")}</span></button>;
/** A card with Open for every page, PDF or picture named in the words, when it is one All files would show him. */
export function FileCards({ text }: { text: string }) {
  const paths = setup()?.user.owner ? filePaths(text) : [], [, drawn] = useState(0);
  useEffect(() => {
    let here = true;
    for (const p of paths) if (!known.has(p)) void get<{ file: Here | null }>(`/app/docs/at?path=${encodeURIComponent(p)}`).then((r) => { known.set(p, r.file); if (here) drawn((n) => n + 1); }, () => {});
    return () => void (here = false);
  }, [paths.join("\n")]);
  const files = [...new Map(paths.flatMap((p) => { const f = known.get(p); return f ? [[f.path, f] as const] : []; })).values()];
  return <>{files.map((f) => <FileCard key={f.path} f={f} />)}</>;
}
