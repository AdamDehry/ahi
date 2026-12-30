/**
 * An address where being opened does something: it votes, sends, saves, or takes him off a list. One list for the real
 * browser (src/browser/risk.ts) and for a page that is fetched without one (ask-gate.mjs, ask-lines.mjs).
 */
export const any = (...w) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${w.join("|")})(?![\\p{L}\\p{N}])`, "iu");
export const he = (...w) => `(?:[ולהבמש]{0,2})(?:${w.join("|")})`;

/** Words that are the deed itself, in an address or on a link. “Post”, “message” and “contact” are not among them: they mostly name a page. */
const DEED = any("send", "submit", "(?:up|down)?vote", "like", "unlike", "follow", "unfollow", "unfriend", "rsvp", "enroll", "(?:add|remove|accept) friend", "leave (?:group|team|channel|server|chat)", "enviar", "votar", he("שלח", "שלחי", "שלחו", "הצבע", "הצביעו"));
/** These do something where they stand alone; in a longer name they are any word. */
export const SETS = /^(?:add|save|create|start|stop|run|archive|unarchive|enable|disable|star|unstar|pin|unpin|mute|unmute|verify)$/i, SETS_ON = /^(?:verify|opt ?out|mark (?:as )?(?:read|unread|spam))(?: |$)/i;
/** Under these an address carries what somebody looks for, in his own words. */
export const LOOKS_FOR = /^(?:q|qs|query|s|k|kw|keywords?|search|term|text|title|find)$/i;
/** A name in an address of its own: “how-to-vote-in-town” is a story, “vote-now” is not. */
export const isDeed = (words) => { const at = DEED.exec(words)?.index; return at === 0 || (at !== undefined && words.split(" ").length < 4); };
export const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
/** “placeOrder” as words. */
export const spaced = (s) => s.replace(/([a-z])([A-Z])/g, "$1 $2");
const flat = (x) => spaced(decoded(x)).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function piecesOf(to) {
  const u = new URL(to, "http://x/");
  return [...u.pathname.split("/"), ...[...u.searchParams].flatMap(([k, v]) => (LOOKS_FOR.test(k) ? [k] : [k, v])), ...u.hash.split(/[/?&=#]/)].map(flat).filter(Boolean);
}

/** A mail list left, a thing confirmed or thrown away: the whole of a name, or its start in a short one. */
const ENDS = /^(?:unsubscribe|confirm|delete)(?: |$)/i;
/** Where these stand before it, a page is read about “run” or “delete”: a manual, a paper, a book of names. */
const ABOUT = /^(?:docs?|documentation|wiki|w|manual|man|reference|ref|help|guides?|learn|tutorials?|blog|news|articles?|stories|dictionary|definition|glossary|topics?|tags?|category|packages?)$/i;
/** These do something only to the one thing that the address names after the “?”. */
const TO_ONE = /^(?:cancel|approve|accept|decline|remove|activate)(?!.* (?:policy|policies|background)$)(?: |$)/i;
/** What stands after the “?” only for how a page is shown, or where he came from. */
const SHOWS = /^(?:utm_\w+|ref|referrer|source|lang(?:uage)?|locale|hl|v|ver|version|page|tab|view|theme|sort|order_?by|format)$/i;
/** Names with a number in them that mean the same to everybody. */
const KNOWN = /^(?:(?:sha|md|aes|es|ecma|rfc|iso|win|kb|html|http|utf|arm|x)\d+|[a-z]{2,}\d{1,2}|\d{1,2}[a-z]{2,})$/i;
/** Does this piece of the way say whose, or which one: a number, a token, a mail address? Not a year with its month and day, nor the edition of a manual. */
function oneOf(way, i) {
  const s = way[i], before = way[i - 1] ?? "", year = /^(?:19|20)\d\d$/;
  if (/^\d+$/.test(s)) return !(year.test(s) || (s.length < 3 && (i === 0 || ABOUT.test(before) || /^[a-z]{2}(?:-[a-z]{2})?$/i.test(before) || year.test(before) || year.test(way[i - 2] ?? ""))));
  if (/^v?\d+(?:\.\w+)*$/i.test(s)) return false;
  if (/^[^@]+@[^@]+$/.test(s)) return true;
  const turns = s.match(/[a-z](?=[A-Z])/g)?.length ?? 0;
  return (s.length > 15 && turns * 4 >= s.length) || s.split(/[^\p{L}\p{N}]+/u).some((x) => /\d/.test(x) && /\p{L}/u.test(x) && !KNOWN.test(x) && (x.length > 4 || /\d\p{L}+\d/u.test(x)));
}
/**
 * What only fetching an address does out in the world: "message", "change", or null where it only reads. Stricter than for
 * a link that is pressed, or looking something up would ask all the time: the name of a story is none, whatever is in it,
 * nor is a page about the word, nor a paper's shelf of old numbers, nor a file or folder of code.
 */
export function deedAt(to) {
  let u, all;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(to) ? to : `http://${to}`); u.hash = ""; all = piecesOf(u.href); } catch { return null; }
  const raw = u.pathname.split("/").filter(flat).map(decoded), way = raw.map(flat), tree = u.hostname === "raw.githubusercontent.com" ? 1 : way.findIndex((x, i) => i > 1 && /^(?:blob|tree|raw)$/i.test(x));
  // Whose code it is, the branch, and then its files and folders, by whatever name.
  const code = (i) => tree > 0 && i < way.length && (i < tree || i > tree + 1);
  const about = !u.search && (u.hostname.split(".").some((x) => ABOUT.test(x)) || way.slice(0, -1).some((x) => ABOUT.test(x))) && !raw.slice(0, -1).some((_, i) => oneOf(raw, i));
  const does = (p, i) => {
    const short = p.split(" ").length < 4, last = i === way.length - 1, next = way[i + 1] ?? "";
    if ((about && last) || code(i)) return null;
    if (/^archive$/i.test(p) && !u.search && (last || /^(?:19|20)\d\d$|^page$/.test(next))) return null;
    if (short && isDeed(p) && !/^(?:how|why|what|when|where|who|the|an?) /i.test(p)) return "message";
    return SETS.test(p) || (short && (SETS_ON.test(p) || ENDS.test(p))) ? "change" : null;
  };
  const named = [...u.searchParams].filter(([k, v]) => v.trim() && !SHOWS.test(k) && !LOOKS_FOR.test(k)), toOne = (p) => p.split(" ").length < 4 && TO_ONE.test(p);
  const found = all.map(does);
  if (named.length && (way.some((p, i) => toOne(p) && !code(i)) || named.some(([k, v]) => (toOne(flat(v)) ? named.length > 1 : toOne(flat(k)) && /\d/.test(v))))) found.push("change");
  return found.includes("message") ? "message" : found.includes("change") ? "change" : null;
}
