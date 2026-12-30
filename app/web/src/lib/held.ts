// What each page last read, held in memory so the page opens with it at once and refreshes behind.
// Memory only, never the device: some of it is customer data. Emptied when the signed-in user changes.

const held = new Map<string, { value: unknown; at: number }>();

export function getHeld<T>(key: string): T | undefined {
  return held.get(key)?.value as T | undefined;
}

/** When the held value was read from the gateway (ms), or null. */
export function heldAt(key: string): number | null {
  return held.get(key)?.at ?? null;
}

export function setHeld(key: string, value: unknown): void {
  held.set(key, { value, at: Date.now() });
}

/** Bumped whenever the held data is emptied: an answer that set out before then belongs to the user before. */
let generation = 0;
export const heldGeneration = (): number => generation;

export function clearHeld(): void {
  held.clear();
  generation++;
}

/**
 * Read for a page: `apply` gets what is held straight away, then the fresh answer when it differs.
 * A failed or empty read keeps what is held. An answer that arrives after a sign-out or a change of user
 * is dropped: it is neither kept nor shown. Returns a cancel for the effect's cleanup.
 */
export function readHeld<T>(key: string, load: () => Promise<T | null | undefined>, apply: (value: T) => void): () => void {
  let live = true;
  const asked = generation;
  const had = getHeld<T>(key);
  if (had !== undefined) apply(had);
  void load().then((value) => {
    if (value === null || value === undefined || asked !== generation) return;
    const same = had !== undefined && JSON.stringify(had) === JSON.stringify(value);
    setHeld(key, value);
    if (live && !same) apply(value);
  }, () => {});
  return () => {
    live = false;
  };
}
