import { isList, isMap, isRecords, readState, showState } from "./state-read.js";
import { ownerUserId } from "./users.js";
import { existsSync } from "fs";
import { randomUUID } from "crypto";
import { atomicWriteJson, multiUserPaths, warnDeprecatedPath } from "./multi-user-paths.js";

export interface Clip {
  id: string;
  text: string;
  created: string;
}

interface ClipStore {
  clips: Clip[];
}

const MAX_CLIPS = 50;

const asClips = (v: any): ClipStore | undefined => isRecords<Clip>(v?.clips) && v;
function asOldClips(v: any): ClipStore | undefined {
  if (Array.isArray(v?.clips)) return asClips(v);
  if (!isMap(v)) return undefined;
  const old = v as { current?: unknown; history?: unknown };
  return { clips: [old.current, ...(isList(old.history) ?? [])].filter((t): t is string => typeof t === "string" && !!t).map((text) => ({ id: randomUUID(), text, created: new Date().toISOString() })) };
}
/** `read` = readState for a change, showState to show them. */
function load(userId: string, read: typeof readState = readState): ClipStore {
  const paths = multiUserPaths(userId), now = read(paths.clipboardJson, asClips);
  if (now) return now;
  const legacy = existsSync(paths.legacy.clipboardUserJson)
    ? paths.legacy.clipboardUserJson
    : userId === ownerUserId() && existsSync(paths.legacy.clipboardJson)
      ? paths.legacy.clipboardJson
      : null;
  if (!legacy) return { clips: [] };
  warnDeprecatedPath(`clipboard:${userId}:${legacy}`, legacy, paths.clipboardJson);
  return read(legacy, asOldClips) ?? { clips: [] };
}

function save(userId: string, store: ClipStore): void {
  atomicWriteJson(multiUserPaths(userId).clipboardJson, store);
}

export function getClips(userId: string): Clip[] {
  return load(userId, showState).clips;
}

export function addClip(userId: string, text: string): Clip {
  const store = load(userId);
  const clip: Clip = { id: randomUUID(), text, created: new Date().toISOString() };
  store.clips.unshift(clip);
  if (store.clips.length > MAX_CLIPS) store.clips.pop();
  save(userId, store);
  return clip;
}

export function deleteClip(userId: string, id: string): boolean {
  const store = load(userId);
  const idx = store.clips.findIndex((c) => c.id === id);
  if (idx === -1) return false;
  store.clips.splice(idx, 1);
  save(userId, store);
  return true;
}
