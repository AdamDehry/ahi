/**
 * Finding anything of his, and looking something up on the web, without putting a card in a conversation.
 *
 *   GET  /app/find?q=                 messages, calls, work, ideas, routines, the calendar, files he sent or was sent
 *   GET  /app/find/web?q=&kind=       results from the web, or pictures (the search service's own limits and cache)
 *   GET  /app/find/img?q=&i=&v=       a picture of that answer; it takes no address, only its place in the list
 *   GET  /app/find/look?q=&i=&v=      the mark of a web result's site, or the picture of its page; empty when it has none
 *   POST /app/find/attach {q,i}       a copy of that picture he can put on a message
 */
import type { SearchService } from "../search/service.js";
import { attachName } from "../search/routes.js";
import { getPicture } from "../browser/road.js";
import { looks, looksResponse } from "../search/page-looks.js";
import { mine, tagOf } from "../private-cache.js";
import { FetchRefused } from "../search/fetch-public.js";
import { readCall } from "../voice/call-record.js";
import { type UserConfig } from "../users.js";
import type { MessageEvent } from "../websocket.js";
import { AppError, oneOf, str, type Route } from "./kit.js";
import type { Found, FoundGroup } from "./shapes.js";

const EACH = 6, SNIP = 110;
export type Match = (...text: Array<string | null | undefined>) => boolean;

/** Every word has to be in it, in any order; accents and case do not matter. */
export const plain = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f\u0591-\u05c7]/g, "").toLowerCase();
export function matcher(q: string): { words: string[]; phrase: string; match: Match } {
  const words = plain(q).split(/\s+/).filter(Boolean).slice(0, 8);
  return { words, phrase: words.join(" "), match: (...text) => { const t = plain(text.filter(Boolean).join(" ")); return words.every((w) => t.includes(w)); } };
}
/** The part of a long text where the first word stands. */
export function around(text: string, word: string): string {
  const t = text.replace(/\s+/g, " ").trim(), at = Math.max(0, plain(t).indexOf(word));
  const from = at < SNIP / 2 ? 0 : t.indexOf(" ", at - SNIP / 3) + 1, cut = t.slice(from, from + SNIP);
  return `${from ? "… " : ""}${cut}${from + SNIP < t.length ? " …" : ""}`;
}

export interface FindDeps {
  thread(bot: string, userId: string): MessageEvent[];
  label(bot: string): string;
  /** Work, ideas, projects, routines, the calendar: each answers only what this person may see. */
  more: Array<(user: UserConfig, match: Match) => Found[]>;
  search(): SearchService | null;
  /** Keep picked bytes the way an upload is kept. */
  keep(user: UserConfig, name: string, data: Buffer, mime: string): Promise<{ id: string } | null>;
  image?: typeof getPicture;
}

interface Said { m: MessageEvent; bot: string }
export function findRoutes(on: Route, d: FindDeps): void {
  on("get", "/app/find", "user", ({ c, user }): { groups: FoundGroup[] } => {
    const { words, phrase, match } = matcher((c.req.query("q") ?? "").slice(0, 200));
    if (!words.length) return { groups: [] };
    const exact: Said[] = [], loose: Said[] = [], calls: Found[] = [], files: Found[] = [];
    for (const bot of user.agents) {
      const seen = new Set<string>();
      const all = d.thread(bot, user.userId);
      for (let i = all.length - 1; i >= 0; i--) {
        const m = all[i], id = m.meta?.messageId, call = m.meta?.voiceSession;
        if (!id) continue;
        if (call) {
          if (calls.length >= EACH * 2) continue;
          const full = call.recordId && call.lines ? (readCall(user.userId, call.recordId)?.transcript ?? call.transcript) : call.transcript;
          const line = full.find((l) => match(l.text)) ?? (match(...full.map((l) => l.text)) ? full.find((l) => plain(l.text).includes(words[0])) : undefined);
          if (line) calls.push({ kind: "call", id, bot, at: m.timestamp, title: around(line.text, words[0]), sub: `${call.channel === "phone" ? "Phone call" : "Call"} with ${d.label(bot)}` });
          continue;
        }
        if (m.text && match(m.text)) {
          // His words as he typed them come before the same words apart.
          (plain(m.text).replace(/\s+/g, " ").includes(phrase) ? exact : loose).push({ m, bot });
        }
        for (const f of m.mediaList ?? (m.media ? [m.media] : [])) {
          if (files.length >= EACH * 2 || f.type === "voice" || seen.has(f.id) || !match(f.originalName)) continue;
          seen.add(f.id);
          files.push({ kind: "file", id: f.id, bot, at: m.timestamp, title: f.originalName, sub: `${m.direction === "in" ? "You sent it to" : "From"} ${d.label(bot)}`, look: f.type });
        }
      }
    }
    const late = (a: Said, b: Said) => b.m.timestamp.localeCompare(a.m.timestamp), said = [...exact.sort(late), ...loose.sort(late)];
    const talk = said.slice(0, EACH).map(({ m, bot }): Found => ({ kind: "message", id: m.meta!.messageId!, bot, at: m.timestamp, title: around(m.text!, exact.some((x) => x.m === m) ? phrase : words[0]), sub: m.direction === "in" ? `You, to ${d.label(bot)}` : d.label(bot) }));
    const newest = (a: Found, b: Found) => (b.at ?? "").localeCompare(a.at ?? ""), rest = d.more.flatMap((f) => f(user, match));
    const of = (...kinds: Array<Found["kind"]>) => rest.filter((x) => kinds.includes(x.kind));
    return {
      groups: ([["Messages", talk, said.length], ["Calls", calls.sort(newest)], ["Work", of("work", "project", "idea")], ["Routines and calendar", of("routine", "event")], ["Files in your conversations", files.sort(newest)]] as Array<[string, Found[], number?]>)
        .filter(([, l]) => l.length).map(([label, l, all = l.length]) => ({ label, items: l.slice(0, EACH), more: Math.max(0, all - EACH) })),
    };
  });

  const idOf = (address: string) => tagOf(address).slice(1, 17);
  const look = async (user: UserConfig, q: string, kind: "web" | "images") => {
    const s = d.search();
    if (!s) throw new AppError(404, "Search is not set up on this server.");
    const r = await s.search(user.userId, kind, q);
    if (!r.ok) throw new AppError(r.status === 504 ? 502 : r.status, r.error);
    return r;
  };
  const query = (v: unknown) => str(v, "What to look for", 200);
  on("get", "/app/find/web", "user", async ({ c, user }) => {
    const kind = oneOf(c.req.query("kind") ?? "web", ["web", "images"] as const, "What to look for"), r = await look(user, query(c.req.query("q")), kind);
    return {
      usage: r.usage,
      web: (r.results.web ?? []).map((w) => ({ id: idOf(w.link), title: w.title, url: w.link, snippet: w.snippet, domain: w.domain, date: w.date })),
      images: (r.results.images ?? []).map((w) => ({ id: idOf(w.imageUrl), title: w.title, url: w.link, domain: w.domain })),
    };
  });
  /** The very row he sees. A search is not run again for it: the same words can bring other results, and each costs one. */
  const rowOf = <T,>(rows: T[] | undefined, address: (row: T) => string, id: unknown): { row: T; i: number } => {
    const i = (rows ?? []).findIndex((r) => idOf(address(r)) === id);
    if (i < 0) throw new AppError(404, "These results are from a while ago. Search again.");
    return { row: rows![i], i };
  };
  const pictureOf = (q: unknown, id: unknown) => rowOf(d.search()?.known("images", query(q))?.images, (r) => r.imageUrl, id);
  const picture = async (hit: ReturnType<typeof pictureOf>["row"], v: "thumb" | "full") => {
    const get = d.image ?? getPicture;
    try {
      return await get(v === "full" ? hit.imageUrl : hit.thumbnailUrl).catch((e) => { if (v === "full") return get(hit.thumbnailUrl); throw e; });
    } catch (e) {
      throw new AppError(502, e instanceof FetchRefused ? "That site does not share the picture." : "The picture did not load. Try again.");
    }
  };
  on("get", "/app/find/img", "user", async ({ c }) => {
    const { row: hit } = pictureOf(c.req.query("q"), c.req.query("id")), v = c.req.query("v") === "full" ? "full" : "thumb";
    const own = mine(c, tagOf(v, hit.imageUrl, hit.thumbnailUrl));
    if (own.have) return own.have;
    const img = await picture(hit, v);
    return new Response(new Uint8Array(img.bytes), { headers: { "Content-Type": img.mime, "X-Content-Type-Options": "nosniff", ...own.headers, "Content-Security-Policy": "default-src 'none'" } });
  });
  on("get", "/app/find/look", "user", async ({ c }) => {
    const { row } = rowOf(d.search()?.known("web", query(c.req.query("q")))?.web, (r) => r.link, c.req.query("id"));
    return looksResponse(c, await looks.get(row, c.req.query("v") === "icon" ? "icon" : "thumb"));
  });
  on("post", "/app/find/attach", "user", async ({ user, body }) => {
    const { row, i } = pictureOf(body.q, body.id), img = await picture(row, "full"), name = attachName(query(body.q), i, img.mime), kept = await d.keep(user, name, img.bytes, img.mime);
    if (!kept) throw new AppError(502, "The picture could not be kept. Try again.");
    return { media: kept };
  });
}
