/**
 * The real /app/send route: a picture, then a text sent right after it, reach the agent in that order. The picture's
 * model copy used to be made BEFORE the turn was queued, so the text (nothing to convert) took the lane first and
 * the agent answered the second message before seeing the first. Also: a file that only claims to be a picture
 * does not fail the turn; the agent is told it could not be read.
 */
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import sharp from "sharp";

const dir = mkdtempSync(join(tmpdir(), "ahi-send-order-"));
process.env.AHI_AI_ROOT = join(dir, "ai");
process.env.AHI_GATEWAY_STATE_DIR = join(dir, "state");
process.env.AHI_GATEWAY_BUSINESS_DIR = join(dir, "business");
process.env.AHI_CLAUDE_SETTINGS = join(dir, "claude-settings.json");
process.env.AHI_CLAUDE_BIN = join(import.meta.dirname, "fixtures", "fake-claude.mjs");
process.env.FAKE_CLAUDE_LOG = join(dir, "turns.jsonl");
process.env.AHI_USERS_FILE = join(dir, "users.json");
const TOKEN = "s".repeat(64);
writeFileSync(process.env.AHI_USERS_FILE, JSON.stringify([{ token: TOKEN, name: "Dana", timezone: "Asia/Jerusalem", agents: ["michael"], admin: true }]));
const USER = "dana";

const { createDashboard } = await import("../src/dashboard.js");
(await import("./helpers/check.js")).withCheck();
const { SessionMap } = await import("../src/session-map.js");
const { saveFile, getFilePath } = await import("../src/uploads.js");
const { registerMedia } = await import("../src/media-store.js");

after(() => rmSync(dir, { recursive: true, force: true }));

const instance = { bot: {} as never, config: { name: "michael" } as never, sessionMap: new SessionMap(join(dir, "sessions")) };
const app = createDashboard([instance], { userIdentityMap: {} } as never);
const send = (body: object) =>
  app.request("/app/send", { method: "POST", headers: { "Content-Type": "application/json", "X-AHI-Token": TOKEN }, body: JSON.stringify(body) });

async function attach(name: string, bytes: Buffer, mime: string): Promise<string> {
  const saved = await saveFile(USER, name, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return (await registerMedia({ userId: USER, source: "ui-upload", type: "image", filePath: getFilePath(USER, saved)!, originalName: name, mime })).id;
}

/** The text each turn the agent was started with carried (its prompt is on stdin or in the arguments). */
async function turns(count: number): Promise<string[]> {
  const log = process.env.FAKE_CLAUDE_LOG!;
  for (let i = 0; i < 600; i++) {
    const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
    if (lines.length >= count) return lines.map((l) => { const c = JSON.parse(l); return `${c.stdin}\n${c.args.join("\n")}`; });
    await new Promise((r) => setTimeout(r, 50));
  }
  throw Error(`waited for ${count} turns`);
}

describe("/app/send", () => {
  it("a text sent right after a picture never overtakes it", async () => {
    // Big enough that its model copy takes a while: noise does not compress.
    const noise = Buffer.alloc(3000 * 3000 * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const png = await sharp(noise, { raw: { width: 3000, height: 3000, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
    const id = await attach("big.png", png, "image/png");

    const first = send({ bot: "michael", text: "FIRST with the picture", attachments: [id] });
    const second = send({ bot: "michael", text: "SECOND, just words" });
    assert.equal((await first).status, 200);
    assert.equal((await second).status, 200);

    const [a, b] = await turns(2);
    assert.match(a, /FIRST with the picture/);
    assert.match(a, /"type":"image"/, "the picture went inline");
    assert.match(b, /SECOND, just words/);
  });

  it("a file that only claims to be a picture does not fail the turn; the agent is told it could not be read", async () => {
    const fake = await attach("not-really.png", Buffer.from("this is not an image at all"), "image/png");
    const real = await attach("real.png", await sharp({ create: { width: 40, height: 20, channels: 3, background: "#2f6b3a" } }).png().toBuffer(), "image/png");
    assert.equal((await send({ bot: "michael", text: "two pictures", attachments: [fake, real] })).status, 200);

    const turn = (await turns(3))[2];
    assert.match(turn, /two pictures/);
    assert.match(turn, /not-really\.png\\" \(image\/png\) at [^\n]*\(this picture could not be read/);
    assert.match(turn, /real\.png\\" \(image\/png\) at [^\n]*\(shown to you above\)/);
    assert.equal(turn.match(/"type":"image"/g)?.length, 1, "only the real picture went inline");
  });
});
