/**
 * A web page as something to read: its title, words, links and pictures, and nothing that runs. The page is
 * taken apart here, on the server, so the app never holds a stranger's markup.
 */
export interface Span { x: string; h?: string; b?: 1; i?: 1; c?: 1 }
export type Block =
  | { t: "h"; l: number; s: Span[] } | { t: "p" | "quote"; s: Span[] } | { t: "li"; s: Span[]; n?: number }
  | { t: "pre"; x: string } | { t: "img"; src: string; alt: string } | { t: "tr"; c: Span[][]; head?: 1 };
export interface Page { url: string; title: string; site: string; blocks: Block[]; /** Too little to read: the page draws itself with scripts, or wants a sign-in. */ thin: boolean; cut: boolean }

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™", deg: "°", euro: "€", pound: "£", cent: "¢", times: "×", divide: "÷", frac12: "½", frac14: "¼", frac34: "¾", eacute: "é", egrave: "è", aacute: "á", agrave: "à", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä", shy: "", zwnj: "", zwj: "", ensp: " ", emsp: " ", thinsp: " ", rarr: "→", larr: "←", check: "✓" };
export const decode = (s: string): string => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,8});?/gi, (all, e: string) => {
  if (e[0] !== "#") return NAMED[e] ?? NAMED[e.toLowerCase()] ?? all;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 31 && n <= 0x10ffff && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : " ";
});

const SKIP = new Set(["script", "style", "noscript", "template", "svg", "math", "iframe", "object", "canvas", "select", "button", "dialog", "head", "video", "audio"]);
const AROUND = new Set(["nav", "header", "footer", "aside", "form", "menu"]);
const VOID = new Set(["br", "img", "hr", "input", "meta", "link", "source", "wbr", "area", "base", "col", "embed", "track", "param"]);
const BLOCK = /^(p|div|section|article|main|ul|ol|li|h[1-6]|blockquote|pre|table|thead|tbody|tfoot|tr|td|th|dl|dt|dd|figure|figcaption|address|details|summary|body|html|hr|nav|header|footer|aside|form|menu|fieldset|center)$/;
const MAX_BLOCKS = 600, MAX_TEXT = 200_000, TOKENS = 200_000;

type Tok = { tag: string; close: boolean; at: string } | string;
/** Tags and words, in order. What is inside a script, a style and the like is passed over whole. */
function* tokens(html: string): Generator<Tok> {
  const re = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  let from = 0, n = 0;
  for (let m = re.exec(html); m && n++ < TOKENS; m = re.exec(html)) {
    if (m.index > from) yield html.slice(from, m.index);
    from = re.lastIndex;
    if (!m[2]) continue;
    const tag = m[2].toLowerCase(), close = m[1] === "/";
    if (!close && (tag === "script" || tag === "style" || tag === "textarea" || tag === "title")) {
      const end = html.toLowerCase().indexOf(`</${tag}`, from), stop = end < 0 ? html.length : end;
      if (tag === "title") yield { tag: "title", close: false, at: html.slice(from, stop) };
      const gt = html.indexOf(">", stop);
      re.lastIndex = from = gt < 0 ? html.length : gt + 1;
      continue;
    }
    yield { tag, close, at: m[3] };
  }
  if (from < html.length && n < TOKENS) yield html.slice(from);
}
const attr = (at: string, name: string): string => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(at);
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? "").trim() : "";
};
const hidden = (at: string) => /(?:^|\s)hidden(?=\s|$|=)/i.test(at) || /aria-hidden\s*=\s*["']?true/i.test(at) || /display\s*:\s*none/i.test(at);

export function readPage(html: string, url: string): Page {
  const meta = { title: "", og: "", site: "" };
  let base = url, blocks: Block[] = [], line: Span[] = [], size = 0, cut = false;
  /** Where each block came from: inside the page's own article, or in what surrounds it. */
  let from: Array<{ art: boolean; around: boolean }> = [];
  const open: Array<{ tag: string; skip?: boolean }> = [], lists: Array<{ n: number | null }> = [];
  let art = 0, around = 0, skip = 0, link = "", bold = 0, ital = 0, code = 0, pre: string | null = null, row: { c: Span[][]; head: boolean } | null = null;
  const abs = (u: string): string => {
    if (!u) return "";
    try {
      const v = new URL(u, base);
      return !/^https?:$/.test(v.protocol) ? "" : v.href;
    } catch {
      return "";
    }
  };
  const push = (b: Block) => {
    if (blocks.length >= MAX_BLOCKS || size > MAX_TEXT) return void (cut = true);
    blocks.push(b);
    from.push({ art: art > 0, around: around > 0 });
  };
  const tidy = (s: Span[]): Span[] => {
    const out: Span[] = [];
    for (const x of s) {
      const last = out.at(-1), text = x.x.replace(/[ \t\r\n\f]+/g, " ");
      if (last && last.h === x.h && last.b === x.b && last.i === x.i && last.c === x.c) last.x += text;
      else out.push({ ...x, x: text });
    }
    for (let i = 1; i < out.length; i++) if (/[ \n]$/.test(out[i - 1].x)) out[i].x = out[i].x.replace(/^ /, "");
    if (out[0]) out[0].x = out[0].x.trimStart();
    if (out.at(-1)) out.at(-1)!.x = out.at(-1)!.x.trimEnd();
    return out.filter((x) => x.x);
  };
  const flush = () => {
    const s = tidy(line);
    line = [];
    if (!s.some((x) => x.x.trim())) return;
    size += s.reduce((n, x) => n + x.x.length, 0);
    if (row) return void row.c.at(-1)?.push(...(row.c.at(-1)!.length ? [{ x: " " }] : []), ...s);
    const h = [...open].reverse().find((o) => /^h[1-6]$/.test(o.tag)), li = open.some((o) => o.tag === "li"), list = lists.at(-1);
    if (h) push({ t: "h", l: Number(h.tag[1]), s });
    else if (li) push({ t: "li", s, ...(list?.n ? { n: list.n } : {}) });
    else push({ t: open.some((o) => o.tag === "blockquote") ? "quote" : "p", s });
  };
  /** Close the innermost one; its words are filed while it still counts as open. */
  const shut = () => {
    leave(open.at(-1)!);
    open.pop();
  };
  const leave = (o: { tag: string; skip?: boolean }) => {
    if (o.skip) skip--;
    if (skip) return;
    if (BLOCK.test(o.tag) && o.tag !== "pre") flush();
    if (o.tag === "article" || o.tag === "main") art--;
    else if (AROUND.has(o.tag)) around--;
    else if (o.tag === "a") link = "";
    else if (o.tag === "b" || o.tag === "strong") bold--;
    else if (o.tag === "i" || o.tag === "em") ital--;
    else if (o.tag === "code") code--;
    else if (o.tag === "ul" || o.tag === "ol") lists.pop();
    else if (o.tag === "pre") {
      if (pre?.trim()) push({ t: "pre", x: pre.replace(/\n+$/, "").slice(0, 20_000) });
      pre = null;
    } else if (o.tag === "tr" && row) {
      const r = row;
      row = null;
      if (r.c.some((c) => c.length)) push({ t: "tr", c: r.c, ...(r.head ? { head: 1 as const } : {}) });
    }
  };

  for (const t of tokens(html)) {
    if (typeof t === "string") {
      if (skip) continue;
      const x = decode(t);
      if (pre !== null) pre += x;
      else line.push({ x, ...(link ? { h: link } : {}), ...(bold ? { b: 1 as const } : {}), ...(ital ? { i: 1 as const } : {}), ...(code ? { c: 1 as const } : {}) });
      continue;
    }
    const { tag, close, at } = t;
    if (tag === "title") {
      meta.title ||= decode(at.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
      continue;
    }
    if (tag === "meta") {
      const k = (attr(at, "property") || attr(at, "name")).toLowerCase();
      if (k === "og:title") meta.og ||= attr(at, "content");
      else if (k === "og:site_name") meta.site ||= attr(at, "content");
      continue;
    }
    if (tag === "base" && !close) {
      base = abs(attr(at, "href")) || base;
      continue;
    }
    if (close) {
      const i = open.map((o) => o.tag).lastIndexOf(tag);
      if (i >= 0) while (open.length > i) shut();
      continue;
    }
    if (VOID.has(tag)) {
      if (skip) continue;
      if (tag === "br") pre !== null ? (pre += "\n") : line.push({ x: "\n" }), pre === null && !row && flush();
      else if (tag === "hr") flush();
      else if (tag === "img") {
        const src = abs(attr(at, "src")) || abs(attr(at, "data-src")), w = Number(attr(at, "width")), h = Number(attr(at, "height"));
        // Icons and counters are not pictures to look at.
        if (src && !row && !(w && w < 64) && !(h && h < 64) && !/\.svg(\?|$)/i.test(src) && !hidden(at)) {
          flush();
          push({ t: "img", src, alt: attr(at, "alt").slice(0, 300) });
        }
      }
      continue;
    }
    // A new block closes an open paragraph; a new item, row or cell closes the one before it.
    if (BLOCK.test(tag) && open.at(-1)?.tag === "p") shut();
    const twin = tag === "li" ? /^li$/ : tag === "tr" ? /^(tr|td|th)$/ : tag === "td" || tag === "th" ? /^(td|th)$/ : tag === "dt" || tag === "dd" ? /^(dt|dd)$/ : tag === "a" ? /^a$/ : null;
    if (twin) while (open.length && twin.test(open.at(-1)!.tag)) shut();
    const off = SKIP.has(tag) || hidden(at);
    if (!skip && BLOCK.test(tag)) flush();
    open.push({ tag, ...(off ? { skip: true } : {}) });
    if (off) skip++;
    if (skip) continue;
    if (tag === "article" || tag === "main") art++;
    else if (AROUND.has(tag)) around++;
    else if (tag === "a") link = /^(#|javascript:)/i.test(attr(at, "href")) ? "" : abs(attr(at, "href"));
    else if (tag === "b" || tag === "strong") bold++;
    else if (tag === "i" || tag === "em") ital++;
    else if (tag === "code") code++;
    else if (tag === "ul") lists.push({ n: null });
    else if (tag === "ol") lists.push({ n: 0 });
    else if (tag === "li" && lists.at(-1)?.n !== null && lists.length) lists.at(-1)!.n!++;
    else if (tag === "pre") pre = "";
    else if (tag === "tr") row = { c: [], head: false };
    else if ((tag === "td" || tag === "th") && row) {
      row.c.push([]);
      if (tag === "th" && row.c.length === 1) row.head = true;
    }
  }
  while (open.length) shut();
  flush();

  // The article when the page marks one that holds the words; otherwise all of it, without its menus where that leaves enough.
  const words = (keep: (f: { art: boolean; around: boolean }) => boolean) => blocks.reduce((n, b, i) => n + (keep(from[i]) ? plainOf(b).length : 0), 0), all = words(() => true);
  const pick = [(f: { art: boolean; around: boolean }) => f.art && !f.around, (f: { art: boolean; around: boolean }) => !f.around].find((k) => words(k) >= Math.max(200, all * 0.25));
  if (pick) blocks = blocks.filter((_b, i) => pick(from[i]));
  const host = new URL(url).hostname.replace(/^www\./, ""), named = (meta.og || meta.title || (blocks.find((b) => b.t === "h") as { s: Span[] } | undefined)?.s.map((x) => x.x).join("") || host).slice(0, 300);
  // "The headline | The site": the site stands above it already.
  const tail = /^(.{3,}) [|–—·-] ([^|–—·]+)$/.exec(named), title = tail && meta.site && tail[2].trim().toLowerCase() === meta.site.toLowerCase() ? tail[1] : named;
  // Its headline stands above the page already.
  const first = blocks.findIndex((b) => b.t === "h");
  if (first >= 0 && first < 3 && title.startsWith(plainOf(blocks[first]))) blocks.splice(first, 1);
  return { url, title, site: meta.site.slice(0, 80) || host, blocks, thin: blocks.reduce((n, b) => n + plainOf(b).length, 0) < 120 && !blocks.some((b) => b.t === "img"), cut };
}
const plainOf = (b: Block): string => (b.t === "pre" ? b.x : b.t === "img" ? "" : b.t === "tr" ? b.c.map((c) => c.map((x) => x.x).join("")).join(" | ") : b.s.map((x) => x.x).join(""));

/** The page's links in order, each once: the numbers an agent picks from, and the ones the app marks. */
export function linksOf(p: Page): Array<{ url: string; label: string }> {
  const out = new Map<string, string>();
  for (const b of p.blocks) for (const s of b.t === "tr" ? b.c.flat() : "s" in b ? b.s : []) if (s.h && s.x.trim() && !out.has(s.h)) out.set(s.h, s.x.trim().slice(0, 120));
  return [...out].slice(0, 150).map(([url, label]) => ({ url, label }));
}
/** The page as plain words, for an agent. */
export function textOf(p: Page, max = 12_000): string {
  const at = new Map(linksOf(p).map((l, i) => [l.url, i + 1])), run = (s: Span[]) => s.map((x) => (x.h && at.has(x.h) ? `${x.x} [${at.get(x.h)}]` : x.x)).join("");
  const text = p.blocks.map((b) => (b.t === "h" ? `\n## ${run(b.s)}` : b.t === "li" ? `${b.n ? `${b.n}.` : "-"} ${run(b.s)}` : b.t === "quote" ? `> ${run(b.s)}` : b.t === "pre" ? b.x : b.t === "img" ? `(picture${b.alt ? `: ${b.alt}` : ""})` : b.t === "tr" ? b.c.map(run).join(" | ") : run(b.s))).join("\n");
  return text.length > max ? `${text.slice(0, max)}\n[the rest is cut here; scroll or open it to read on]` : text;
}
