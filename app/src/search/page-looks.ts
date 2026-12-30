/**
 * What a web result looks like: the site's own small mark and the picture its page offers for sharing. A search answer
 * brings the picture for a few results only, so for the others the page is asked, through the same guard as every picture
 * here (public addresses only, checked on every hop). It is made small before it is sent, and kept in memory for a day.
 */
import type { Context } from "hono";
import { mine, PRIVATE, tagOf } from "../private-cache.js";
import sharp from "sharp";
import { decode } from "../browser/page.js";
import { goRisk } from "../browser/risk.js";
import { getPicture, getPublic, wordsOf } from "../browser/road.js";
import type { FetchedImage } from "./fetch-public.js";
import { safeHttpUrl, type WebResult } from "./providers.js";

const DAY = 86_400_000, KEEP = 300, AT_ONCE = 4, HEAD = 300_000;
const attr = (tag: string, name: string) => { const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag); return m ? decode(m[1] ?? m[2] ?? m[3] ?? "").trim() : ""; };
const whole = (href: string, base: string) => { try { return href ? safeHttpUrl(new URL(href, base).href) : null; } catch { return null; } };

/** The addresses a page gives for its mark and its picture. */
export function looksOf(html: string, url: string): { icon: string | null; image: string | null } {
  const head = html.slice(0, HEAD);
  let icon: string | null = null, image: string | null = null;
  for (const [tag] of head.matchAll(/<meta\b[^>]{1,4000}>/gi)) {
    if (!image && /^(og:image(:url|:secure_url)?|twitter:image(:src)?)$/i.test(attr(tag, "property") || attr(tag, "name"))) image = whole(attr(tag, "content"), url);
  }
  for (const [tag] of head.matchAll(/<link\b[^>]{1,4000}>/gi)) {
    const rel = attr(tag, "rel").toLowerCase();
    if (/(^|\s)(icon|apple-touch-icon)(\s|$)/.test(rel) && !/\.svg(\?|$)/i.test(attr(tag, "href"))) icon ??= whole(attr(tag, "href"), url);
  }
  return { icon, image };
}

export class PageLooks {
  private kept = new Map<string, { at: number; it: Promise<FetchedImage | null> }>();
  private pages = new Map<string, { at: number; it: Promise<{ icon: string | null; image: string | null }> }>();
  private busy = 0;
  private line: Array<() => void> = [];
  constructor(private d: { page?: typeof getPublic; picture?: typeof getPicture } = {}) {}

  /** The picture of one result, or null when there is none to show. Never throws: a result without a picture is still a result. */
  get(row: WebResult, what: "icon" | "thumb"): Promise<FetchedImage | null> {
    return this.once(this.kept, `${what} ${row.link}`, () => this.find(row, what));
  }

  private async find(row: WebResult, what: "icon" | "thumb"): Promise<FetchedImage | null> {
    const given = what === "icon" ? row.favicon : row.image, side = what === "icon" ? 64 : 320;
    return (given ? await this.small(given, side) : null) ?? (await this.asked(row.link).then((l) => { const u = what === "icon" ? l.icon : l.image; return u ? this.small(u, side) : null; }, () => null));
  }

  private asked(link: string) {
    return this.once(this.pages, link, () => this.turn(async () => {
      // Nobody asked for this visit, so it goes nowhere where going there is a deed.
      const may = (to: string) => { if (goRisk(to)) throw new Error("not for a picture"); };
      may(link);
      const g = await (this.d.page ?? getPublic)(link, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", undefined, may);
      return /html/.test(g.mime) ? looksOf(wordsOf(g), g.url) : { icon: null, image: null };
    }).catch(() => ({ icon: null, image: null })));
  }

  private small(url: string, side: number): Promise<FetchedImage | null> {
    return this.turn(async () => {
      const got = await (this.d.picture ?? getPicture)(url);
      if (/icon/.test(got.mime)) return got; // an .ico is small as it is
      const img = sharp(got.bytes, { limitInputPixels: 60_000_000 }), { width = 0, height = 0 } = await img.metadata();
      // A tracking dot or a thin line is not a picture of the page.
      if (side > 64 && Math.min(width, height) < 60) return null;
      const small = img.rotate().resize(side, side, { fit: side > 64 ? "cover" : "inside", withoutEnlargement: true });
      return side > 64 ? { url, mime: "image/jpeg", bytes: await small.flatten({ background: "#fff" }).jpeg({ quality: 78 }).toBuffer() } : { url, mime: "image/png", bytes: await small.png().toBuffer() };
    }).catch(() => null);
  }

  /** A few at a time, so one search never opens a crowd of connections. */
  private async turn<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy >= AT_ONCE) await new Promise<void>((go) => this.line.push(go));
    else this.busy++;
    try {
      return await fn();
    } finally {
      const next = this.line.shift();
      if (next) next();
      else this.busy--;
    }
  }

  private once<T>(map: Map<string, { at: number; it: Promise<T> }>, key: string, make: () => Promise<T>): Promise<T> {
    const had = map.get(key);
    if (had && Date.now() - had.at < DAY) return had.it;
    const it = make();
    map.delete(key);
    map.set(key, { at: Date.now(), it });
    if (map.size > KEEP) map.delete(map.keys().next().value!);
    return it;
  }
}

/** One for the whole server: the panel and the cards in a conversation show the same results. */
export const looks = new PageLooks();
/** The answer for one of them. Nothing to show is an empty answer, not an error. */
export const looksResponse = (c: Context, img: FetchedImage | null) => {
  if (!img) return new Response(null, { status: 204, headers: { "Cache-Control": PRIVATE } });
  const own = mine(c, tagOf(Buffer.from(img.bytes).toString("latin1")));
  return own.have ?? new Response(new Uint8Array(img.bytes), { headers: { "Content-Type": img.mime, "X-Content-Type-Options": "nosniff", ...own.headers, "Content-Security-Policy": "default-src 'none'; sandbox" } });
};
