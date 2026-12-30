/** A live call picked up on another device: the first is told, the second gets what was said, and nobody else's call can be taken. */
import { strict as assert } from "node:assert";
import { after, before, test } from "node:test";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket as WsClient } from "ws";

const dir = mkdtempSync(join(tmpdir(), "ahi-take-"));
process.env.AHI_GATEWAY_STATE_DIR = join(dir, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(dir, "business");
process.env.HOME = dir;
process.env.CALL_RESUME_GRACE_MS = "300";
const { handleUpgrade, liveAppCall, onAppCallChange, setVoiceModeEnabled, setVoiceTurnHandler, __setSocketAuthForTests } = await import("../src/websocket.js");
const { __setVoiceSttFactoryForTests, __resetVoiceSttFactoryForTests } = await import("../src/voice/stt-select.js");
const BOT = "takebot", who = (name: string) => ({ token: `${name}-take-token`, name, userId: name, telegramChatId: null, timezone: "America/New_York", locationLabel: "Springfield", agents: [BOT], admin: false }) as any;
const omer = who("omer"), dina = who("dina"), changes: string[] = [], turns: any[] = [], says: Array<(t: string) => void> = [];
let server: Server, port = 0;
const until = async (fn: () => unknown, what: string) => { for (let i = 0; i < 600; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error(`timed out: ${what}`); };
const device = async (user: any, name: string) => {
  const ws = new WsClient(`ws://127.0.0.1:${port}/ui/ws?token=${user.token}`, { headers: { cookie: `ahi_device=${name}` } }), got: any[] = [];
  ws.on("message", (d, bin) => bin || got.push(JSON.parse(d.toString())));
  await once(ws, "open");
  await until(() => got.some((m) => m.type === "history"), "history");
  return { ws, of: (t: string) => got.filter((m) => m.type === t), send: (m: object) => ws.send(JSON.stringify(m)) };
};

before(async () => {
  setVoiceModeEnabled(BOT, true);
  onAppCallChange((u) => changes.push(u));
  setVoiceTurnHandler((a: any) => void turns.push(a));
  __setSocketAuthForTests((req) => (String(req.url).includes(dina.token) ? dina : omer));
  __setVoiceSttFactoryForTests(async (_b: string, cb: any) => { says.push((t) => { cb.onSpeechStart?.(); cb.onSpeechEnd?.(); cb.onTurnEnd?.(t, { sttMs: 5, audioSec: 1, nativeTurnEnd: true }); }); return { usage: null, feed() {}, endUtterance: async () => {}, close: async () => null } as any; });
  server = createServer((_q, r) => r.end());
  server.on("upgrade", (q, s, h) => handleUpgrade(q, s as Socket, h));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
after(() => { __resetVoiceSttFactoryForTests(); __setSocketAuthForTests(null); server.closeAllConnections?.(); server.close(); setTimeout(() => process.exit(), 800).unref(); });

test("the call moves with everything said so far; the first device is told; only his own calls", async () => {
  const phone = await device(omer, "phone"), desk = await device(omer, "desk"), hers = await device(dina, "hers"), id = "voice-take-1";
  phone.send({ type: "voice-start", bot: BOT, voiceStreamId: id });
  await until(() => phone.of("voice-started").length, "the call");
  assert.equal(liveAppCall("omer")?.voiceStreamId, id);
  assert.equal(liveAppCall("dina"), null, "nobody else sees it");
  says[0]("Move this to my desk, please.");
  await until(() => turns.length === 1, "the turn");

  hers.send({ type: "voice-start", bot: BOT, voiceStreamId: id, resume: true, take: true });
  await until(() => hers.of("voice-error").length, "her refusal");
  assert.equal(hers.of("voice-error")[0].code, "not-your-call");
  assert.equal(phone.of("voice-moved").length, 0);

  desk.send({ type: "voice-start", bot: BOT, voiceStreamId: id, resume: true, take: true });
  await until(() => desk.of("voice-started").length && phone.of("voice-moved").length, "the move");
  assert.equal(phone.of("voice-moved")[0].voiceStreamId, id);
  const s = desk.of("voice-started")[0];
  assert.ok(s.startedAt > 0);
  assert.deepEqual(s.said.map((l: any) => l.text), ["Move this to my desk, please."]);
  assert.equal(says.length, 1, "one call, one ear: nothing was started again");
  assert.ok(changes.filter((u) => u === "omer").length >= 2);

  desk.send({ type: "voice-stop", voiceStreamId: id, bot: BOT, final: true, ended: true });
  desk.ws.close();
  await until(() => !liveAppCall("omer"), "the end");
  phone.send({ type: "voice-start", bot: BOT, voiceStreamId: id, resume: true, take: true });
  await until(() => phone.of("voice-error").length, "too late");
  assert.equal(phone.of("voice-error")[0].error, "That call has already ended.");
});
