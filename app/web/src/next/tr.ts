/**
 * The new app in other languages. The English is in the code, word for word; a language file (he.ts) holds the
 * same sentences in that language and is loaded before the app when it is the one in use. A sentence nobody
 * translated shows in English. `{0}`, `{1}` stand for what goes in between.
 *
 * Labels are read once, when a page's code starts, so a change of language opens the app again (App.tsx).
 */
import { Fragment, createElement, type ReactNode } from "react";
import { getLang, isRtl } from "../i18n";

export interface Words {
  /** English sentence → the same in this language. */
  say: Record<string, string>;
  /** "device" → [one, many]; `{n}` is the number. */
  count: Record<string, [one: string, many: string]>;
}
/** The language this start of the app speaks. */
export const LANG = getLang();
/** For dates and times on screen. */
export const LOC = LANG === "he" ? "he-IL" : "en-US";
export const rtl = isRtl(LANG);
/** How far a point on screen is from the side a line starts on: menus open from there. */
export const fromStart = (left: number, right = left) => (rtl ? innerWidth - right : left);
let words: Words | null = null;
export const useWords = (w: Words): void => void (words = w);

const HOLE = /\{(\d)\}/;
/** Keeps a Latin name, a number or a path in its own direction inside a Hebrew sentence. */
const own = (v: unknown) => (rtl && v !== "" && v !== null && v !== undefined ? `\u2068${v}\u2069` : `${v ?? ""}`);
const find = (text: string) => words?.say[text] ?? text;

export function tr(text: string, ...args: unknown[]): string {
  const out = find(text);
  return args.length ? out.split(HOLE).map((p, i) => (i % 2 ? own(args[+p]) : p)).join("") : out;
}
/** The same, where what goes in between may be more than words. */
export function trx(text: string, ...args: ReactNode[]): ReactNode {
  return createElement(Fragment, null, ...find(text).split(HOLE).map((p, i) => (i % 2 ? (typeof args[+p] === "string" || typeof args[+p] === "number" ? own(args[+p]) : args[+p]) : p)));
}
export function trCount(n: number, one: string, many: string): string {
  const w = words?.count[one];
  return w ? w[n === 1 ? 0 : 1].replace("{n}", String(n)) : `${n} ${n === 1 ? one : many}`;
}

let patterns: Array<[RegExp, string]> | null = null;
/**
 * A sentence the server wrote. It arrives whole, so one with a name or a number inside is recognised by the
 * words around them.
 */
export function said(text: string): string {
  if (!words || !text || words.say[text]) return find(text);
  patterns ??= Object.keys(words.say).filter((k) => HOLE.test(k) && k.replace(/\{\d\}/g, "").trim().length > 5)
    .map((k) => [new RegExp(`^${k.split(/\{\d\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("([\\s\\S]+?)")}$`), k]);
  for (const [re, k] of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const args: string[] = [];
    [...k.matchAll(/\{(\d)\}/g)].forEach((h, i) => (args[+h[1]] = m[i + 1]));
    return tr(k, ...args);
  }
  return text;
}

/** Where the server puts its own words; everything else in an answer is somebody's data and stays as it is. */
const SAID = new Set(["label", "sub", "why", "when", "note", "role", "blurb", "asks", "says", "result", "conseq", "bio", "biz", "read", "draft", "send", "said", "yes", "no", "error", "payload", "text", "status", "action", "fast"]);
const known = new Map<string, string>();
const word = (v: string) => {
  if (v.length > 240) return v;
  let w = known.get(v);
  if (w === undefined) known.set(v, (w = said(v)));
  return w;
};
/** An answer from the server with its own labels and sentences in this language. */
export function inWords<T>(data: T): T {
  if (!words || !data || typeof data !== "object") return data;
  (function walk(o: Record<string, unknown>, all: boolean) {
    for (const k of Object.keys(o)) {
      const v = o[k], here = all || SAID.has(k);
      if (typeof v === "string") {
        if (here) o[k] = word(v);
      } else if (v && typeof v === "object") walk(v as Record<string, unknown>, here);
    }
  })(data as Record<string, unknown>, false);
  return data;
}
