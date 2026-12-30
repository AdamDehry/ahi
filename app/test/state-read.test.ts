/** A state file that is there and cannot be read is never taken for an empty one and written back. The same for every one of them. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

const root = mkdtempSync(join(tmpdir(), "state-read-"));
Object.assign(process.env, { AHI_GATEWAY_STATE_DIR: join(root, "state"), AHI_GATEWAY_BUSINESS_DIR: join(root, "business"), AHI_USERS_FILE: join(root, "users.json"), AHI_WORKING_FOLDERS_FILE: join(root, "pins.json"), OPERATING_COSTS_PATH: join(root, "costs.json"), SCHEDULE_STATE_DIR: join(root, "schedule") });
writeFileSync(join(root, "users.json"), JSON.stringify([{ token: "a".repeat(24), name: "Omer", telegramChatId: null, agents: ["michael"], admin: true, timezone: "UTC" }]));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const { NOT_NOW, StateUnreadable } = await import("../src/state-read.js"), { StateFile, router } = await import("../src/app-next/kit.js");
const media = await import("../src/media-store.js"), bills = await import("../src/bills.js"), push = await import("../src/push.js"), costs = await import("../src/operating-costs.js"), clips = await import("../src/clipboard.js"), prefs = await import("../src/ui-prefs.js"), folders = await import("../src/working-folders.js"), brain = await import("../src/runtimes/prefs.js"), bot = await import("../src/bot-settings.js"), zone = await import("../src/temporal-context-store.js"), devices = await import("../src/devices.js");
const { ReadState } = await import("../src/schedule/read-state.js"), { ReviewStore } = await import("../src/review/store.js"), { AlertFeed } = await import("../src/review/alerts.js"), { StudioJobs } = await import("../src/studio/jobs.js"), { multiUserPaths } = await import("../src/multi-user-paths.js"), { createDashboard } = await import("../src/dashboard.js");

const state = (f: string) => join(root, "state", f), mine = (f: string) => join(multiUserPaths("omer").businessRoot, f), sub = (n: string) => ({ endpoint: `https://push.test/${n}`, keys: { p256dh: "k", auth: "a" } });
let n = 0;
const file = () => { const p = join(root, `${n++}.png`); writeFileSync(p, "x"); return p; };
const upload = () => media.registerMedia({ userId: "omer", bot: "michael", source: "ui-upload", type: "document", filePath: file() });
const own = new StateFile<{ list: number[] }>("own.json", () => ({ list: [] }));
/** Each: the file, and one change that adds to it. */
const all: Array<[string, () => string, () => unknown]> = [
  ["what he uploaded and recorded", () => join(multiUserPaths("omer").mediaRoot, "media-index.json"), upload],
  ["bills", () => bills.billsPath("omer"), () => bills.addBill("omer", { name: `Water ${n++}`, dueDay: 5 })],
  ["bill settings", () => bills.billsPath("omer"), () => bills.saveBillSettings("omer", { remindDaysBefore: (n++ % 5) + 1 })],
  ["alerts of a device", () => state("push/omer.json"), () => push.addSubscription("omer", sub(String(n++)))],
  ["alert settings", () => state("push/omer.json"), () => push.savePushSettings("omer", { perAgent: { [`a${n++}`]: true } })],
  ["the clipboard", () => mine("clipboard.json"), () => clips.addClip("omer", `clip ${n++}`)],
  ["languages", () => state("ui-prefs.json"), () => prefs.setUserLanguage(`u${n++}`, "he")],
  ["folders of the agents", () => join(root, "pins.json"), () => folders.setPin("omer", `bot${n++}`, "x")],
  ["settings of the agents", () => state("bot-settings.json"), () => bot.saveBotSetting(`bot${n++}`, "voice", "x")],
  ["where he is", () => state("temporal/context-omer.json"), () => zone.observeZone("omer", { zone: ["Asia/Jerusalem", "Europe/London", "America/New_York"][n++ % 3], source: "device" as never, deviceId: `d${n}` })],
  ["what he read in the calendar", () => join(root, "schedule/read-omer.json"), () => new ReadState().mark("omer", [`id${n++}`])],
  ["any page of the app", () => own.path(), () => own.change((v) => v.list.push(n++))],
];

describe("a file that cannot be read", () => {
  for (const [name, path, change] of all) it(`${name}: a change stops, and all that was there is there again after`, async () => {
    await change();
    await change();
    const p = path(), was = readFileSync(p, "utf8"), back = () => (rmSync(p, { recursive: true }), renameSync(`${p}.away`, p));
    renameSync(p, `${p}.away`);
    mkdirSync(p); // the disk gives an error for it
    await assert.rejects(async () => change(), StateUnreadable);
    back();
    assert.equal(readFileSync(p, "utf8"), was);
    writeFileSync(p, was.slice(0, -9)); // cut off
    await assert.rejects(async () => change(), StateUnreadable);
    assert.equal(readFileSync(p, "utf8"), was.slice(0, -9), "left as it is, to be mended");
    writeFileSync(p, was);
    await change();
    assert.ok(readFileSync(p, "utf8").length >= was.length - 20, "and it goes on from what there was");
    assert.deepEqual(readdirSync(dirname(p)).filter((f) => f.includes(".tmp")), []);
  });
  it("it reads, and something in it is not what it should be: the change stops there too, and nothing is dropped", async () => {
    const wrong: Record<string, unknown[]> = {
      "alerts of a device": [{ subscriptions: { a: 1 }, settings: {} }, { subscriptions: [null], settings: {} }, { subscriptions: [{}] }, { subscriptions: [], held: "x" }, { subscriptions: [], held: [1] }, { subscriptions: [], settings: [] }, { subscriptions: [], settings: null }, { subscriptions: null }, ...[null, "22:00", [], { start: 22 }, { start: "9" }, { enabled: "yes" }, { tz: null }].map((quietHours) => ({ subscriptions: [], settings: { quietHours } })), { subscriptions: [], settings: { perAgent: null } }, { subscriptions: [], settings: { sources: { mail: null } } }],
      bills: [{ bills: [null] }, { bills: [{ name: "Water" }] }, { bills: [], settings: "USD" }, { bills: [], settings: null }],
      "the clipboard": [{ clips: ["x", null] }],
      languages: [{ omer: "he" }],
      "settings of the agents": [{ michael: null }],
      "what he read in the calendar": [{ read: ["a"] }, { read: null }],
      "what he uploaded and recorded": [[{ id: "a" }, null]],
      "any page of the app": [{ list: { 0: 1 } }, { list: "x" }, { list: null }, []],
    };
    for (const [name, list] of Object.entries(wrong)) {
      const [, path, change] = all.find(([x]) => x === name)!, p = path(), was = readFileSync(p, "utf8");
      for (const v of list) {
        writeFileSync(p, JSON.stringify(v));
        await assert.rejects(async () => change(), StateUnreadable, `${name}: ${JSON.stringify(v)}`);
        assert.equal(readFileSync(p, "utf8"), JSON.stringify(v));
      }
      writeFileSync(p, was);
      await change();
    }
  });
  it("a list of Studio jobs with one damaged entry is left alone, whole, and taken in once it is mended", () => {
    const p = join(root, "studio-half.json"), job = (id: string) => ({ id, status: "done", userId: "omer", bot: "avi", engine: "x", files: [] }), damaged = JSON.stringify([job("a"), null, job("b")]);
    writeFileSync(p, damaged);
    const jobs = new StudioJobs({ root, statePath: p, engines: {}, log() {} } as never);
    (jobs as any).save();
    assert.equal(readFileSync(p, "utf8"), damaged);
    assert.equal((jobs as any).jobs.length, 0, "not half of it either");
    writeFileSync(p, JSON.stringify([job("a"), job("b")]));
    (jobs as any).save();
    assert.deepEqual(JSON.parse(readFileSync(p, "utf8")).map((j: any) => j.id), ["a", "b"]);
  });
  it("devices and the review desk do not start empty over what is there", () => {
    for (const [f, start] of [["app/devices.json", () => devices.devicesOf("omer")], ["review/desk.json", () => new ReviewStore(state("review"))], ["review/alerts.json", () => new AlertFeed(state("review"))]] as const) {
      mkdirSync(dirname(state(f)), { recursive: true });
      writeFileSync(state(f), "{");
      assert.throws(start, StateUnreadable, f);
      assert.equal(readFileSync(state(f), "utf8"), "{");
      rmSync(state(f));
    }
  });
  it("pictures being made: jobs from before come back once their list can be read, beside the new ones", () => {
    const p = state("studio.json"), old = [{ id: "old", status: "done", items: [] }];
    writeFileSync(p, JSON.stringify(old));
    renameSync(p, `${p}.away`);
    mkdirSync(p);
    const jobs = new StudioJobs({ engines: {}, statePath: p, log: () => {} } as never) as unknown as { jobs: Array<{ id: string }>; save(): void };
    jobs.jobs.push({ id: "new", status: "done" } as never);
    jobs.save();
    rmSync(p, { recursive: true });
    renameSync(`${p}.away`, p);
    jobs.save();
    assert.deepEqual((JSON.parse(readFileSync(p, "utf8")) as Array<{ id: string }>).map((j) => j.id), ["old", "new"]);
  });
  it("the AI of each conversation, held in memory: a list that could not be read at the start is not begun again", () => {
    const was = process.env.AHI_GATEWAY_STATE_DIR, other = join(root, "other"), p = join(other, "runtime-overrides.json"), kept = '{"michael:omer":{"value":"codex"}}';
    process.env.AHI_GATEWAY_STATE_DIR = other;
    mkdirSync(other);
    writeFileSync(p, "{");
    assert.equal(brain.chatBrain("michael:omer"), null);
    assert.throws(() => brain.setChatBrain("michael:dana", null), StateUnreadable);
    writeFileSync(p, kept);
    brain.setChatBrain("michael:dana", null);
    assert.deepEqual(JSON.parse(readFileSync(p, "utf8")), JSON.parse(kept));
    process.env.AHI_GATEWAY_STATE_DIR = was;
  });
  it("costs: a copy from this morning does not undo what he did since", () => {
    const add = (service: string) => costs.addPersonalEntry({ service, category: "x" });
    add("A");
    costs.backupCosts();
    add("B");
    const p = join(root, "costs.json"), was = readFileSync(p, "utf8");
    renameSync(p, `${p}.away`);
    mkdirSync(p);
    assert.throws(() => add("C"), StateUnreadable);
    assert.deepEqual(costs.getEntries().map((e) => e.service), ["A"], "the copy is only shown");
    rmSync(p, { recursive: true });
    renameSync(`${p}.away`, p);
    assert.equal(readFileSync(p, "utf8"), was);
    add("C");
    assert.deepEqual(costs.getEntries().map((e) => e.service), ["A", "B", "C"]);
  });
  it("a list of nothing is still a list, and the app is told in words", async () => {
    writeFileSync(bills.billsPath("omer"), "{");
    const { Hono } = await import("hono"), app = new Hono();
    router(app, () => ({ userId: "omer" }) as never)("get", "/x", "user", () => bills.billsToChange("omer"));
    const r = await app.request("/x");
    assert.deepEqual([r.status, await r.json()], [503, { error: NOT_NOW }]);
    rmSync(bills.billsPath("omer"));
    assert.deepEqual(bills.billsToChange("omer").bills, []);
  });
});

describe("a message with files on it", () => {
  const dash = createDashboard([{ config: { name: "michael", label: "Michael" } } as never], { userIdentityMap: {} } as never);
  const send = (attachments: string[]) => dash.request("/app/send", { method: "POST", headers: { "X-AHI-Token": "a".repeat(24), "Content-Type": "application/json" }, body: JSON.stringify({ bot: "michael", text: "see this", clientMessageId: `m-${n++}`, attachments }) });
  it("goes whole or not at all: one that is gone is said, and a list that cannot be read is tried again", async () => {
    const { id } = await upload(), index = join(multiUserPaths("omer").mediaRoot, "media-index.json");
    const r = await send([id, "gone"]);
    assert.equal(r.status, 400);
    assert.match(((await r.json()) as { error: string }).error, /Attach it again/);
    assert.equal((await send(Array(11).fill(id))).status, 400, "never the first ten of eleven");
    renameSync(index, `${index}.away`);
    mkdirSync(index);
    assert.equal((await send([id])).status, 503, "which the app tries again by itself");
    rmSync(index, { recursive: true });
    renameSync(`${index}.away`, index);
    const { getMessagesForUser } = await import("../src/message-store.js");
    assert.deepEqual(getMessagesForUser("michael", "omer", 10), [], "nothing was kept without its files");
  });
});
