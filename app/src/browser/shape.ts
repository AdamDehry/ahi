/**
 * What the browser's process says is not taken on trust: it stands next to pages of strangers. Each message is held
 * against its shape before the gateway uses it; one that does not fit ends that browser (live.ts, `listens`).
 */
import type { Said, View } from "./host.js";

type Check = (v: unknown) => boolean;
const str = (n: number): Check => (v) => typeof v === "string" && v.length <= n, num = (lo: number, hi: number): Check => (v) => typeof v === "number" && v >= lo && v <= hi, int = (lo: number, hi: number): Check => (v) => Number.isInteger(v) && num(lo, hi)(v);
const yes: Check = (v) => typeof v === "boolean", or = (f: Check, ...l: unknown[]): Check => (v) => l.includes(v) || f(v), one = (...l: unknown[]): Check => (v) => l.includes(v);
const list = (f: Check, most: number, least = 0): Check => (v) => Array.isArray(v) && v.length >= least && v.length <= most && v.every(f);
/** An object with these, and with those where they are there. */
const obj = (must: Record<string, Check>, may: Record<string, Check> = {}): Check => (v) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.entries(must).every(([k, f]) => f((v as Record<string, unknown>)[k])) && Object.entries(may).every(([k, f]) => (v as Record<string, unknown>)[k] === undefined || f((v as Record<string, unknown>)[k]));

/** An address can be of any length; more than this of it is of no use to anyone. */
export const URL_MOST = 8000;
/** Of one look: the most of each piece, and of all of it together. Its host cuts to these (`fit`); here is only looked whether it did. */
const MOST = { title: 4000, url: URL_MOST, what: 60, word: 20_000, text: 200_000, choices: 1000, controls: 1200, notes: 400, all: 2_000_000 };
const url = str(MOST.url), kind = one("change", "money", "message", "publish"), tab = str(80);
const EVENTS: Record<string, Check> = {
  frame: obj({ jpg: (v) => v instanceof Uint8Array && v.length < 16e6, w: num(0, 65_535), h: num(0, 65_535), fine: yes }),
  page: obj({ s: obj({ url, title: str(4000), loading: yes, back: yes, fwd: yes, fail: or(str(300), null), status: int(0, 999) }) }),
  ptr: obj({ x: num(-1e5, 1e5), y: num(-1e5, 1e5), say: str(300) }),
  tell: obj({ m: obj({ t: one("focus", "blur", "pick", "chooser", "unsaved") }, { secret: yes, label: str(200), list: list(obj({ i: int(0, 5000), x: str(200), on: yes, off: yes, g: str(200) }), 400) }) }),
  fields: obj({ list: list(list(num(-1e8, 1e8), 5, 5), 400) }),
  dialog: obj({ type: str(20), text: str(1000), fill: str(500) }),
  gone: obj({ why: str(300) }), moot: obj({}),
  file: obj({ id: str(64), name: str(400), size: num(0, 1e11), state: one("coming", "here", "stopped") }),
  leaving: obj({ ask: str(40), list: list(obj({ kind, why: str(400), url }, { how: str(20), words: str(4000), does: str(1200), times: int(2, 1e6) }), 6, 1) }),
};
const answer = or(obj({ re: int(1, Number.MAX_SAFE_INTEGER), ok: yes }, { why: str(4000) }));
/** An event or an answer, never both: what is looked at as the one must not be used as the other. */
export function isSaid(m: unknown): m is Said {
  if (typeof m !== "object" || m === null || "ev" in m === "re" in m) return false;
  if ("re" in m) return answer(m);
  const e = (m as { ev: unknown }).ev;
  return typeof e === "string" && Object.hasOwn(EVENTS, e) && obj({ tab })(m) && EVENTS[e](m);
}

const words = str(MOST.word), control = obj({ n: int(1, 5000), what: str(MOST.what), label: words, near: words }, { value: words, choices: list(words, MOST.choices), more: yes, to: url, link: yes, secret: yes, his: yes, open: yes, on: yes, off: yes, form: obj({ sends: yes, get: yes, to: url, search: yes, secret: yes }, { by: words }) });
export const isView = (v: unknown): v is View => obj({ look: int(1, 1e10), title: str(MOST.title), url, lang: str(2), text: str(MOST.text), controls: list(control, MOST.controls), at: num(-1e9, 1e9), high: num(1, 1e6), all: num(0, 1e9), notes: list(words, MOST.notes) })(v);
/** A page can be made of anything, in any amount; that is no reason to lose it. What comes first is kept. */
export function fit(v: View): View {
  const word = (s: string) => s.slice(0, MOST.word), to = (s: string) => s.slice(0, MOST.url);
  let left = MOST.all;
  const some = <T>(l: T[], most: number, f: (x: T) => T): T[] => { const out: T[] = []; for (const x of l.slice(0, most)) { const y = f(x); if ((left -= JSON.stringify(y).length) < 0) break; out.push(y); } return out; };
  const notes = some(v.notes, MOST.notes - 1, word), controls = some(v.controls, MOST.controls, (c) => ({ ...c, what: c.what.slice(0, MOST.what), label: word(c.label), near: word(c.near), ...(c.value !== undefined ? { value: word(c.value) } : {}), ...(c.to !== undefined ? { to: to(c.to) } : {}), ...(c.form ? { form: { ...c.form, to: to(c.form.to), ...(c.form.by !== undefined ? { by: word(c.form.by) } : {}) } } : {}), ...(c.choices ? { choices: c.choices.slice(0, MOST.choices).map(word) } : {}) }));
  if (controls.length < v.controls.length) notes.push("There is more on this page than can be told at once; what comes last is left out.");
  return { ...v, title: v.title.slice(0, MOST.title), url: to(v.url), lang: v.lang.slice(0, 2), text: v.text.slice(0, MOST.text), controls, notes };
}
