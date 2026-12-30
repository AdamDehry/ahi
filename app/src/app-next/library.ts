/**
 * The Library's own side: what was sent and received in one list, what he saved, and "All files", the real
 * folders of this system.
 *
 *   GET  /app/library?tab=recent|media|files|links|uploads|saved&bot=&cursor=
 *   POST /app/files/delete {id}     a file sent or received here; kept for 30 days, /app/files/restore {id} brings it back
 *   GET  /app/files/gone            which of them are deleted, so a message says so instead of showing a broken picture
 *   GET  /app/plans, PUT /app/plans {name,content,mtime}   the plan pages; a page changed meanwhile is never written over
 *   POST /app/saved {kind,bot,id}   (a web page: kind "page", its address and label) and /app/saved/remove {id}
 *   GET  /app/docs/find?q=          names, across every folder he may open
 *   GET  /app/docs/at?path=         a full address on this server, as agents write it: the file All files would show, or null
 *   GET  /app/docs/download?path=
 *   POST /app/docs/attach {path}    a copy he can put on a message
 *   POST /app/docs/delete {path}    and /app/docs/restore {id}: owner only, files only, kept here for 30 days
 *
 * All files keeps the Documents page's limits (doc-tree.ts) by asking it for every path: what it does not
 * list cannot be found, opened, copied or deleted here either.
 */
import { randomUUID } from "node:crypto";
import { constants, copyFileSync, createReadStream, existsSync, fstatSync, linkSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { Readable } from "node:stream";
import { buildCatalog, pageCatalog, type CatalogItem } from "../chat-files/catalog.js";
import { saveUserAttachment } from "../dashboard.js";
import { docPath, listDocs, openInside, resolveDoc } from "../doc-tree.js";
import { contentDisposition, inferMime, listUploads, resolveMedia } from "../media-store.js";
import { listMissionControl, readMissionControlFile, writeMissionControlFile } from "../mission-control.js";
import { gatewayStateRoot } from "../multi-user-paths.js";
import { userCanAccessAgent, type UserConfig } from "../users.js";
import type { MessageEvent } from "../websocket.js";
import { workRoot } from "../working-folders.js";
import { isOwner, AppError, pastKeeping, StateFile, oneOf, str, type Route } from "./kit.js";
import type { Shown } from "./show.js";

const PAGE = 40;
const FIND_MAX = 60;
/** A search reads names only, and stops here: the tree holds hundreds of thousands of files. */
const FIND_MS = 2500;
const ATTACH_MAX = 50 * 1024 * 1024;

export interface Saved {
  id: string;
  at: string;
  kind: "message" | "call" | "page";
  bot: string;
  ref: string;
  /** Its first words, for the list; the thing itself is read fresh when it is opened. */
  label: string;
}
const saved = new StateFile<Record<string, Saved[]>>("saved.json", () => ({}));
/** What was deleted. `from` and `aside` stand here from before the file is moved until nothing of it waits under another name; `half`: it is not deleted yet. */
interface Gone { id: string; at: string; path: string; userId: string; size: number; half?: true; from?: string; aside?: string }
type Going = Gone & { from: string; aside: string };
/** The files of the work folder, and the ones that were sent in a conversation: each its own list. */
const gone = new StateFile<{ list: Gone[] }>("deleted-files.json", () => ({ list: [] }));
const goneFiles = new StateFile<{ list: Gone[] }>("deleted-media.json", () => ({ list: [] }));
type Shelf = typeof gone;
const keptAt = (id: string, shelf: Shelf = gone) => join(gatewayStateRoot(), "app", "deleted-files", shelf === goneFiles ? `media-${id}` : id);

export interface LibraryDeps {
  thread(bot: string, userId: string): MessageEvent[];
  label(bot: string): string;
  /** A call's title for the saved list, or null when it is not this person's. */
  call(user: UserConfig, id: string): { bot: string; label: string } | null;
  root?: () => string | null;
}

/** From one place to another, never over a file that is there. The original stays. */
function carry(from: string, to: string): void {
  try {
    linkSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw err;
    copyFileSync(from, to, constants.COPYFILE_EXCL); // another disk
  }
}
/**
 * Takes a file out of its folder and keeps it. The folder syncs with the Mac, which may write a newer version at any
 * moment: so the file is moved aside first, in one step, and what is kept is exactly what was taken away. A version
 * that arrives a moment later is another file and stays. (The sync leaves names like the one it waits under alone.)
 * Each step is written down before it is taken, so a server that stops in the middle puts it right when it is back.
 */
function putAway(shelf: Shelf, g: Omit<Gone, "size">, from: string): void {
  const it: Going = { ...g, size: 0, from, aside: join(dirname(from), `.syncthing.${randomUUID()}.tmp`) }, to = keptAt(it.id, shelf);
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  shelf.change((s) => void (s.list = [...s.list.filter((x) => x.id !== it.id), { ...it, half: true }]));
  try {
    renameSync(from, it.aside);
  } catch (err) {
    forget(shelf, it);
    throw err;
  }
  try {
    keep(shelf, it);
  } catch (err) {
    console.error(`[library] a file was not deleted: ${(err as Error).message}`);
    try {
      undo(shelf, it);
    } catch {
      console.error(`[library] and it waits under ${it.aside}`); // looked at again at the next start
    }
    throw new AppError(502, "A safe copy could not be made, so nothing was deleted.");
  }
}
const forget = (shelf: Shelf, g: Gone) => shelf.change((s) => void (s.list = s.list.filter((x) => x.id !== g.id)));
/** The file that waits is copied among the deleted ones, that is written down, and only then does it go. */
function keep(shelf: Shelf, g: Going): void {
  const to = keptAt(g.id, shelf), size = statSync(g.aside).size;
  rmSync(to, { force: true });
  carry(g.aside, to);
  if (statSync(to).size !== size) throw new Error("the copy is not the same size");
  put(shelf, g, (x) => { x.size = size; delete x.half; });
  clear(shelf, g);
}
const put = (shelf: Shelf, g: Gone, change: (x: Gone) => void) => shelf.change((s) => change(s.list.find((x) => x.id === g.id)!));
/** It is safe among the deleted ones: what waited under another name goes. */
function clear(shelf: Shelf, g: Going): void {
  rmSync(g.aside, { force: true });
  put(shelf, g, (x) => { delete x.from; delete x.aside; });
}
/** A delete that stopped halfway: the file goes back to its place, or among the deleted ones where a newer version has its name. */
function undo(shelf: Shelf, g: Going): void {
  if (existsSync(g.aside)) {
    try {
      carry(g.aside, g.from);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      if (statSync(g.from).ino !== statSync(g.aside).ino) return keep(shelf, g);
    }
    rmSync(keptAt(g.id, shelf), { force: true });
    rmSync(g.aside, { force: true });
  }
  forget(shelf, g);
}
/** At the start: every delete the last run did not finish. One that can not be put right now is kept for the next time. */
function settle(shelf: Shelf): void {
  for (const g of [...shelf.read().list].filter((x): x is Going => !!x.aside && !!x.from)) {
    try {
      if (g.half) undo(shelf, g);
      else clear(shelf, g);
      console.log("[library] a delete that had stopped halfway was put right");
    } catch (err) {
      console.error(`[library] a file waits under ${g.aside}: ${(err as Error).message}`);
    }
  }
}
/** Back in its place, unless something has its name by now. */
function bringBack(kept: string, to: string, record: () => void): void {
  try {
    carry(kept, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new AppError(409, "A file with that name is there again already.");
    throw err;
  }
  record();
  rmSync(kept, { force: true });
}

export function libraryRoutes(on: Route, d: LibraryDeps): { at(user: UserConfig, said: string): Shown | null; sweep(): void } {
  try {
    settle(gone);
    settle(goneFiles);
  } catch (err) {
    console.error("[library] the deleted files could not be read:", (err as Error).message);
  }
  const mine = (user: UserConfig) => user.agents;
  on("get", "/app/library", "user", ({ c, user }) => {
    const tab = oneOf(c.req.query("tab") ?? "recent", ["recent", "media", "files", "links", "uploads", "saved"] as const, "The list");
    if (tab === "saved") return { items: [...(saved.read()[user.userId] ?? [])].reverse() };
    const dead = new Set(goneFiles.read().list.filter((g) => g.userId === user.userId && !g.half).map((g) => g.id));
    const uploads = (): CatalogItem[] => listUploads(user.userId).map((r) => ({ key: r.id, kind: r.type === "voice" ? "audio" : r.type, bot: r.bot ?? "", messageId: null, timestamp: r.createdAt, direction: "in", sender: "You", media: { id: r.id, type: r.type, originalName: r.originalName, mime: r.mime, size: r.size, durationSec: r.durationSec, thumbnail: r.thumbnail } }));
    const only = c.req.query("bot");
    if (only && !userCanAccessAgent(user, only)) throw new AppError(404, "That conversation isn't here.");
    const all = (only ? [only] : mine(user)).flatMap((b) => d.thread(b, user.userId));
    const newest = (a: CatalogItem, b: CatalogItem) => (a.timestamp === b.timestamp ? (a.key < b.key ? 1 : -1) : a.timestamp < b.timestamp ? 1 : -1);
    const sent = (): CatalogItem[] => [...buildCatalog(all, "media", d.label), ...buildCatalog(all, "files", d.label)];
    let items: CatalogItem[];
    if (tab === "recent") {
      items = sent();
      const on = new Set(items.map((i) => i.media?.id));
      // What he added here and never sent belongs in the list too; in one conversation's list it does not.
      if (!only) items.push(...uploads().filter((u) => !on.has(u.media!.id)));
      items.sort(newest);
    } else if (tab === "uploads") {
      const from = new Map(sent().filter((i) => i.direction === "in").map((i) => [i.media!.id, i]));
      items = uploads().map((u) => ({ ...u, messageId: from.get(u.media!.id)?.messageId ?? null, bot: from.get(u.media!.id)?.bot ?? u.bot })).sort(newest);
    } else items = buildCatalog(all, tab, d.label);
    items = items.filter((i) => !i.media || !dead.has(i.media.id));
    return { ...pageCatalog(items, c.req.query("cursor"), Math.min(200, Math.max(1, Number(c.req.query("limit")) || PAGE))), total: items.length };
  });

  on("post", "/app/saved", "user", ({ user, body }) => {
    const kind = oneOf(body.kind, ["message", "call", "page"] as const, "What to save"), ref = str(body.id, "What to save", body.kind === "page" ? 4000 : 400);
    let bot: string, label: string;
    if (kind === "page") {
      if (!/^https?:\/\//i.test(ref)) throw new AppError(400, "That is not a web page.");
      bot = "";
      label = str(body.label, "Its title", 400).slice(0, 200);
    } else if (kind === "call") {
      const call = d.call(user, ref);
      if (!call) throw new AppError(404, "That call isn't here.");
      ({ bot, label } = call);
    } else {
      bot = str(body.bot, "The conversation");
      const m = userCanAccessAgent(user, bot) ? d.thread(bot, user.userId).find((x) => x.meta?.messageId === ref) : undefined;
      if (!m) throw new AppError(404, "That message is no longer there.");
      label = (m.text?.trim() || (m.mediaList ?? (m.media ? [m.media] : [])).map((f) => f.originalName).join(", ") || "A message").slice(0, 200);
    }
    return saved.change((s) => {
      const list = (s[user.userId] ??= []), had = list.find((x) => x.kind === kind && x.ref === ref);
      if (had) return { id: had.id };
      const id = randomUUID();
      list.push({ id, at: new Date().toISOString(), kind, bot, ref, label });
      return { id };
    });
  });
  on("post", "/app/saved/remove", "user", ({ user, body }) => {
    const id = str(body.id, "What to remove");
    saved.change((s) => void (s[user.userId] = (s[user.userId] ?? []).filter((x) => x.id !== id)));
  });

  const sweepFiles = () => goneFiles.change((s) => {
    for (const g of s.list.filter((x) => !x.half && pastKeeping(x.at))) rmSync(keptAt(g.id, goneFiles), { force: true });
    // The id stays, so its message keeps saying the file is gone.
  });
  on("get", "/app/files/gone", "user", ({ user }) => ({ ids: goneFiles.read().list.filter((g) => g.userId === user.userId && !g.half).map((g) => g.id) }));
  on("post", "/app/files/delete", "user", ({ user, body }) => {
    const id = str(body.id, "The file"), r = resolveMedia(user.userId, id);
    if (!r) throw new AppError(404, "That file isn't there any more.");
    putAway(goneFiles, { id: r.id, at: new Date().toISOString(), path: r.path, userId: user.userId }, r.path);
    sweepFiles();
  });
  on("post", "/app/files/restore", "user", ({ user, body }) => {
    const id = str(body.id, "The file"), g = goneFiles.read().list.find((x) => x.id === id && x.userId === user.userId && !x.half);
    if (!g || pastKeeping(g.at) || !existsSync(keptAt(g.id, goneFiles))) throw new AppError(404, "That file can no longer be brought back.");
    mkdirSync(dirname(g.path), { recursive: true });
    bringBack(keptAt(g.id, goneFiles), g.path, () => goneFiles.change((s) => void (s.list = s.list.filter((x) => x.id !== g.id))));
  });

  /* ── Plans ── */
  on("get", "/app/plans", "user", ({ user }) => ({ items: listMissionControl(user.userId, user.admin).filter((e) => e.exists).map((e) => ({ name: e.name, title: e.label, about: e.blurb, body: e.content, mtime: e.mtime })) }));
  on("put", "/app/plans", "user", ({ user, body }) => {
    const name = str(body.name, "The page"), now = readMissionControlFile(user.userId, user.admin, name);
    if (!now) throw new AppError(404, "That page isn't here.");
    if (typeof body.content !== "string") throw new AppError(400, "The words are missing.");
    if (body.mtime !== now.mtime) throw new AppError(409, "Someone changed this page while you were writing. Copy your words, close this and open it again.");
    const e = writeMissionControlFile(user.userId, user.admin, name, body.content)!;
    return { mtime: e.mtime };
  });

  /* ── All files ── */
  const root = (): string => {
    const r = (d.root ?? workRoot)();
    if (!r) throw new AppError(404, "No AHI folder on this server.");
    return r;
  };
  const fileAt = (user: UserConfig, rel: unknown): { r: string; path: string; abs: string } => {
    if (!isOwner(user)) throw new AppError(404, "Not found");
    const r = root(), path = str(rel, "The file", 2000).split("/").filter(Boolean).join("/"), abs = resolveDoc(r, path, "file", user.operator === true);
    if (!abs) throw new AppError(404, "That file isn't there any more.");
    return { r, path, abs };
  };
  on("get", "/app/docs/find", "owner", ({ c, user }) => {
    const r = root(), words = (c.req.query("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.join("").length) return { entries: [], more: false };
    const out: Array<{ path: string; name: string; kind: string; size?: number; modified?: string }> = [];
    const until = Date.now() + FIND_MS;
    // Nearest folders first, so what sits near the top is found before the time runs out.
    let level = [""], more = false;
    search: while (level.length) {
      const next: string[] = [];
      for (const dir of level) {
        if (Date.now() > until) {
          more = true;
          break search;
        }
        for (const e of listDocs(r, dir, user.operator === true) ?? []) {
          const at = e.path.toLowerCase();
          if (words.every((w) => at.includes(w)) && words.some((w) => e.name.toLowerCase().includes(w))) out.push({ path: e.path, name: e.name, kind: e.kind, size: e.size, modified: e.modified });
          if (e.kind === "folder" && e.hasChildren) next.push(e.path);
          if (out.length >= FIND_MAX) {
            more = true;
            break search;
          }
        }
      }
      level = next;
    }
    return { entries: out, more };
  });
  const at = (user: UserConfig, said: string): Shown | null => {
    const r = root();
    try {
      // Followed to where it really is, then asked for like any other path: what All files hides is not here either.
      const real = realpathSync(said.startsWith("~/") ? join(process.env.AHI_HOME || homedir(), said.slice(2)) : said), top = realpathSync(r);
      if (!real.startsWith(top + sep)) return null;
      const { path, abs } = fileAt(user, docPath(top, real));
      const st = statSync(abs);
      return { path, name: basename(path), size: st.size, modified: st.mtime.toISOString() };
    } catch {
      return null;
    }
  };
  on("get", "/app/docs/at", "owner", ({ c, user }) => ({ file: at(user, str(c.req.query("path"), "The file", 2000)) }));
  on("get", "/app/docs/download", "owner", ({ c, user }) => {
    const { r, abs, path } = fileAt(user, c.req.query("path")), fd = openInside(r, abs);
    if (fd === null) throw new AppError(404, "That file isn't there any more.");
    return new Response(Readable.toWeb(createReadStream("", { fd })) as ReadableStream, {
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(fstatSync(fd).size), "Content-Disposition": contentDisposition("attachment", basename(path)), "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
    });
  });
  on("post", "/app/docs/attach", "owner", async ({ user, body }) => {
    const { r, abs, path } = fileAt(user, body.path), fd = openInside(r, abs);
    if (fd === null) throw new AppError(404, "That file isn't there any more.");
    if (fstatSync(fd).size > ATTACH_MAX) {
      createReadStream("", { fd }).destroy();
      throw new AppError(413, "That file is too big to put on a message. The most is 50 MB.");
    }
    const parts: Buffer[] = [];
    for await (const b of createReadStream("", { fd })) parts.push(b as Buffer);
    const made = await saveUserAttachment({ userId: user.userId, fileName: basename(path), data: Buffer.concat(parts), mime: inferMime(path) });
    if (!made) throw new AppError(502, "The file could not be copied. Try again.");
    const { path: _p, ...media } = made.media;
    return { media };
  });

  const sweep = () => gone.change((s) => {
    const over = (x: Gone) => !x.half && pastKeeping(x.at);
    for (const g of s.list.filter(over)) rmSync(keptAt(g.id), { force: true });
    s.list = s.list.filter((x) => !over(x));
  });
  on("get", "/app/docs/deleted", "owner", ({ user }) => {
    sweep();
    return { items: gone.read().list.filter((g) => g.userId === user.userId && !g.half).reverse().map(({ id, at, path, size }) => ({ id, at, path, size })) };
  });
  on("post", "/app/docs/delete", "owner", ({ user, body }) => {
    if (body.sure !== true) throw new AppError(400, "Say yes first: this deletes the file from its folder.");
    const { path, abs } = fileAt(user, body.path);
    if (/^ahi_os(\/|$)/i.test(path)) throw new AppError(403, "The system's own files can't be deleted here.");
    const id = randomUUID();
    putAway(gone, { id, at: new Date().toISOString(), path, userId: user.userId }, abs);
    sweep();
    return { id };
  });
  on("post", "/app/docs/restore", "owner", ({ user, body }) => {
    const id = str(body.id, "The file"), g = gone.read().list.find((x) => x.id === id && x.userId === user.userId && !x.half);
    if (!g || pastKeeping(g.at) || !existsSync(keptAt(g.id))) throw new AppError(404, "That file can no longer be brought back.");
    const r = root(), up = dirname(g.path) === "." ? "" : dirname(g.path), dir = resolveDoc(r, up, "folder", user.operator === true);
    if (!dir) throw new AppError(409, "The folder it was in is gone. Add the folder again first.");
    if (readdirSync(dir).includes(basename(g.path))) throw new AppError(409, "A file with that name is there again already.");
    bringBack(keptAt(g.id), join(dir, basename(g.path)), () => gone.change((s) => void (s.list = s.list.filter((x) => x.id !== g.id))));
    return { path: g.path };
  });
  return { at, sweep: () => { sweepFiles(); sweep(); } };
}
