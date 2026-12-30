/**
 * Shareable voice notes — GET /ui/media/:id/m4a.
 *
 * Runs the real ffmpeg against a real OGG/Opus note in a scratch business
 * root, then reads the result back with ffprobe: the point is that an iPhone
 * gets AAC in an MP4 container, not that some function was called.
 */
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const ROOT = mkdtempSync(join(tmpdir(), "media-share-"));
process.env.AHI_GATEWAY_BUSINESS_DIR = join(ROOT, "business");
const FFMPEG = "/usr/bin/ffmpeg";
const FFPROBE = "/usr/bin/ffprobe";

// A wrapper that counts invocations, so "converted once" is measured.
const COUNT = join(ROOT, "ffmpeg-calls");
const COUNTING = join(ROOT, "ffmpeg-counting.sh");
writeFileSync(COUNTING, `#!/bin/sh\necho x >> "${COUNT}"\nexec ${FFMPEG} "$@"\n`);
chmodSync(COUNTING, 0o755);
const calls = () => (existsSync(COUNT) ? readFileSync(COUNT, "utf8").trim().split("\n").filter(Boolean).length : 0);

const { registerMedia } = await import("../src/media-store.js");
const { voiceShareResponse, shareCachePath } = await import("../src/media-share.js");
const { multiUserPaths } = await import("../src/multi-user-paths.js");

async function note(userId: string, name: string, type: "voice" | "document" = "voice") {
  const dir = join(multiUserPaths(userId).mediaRoot, "2026-10-08");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  // 2 s of tone as OGG/Opus — the format the gateway writes for voice notes.
  execFileSync(FFMPEG, ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "libopus", "-b:a", "32k", file]);
  return registerMedia({ userId, bot: "michael", source: "ui-upload", type, filePath: file, mime: "audio/ogg" });
}

function probe(bytes: Buffer) {
  const f = join(ROOT, `probe-${Math.random().toString(36).slice(2)}.m4a`);
  writeFileSync(f, bytes);
  const out = JSON.parse(
    execFileSync(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", f], { encoding: "utf8" }),
  );
  rmSync(f);
  return { codec: out.streams[0].codec_name as string, format: out.format.format_name as string, duration: Number(out.format.duration) };
}

before(() => {
  process.env.FFMPEG_BIN = COUNTING;
});
after(() => {
  delete process.env.FFMPEG_BIN;
  rmSync(ROOT, { recursive: true, force: true });
});

describe("GET /ui/media/:id/m4a — voice note as AAC for sharing", () => {
  it("converts an OGG/Opus voice note to AAC in an MP4 container", async () => {
    const rec = await note("omer", "reply-1.ogg");
    const res = await voiceShareResponse("omer", rec.id);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "audio/mp4");
    assert.match(res.headers.get("cache-control") ?? "", /private/);
    const p = probe(Buffer.from(await res.arrayBuffer()));
    assert.equal(p.codec, "aac");
    assert.match(p.format, /mp4|m4a|mov/);
    assert.ok(Math.abs(p.duration - 2) < 0.2, `duration ${p.duration}`);
    // The in-app original is untouched.
    assert.equal(rec.mime, "audio/ogg");
    assert.ok(existsSync(rec.path));
  });

  it("converts once per note: the second ask is served from the cache", async () => {
    const rec = await note("omer", "reply-2.ogg");
    const before = calls();
    assert.equal((await voiceShareResponse("omer", rec.id)).status, 200);
    assert.equal(calls(), before + 1);
    assert.ok(existsSync(shareCachePath(rec)));
    assert.equal((await voiceShareResponse("omer", rec.id)).status, 200);
    assert.equal(calls(), before + 1, "no second ffmpeg run");
  });

  it("two asks at once (Share, then Save) share one conversion", async () => {
    const rec = await note("omer", "reply-3.ogg");
    const before = calls();
    const [a, b] = await Promise.all([voiceShareResponse("omer", rec.id), voiceShareResponse("omer", rec.id)]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(calls(), before + 1);
  });

  it("a cached copy older than its source is rebuilt", async () => {
    const rec = await note("omer", "reply-4.ogg");
    await voiceShareResponse("omer", rec.id);
    const before = calls();
    const later = new Date(Date.now() + 60_000);
    utimesSync(rec.path, later, later);
    assert.equal((await voiceShareResponse("omer", rec.id)).status, 200);
    assert.equal(calls(), before + 1);
  });

  it("a failed conversion is a 500, leaves no cache or partial file, and the next ask retries", async () => {
    const rec = await note("omer", "reply-5.ogg");
    process.env.FFMPEG_BIN = "/bin/false";
    try {
      const res = await voiceShareResponse("omer", rec.id);
      assert.equal(res.status, 500);
    } finally {
      process.env.FFMPEG_BIN = COUNTING;
    }
    const cacheDir = join(multiUserPaths("omer").mediaRoot, "share");
    assert.equal(existsSync(shareCachePath(rec)), false);
    assert.deepEqual(readdirSync(cacheDir).filter((f) => f.endsWith(".part")), []);
    assert.equal((await voiceShareResponse("omer", rec.id)).status, 200);
  });

  it("only voice notes convert", async () => {
    const rec = await note("omer", "file.ogg", "document");
    assert.equal((await voiceShareResponse("omer", rec.id)).status, 415);
  });

  it("an unknown id, or another user's note, is a 404", async () => {
    assert.equal((await voiceShareResponse("omer", "no-such-id")).status, 404);
    const theirs = await note("dana", "theirs.ogg");
    assert.equal((await voiceShareResponse("omer", theirs.id)).status, 404);
    assert.equal(existsSync(shareCachePath({ userId: "omer", id: theirs.id })), false);
  });

  it("the cache lives under the owner's media root, never outside it", () => {
    const root = multiUserPaths("omer").mediaRoot;
    assert.ok(shareCachePath({ userId: "omer", id: "lxyz-1234abcd" }).startsWith(join(root, "share") + "/"));
    const hostile = shareCachePath({ userId: "omer", id: "../../etc/passwd" });
    assert.ok(hostile.startsWith(join(root, "share") + "/"));
    assert.doesNotMatch(hostile, /\.\./);
  });
});
