/**
 * A file from disk, whole or the part that was asked for, read as it is sent: a long episode can be started in its
 * middle without anything before it being loaded, here or in the browser. The caller has opened the file, so whatever
 * decides who may read it has already been asked.
 */
import { closeSync, createReadStream, fstatSync } from "node:fs";
import { Readable } from "node:stream";

/** `bytes=a-b`, `bytes=a-` or `bytes=-n` as [first, last]; null when it names nothing in a file this long. */
export function rangeOf(header: string, size: number): [number, number] | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])), to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return Number.isSafeInteger(from) && from <= to ? [from, to] : null;
}

/** Takes the open file over: it is closed when the answer is sent, given up or refused. */
export function sendFile(fd: number, headers: Record<string, string>, req: { method: string; range?: string }): Response {
  let size: number;
  try {
    size = fstatSync(fd).size;
  } catch (e) {
    closeSync(fd);
    throw e;
  }
  const all = { ...headers, "Accept-Ranges": "bytes" }, asked = req.method === "HEAD" ? undefined : req.range, part = asked ? rangeOf(asked, size) : null; // only GET knows parts
  if (asked && !part) {
    closeSync(fd);
    return new Response(null, { status: 416, headers: { ...all, "Content-Range": `bytes */${size}` } });
  }
  const [from, to] = part ?? [0, size - 1];
  const init = { status: part ? 206 : 200, headers: { ...all, "Content-Length": String(to - from + 1), ...(part ? { "Content-Range": `bytes ${from}-${to}/${size}` } : {}) } };
  if (req.method === "HEAD" || !size) {
    closeSync(fd);
    return new Response(null, init);
  }
  return new Response(Readable.toWeb(createReadStream("", { fd, start: from, end: to })) as ReadableStream, init);
}
