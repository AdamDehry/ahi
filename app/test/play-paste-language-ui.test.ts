/**
 * The app side of three Windows field bugs, in the hook harness:
 *   - a voice note whose play fails says so (it used to do nothing), a retry starts fresh, and a play paused
 *     before it began is not a failure
 *   - a screenshot pasted into the composer (Win+Shift+S) is staged like an attached file; pasted text is not
 *   - files that all failed to upload, with no words, send nothing (that was the empty bubble)
 *   - an app showing Hebrew that never saved a language saves it, so the agents answer in Hebrew
 */
import { strict as assert } from "node:assert";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.NODE_ENV = "development";
register("data:text/javascript," + encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }'));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { act, create, createElement, installReactGlobal } = await import("../web/test-support/renderer.js");
installReactGlobal();

// The app opens in Hebrew (picked at sign-in, or the device's own language), before anything loads.
const mem = new Map<string, string>([["ahi-lang", "he"]]);
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
(globalThis as Record<string, unknown>).document ??= { visibilityState: "visible", documentElement: {}, addEventListener() {}, removeEventListener() {} };
(globalThis as Record<string, unknown>).window ??= {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  location: { protocol: "https:", host: "app.test" },
  addEventListener() {},
  removeEventListener() {},
};
(globalThis as Record<string, unknown>).URL = Object.assign(URL, { createObjectURL: () => "blob:test", revokeObjectURL() {} });

// A browser <audio> that does what the test says: play() resolves, or rejects with a named error.
let nextPlay: () => Promise<void> = () => Promise.resolve();
const made: FakeAudio[] = [];
class FakeAudio {
  paused = true;
  duration = 3;
  currentTime = 0;
  playbackRate = 1;
  listeners = new Map<string, Array<() => void>>();
  constructor(public src: string) {
    made.push(this);
  }
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  fire(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  play() {
    this.paused = false;
    return nextPlay();
  }
  pause() {
    this.paused = true;
    this.fire("pause");
  }
}
(globalThis as Record<string, unknown>).Audio = FakeAudio;
const named = (name: string) => Object.assign(new Error(name), { name });

// Every request the app makes, answered per path.
const calls: Array<{ url: string; method: string; body: unknown }> = [];
let uploadOk = true;
(globalThis as Record<string, unknown>).fetch = async (url: string, init: { method?: string; body?: unknown } = {}) => {
  calls.push({ url, method: init.method ?? "GET", body: init.body });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (url === "/ui/upload") return uploadOk ? json(200, { ok: true, media: { id: "m-1" } }) : json(500, { error: "Upload failed. Try again." });
  return json(200, { ok: true, enabled: false });
};

const { t } = await import("../web/src/i18n/index.js");
const nowplaying = await import("../web/src/lib/nowplaying.js");
const { actions } = await import("../web/src/store.js");
const { default: VoiceNote } = await import("../web/src/components/VoiceNote.js");
const { default: Composer } = await import("../web/src/components/Composer.js");

const flush = () => act(async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
});

let root: ReturnType<typeof create> | null = null;
beforeEach(() => {
  calls.length = 0;
  made.length = 0;
  nextPlay = () => Promise.resolve();
  uploadOk = true;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

describe("voice note playback", () => {
  const media = { id: "v-1", type: "voice", path: "", originalName: "note.ogg", mime: "audio/ogg", size: 10 } as never;
  const alerts = () => root!.root.findAll((n) => n.props.role === "alert");

  it("a play that fails says so under the note, and a retry starts a fresh player", async () => {
    await act(async () => {
      root = create(createElement(VoiceNote, { media }));
    });
    const play = () => root!.root.find((n) => n.type === "button" && n.props.className === "vn-play");
    nextPlay = () => Promise.reject(named("NotSupportedError")); // the file would not load (it 404'd on Windows)
    await act(async () => play().props.onClick());
    await flush();
    assert.equal(nowplaying.voiceFailed("v-1"), true);
    assert.equal(alerts().length, 1);
    assert.deepEqual(alerts()[0].children, [t("media.couldNotPlay")]);

    nextPlay = () => Promise.resolve();
    await act(async () => play().props.onClick());
    await flush();
    assert.equal(made.length, 2, "the broken element is not reused");
    assert.equal(nowplaying.voiceFailed("v-1"), false);
    assert.equal(nowplaying.voicePlaying("v-1"), true);
    assert.equal(alerts().length, 0);
    nowplaying.pauseVoice();
  });

  it("a load error after play began is a failure; a play paused before it began is not", async () => {
    nowplaying.playVoice("v-2", "/ui/media/v-2", 1);
    await flush();
    made.at(-1)!.fire("error");
    assert.equal(nowplaying.voiceFailed("v-2"), true);

    nextPlay = () => Promise.reject(named("AbortError"));
    nowplaying.playVoice("v-3", "/ui/media/v-3", 1);
    await flush();
    assert.equal(nowplaying.voiceFailed("v-3"), false);
    assert.equal(nowplaying.voicePlaying("v-3"), false);
  });

  it("a note that never got to start does not mark the one playing after it as stopped", async () => {
    let refuse!: (e: Error) => void;
    nextPlay = () => new Promise((_, reject) => (refuse = reject));
    nowplaying.playVoice("a", "/a", 1);
    nextPlay = () => Promise.resolve();
    nowplaying.playVoice("b", "/b", 1);
    await flush();
    refuse(named("AbortError"));
    await flush();
    assert.equal(nowplaying.voicePlaying("b"), true);
  });
});

describe("the composer", () => {
  const composer = () => root!.root.find((n) => n.type === "div" && typeof n.props.className === "string" && n.props.className.split(" ")[0] === "composer");
  const paste = (files: File[], text = "") => {
    let prevented = false;
    composer().props.onPaste({
      clipboardData: { files: Object.assign(files, { item: (i: number) => files[i] }), getData: (type: string) => (type === "text/plain" ? text : "") },
      preventDefault: () => void (prevented = true),
    });
    return prevented;
  };
  const screenshot = () => new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" });

  beforeEach(async () => {
    actions.sessionResolved({ userId: "dana", name: "Dana", agents: ["miriam"], admin: true, language: "he" } as never);
    await act(async () => {
      root = create(createElement(Composer, { bot: "miriam" }));
    });
    await flush();
    calls.length = 0;
  });

  it("stages a pasted screenshot like an attached file", async () => {
    let prevented = false;
    await act(async () => {
      prevented = paste([screenshot()]);
    });
    await flush();
    assert.equal(prevented, true);
    const uploads = calls.filter((c) => c.url === "/ui/upload");
    assert.equal(uploads.length, 1);
    assert.equal(((uploads[0].body as FormData).get("file") as File).name, "image.png");
  });

  it("leaves a text paste to the field, even when the clipboard also carries a picture", async () => {
    let prevented = true;
    await act(async () => {
      prevented = paste([screenshot()], "a paragraph copied from Word");
    });
    await flush();
    assert.equal(prevented, false);
    assert.equal(calls.filter((c) => c.url === "/ui/upload").length, 0);
  });

  it("sends nothing when every file failed and there are no words", async () => {
    uploadOk = false;
    await act(async () => void paste([screenshot()]));
    await flush();
    const slot = root!.root.find((n) => typeof n.props.onSend === "function");
    await act(async () => slot.props.onSend());
    await flush();
    assert.equal(calls.filter((c) => c.url === "/app/send").length, 0, "an empty message would reach the agent as silence");
  });
});

describe("the app's language reaches the server", () => {
  it("saves the language the app shows when the session has none", async () => {
    actions.sessionResolved(null);
    actions.sessionResolved({ userId: "guest", name: "Guest", agents: ["miriam"], admin: false } as never);
    await flush();
    const saves = calls.filter((c) => c.url === "/ui/prefs" && c.method === "POST");
    assert.equal(saves.length, 1);
    assert.deepEqual(JSON.parse(String(saves[0].body)), { language: "he" });
  });

  it("leaves a saved language alone", async () => {
    actions.sessionResolved(null);
    actions.sessionResolved({ userId: "dana", name: "Dana", agents: ["miriam"], admin: false, language: "he" } as never);
    await flush();
    assert.equal(calls.filter((c) => c.url === "/ui/prefs" && c.method === "POST").length, 0);
  });
});
