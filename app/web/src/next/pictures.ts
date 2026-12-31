/** What one picture of a page may weigh, what all of them may together, and how many come at once. */
const ONE = 8_000_000, ALL = 32_000_000, TOGETHER = 4;
/** How long nothing at all may come before it is given up. */
const QUIET = 20_000;
/** Gives up on what is being read when nothing of it has come for `quiet` ms. A slow line that keeps sending is let be. */
function watch(quiet: number) {
  const over = new AbortController();
  let out = 0, timer: ReturnType<typeof setTimeout>;
  const heard = () => {
    clearTimeout(timer);
    if (out) timer = setTimeout(() => over.abort(), quiet);
  };
  return { signal: over.signal, heard, start: () => { out++; heard(); }, end: () => { out--; heard(); } };
}
/** A page's own words, whole; it throws when it is not there or stops coming. */
export async function readText(url: string, quiet = QUIET): Promise<string> {
  const line = watch(quiet);
  line.start();
  try {
    const r = await fetch(url, { signal: line.signal });
    if (!r.ok || !r.body) throw new Error("no");
    const words = new TextDecoder(), body = r.body.getReader();
    for (let text = ""; ; ) {
      line.heard();
      const { done, value } = await body.read();
      if (done) return text + words.decode();
      text += words.decode(value, { stream: true });
    }
  } finally {
    line.end();
  }
}
/**
 * Reads the pictures of one page. A page can name any file as its picture, a film of an hour too, so what does not say it
 * is a picture, or is too big, is let go before its bytes come. Null is a gap in the page.
 */
export function pictureReader(quiet = QUIET): (url: string) => Promise<Blob | null> {
  let left = ALL, free = TOGETHER;
  const line = watch(quiet);
  const waiting: (() => void)[] = [];
  return async (url) => {
    if (free) free--;
    else await new Promise<void>((go) => waiting.push(go));
    const stop = new AbortController(), giveUp = () => stop.abort();
    let whole = false;
    line.signal.addEventListener("abort", giveUp);
    line.start();
    try {
      if (line.signal.aborted) return null;
      const r = await fetch(url, { signal: stop.signal });
      line.heard();
      let size = Number(r.headers.get("content-length"));
      if (!r.ok || !r.body || !/^image\//i.test(r.headers.get("content-type") ?? "") || size > ONE || size > left) return null;
      left -= size;
      const parts: Uint8Array<ArrayBuffer>[] = [], body = r.body.getReader();
      for (let got = 0; ; ) {
        const { done, value } = await body.read();
        line.heard();
        if (done) {
          whole = true;
          return new Blob(parts);
        }
        parts.push(value);
        got += value.length;
        if (got <= size) continue;
        // It did not say its size, or it is more than it said.
        if (got > ONE || got - size > left) return null;
        left -= got - size;
        size = got;
      }
    } catch {
      return null;
    } finally {
      line.end();
      line.signal.removeEventListener("abort", giveUp);
      if (!whole) stop.abort();
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}
