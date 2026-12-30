/**
 * A state file that is there and cannot be read is not an empty one. Whoever is about to change it reads it with
 * readState, which stops instead: written back from nothing, it would lose all it held. Only a file that is really not
 * there starts empty. A page that only shows it may use showState and show nothing for now; that is never written.
 */
import { readFileSync } from "node:fs";

/** What the person is told. Which file it is stands in the server's log. */
export const NOT_NOW = "What is kept here can't be read right now, so nothing was changed. Try again.";
export class StateUnreadable extends Error {
  constructor(readonly path: string, why: string) {
    super(`${path} cannot be read, so it is left as it is: ${why}`);
  }
}

/** What the file holds; undefined = there is none. `as` says what it should be, and gives undefined for anything else. */
export function readState<T>(path: string, as: (v: any) => T | undefined): T | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new StateUnreadable(path, (err as Error).message);
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new StateUnreadable(path, "it is not whole"); // without the parser's words: they quote the file
  }
  const out = as(v);
  if (out === undefined) throw new StateUnreadable(path, "it does not hold what it should");
  return out;
}

const said = new Set<string>();
/** The same for a page: undefined also when it cannot be read. */
export function showState<T>(path: string, as: (v: any) => T | undefined): T | undefined {
  try {
    const v = readState(path, as);
    said.delete(path);
    return v;
  } catch (err) {
    if (!said.has(path)) console.error(`[state] ${(err as Error).message}`);
    said.add(path);
    return undefined;
  }
}

/** A list of records: one entry that is none means the file is damaged. Written back, what stood there would be lost. */
export const isRecords = <T extends object>(v: any): T[] | undefined => (Array.isArray(v) && v.every((x) => isMap(x)) ? v : undefined);
/** A map of records: the same. */
export const isMaps = <T extends object>(v: any): T | undefined => (isMap(v) && Object.values(v).every((x) => isMap(x)) ? (v as T) : undefined);
const kindOf = (v: unknown): string => (Array.isArray(v) ? "list" : v === null ? "nothing" : typeof v);
/** Everything the file should have, where it is there at all, is of the kind it should be. What it lacks is filled in by whoever reads it; what is wrong is not thrown away. */
export const shaped = (v: any, like: object): boolean => !!isMap(v) && Object.entries(like).every(([k, x]) => v[k] === undefined || x === null || x === undefined || kindOf(v[k]) === kindOf(x));

export const isList = <T,>(v: any): T[] | undefined => (Array.isArray(v) ? v : undefined);
export const isMap = <T extends object>(v: any): T | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v : undefined);
