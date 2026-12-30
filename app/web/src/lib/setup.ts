/**
 * What is really set up here (GET /app/setup, the server's one answer): the menus hide what is not, Settings shows
 * where to link it, and a brain that signed out is said on every screen. Asked again whenever the server says it changed.
 */
import { useSyncExternalStore } from "react";
import { getFresh } from "./api";

export type PartState = "ready" | "attention" | "off" | "unavailable";
export interface Setup {
  install: { version: string | null; kind: "desktop" | "server" | "manual"; system: "windows" | "mac" | "linux" };
  brains: Array<{ id: string; label: string; ready: boolean; why: string | null; models: Array<{ value: string; label: string }> }>;
  can: Record<string, boolean>;
  parts: Record<string, { state: PartState; why: string | null }>;
  links: {
    canOpenSetup: boolean;
    brains: Array<{ id: string; label: string; state: PartState; why: string | null; runs: boolean }>;
    voices: Array<{ id: string; label: string; speaks: boolean; listens: boolean; state: PartState }>;
  } | null;
}

let setup: Setup | null = null;
const subs = new Set<() => void>();
const show = (next: Setup | null): void => {
  setup = next;
  subs.forEach((f) => f());
};
/** Every question has a number, and an answer older than the one in place is dropped: a slow one never undoes a newer. */
let asked = 0;
let answered = 0;
async function ask(question: () => Promise<Setup | null>): Promise<void> {
  const mine = ++asked;
  const next = await question();
  if (!next?.can || mine <= answered) return; // no answer: what was known stands
  answered = mine;
  show(next);
}
/** Someone else is signed in, or nobody: this answer was about the person before, and so is any still on its way. */
export function forgetSetup(): void {
  answered = asked;
  show(null);
}

const getSetup = (): Setup | null => setup;
export const useSetup = (): Setup | null => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), getSetup);
export const loadSetup = (): Promise<void> => ask(() => getFresh<Setup>("/app/setup"));

const post = (path: string, body?: object) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }).catch(() => null);
export const checkSetup = (): Promise<void> =>
  ask(async () => {
    const r = await post("/app/setup/check");
    return r?.ok ? ((await r.json()) as Setup) : null;
  });
export const openSetup = async (screen: "models" | "voice"): Promise<boolean> => !!(await post("/app/setup/open", { screen }))?.ok;

/** May a menu show this? Only what the server says works. Before its first answer (a moment, at opening) nothing is
 * hidden yet, so that a page opened by its link is not turned away. */
export const isSetUp = (part: string): boolean => !setup || setup.can[part] === true;
/** Only the owner of this AHI is sent what can be linked here, so only they get the section that links it. */
export const mayLink = (): boolean => !!setup?.links;
/** For the unit tests: put an answer in place. */
export const __setSetup = (s: Setup | null): void => void (setup = s);
