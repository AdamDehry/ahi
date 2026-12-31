/**
 * A share has to start inside the tap, so a file that took too long to fetch is offered once more, ready. It is kept
 * for that one tap only: in the same window, for a minute, and not where the page shows another version by then than it
 * did, or than this one. What was called off, deleted or closed is fetched anew.
 */
const FOR_MS = 60_000;
export class ReadyFile {
  private kept: { win: object; path: string; version: string; file: File; shown?: string; until: number } | null = null;
  constructor(private readonly now: () => number = Date.now) {}
  /** `shown`: the version on the page meanwhile. */
  keep(win: object | null, path: string, version: string, file: File, shown?: string): void {
    this.kept = win ? { win, path, version, file, shown, until: this.now() + FOR_MS } : null;
  }
  /** Handed out once, and at once, with the version it has: asking the server first would use up the tap. `shown`: the version on the page. */
  take(win: object | null, path: string, shown?: string): { file: File; version: string } | null {
    const k = this.kept;
    this.kept = null;
    return k && k.win === win && k.path === path && (!shown || [k.version, k.shown].includes(shown)) && this.now() < k.until ? { file: k.file, version: k.version } : null;
  }
  clear(): void {
    this.kept = null;
  }
}
