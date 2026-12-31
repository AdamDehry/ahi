/**
 * What is really set up on this install, for this person: one answer (GET /app/setup) behind every menu in the app.
 * A brain, a voice, a mailbox or a page the app offers is in here and works, or it is not offered. Worked out from the
 * running parts themselves at every ask, so linking or unlinking anything shows without a restart; open apps are told
 * with an `app-update` event. The fields are written down in CAPABILITIES.md.
 */
import type { Context, Hono } from "hono";
import { existsSync } from "node:fs";
import { osPath } from "../ai-root.js";
import { APP_URL } from "../app-url.js";
import { CLAUDE_MODEL_OPTIONS } from "../claude-models.js";
import { whichOnPath } from "../claude-bin.js";
import type { BotConfig } from "../config.js";
import { loadWeek } from "../schedule/week.js";
import type { UserConfig } from "../users.js";
import { ownerUserId } from "../users.js";
import { vaultOwners } from "../vault/hint.js";
import type { Brain, Brains, PartState, Reason } from "./brains.js";

/** Same names as the new app's menus. */
export type Capability =
  | "review" | "builds" | "calendar" | "money" | "banks" | "vault" | "mail" | "whatsapp" | "files" | "allFiles" | "search" | "studio"
  | "push" | "fingerprint" | "calls" | "speak" | "listen" | "phone" | "telegram" | "drive" | "googleCalendar";

export interface Part {
  state: PartState;
  why: Reason | null;
}
const READY: Part = { state: "ready", why: null };
const off = (why: Reason): Part => ({ state: "off", why });
const not = (why: Reason): Part => ({ state: "unavailable", why });
const HERE_NOT_YET = not("not-in-this-version");

export interface SetupDeps {
  brains: Brains;
  bots(): BotConfig[];
  version: string | null;
  mail: { configured(): boolean; accounts(userId: string): Array<{ id: string; email: string }> };
  vault: { locked(): boolean; banks(): boolean };
  has: { review: boolean; phone: boolean; search(): boolean; studio(): boolean; push(): boolean };
  /** What the new app adds to the answer (src/app-next/setup.ts). */
  forApp?(user: UserConfig, base: BaseSetup): object;
  /** Ask AHI Setup, this server's parent on a desktop, to open one of its screens. Null = no Setup window here. */
  openSetup: ((screen: SetupScreen) => void) | null;
}
/** "talk" is the Hold to talk window, on a Mac and on Windows. */
const SETUP_SCREENS = ["models", "voice", "talk"] as const;
type SetupScreen = (typeof SETUP_SCREENS)[number];

const VOICE_KEYS = [
  { id: "openai", label: "OpenAI", key: "OPENAI_API_KEY", speaks: true, listens: true },
  { id: "elevenlabs", label: "ElevenLabs", key: "ELEVENLABS_API_KEY", speaks: true, listens: false },
  { id: "cartesia", label: "Cartesia", key: "CARTESIA_API_KEY", speaks: true, listens: true },
  { id: "gemini", label: "Gemini", key: "GEMINI_API_KEY", speaks: true, listens: false },
] as const;

const key = (name: string) => !!process.env[name]?.trim();
/** Whether a voice service is set up that can say an answer, and one that can write down what was said. */
export const voiceReady = () => ({
  speak: VOICE_KEYS.some((v) => v.speaks && key(v.key)) || key("GOOGLE_TTS_API_KEY"),
  listen: VOICE_KEYS.some((v) => v.listens && key(v.key)),
});

/** The build system needs a shell and tmux; neither is on Windows. */
function buildsPart(): Part {
  if (process.platform === "win32") return not("not-this-system");
  if (!existsSync(osPath("foreman/bin/lib.sh"))) return HERE_NOT_YET;
  return ["tmux", "git", "python3"].every((tool) => whichOnPath(tool)) ? READY : { state: "attention", why: "needs-tools" };
}
/** The calendar's own reader decides: a week of the owner's own is there, wherever they keep it. One it cannot read
 * right now counts too, since the calendar page is where that is said. */
function calendarPart(): Part {
  try {
    const week = loadWeek();
    return week.source === "file" || week.error ? READY : off("not-linked");
  } catch {
    return off("not-linked");
  }
}
const isOwner = (user: UserConfig): boolean => user.userId === ownerUserId();

/** Every part's state for this person, by the same rule its own routes use: most of the owner's pages are for every
 * admin; the vault and its bank links are for the vault's owners only (src/vault/routes.ts), and all files are the
 * owner's (app-next/library.ts). */
export function partsFor(d: SetupDeps, user: UserConfig): Record<Capability, Part> {
  const { speak, listen } = voiceReady();
  const secure = /^https:/.test(APP_URL) || /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(`${APP_URL}/`);
  const admin = (part: () => Part): Part => (user.admin ? part() : not("not-linked"));
  const vault = (part: () => Part): Part => (user.admin && vaultOwners().includes(user.userId) ? part() : not("not-linked"));
  return {
    files: READY,
    allFiles: isOwner(user) && user.admin ? (process.env.AHI_WORK_ROOT ? READY : off("not-linked")) : not("not-linked"),
    calendar: admin(calendarPart),
    money: admin(() => READY),
    vault: vault(() => (d.vault.locked() ? not("needs-key") : READY)),
    banks: vault(() => (d.vault.locked() ? not("needs-key") : d.vault.banks() ? READY : not("needs-client"))),
    review: admin(() => (d.has.review ? READY : HERE_NOT_YET)),
    builds: admin(buildsPart),
    fingerprint: admin(() => (!d.has.review ? HERE_NOT_YET : secure ? READY : not("needs-https"))),
    mail: !d.mail.configured() ? not("needs-client") : d.vault.locked() ? not("needs-key") : d.mail.accounts(user.userId).length ? READY : off("not-linked"),
    search: d.has.search() ? READY : off("needs-key"),
    studio: d.has.studio() ? READY : off("needs-tools"),
    push: d.has.push() ? READY : off("needs-key"),
    speak: speak ? READY : off("needs-key"),
    listen: listen ? READY : off("needs-key"),
    calls: speak && listen && d.bots().some((b) => b.voiceModeEnabled) ? READY : off("needs-key"),
    phone: d.has.phone ? READY : off("not-linked"),
    telegram: d.bots().some((b) => b.token) ? READY : off("not-linked"),
    whatsapp: HERE_NOT_YET,
    drive: HERE_NOT_YET,
    googleCalendar: HERE_NOT_YET,
  };
}

/** What a menu may offer to think with: brains that run here and were linked. An unlinked one, or one not looked at yet,
 * is only in `links`; the app is told the moment the first look is done. */
const offered = (brains: Brain[]) => brains.filter((b) => b.runs && (b.state === "ready" || b.state === "attention"));

export type BaseSetup = ReturnType<typeof setupFor>;
export function setupFor(d: SetupDeps, user: UserConfig) {
  const parts = partsFor(d, user);
  const brains = d.brains.list();
  const agents = d.bots().filter((b) => user.agents.includes(b.name));
  return {
    v: 1,
    user: { id: user.userId, name: user.name, admin: user.admin, owner: isOwner(user) },
    install: {
      version: d.version,
      kind: !process.env.AHI_AI_ROOT ? "manual" : d.openSetup ? "desktop" : "server",
      system: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : "linux",
    },
    agents: agents.map((b) => ({ id: b.name, name: b.name[0].toUpperCase() + b.name.slice(1), brain: "claude", value: b.model, brains: ["claude"] })),
    lead: agents[0]?.name ?? null,
    brains: offered(brains).map((b) => ({
      id: b.id,
      label: b.label,
      ready: b.state === "ready",
      why: b.why,
      models: b.id === "claude" ? CLAUDE_MODEL_OPTIONS : [],
    })),
    mail: d.mail.accounts(user.userId).map(({ id, email }) => ({ id, email })),
    can: Object.fromEntries(Object.entries(parts).map(([k, p]) => [k, p.state === "ready"])) as Record<Capability, boolean>,
    parts,
    /** Everything that can be linked here, for Settings: linked or not. Only the owner of this AHI may change it, so only they see it. */
    links: isOwner(user)
      ? {
          canOpenSetup: !!d.openSetup,
          brains: brains.map(({ id, label, state, why, runs }) => ({ id, label, state, why, runs })),
          voices: VOICE_KEYS.map(({ id, label, key, speaks, listens }) => ({ id, label, speaks, listens, state: process.env[key]?.trim() ? "ready" : "off" })),
        }
      : null,
  };
}

/** How long the last look at the brains is good for when an app asks. */
const FRESH_MS = 60_000;

export function installSetup(app: Hono<any>, d: SetupDeps & { resolveUser(c: Context): UserConfig | null; users(): UserConfig[]; tell(event: Record<string, unknown>): void }) {
  const answer = (user: UserConfig): object => {
    const base = setupFor(d, user);
    return d.forApp?.(user, base) ?? base;
  };
  app.get("/app/setup", async (c) => {
    const user = d.resolveUser(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    // The answer never waits for a brain's program, except the very first time: then a moment is better than a guess.
    const looking = d.brains.refresh(FRESH_MS);
    if (!d.brains.known) await Promise.race([looking, new Promise((r) => setTimeout(r, 4_000).unref())]);
    c.header("Cache-Control", "no-store");
    return c.json(answer(user));
  });

  /** The setup is the owner's own computer and sign-ins: everyone else is refused, another admin too. */
  const ownerOnly = (path: string, run: (c: Context, user: UserConfig) => Promise<Response>) =>
    app.post(path, async (c) => {
      const user = d.resolveUser(c);
      if (!user) return c.json({ error: "Unauthorized" }, 401);
      return isOwner(user) ? run(c, user) : c.json({ error: "Forbidden" }, 403);
    });
  ownerOnly("/app/setup/check", async (c, user) => {
    await d.brains.refresh();
    return c.json(answer(user));
  });
  ownerOnly("/app/setup/open", async (c) => {
    const { screen } = (await c.req.json().catch(() => ({}))) as { screen?: SetupScreen };
    if (!screen || !SETUP_SCREENS.includes(screen)) return c.json({ error: "Unknown screen" }, 400);
    if (!d.openSetup) return c.json({ error: "Setup is not on this computer" }, 409);
    d.openSetup(screen);
    return c.json({ ok: true });
  });

  // Tell a person's open apps when their answer changed, whatever changed it.
  const last = new Map<string, string>();
  const tellChanges = (): void => {
    for (const user of d.users()) {
      let now: string;
      try {
        now = JSON.stringify(answer(user));
      } catch (err) {
        console.error("[setup] could not work out what is set up:", (err as Error).message);
        return;
      }
      const before = last.get(user.userId);
      last.set(user.userId, now);
      if (before !== undefined && before !== now) d.tell({ type: "app-update", what: "setup", userId: user.userId });
    }
  };
  d.brains.onChange(tellChanges);
  const timer = setInterval(() => {
    void d.brains.refresh(10 * 60_000);
    tellChanges();
  }, 15_000);
  timer.unref();
  tellChanges();
  d.brains.watch();
  void d.brains.refresh();
  return { tellChanges, stop: () => { clearInterval(timer); d.brains.close(); } };
}
