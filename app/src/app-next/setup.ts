/**
 * What the new app's menus need besides what is set up here (src/setup/): how each agent looks, what its
 * conversation is set to, and the choices there are. No list of any of them lives in the app.
 */
import { voiceModelFor } from "../config.js";
import { effectiveVoiceFor, voiceGroupsFor } from "../dashboard.js";
import { modelGroups } from "../runtimes/catalog.js";
import { chatKey, resolveBrain, runtimesFor } from "../runtimes/prefs.js";
import { EFFORT_NAMES, OWNERS_LEVELS, effortFor, effortNote, fastFor, levelsFor, ownLevel } from "../runtimes/effort.js";
import { brainLabel, withModel } from "../runtimes/route.js";
import { brainValue } from "../runtimes/types.js";
import type { BaseSetup } from "../setup/index.js";
import { elevenEngineConfigured } from "../voice/eleven/config.js";
import type { BotInstance } from "../telegram.js";
import { loadUsers, type UserConfig } from "../users.js";
import { isOwner } from "./kit.js";
import { checked, choicesFor, inForce } from "./session.js";
import type { Capability, Place, Setup } from "./shapes.js";

/** How an agent is introduced. An agent that is not in here still shows, by its name and a colour of its own. */
const LOOKS: Record<string, { role: string; blurb: string; hue: string }> = {
  michael: { role: "Runs the team", blurb: "Plans, settles what doesn't need you, and brings you the rest.", hue: "#1B2E4B" },
  zali: { role: "Builds", blurb: "Writes and tests the software.", hue: "#2A9D8F" },
  avi: { role: "Designs", blurb: "Pictures, video and how things look.", hue: "#C9763A" },
  miriam: { role: "Home and family", blurb: "The house, the calendar, the family.", hue: "#9e4750" },
};
const HUES = ["#5b5f97", "#7a5c3e", "#3f6f8c", "#7d4f8a", "#5c7f55"];

export function lookOf(id: string): { name: string; role: string; blurb: string; hue: string } {
  const spare = HUES[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % HUES.length];
  return { name: id[0].toUpperCase() + id.slice(1), ...(LOOKS[id] ?? { role: "", blurb: "", hue: spare }) };
}

export interface SetupDeps {
  instances: BotInstance[];
  /** Pages that exist only in this app, for this person. Everything else the menus go by is the server's own answer (src/setup/). */
  can: Partial<Record<Capability, (user: UserConfig) => boolean>>;
  /** Where the work can run besides this server (places.ts). */
  places?(user: UserConfig): Place[];
}

/** The key each voice service needs. A voice nobody can hear is not offered. */
const VOICE_KEY: Record<string, string[]> = { openai: ["OPENAI_API_KEY"], cartesia: ["CARTESIA_API_KEY"], elevenlabs: ["ELEVENLABS_API_KEY"], gemini: ["GEMINI_API_KEY"], google: ["GOOGLE_TTS_API_KEY"], chirp: ["GOOGLE_TTS_API_KEY"] };
const hasVoice = (provider: string) => (VOICE_KEY[provider] ?? []).some((k) => !!process.env[k]?.trim());

const EFFORT = [
  { id: "standard", label: "Standard", sub: "What this model does on its own." },
  ...Object.entries({ low: "Quick answers, little thinking.", medium: "Everyday work.", high: "Harder questions. Takes longer.", xhigh: "Hard work with many steps. Slower, uses more.", max: "The most it can think. Slowest, uses the most." }).map(([id, sub]) => ({ id, label: EFFORT_NAMES[id], sub })),
];
const SPEED = [
  { id: "standard", label: "Standard", sub: "The model's normal pace." },
  { id: "fast", label: "Fast", sub: "Quicker answers." },
];
const PERM = [
  { id: "look", label: "Only look", sub: "Reads. Changes nothing." },
  { id: "ask", label: "Ask first", sub: "Asks before each change." },
  { id: "act", label: "Work without asking", sub: "Asks only for money, messages, going live, and what it does in your name on a web page." },
];
/** Said where the mode is picked, when a brain's check in front of each step was not proven on this server. */
const PERM_UNCHECKED = "Work without asking is not offered on this brain: this computer could not prove that money, messages and publishing would stop for your yes.";

/** The server's one answer about what is set up here (src/setup/), with what the new app's menus need besides. */
export function forApp(d: SetupDeps, user: UserConfig, base: BaseSetup): Setup {
  const groups = modelGroups(), owner = isOwner(user), offered = new Set(base.brains.map((b) => b.id as string));
  return {
    ...base,
    user: { ...base.user, timezone: user.timezone },
    agents: base.agents.flatMap(({ id }) => {
      const i = d.instances.find((x) => x.config.name === id);
      if (!i) return [];
      const brain = withModel(resolveBrain(id, chatKey(id, user.userId, 0)).brain), session = { ...choicesFor(id, user.userId), perm: inForce(id, user.userId).perm };
      const own = ownLevel(brain, i.config.model);
      return [{
        id,
        ...lookOf(id),
        brain: brain.runtime,
        value: brain.runtime === "claude" && !brain.model ? i.config.model : brainValue(brain),
        modelLabel: brainLabel(brain, i.config.model).replace(/^[^·]*· /, ""),
        brains: runtimesFor(id).filter((b) => offered.has(b)),
        voice: effectiveVoiceFor(i.config),
        voices: user.admin ? voiceGroupsFor(id).filter((g) => hasVoice(g.provider)) : [],
        // What is in force, not what was once picked.
        session,
        effort: {
          levels: levelsFor(brain, i.config.model).filter((l) => owner || !OWNERS_LEVELS.includes(l)),
          own,
          runs: effortFor(brain, session.effort, i.config.model) ?? own,
          note: effortNote(brain, session.effort, i.config.model),
          calls: (i.config.voiceModeEnabled && effortFor(brain, i.config.voiceModeEffort, voiceModelFor(i.config))) || null,
        },
        fast: owner ? fastFor(brain, i.config.model) : null,
      }];
    }),
    brains: base.brains.map((b) => ({ ...b, models: groups.find((g) => g.runtime === b.id)?.models ?? b.models, checked: checked(b.id) })),
    efforts: EFFORT,
    speeds: SPEED,
    perms: PERM,
    permUnchecked: PERM_UNCHECKED,
    places: [{ id: "server", label: "This computer", sub: "Where your AHI runs.", ready: true }, ...(d.places?.(user) ?? [])],
    engines: [{ id: "standard", label: "Standard" }, ...(elevenEngineConfigured() ? [{ id: "second", label: "Second engine" }] : [])],
    people: owner ? loadUsers().filter((u) => u.userId !== user.userId).map((u) => ({ name: u.name, admin: u.admin })) : [],
    can: { ...base.can, ...Object.fromEntries(Object.entries(d.can).map(([k, may]) => [k, may!(user)])) },
  };
}
