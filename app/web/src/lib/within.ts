/**
 * One ask of the server, given up after a while. By hand and not with AbortSignal.timeout, which a browser from before
 * 2022 does not have. Every browser then ends a late one the same way: an error called TimeoutError.
 */
export async function within<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let late = false;
  const timer = setTimeout(() => { late = true; stop.abort(); }, ms);
  try {
    return await run(stop.signal);
  } catch (e) {
    throw late ? Object.assign(new Error("No answer in time"), { name: "TimeoutError" }) : e;
  } finally {
    clearTimeout(timer);
  }
}
