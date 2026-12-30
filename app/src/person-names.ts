/**
 * The name each person's own files are kept under.
 *
 * A person's id is their name as they wrote it, in any language. A file name made from it by dropping what does not fit
 * gave two people one folder ("Jo Ann" and "Jo-Ann"), and everybody whose name is in Hebrew the folder "unknown". So an
 * id that is a good file name is used as it is, and any other gets one of its own, with a mark made from the whole id.
 *
 * Homes from before this keep their data where it is: the first time, the old name goes to one person, and it is written
 * down here who has it, so nobody who comes later can get the same one.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { atomicWriteJson, gatewayBusinessRoot, gatewayStateRoot, safeSegment } from "./multi-user-paths.js";

/** Who wrote a message nobody here is known for (a stranger on Telegram). No person can have this id: theirs is always lower case. */
export const NOBODY = "NOBODY";
/** Files made before this kept such messages under "unknown", which is also a name a person can have. */
const OLD_NOBODY = "unknown";

/** Push and mail each cut names their own way before. */
type Kind = "folder" | "push" | "mail";
const OLD: Record<Kind, (id: string) => string> = {
  folder: (id) => safeSegment(id, OLD_NOBODY),
  push: (id) => id.toLowerCase().replace(/[^a-z0-9._-]/g, "-"),
  mail: (id) => id.replace(/[^a-z0-9_-]/gi, "_"),
};
/** Where a home shows that the old name was in use. */
const USED: Record<Kind, (name: string) => string[]> = {
  folder: (n) => [resolve(gatewayBusinessRoot(), n), resolve(gatewayStateRoot(), "review", "passkeys", `${n}.json`), resolve(gatewayStateRoot(), "temporal", `context-${n}.json`)],
  push: (n) => [resolve(gatewayStateRoot(), "push", `${n}.json`)],
  mail: (n) => [resolve(gatewayStateRoot(), "gmail", `${n}.json`)],
};
const KINDS = Object.keys(OLD) as Kind[];

/** Names a file system keeps for itself, or that mean another folder. */
const TAKEN = /^(?:\.*|.*\.|con|prn|aux|nul|com\d|lpt\d|unknown|unknown-senders|_system)(?:\..*)?$/;
const fits = (id: string) => OLD.folder(id) === id && !TAKEN.test(id);
const own = (id: string, again = 0) => `${fits(OLD.folder(id)) ? OLD.folder(id) : "person"}-${createHash("sha256").update(again ? `${id}\n${again}` : id).digest("hex").slice(0, 12)}`;

/** `notes`: on Windows, the folder of a person's notes (`plainFolder`), kept because who comes later could be called what it is there. */
type Names = Record<string, Partial<Record<Kind | "notes", string>>>;
const file = () => join(gatewayStateRoot(), "person-names.json");
let kept: { path: string; at: number; size: number; names: Names } | null = null;
/** The people are read before this server knows it may open the home: until then nothing is written, and the names are only here. */
let mayWrite = false, unsaved: { path: string; names: Names } | null = null;

/** `null` = this home has none yet. A file that is there and cannot be read stops the start: guessing could give one person another's files. */
function read(): Names | null {
  const path = file();
  if (unsaved?.path === path) return unsaved.names;
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return (kept = null);
  if (kept?.path === path && kept.at === st.mtimeMs && kept.size === st.size) return kept.names;
  const names = (JSON.parse(readFileSync(path, "utf8")) as { names?: Names }).names;
  if (!names || typeof names !== "object") throw new Error(`[person-names] ${path} is not readable`);
  kept = { path, at: st.mtimeMs, size: st.size, names };
  return names;
}

const heldBy = (names: Names, kind: Kind, name: string) => Object.keys(names).find((id) => (names[id][kind] ?? names[id].folder) === name);
function nameIn(names: Names, id: string, kind: Kind): string {
  const said = names[id]?.[kind] ?? names[id]?.folder;
  if (said) return said;
  const free = (name: string) => !KINDS.some((k) => heldBy(names, k, name));
  if (fits(id) && free(id)) return id;
  // A made name is checked like any other: somebody may be called just that.
  for (let n = 0; ; n++) if (free(own(id, n))) return own(id, n);
}

/** The name of this person's folder and files. Two people never have the same one. */
export function personName(userId: string, kind: Kind = "folder"): string {
  const names = read() ?? {};
  if (userId === NOBODY) return heldBy(names, kind, OLD_NOBODY) ? "unknown-senders" : OLD_NOBODY;
  return nameIn(names, userId, kind);
}

/** For a file that was always kept under the id itself, in a folder of theirs alone: the id, unless it is no file name at all. ("Sam R." is one: an ending follows the dot.) */
export const plainName = (userId: string): string => (/[\p{C}/\\:*?"<>|]|^\.*$/u.test(userId) ? own(userId) : userId);
/** For a folder that was always kept under the id itself, beside everybody else's. Windows drops a dot at the end of one, which would make it another person's. */
export function plainFolder(userId: string, windows = process.platform === "win32"): string {
  const names = read() ?? {};
  return windows ? names[userId]?.notes ?? notesIn(names, userId) : literal(names, userId) ? userId : personName(userId);
}
const literal = (names: Names, userId: string): boolean => plainName(userId) === userId && [undefined, userId].includes(heldBy(names, "folder", userId));
/** What Windows makes of a folder's name: capitals are small letters, and dots and spaces at the end are not there. */
const onWindows = (name: string): string => name.toLowerCase().replace(/[. ]+$/, "");
function notesIn(names: Names, userId: string): string {
  const free = (name: string) => !Object.entries(names).some(([id, n]) => id !== userId && n.notes !== undefined && onWindows(n.notes) === onWindows(name));
  const first = [...(literal(names, userId) ? [userId] : []), nameIn(names, userId, "folder")].find(free);
  if (first) return first;
  for (let n = 0; ; n++) if (free(own(userId, n))) return own(userId, n);
}

const people = new Set<string>();
/** A person, and not a stranger. "unknown" in a file from before means a stranger, unless somebody here has that name. */
export const isPerson = (userId: string | null | undefined): userId is string => !!userId && userId !== NOBODY && (userId !== OLD_NOBODY || people.has(userId));

/** Is this the id of somebody who has an account here? */
export const isHere = (userId: string): boolean => people.has(userId);

/** Gives everybody here their name, once and for good. `ids`: the owner first. Called when the people are read. */
export function settlePersonNames(ids: string[], windows = process.platform === "win32"): void {
  people.clear();
  for (const id of ids) people.add(id);
  const before = read(), names: Names = structuredClone(before ?? {});
  // Whose name is a file name already had it first, then the owner, then the rest.
  for (const id of [...ids].sort((a, b) => Number(fits(b)) - Number(fits(a)))) {
    if (names[id]) continue;
    const mine: Partial<Record<Kind, string>> = { folder: nameIn(names, id, "folder") };
    if (!before) for (const kind of KINDS) {
      const old = OLD[kind](id), taken = !!heldBy(names, kind, old) || ids.some((x) => x !== id && fits(x) && x === old);
      if (old !== (mine[kind] ?? mine.folder) && !/^\.*$/.test(old) && !taken && USED[kind](old).some((p) => existsSync(p)) && !USED[kind](mine[kind] ?? mine.folder!).some((p) => existsSync(p))) mine[kind] = old;
    }
    names[id] = mine;
  }
  // Whoever is called just what Windows makes of a folder had it first.
  if (windows) for (const id of [...ids].sort((a, b) => Number(onWindows(b) === b) - Number(onWindows(a) === a))) names[id].notes ??= notesIn(names, id);
  if (JSON.stringify(names) !== JSON.stringify(before)) unsaved = { path: file(), names };
  if (mayWrite) keepPersonNames();
}

/** The home is this server's to open: the names are written down, and every later one as it comes. */
export function keepPersonNames(): void {
  mayWrite = true;
  if (unsaved) atomicWriteJson(unsaved.path, { v: 1, names: unsaved.names });
  unsaved = null;
}
