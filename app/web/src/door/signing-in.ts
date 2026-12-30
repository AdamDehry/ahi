/**
 * Whether somebody is signing in at the door right now. A new release starts the page again, and that would take what is
 * typed, or the fingerprint sheet, out of their hands: it waits here until they are in or have let go.
 */
let busy = false, held: (() => void) | null = null;
export const signingIn = {
  set(now: boolean): void {
    busy = now;
    if (busy || !held) return;
    const run = held;
    held = null;
    run();
  },
  /** Runs it now, or as soon as nobody is in the middle of it. */
  after(run: () => void): void {
    if (busy) held = run;
    else run();
  },
  get busy(): boolean { return busy; },
  /** Something waits: whoever just came in starts on the new release. */
  get waiting(): boolean { return !!held; },
};
