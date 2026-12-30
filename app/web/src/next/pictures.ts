/** What one picture of a page may weigh, what all of them may together, and how many come at once. */
const ONE = 8_000_000, ALL = 32_000_000, TOGETHER = 4;
/**
 * Reads the pictures of one page. A page can name any file as its picture, a film of an hour too, so what does not say it
 * is a picture, or is too big, is let go before its bytes come. Null is a gap in the page.
 */
export function pictureReader(): (url: string) => Promise<Blob | null> {
  let left = ALL, free = TOGETHER;
  const waiting: (() => void)[] = [];
  return async (url) => {
    if (free) free--;
    else await new Promise<void>((go) => waiting.push(go));
    const stop = new AbortController();
    let whole = false;
    try {
      const r = await fetch(url, { signal: stop.signal });
      let size = Number(r.headers.get("content-length"));
      if (!r.ok || !r.body || !/^image\//i.test(r.headers.get("content-type") ?? "") || size > ONE || size > left) return null;
      left -= size;
      const parts: Uint8Array<ArrayBuffer>[] = [], body = r.body.getReader();
      for (let got = 0; ; ) {
        const { done, value } = await body.read();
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
      if (!whole) stop.abort();
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}
