/**
 * Chat files: Michael sends Omer files in the app, and the paged
 * catalog behind the Media / Files / Links panel.
 *
 *  - the service route: no/wrong token 401, unset token 503, wrong user or
 *    agent 403 — before any byte lands in the media root
 *  - one call = ONE outbound message (stored once, delivered once, pushed
 *    once through the single broadcast path), files in the user's media root
 *  - audio is a FILE ("audio", with a real duration), never a voice note —
 *    for agent sends and for Omer's own uploads
 *  - downloads keep the original filename + extension (RFC 5987, UTF-8 safe)
 *  - the catalog: categories (audio in Files, voice notes nowhere), links,
 *    cursor paging that is stable while new items arrive, the archive past
 *    the live 500-message window, and "Show in chat" context
 */
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { Hono } from "hono";
import type { Context } from "hono";

const ROOT = mkdtempSync(join(tmpdir(), "chat-files-"));
process.env.AHI_GATEWAY_BUSINESS_DIR = join(ROOT, "business");
process.env.AHI_GATEWAY_STATE_DIR = join(ROOT, "state");
const FFMPEG = "/usr/bin/ffmpeg";

const { sendAgentFiles, cleanFileName, resolveMime } = await import("../src/chat-files/service.js");
const { registerChatFilesRoutes } = await import("../src/chat-files/routes.js");
const { buildCatalog, pageCatalog, extractLinks, encodeCursor, contextAround } = await import("../src/chat-files/catalog.js");
const { isAllowedUploadMime, typeFromUpload, contentDisposition, resolveMedia, registerMedia, mediaDownloadName } = await import("../src/media-store.js");
const { multiUserPaths } = await import("../src/multi-user-paths.js");
const { storeMessage, getMessagesForUser, getFullThreadForUser, getArchivedMessagesForUser, LIVE_THREAD_CAP, upsertMessageById } = await import("../src/message-store.js");
const { previewText } = await import("../src/push.js");
const { buildThreadTail } = await import("../src/thread-tail.js");
type MessageEvent = import("../src/websocket.js").MessageEvent;

after(() => rmSync(ROOT, { recursive: true, force: true }));

const TOKEN = "test-service-token";
const USERS: Record<string, { userId: string; name: string; agents: string[]; telegramChatId: number | null }> = {
  omer: { userId: "omer", name: "Omer", agents: ["michael", "avi"], telegramChatId: 1 },
  dana: { userId: "dana", name: "Dana", agents: ["miriam"], telegramChatId: 2 },
};

function tone(name: string, seconds = 1): Uint8Array {
  const out = join(ROOT, `src-${Math.random().toString(36).slice(2)}-${name}`);
  execFileSync(FFMPEG, ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, out]);
  const data = readFileSync(out);
  rmSync(out);
  return new Uint8Array(data);
}

const PNG = new Uint8Array(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
);
const PDF = new Uint8Array(Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"));

function deps() {
  const sent: MessageEvent[] = [];
  return {
    sent,
    deps: {
      user: (id: string) => USERS[id] ?? null,
      bots: () => ["michael", "avi", "miriam"],
      broadcast: (e: MessageEvent) => sent.push(e),
      now: () => new Date("2026-10-13T10:00:00Z"),
    },
  };
}

function app(opts: { token?: string | undefined; threads?: Record<string, MessageEvent[]>; user?: string | null } = {}) {
  const { sent, deps: d } = deps();
  const a = new Hono();
  registerChatFilesRoutes(a, {
    ...d,
    serviceToken: () => ("token" in opts ? opts.token : TOKEN),
    resolveUser: (_c: Context) => (opts.user === null ? null : USERS[opts.user ?? "omer"]),
    thread: (bot: string, userId: string) => (opts.threads?.[`${bot}/${userId}`] ?? []),
  });
  return { app: a, sent };
}

function form(fields: Record<string, string>, files: Array<{ name: string; data: Uint8Array; type?: string }>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  for (const file of files) f.append("file", new Blob([file.data], { type: file.type ?? "application/octet-stream" }), file.name);
  return f;
}

function mediaFilesFor(userId: string): string[] {
  const root = multiUserPaths(userId).mediaRoot;
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.name !== "media-index.json") out.push(e.name);
    }
  };
  walk(root);
  return out;
}

describe("POST /api/chat/files — auth", () => {
  const body = () => form({ to: "omer", bot: "michael" }, [{ name: "a.png", data: PNG }]);

  it("no token → 401, wrong token → 401, nothing sent", async () => {
    const { app: a, sent } = app();
    assert.equal((await a.request("/api/chat/files", { method: "POST", body: body() })).status, 401);
    const wrong = await a.request("/api/chat/files", { method: "POST", body: body(), headers: { authorization: "Bearer nope" } });
    assert.equal(wrong.status, 401);
    assert.equal(sent.length, 0);
  });

  it("service token unset → 503 (closed, not open)", async () => {
    const { app: a } = app({ token: undefined });
    const r = await a.request("/api/chat/files", { method: "POST", body: body(), headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal(r.status, 503);
  });

  it("wrong user / agent the user doesn't have / unknown agent → 403, no file written", async () => {
    const { app: a, sent } = app();
    const h = { authorization: `Bearer ${TOKEN}` };
    const cases = [
      { to: "nobody", bot: "michael" },
      { to: "dana", bot: "michael" }, // Dana doesn't have Michael
      { to: "omer", bot: "ghost" },
    ];
    for (const c of cases) {
      const r = await a.request("/api/chat/files", { method: "POST", body: form(c, [{ name: "x.png", data: PNG }]), headers: h });
      assert.equal(r.status, 403, JSON.stringify(c));
      // the query-string recipient is refused before the body is read
      const q = await a.request(`/api/chat/files?to=${c.to}&bot=${c.bot}`, { method: "POST", body: form(c, [{ name: "x.png", data: PNG }]), headers: h });
      assert.equal(q.status, 403);
    }
    assert.equal(sent.length, 0);
    assert.deepEqual(mediaFilesFor("dana"), []);
    assert.deepEqual(mediaFilesFor("nobody"), []);
  });

  it("refuses an unsupported type with 415 and writes nothing", async () => {
    const { app: a, sent } = app();
    const before = mediaFilesFor("omer").length;
    const r = await a.request("/api/chat/files", {
      method: "POST",
      body: form({ to: "omer" }, [{ name: "ok.png", data: PNG }, { name: "tool.exe", data: PDF }]),
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(r.status, 415);
    assert.equal(sent.length, 0);
    assert.equal(mediaFilesFor("omer").length, before);
  });
});

describe("agent sends → one outbound message", () => {
  it("mp3 + pdf + png: ONE message from Michael, media in Omer's root, one broadcast", async () => {
    const { app: a, sent } = app();
    const mp3 = tone("sig.mp3", 1);
    const r = await a.request("/api/chat/files", {
      method: "POST",
      body: form({ to: "omer", bot: "michael", caption: "The signature." }, [
        { name: "Message-from-Michael.mp3", data: mp3, type: "application/octet-stream" },
        { name: "brief.pdf", data: PDF },
        { name: "shot.png", data: PNG, type: "image/png" },
      ]),
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(r.status, 200);
    const json = (await r.json()) as { messageId: string | null; media: Array<{ type: string; name: string; durationSec?: number }> };
    assert.equal(sent.length, 1, "exactly one broadcast = one store, one delivery, one push");
    const e = sent[0];
    assert.equal(e.direction, "out");
    assert.equal(e.bot, "michael");
    assert.equal(e.userId, "omer");
    assert.equal(e.text, "The signature.");
    assert.equal(e.contentType, "photo");
    assert.deepEqual(e.meta?.agentFiles, { by: "michael" });
    assert.equal(e.mediaList?.length, 3);
    assert.equal(e.media?.id, e.mediaList?.[0].id);
    assert.deepEqual(json.media.map((m) => m.type), ["audio", "document", "image"]);
    // Audio is a FILE with its real name and a measured duration — not a voice note.
    const audio = e.mediaList![0];
    assert.equal(audio.type, "audio");
    assert.equal(audio.originalName, "Message-from-Michael.mp3");
    assert.equal(audio.mime, "audio/mpeg");
    assert.ok(audio.durationSec && Math.abs(audio.durationSec - 1) < 0.2, `duration ${audio.durationSec}`);
    assert.equal(audio.transcript, undefined);
    // Stored under Omer's media root and resolvable through his access check only.
    const rec = resolveMedia("omer", audio.id);
    assert.ok(rec && rec.path.startsWith(multiUserPaths("omer").mediaRoot + "/"));
    assert.equal(rec!.source, "agent");
    assert.equal(resolveMedia("dana", audio.id), null);
    assert.equal(mediaDownloadName(rec!), "Message-from-Michael.mp3");
  });

  it("goes through the real store once, and the push names the file", async () => {
    const { deps: d } = deps();
    const stored: MessageEvent[] = [];
    const r = await sendAgentFiles(
      { ...d, broadcast: (ev) => { storeMessage(ev); stored.push(ev); } },
      { to: "omer", bot: "avi", files: [{ name: "AHI-Signal.mp3", data: tone("s.mp3") }] },
    );
    assert.ok(r.ok);
    const thread = getMessagesForUser("avi", "omer", 50);
    assert.equal(thread.filter((m) => m.meta?.messageId === r.event.meta?.messageId).length, 1);
    assert.equal(r.event.contentType, "document");
    assert.equal(r.event.mediaList, undefined, "single file → media only, like /app/send");
    assert.equal(previewText(r.event), "📎 AHI-Signal.mp3");
  });

  it("caps: 11 files → 400, empty → 400, no files → 400", async () => {
    const { deps: d, sent } = deps();
    const many = Array.from({ length: 11 }, (_, i) => ({ name: `${i}.png`, data: PNG }));
    assert.deepEqual(await sendAgentFiles(d, { to: "omer", bot: "michael", files: many }).then((x) => !x.ok && x.status), 400);
    assert.deepEqual(await sendAgentFiles(d, { to: "omer", bot: "michael", files: [{ name: "e.pdf", data: new Uint8Array() }] }).then((x) => !x.ok && x.status), 400);
    assert.deepEqual(await sendAgentFiles(d, { to: "omer", bot: "michael", files: [] }).then((x) => !x.ok && x.status), 400);
    assert.equal(sent.length, 0);
  });

  it("names: no directories, no leading dots, extension kept; mime by extension", () => {
    assert.equal(cleanFileName("../../etc/passwd"), "passwd");
    assert.equal(cleanFileName("..\\x\\.hidden.mp3"), "hidden.mp3");
    assert.equal(cleanFileName(`${"a".repeat(300)}.mp3`).endsWith(".mp3"), true);
    assert.equal(cleanFileName(`${"a".repeat(300)}.mp3`).length, 160);
    assert.equal(resolveMime("x.mp3", "application/octet-stream"), "audio/mpeg");
    assert.equal(resolveMime("x.mp3", "text/html"), "audio/mpeg", "a known extension beats the claim");
    assert.equal(resolveMime("x.unknownext", "application/pdf"), "application/pdf");
  });

  it("the thread tail tells the agent which files it sent", () => {
    const tail = buildThreadTail(
      [
        { type: "message", bot: "michael", direction: "in", contentType: "text", text: "send me the sound", timestamp: "2026-10-13T09:59:00Z", chatId: 1, userId: "omer", senderName: "Omer" },
        { type: "message", bot: "michael", direction: "out", contentType: "document", text: "", timestamp: "2026-10-13T10:00:00Z", chatId: 1, userId: "omer", senderName: "Omer", meta: { agentFiles: { by: "michael" } }, media: { id: "m1", type: "audio", path: "/x", originalName: "Message-from-Michael.mp3", mime: "audio/mpeg", size: 1 } },
        { type: "message", bot: "michael", direction: "in", contentType: "text", text: "thanks", timestamp: "2026-10-13T10:01:00Z", chatId: 1, userId: "omer", senderName: "Omer" },
      ],
      { userName: "Omer", agentName: "Michael", now: new Date("2026-10-13T10:02:00Z"), timeZone: "America/New_York" },
    );
    assert.match(tail, /\(sent files: Message-from-Michael\.mp3\)/);
  });
});

describe("audio and video are files — Omer's uploads too", () => {
  it("mp3, m4a, ogg, wav allowed and typed audio, never voice", () => {
    for (const [mime, name] of [
      ["audio/mpeg", "a.mp3"],
      ["audio/mp4", "a.m4a"],
      ["audio/x-m4a", "a.m4a"],
      ["audio/ogg", "a.ogg"],
      ["audio/wav", "a.wav"],
      ["", "a.mp3"],
      ["application/octet-stream", "a.wav"],
    ]) {
      assert.equal(isAllowedUploadMime(mime, name), true, `${mime} ${name}`);
      assert.equal(typeFromUpload(mime, name), "audio", `${mime} ${name}`);
    }
  });
  it("mp4, mov, webm allowed and typed video; other audio/video still refused", () => {
    assert.equal(typeFromUpload("video/mp4", "v.mp4"), "video");
    assert.equal(typeFromUpload("video/quicktime", "v.mov"), "video");
    assert.equal(isAllowedUploadMime("video/quicktime", "v.mov"), true);
    assert.equal(isAllowedUploadMime("audio/flac", "a.flac"), false);
    assert.equal(isAllowedUploadMime("video/x-msvideo", "a.avi"), false);
    assert.equal(typeFromUpload("application/pdf", "a.pdf"), "document");
    assert.equal(typeFromUpload("image/png", "a.png"), "image");
  });
});

describe("download headers keep the original filename", () => {
  it("ASCII name: plain filename= and filename*=", () => {
    const h = contentDisposition("attachment", "Message-from-Michael.mp3");
    assert.equal(h, `attachment; filename="Message-from-Michael.mp3"; filename*=UTF-8''Message-from-Michael.mp3`);
  });
  it("Hebrew name: ASCII fallback + UTF-8 original, and a Response accepts it", () => {
    const h = contentDisposition("inline", "שלום world.mp3");
    assert.match(h, /^inline; filename="____ world\.mp3"; filename\*=UTF-8''%D7%A9%D7%9C%D7%95%D7%9D%20world\.mp3$/);
    assert.doesNotThrow(() => new Response("x", { headers: { "Content-Disposition": h } }));
  });
  it("quotes, CR/LF and paths can't break out of the header", () => {
    const h = contentDisposition("attachment", 'a"b\r\nSet-Cookie: x/../evil.mp3');
    assert.ok(!/[\r\n]/.test(h));
    assert.match(h, /filename="abSet-Cookie: x\.\.evil\.mp3"|filename="evil\.mp3"/);
  });
});

// ── catalog ─────────────────────────────────────────────────────────────

let seq = 0;
function msg(over: Partial<MessageEvent> & { at: string }): MessageEvent {
  const { at, ...rest } = over;
  return {
    type: "message",
    bot: "michael",
    direction: "out",
    contentType: "text",
    text: "",
    timestamp: at,
    chatId: 1,
    userId: "omer",
    senderName: "Omer",
    meta: { messageId: `msg-${++seq}` },
    ...rest,
  } as MessageEvent;
}
function ref(id: string, type: string, name = `${id}.bin`) {
  return { id, type, path: `/secret/${id}`, originalName: name, mime: "x/y", size: 10 } as MessageEvent["media"] & object;
}

describe("catalog", () => {
  const thread = [
    msg({ at: "2026-10-01T10:00:00Z", direction: "in", contentType: "photo", media: ref("img1", "image"), text: "look" }),
    msg({ at: "2026-10-02T10:00:00Z", contentType: "voice", media: ref("v1", "voice"), text: "see https://spoken.example.com/x" }),
    msg({ at: "2026-10-03T10:00:00Z", contentType: "document", media: ref("a1", "audio", "song.mp3") }),
    msg({ at: "2026-10-04T10:00:00Z", direction: "in", text: "check https://example.com/a, and (https://x.io/b).", contentType: "text" }),
    msg({ at: "2026-10-05T10:00:00Z", contentType: "photo", media: ref("img2", "image"), mediaList: [ref("img2", "image"), ref("vid1", "video"), ref("d1", "document", "a.pdf")] }),
  ];

  it("media = images + video, files = documents + audio, voice notes in neither", () => {
    const media = buildCatalog(thread, "media");
    // newest first; same-message siblings ordered by key (total order)
    assert.deepEqual(media.map((i) => i.media?.id), ["img2", "vid1", "img1"]);
    assert.equal(media[1].kind, "video");
    const files = buildCatalog(thread, "files");
    assert.deepEqual(files.map((i) => i.media?.id), ["d1", "a1"]);
    assert.equal(files[1].kind, "audio");
    assert.ok(!files.concat(media).some((i) => i.media?.type === "voice"));
  });

  it("items carry sender, direction, message id — never the server path", () => {
    const [img1] = buildCatalog(thread, "media").filter((i) => i.media?.id === "img1");
    assert.equal(img1.sender, "Omer");
    assert.equal(img1.direction, "in");
    assert.equal(img1.messageId, thread[0].meta?.messageId);
    assert.equal((img1.media as Record<string, unknown>).path, undefined);
    const [d1] = buildCatalog(thread, "files");
    assert.equal(d1.sender, "Michael");
  });

  it("links: extracted from text, punctuation trimmed, spoken URLs in voice notes skipped", () => {
    assert.deepEqual(extractLinks("check https://example.com/a, and (https://x.io/b)."), ["https://example.com/a", "https://x.io/b"]);
    const links = buildCatalog(thread, "links");
    assert.deepEqual(links.map((l) => l.url), ["https://example.com/a", "https://x.io/b"], "in the order written");
    assert.equal(links[0].sender, "Omer");
    assert.equal(links[0].title, "example.com/a");
    assert.match(links[0].snippet ?? "", /check https:\/\/example\.com\/a/);
  });

  it("cursor paging walks everything exactly once, and is stable as new items arrive", () => {
    const many: MessageEvent[] = [];
    for (let i = 0; i < 95; i++) {
      many.push(msg({ at: new Date(Date.UTC(2026, 6, 1) + i * 3_600_000).toISOString(), contentType: "photo", media: ref(`p${i}`, "image") }));
    }
    // two items on the same instant: the key breaks the tie
    many.push(msg({ at: many[50].timestamp, contentType: "photo", media: ref("twin", "image") }));
    let items = buildCatalog(many, "media");
    const seen: string[] = [];
    let cursor: string | null = null;
    let first = true;
    while (first || cursor) {
      const page = pageCatalog(items, cursor, 20);
      seen.push(...page.items.map((i) => i.media!.id));
      cursor = page.nextCursor;
      if (first) {
        // a new photo arrives after page one — the next page must not shift
        many.push(msg({ at: "2026-12-01T00:00:00Z", contentType: "photo", media: ref("fresh", "image") }));
        items = buildCatalog(many, "media");
        first = false;
      }
    }
    assert.equal(seen.length, 96);
    assert.equal(new Set(seen).size, 96);
    assert.ok(!seen.includes("fresh"));
  });

  it("context: the messages around one id", () => {
    const around = contextAround(thread, thread[2].meta!.messageId!, 1)!;
    assert.deepEqual(around.map((m) => m.timestamp), [thread[1].timestamp, thread[2].timestamp, thread[3].timestamp]);
    assert.equal(contextAround(thread, "missing", 3), null);
  });
});

describe("GET /app/media + /app/media/context", () => {
  const threads = {
    "michael/omer": [
      msg({ at: "2026-10-01T00:00:00Z", contentType: "document", media: ref("f1", "document", "one.pdf") }),
      msg({ at: "2026-10-02T00:00:00Z", contentType: "document", media: ref("f2", "audio", "two.mp3") }),
    ],
    "avi/omer": [msg({ at: "2026-10-03T00:00:00Z", bot: "avi", contentType: "document", media: ref("f3", "document", "three.pdf") })],
  };

  it("401 signed out, 403 for an agent you don't have, 400 for a bad category", async () => {
    assert.equal((await app({ user: null, threads }).app.request("/app/media?category=files")).status, 401);
    assert.equal((await app({ threads }).app.request("/app/media?category=files&bot=miriam")).status, 403);
    assert.equal((await app({ threads }).app.request("/app/media?category=nope")).status, 400);
  });

  it("one agent, all agents, and the cursor", async () => {
    const { app: a } = app({ threads });
    const one = (await (await a.request("/app/media?category=files&bot=michael")).json()) as { items: Array<{ media: { id: string } }>; nextCursor: string | null };
    assert.deepEqual(one.items.map((i) => i.media.id), ["f2", "f1"]);
    assert.equal(one.nextCursor, null);
    const all = (await (await a.request("/app/media?category=files&bot=all&limit=2")).json()) as { items: Array<{ media: { id: string }; bot: string }>; nextCursor: string };
    assert.deepEqual(all.items.map((i) => i.media.id), ["f3", "f2"]);
    const next = (await (await a.request(`/app/media?category=files&bot=all&limit=2&cursor=${all.nextCursor}`)).json()) as { items: Array<{ media: { id: string } }>; nextCursor: string | null };
    assert.deepEqual(next.items.map((i) => i.media.id), ["f1"]);
    assert.equal(next.nextCursor, null);
    assert.equal(typeof encodeCursor({ timestamp: "t", key: "k" }), "string");
  });

  it("context: 404 unknown, 403 foreign agent, messages around the id", async () => {
    const { app: a } = app({ threads });
    const id = threads["michael/omer"][1].meta!.messageId!;
    const ok = (await (await a.request(`/app/media/context?bot=michael&id=${id}&span=5`)).json()) as { messages: MessageEvent[] };
    assert.equal(ok.messages.length, 2);
    assert.equal((await a.request(`/app/media/context?bot=michael&id=nope`)).status, 404);
    assert.equal((await a.request(`/app/media/context?bot=miriam&id=${id}`)).status, 403);
  });
});

describe("history past the live window is archived, not dropped", () => {
  it("the 501st message moves the oldest to the archive; the full thread has all", () => {
    const n = LIVE_THREAD_CAP + 7;
    for (let i = 0; i < n; i++) {
      storeMessage(msg({ at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(), bot: "eli", text: `m${i}` }));
    }
    assert.equal(getMessagesForUser("eli", "omer", 10_000).length, LIVE_THREAD_CAP);
    const archived = getArchivedMessagesForUser("eli", "omer");
    assert.deepEqual(archived.map((m) => m.text), ["m0", "m1", "m2", "m3", "m4", "m5", "m6"]);
    const full = getFullThreadForUser("eli", "omer");
    assert.equal(full.length, n);
    assert.deepEqual(full.slice(0, 2).map((m) => m.text), ["m0", "m1"]);
    assert.equal(full[n - 1].text, `m${n - 1}`);
  });
  it("a card that has moved to the archive is still brought up to date, in its place; the others stay as they were", () => {
    const at = (i: number) => new Date(Date.UTC(2026, 1, 1) + i * 60_000).toISOString();
    storeMessage(msg({ at: at(0), bot: "bot", text: "before" }));
    const card = msg({ at: at(1), bot: "bot", text: "call", meta: { messageId: "card-old", voiceSession: { lines: 1 } } } as any);
    storeMessage(card);
    for (let i = 2; i < LIVE_THREAD_CAP + 5; i++) storeMessage(msg({ at: at(i), bot: "bot", text: `m${i}` }));
    assert.ok(!getMessagesForUser("bot", "omer", 10_000).some((m) => m.meta?.messageId === "card-old"));
    const now = upsertMessageById({ ...card, timestamp: at(900), text: "the whole call", meta: { messageId: "card-old", voiceSession: { lines: 40 } } } as any);
    assert.equal(now?.text, "the whole call");
    const old = getArchivedMessagesForUser("bot", "omer");
    assert.deepEqual(old.slice(0, 3).map((m) => [m.text, m.timestamp]), [["before", at(0)], ["the whole call", at(1)], ["m2", at(2)]]);
    assert.equal((old[1].meta as any).voiceSession.lines, 40);
    assert.equal(getFullThreadForUser("bot", "omer").length, LIVE_THREAD_CAP + 5, "none twice");
    assert.equal(upsertMessageById({ ...card, meta: { messageId: "nobody" } } as any), null);
  });
});

describe("media index", () => {
  it("still resolves a record after many newer ones (cap raised from 2000)", async () => {
    const dir = join(multiUserPaths("ruth").mediaRoot, "2026-10-13");
    execFileSync("mkdir", ["-p", dir]);
    const file = join(dir, "keep.pdf");
    execFileSync("sh", ["-c", `printf '%%PDF-1.4' > "${file}"`]);
    const first = await registerMedia({ userId: "ruth", source: "ui-upload", type: "document", filePath: file });
    // Write 2,100 newer records straight into the index the way registerMedia does.
    const idxPath = join(multiUserPaths("ruth").mediaRoot, "media-index.json");
    const records = JSON.parse(readFileSync(idxPath, "utf8"));
    for (let i = 0; i < 2100; i++) records.push({ ...records[0], id: `filler-${i}` });
    execFileSync("sh", ["-c", `cat > "${idxPath}"`], { input: JSON.stringify(records) });
    await registerMedia({ userId: "ruth", source: "ui-upload", type: "document", filePath: file });
    assert.ok(resolveMedia("ruth", first.id), "the old record survived the next write");
  });
});
