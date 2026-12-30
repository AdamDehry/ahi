// Omer's Settings ruling: notification choices by app and activity, the time-sensitive override,
// the in-app switch and the tone are stored validated and enforced when a push is about to go out.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { noSums } from "../src/no-sums.js";
import { DEFAULT_PUSH_SETTINGS, cleanSettingsPatch, kindOf, previewText, pushVerdict, type PushSettings } from "../src/push.js";
import { SOURCES, defaultSources, mergeSources, sourceAllows } from "../src/push-sources.js";

const base = (): PushSettings => ({ ...DEFAULT_PUSH_SETTINGS, shabbat: false, perAgent: {}, sources: defaultSources(), quietHours: { ...DEFAULT_PUSH_SETTINGS.quietHours } });

describe("notification sources", () => {
  it("defaults follow the catalog: every app on, each activity at its default", () => {
    const d = defaultSources();
    for (const s of SOURCES) {
      assert.equal(d[s.id].enabled, true);
      for (const e of s.events) assert.equal(d[s.id].events[e.id], e.on);
    }
    assert.equal(sourceAllows(d, "messages", "reply"), true);
    assert.equal(sourceAllows(d, "messages", "updates"), false);
  });
  it("a patch can switch an app or one activity; unknown apps, activities and non-booleans are dropped", () => {
    const m = mergeSources(defaultSources(), { gmail: { enabled: false }, review: { events: { outcomes: false, bogus: true } }, nope: { enabled: false }, calendar: { enabled: "no" } });
    assert.equal(m.gmail.enabled, false);
    assert.equal(m.review.events.outcomes, false);
    assert.equal("bogus" in m.review.events, false);
    assert.equal("nope" in m, false);
    assert.equal(m.calendar.enabled, true);
  });
});

describe("settings patch validation", () => {
  it("keeps only known keys with the right types", () => {
    const s = cleanSettingsPatch({ inApp: false, urgent: true, tone: "Glass", sound: "loud", evil: 1, perAgent: { michael: false, "../x": false, zali: "no" } }, base());
    assert.equal(s.inApp, false);
    assert.equal(s.urgent, true);
    assert.equal(s.tone, "Glass");
    assert.equal(s.sound, true);
    assert.equal("evil" in s, false);
    assert.deepEqual(s.perAgent, { michael: false });
  });
  it("refuses an unknown tone, a bad time, equal start and end, and a bad time zone", () => {
    const s = cleanSettingsPatch({ tone: "Siren", quietHours: { enabled: true, start: "25:00", end: "07:00", tz: "Mars/Base" } }, base());
    assert.equal(s.tone, "Chime");
    assert.equal(s.quietHours.start, "22:00");
    assert.equal(s.quietHours.tz, "America/New_York");
    const same = cleanSettingsPatch({ quietHours: { start: "08:00", end: "08:00" } }, base());
    assert.deepEqual([same.quietHours.start, same.quietHours.end], ["22:00", "07:00"]);
  });
});

describe("push verdict at send time", () => {
  it("an app switched off, or one of its activities, stops the push", () => {
    const s = cleanSettingsPatch({ sources: { review: { events: { requests: false } } } }, base());
    assert.equal(pushVerdict(s, { source: "review", event: "requests" }), "source-off");
    assert.equal(pushVerdict(s, { source: "review", event: "outcomes" }), null);
    const off = cleanSettingsPatch({ sources: { messages: { enabled: false } } }, base());
    assert.equal(pushVerdict(off, { agent: "michael", source: "messages", event: "reply" }), "source-off");
  });
  it("quiet hours hold alerts; a time-sensitive one passes only when allowed", () => {
    const s = cleanSettingsPatch({ quietHours: { enabled: true, start: "22:00", end: "07:00" } }, base());
    assert.equal(pushVerdict(s, { source: "review", event: "requests", timeSensitive: true }, "23:30"), "quiet-hours");
    const urgent = cleanSettingsPatch({ urgent: true }, s);
    assert.equal(pushVerdict(urgent, { source: "review", event: "requests", timeSensitive: true }, "23:30"), null);
    assert.equal(pushVerdict(urgent, { source: "messages", event: "reply" }, "23:30"), "quiet-hours");
    assert.equal(pushVerdict(urgent, { source: "messages", event: "reply" }, "12:00"), null);
  });
  it("device delivery off and a muted agent still win first", () => {
    assert.equal(pushVerdict(cleanSettingsPatch({ enabled: false }, base()), { source: "messages", event: "reply" }), "disabled");
    assert.equal(pushVerdict(cleanSettingsPatch({ perAgent: { avi: false } }, base()), { agent: "avi" }), "muted");
  });
});

describe("Shabbat, sums and what a message is about", () => {
  it("everything is held over Shabbat, even what cannot wait, unless he turned that off", () => {
    const keep = cleanSettingsPatch({ shabbat: true, urgent: true }, base());
    assert.equal(pushVerdict(keep, { source: "review", event: "requests", timeSensitive: true }, "12:00", true), "sacred");
    assert.equal(pushVerdict(keep, { source: "review", event: "requests" }, "12:00", false), null);
    assert.equal(pushVerdict(base(), { source: "review", event: "requests" }, "12:00", true), null);
  });
  it("no sum reaches a lock screen, and ordinary numbers stay", () => {
    assert.equal(noSums("Pay $1,240.50 to FPL by the 5th"), "Pay $••• to FPL by the 5th");
    assert.equal(noSums("about 300 dollars, ₪ 90 and $12k"), "about ••• dollars, ₪••• and $•••");
    assert.equal(noSums("42 cars at 2:30, room 12"), "42 cars at 2:30, room 12");
    // Either side, any script, any way of writing it.
    for (const t of ["USD 123", "123 USD", "123 ₪", "₪123", "123 שקלים", "123 ש״ח", '123 ש"ח', "ב-123 דולר", "US$ 1 234,50", "€1.234,50", "12k€", "CHF 90", "five hundred dollars", "חמש מאות שקל", "1,240.50", "89.90", "your balance is 412", "היתרה שלך 412", "paid 300 on Jan 5", "Invoice-USD-4500.pdf", "Balance: -1200", "Balance: −1200", "Available -1,200.50", "Balance:-1200", "$−1200", "balance (-1200)", "you owe 100-200", "pay 100 – 200"]) assert.doesNotMatch(noSums(t).replace("Jan 5", ""), /\d|hundred|מאות/, `${t} → ${noSums(t)}`);
    for (const t of ["version 0.3.0 is out", "build 1.25.3", "call at 14:30", "rent is due 5/1 at 9:00", "pay by May 5", "paid on 2026-10-12", "order A-1204", "3 new messages", "192.168.1.20", "50% done", "Room 1204", "דירה 12 בקומה 3"]) assert.equal(noSums(t), t);
    assert.equal(previewText({ contentType: "document", media: { originalName: "Payoff 12,340.pdf" } } as never), "📎 Payoff •••.pdf", "the name of a file too");
  });
  it("a message answers to the switch for what it is about", () => {
    assert.deepEqual(kindOf({ contentType: "text" } as never), { source: "messages", event: "reply" });
    assert.deepEqual(kindOf({ contentType: "voice" } as never), { source: "messages", event: "voice" });
    assert.deepEqual(kindOf({ contentType: "text", meta: { alert: { source: "routines", event: "failed" } } } as never), { source: "routines", event: "failed" });
    for (const [kind, event] of [["needs_operator", "question"], ["failed", "failure"], ["closed", "finished"], ["round", "finished"]]) assert.deepEqual(kindOf({ contentType: "text", meta: { foreman: { kind } } } as never), { source: "builds", event });
  });
});
