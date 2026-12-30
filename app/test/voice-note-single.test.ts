/* ============================================================
   voice-note-single.test.ts — one reply, one voice note.

   THE BUG. A reply whose spoken text ran past 3500 characters went out as
   N separate voice notes, one per TTS chunk. Omer wants every reply as ONE
   note, however long. The chunks are still synthesized separately (each
   provider has a per-request cap) — they are joined into a single Opus
   stream before anything is sent.

   The seam is the per-chunk provider call (`__setChunkSynthesizerForTests`):
   each chunk becomes one second of a real OGG/Opus tone, so the join, the
   duration and the delivery paths all run for real with no TTS spend.
   ============================================================ */

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "voice-note-single-"));
process.env.AHI_GATEWAY_STATE_DIR = join(root, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(root, "business");
// Provider resolution only checks that a key is present; the seam below
// means nothing is ever sent with it.
process.env.OPENAI_API_KEY ||= "test-not-a-key";

const voiceOut = await import("../src/voice-out.js");
const { broadcastDashboardAgentReply } = await import("../src/dashboard.js");
const { sendResponse } = await import("../src/telegram.js");
const { getMessagesForUser } = await import("../src/message-store.js");

const SAMPLE_RATE = 24000;

function toneOgg(freq: number, seconds = 1): Buffer {
  const samples = Math.round(SAMPLE_RATE * seconds);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * freq * i) / SAMPLE_RATE)), i * 2);
  }
  return voiceOut.pcmToOgg(pcm, SAMPLE_RATE);
}

let synthCalls = 0;
voiceOut.__setChunkSynthesizerForTests(async () => {
  synthCalls += 1;
  return { audioBuffer: toneOgg(300 + synthCalls * 50), mimeType: "audio/ogg" };
});

after(() => {
  voiceOut.__setChunkSynthesizerForTests(null);
  rmSync(root, { recursive: true, force: true });
});

function probe(buf: Buffer): { duration: number; streams: number } {
  const file = join(root, `probe-${Date.now()}-${Math.random()}.ogg`);
  writeFileSync(file, buf);
  const out = execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration:stream=index", "-of", "json", file,
  ]).toString();
  const parsed = JSON.parse(out) as { format: { duration: string }; streams: unknown[] };
  return { duration: Number(parsed.format.duration), streams: parsed.streams.length };
}

/** Prose of about `chars` characters, in sentences, like a real reply. */
function prose(chars: number): string {
  const sentence = "The lease on the second car came in lower than the dealer first quoted, and the fees check out. ";
  return sentence.repeat(Math.ceil(chars / sentence.length)).slice(0, chars).trim() + ".";
}

test("chunks join into one Opus stream whose length is the sum of the parts", async () => {
  const joined = await voiceOut.joinOggChunks([toneOgg(300), toneOgg(400), toneOgg(500)]);
  const { duration, streams } = probe(joined);
  assert.equal(streams, 1);
  assert.ok(Math.abs(duration - 3) < 0.1, `duration ${duration}s, expected ~3s`);
});

for (const chars of [4000, 10_000]) {
  test(`a ${chars}-char reply synthesizes to exactly one note`, async () => {
    synthCalls = 0;
    const notes = await voiceOut.synthesizeVoiceNotes({ text: prose(chars), provider: "openai" });
    assert.ok(synthCalls >= 2, `expected the text to need several TTS chunks, got ${synthCalls}`);
    assert.equal(notes.length, 1);
    const { duration } = probe(notes[0].audioBuffer);
    assert.ok(Math.abs(duration - synthCalls) < 0.1, `duration ${duration}s for ${synthCalls} one-second chunks`);
  });
}

test("only a note over the voice cap falls back to parts", async () => {
  synthCalls = 0;
  const notes = await voiceOut.synthesizeVoiceNotes({ text: prose(10_000), provider: "openai" }, 1000);
  assert.equal(notes.length, synthCalls);
  assert.ok(notes.length > 1);
});

test("dashboard: a long reply is one voice item and one Telegram sendVoice", async () => {
  let sendVoice = 0;
  let sendMessage = 0;
  const instance = {
    config: { voice: "cedar", ttsProvider: "openai" },
    bot: {
      api: {
        sendVoice: async () => { sendVoice += 1; },
        sendMessage: async () => { sendMessage += 1; },
      },
    },
  };
  const userId = "voice-note-single-dash";
  await broadcastDashboardAgentReply({
    instance: instance as never,
    botName: "michael",
    response: prose(10_000),
    inputWasVoice: true,
    user: { userId, name: "Test", telegramChatId: 4242 } as never,
    chatId: 4242,
    source: "app",
  });
  const voiceItems = getMessagesForUser("michael", userId).filter((m) => m.contentType === "voice");
  assert.equal(voiceItems.length, 1);
  assert.equal(sendVoice, 1);
  assert.equal(sendMessage, 0);
});

test("telegram: a long reply is one sendVoice", async () => {
  let replyWithVoice = 0;
  const ctx = {
    chat: { id: 4243 },
    replyWithVoice: async () => { replyWithVoice += 1; },
    replyWithChatAction: async () => {},
    replyWithDocument: async () => {},
    reply: async () => {},
  };
  const result = await sendResponse(
    ctx as never, "michael", "cedar", prose(10_000), true, "voice-note-single-tg", "openai",
  );
  assert.equal(replyWithVoice, 1);
  assert.equal(result.voiceMedia.length, 1);
});
