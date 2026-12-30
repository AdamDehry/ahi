/**
 * Getting a page for the panel's reader. Every name is looked up here and only a public address is connected
 * to, on every redirect again, so a page can never be used to look at this server or the network around it.
 */
import { request as http, type IncomingMessage } from "node:http";
import { request as https } from "node:https";
import { lookup } from "node:dns";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { FetchRefused, checkUrl, guardedLookup, type FetchedImage } from "../search/fetch-public.js";

const MAX = 4 * 1024 * 1024, HOPS = 5, MS = 12_000;
/** Addresses on this network that may be read on purpose ("host:port", with commas); none unless it is set. */
const allowed = (u: URL) => (process.env.APP_READ_ALLOW ?? "").split(",").some((s) => s.trim() && s.trim() === `${u.hostname}:${u.port || (u.protocol === "https:" ? 443 : 80)}`);
const check = (raw: string): { url: URL; own: boolean } => {
  try {
    const u = new URL(raw);
    if (/^https?:$/.test(u.protocol) && allowed(u)) return { url: u, own: true };
  } catch { /* said below */ }
  return { url: checkUrl(raw), own: false };
};
export interface Got { url: string; mime: string; bytes: Buffer }

function once(url: URL, own: boolean, accept: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((ok, no) => {
    const req = (url.protocol === "https:" ? https : http)(url, {
      method: "GET", signal, lookup: (own ? lookup : guardedLookup) as never,
      headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36", accept, "accept-language": "en-US,en;q=0.8,he;q=0.6", "accept-encoding": "gzip, deflate, br" },
    }, ok);
    req.on("error", no);
    req.end();
  });
}
/** GET something public. Throws FetchRefused with a short reason, or the network's own error where the first address itself did not answer. `may` sees each address it is sent on to, before that is called on, and throws where it may not be. */
export async function getPublic(raw: string, accept: string, max = MAX, may?: (to: string) => void): Promise<Got> {
  const signal = AbortSignal.timeout(MS);
  let { url, own } = check(raw);
  for (let hop = 0; ; hop++) {
    const res = await once(url, own, accept, signal).catch((e: Error) => { throw hop && e.name !== "TimeoutError" ? new FetchRefused("the site it leads on to did not answer") : e; }), status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      if (hop >= HOPS) throw new FetchRefused("it sends you round in circles");
      const to = new URL(res.headers.location, url).href;
      if (url.protocol === "https:" && new URL(to).protocol === "http:") throw new FetchRefused("it leads on to an address without a lock");
      may?.(to);
      ({ url, own } = check(to));
      continue;
    }
    if (status !== 200) {
      res.destroy();
      throw new FetchRefused(status === 404 || status === 410 ? "there is no page at that address" : status === 401 || status === 403 || status === 429 ? "the site does not let it be read from here" : `the site answered with an error (${status})`);
    }
    const parts: Buffer[] = [];
    let size = 0;
    for await (const b of res) {
      parts.push(b as Buffer);
      if ((size += (b as Buffer).length) > max) {
        res.destroy();
        throw new FetchRefused("it is too big to show here");
      }
    }
    const whole = Buffer.concat(parts), how = res.headers["content-encoding"] ?? "", opts = { maxOutputLength: max * 4 };
    return { url: url.href, mime: String(res.headers["content-type"] ?? "").toLowerCase(), bytes: how === "gzip" ? gunzipSync(whole, opts) : how === "br" ? brotliDecompressSync(whole, opts) : how === "deflate" ? inflateSync(whole, opts) : whole };
  }
}
/** A picture from a public address; never an SVG, which can carry a script. */
export async function getPicture(raw: string): Promise<FetchedImage> {
  const g = await getPublic(raw, "image/avif,image/webp,image/*;q=0.8", 8 * 1024 * 1024), mime = g.mime.split(";")[0].trim();
  if (!/^image\/(jpeg|png|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/.test(mime)) throw new FetchRefused("not a picture");
  return { bytes: g.bytes, mime, url: g.url };
}
/** Its words, in the letters the page says it is written in. */
export function wordsOf(g: Got): string {
  const said = /charset=["']?([\w-]+)/.exec(g.mime)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(g.bytes.subarray(0, 2048).toString("latin1"))?.[1] ?? "utf-8";
  try {
    return new TextDecoder(said).decode(g.bytes);
  } catch {
    return g.bytes.toString("utf8");
  }
}
