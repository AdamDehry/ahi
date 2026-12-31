/**
 * How one app turn runs, from the choices his conversation keeps: effort, speed, and what the agent may do.
 * The dashboard asks for a plan before each turn and closes it after. The check stands in front of the turn
 * whichever screens are open: the older ones cannot ask, so there it says no and the question waits in the new ones.
 */
import type { UserConfig } from "../users.js";
import type { InvokeOptions } from "../claude-invoke.js";
import { agentScript } from "../agent-scripts.js";
import { editionFor } from "./edition.js";
import type { AskGate, TurnFrom } from "./gate.js";
import { NEEDS_YES } from "../runtimes/cli-turn.js";
import { onMac, placesFor } from "./places.js";
import { checked, choicesFor, inForce, picksOf } from "./session.js";
import { lineHint, type LineOpts } from "../reply-lines.js";
import { billsAgents } from "../bills.js";
import { studioAgents } from "../studio/sentinel.js";
import type { Speed } from "./shapes.js";
import { noteTurnTime } from "./usage.js";

export interface TurnPlan {
  /** Spread into invokeAgent. */
  options: { effort?: string; speed?: Speed; settings?: Record<string, unknown>; childEnv?: Record<string, string>; readOnly?: boolean; toolHook?: string; extraSystemHint?: string; runsOn?: InvokeOptions["runsOn"]; apps?: { config: string; tools: string[]; hint?: string } };
  /** The reply as he sees it. */
  finish(response: string): string;
  /** What a line of its reply may do (reply-lines.ts). */
  may: NonNullable<LineOpts["may"]>;
  close(): void;
}

/** A turn nobody sits with (a routine): free to work, and the always-ask list still stops it. Without the check it does not run. */
export function aloneTurn(userId: string, bot: string): { settings: Record<string, unknown>; childEnv: Record<string, string>; hook: string; apps?: TurnPlan["options"]["apps"]; close(): void } {
  if (!gate) throw new Error("The permission check is not running.");
  const apps = appsFor(userId, { how: "alone" }, bot);
  return { ...gate.open(userId, bot, "act", "act", { how: "alone" }), ...(apps ? { apps } : {}) };
}

let gate: AskGate | null = null;
/** The apps he connected (src/connections/) and the panel (panel.ts), given to a turn that has the check in front of it. `alone` = he is not there to see it. */
let appsFor: (userId: string, from: TurnFrom, bot: string) => TurnPlan["options"]["apps"] | null = () => null;
export const setApps = (fn: typeof appsFor): void => void (appsFor = fn);
export function setAskGate(g: AskGate | null): void {
  gate = g;
}

/** What a brain that runs read-only is told in "Ask first": it cannot change anything, so it asks for the whole job once. */
const ASK_ONCE = "This conversation is set to Ask first. You can read but not change anything in this turn. If the request needs a change, say in plain words exactly what you would do, then end the reply with one line: [[needs_yes: <what would change, in one short line>]]. The app turns that line into a card with a yes. If nothing needs changing, leave the line out.";
/** Where publishing would stop it: how to ask for the whole job once (go-ahead.ts). */
const WHOLE_JOB = `[FINISHING A JOB] Commands run here without asking. Putting something live asks each time, unless they told you, in their own words, to take that job all the way. Then ask once for the whole job, early, with every place it goes to: ${agentScript("job-yes.mjs")} ask --job "<name>" --to github:owner/repository [--to vercel:/the/project/folder] --words "<their words, exactly>". It opens one card and returns at once; go on working. Never ask for one they did not speak of. When the job is done: the same script with end --job "<name>".`;
/** And one whose check was not proven here: no yes can lift that, so none is asked for. */
const ONLY_READS = "In this turn you can read but not change anything: on this server it is not proven yet that you can be stopped before a step that needs a yes. If the request needs a change, say in plain words exactly what you would do, that you cannot do it here now, and that another model can be chosen for this conversation. Do not ask for a yes.";
/** Said after a job that waits for a yes, where the screens that are open cannot show the question. */
const ELSEWHERE = (said: string) => (/[\u0590-\u05ff]/.test(said) ? "זה מחכה לאישור שלך. אפשר לתת אותו בתצוגה החדשה." : "This waits for your yes. You can give it in the new view.");

/** `approved`: he said yes to the whole job just now, so this one turn may do it. */
export function planTurn(user: UserConfig, bot: string, opts: { approved?: boolean; /** The question whose late yes started this turn: what it asked may run in it once (gate.ts). */ yes?: string; /** Not a typed turn: its time says nothing about how long those take. `call`: the app call it answers. */ aside?: { call: string | null; yes?: string[] } } = {}): TurnPlan {
  const started = Date.now();
  const { where } = choicesFor(bot, user.userId), { perm, runtime } = inForce(bot, user.userId), claude = runtime === "claude", older = editionFor(user) === "classic";
  const options: TurnPlan["options"] = picksOf(bot, user.userId);
  if (where === "mac" && placesFor(user).length) options.extraSystemHint = onMac();
  const time = () => opts.aside || noteTurnTime({ userId: user.userId, bot, ms: Date.now() - started });
  if (!gate) throw new Error("The permission check is not running, so no turn can start.");
  // "look" is never lifted by a yes, and neither is a check that does not hold here.
  const asks = perm === "ask" && checked(runtime), free = perm === "act" || (asks && !!opts.approved);
  const from: TurnFrom = opts.aside ? { how: "aside", ...opts.aside } : { how: "typed", ...(opts.yes ? { yes: opts.yes } : {}) };
  const open = gate.open(user.userId, bot, perm, free ? "act" : "boxed", from);
  options.settings = open.settings;
  options.childEnv = open.childEnv;
  options.toolHook = open.hook;
  // The older screens never had his connected apps, nor a panel to drive.
  const apps = claude && !older ? appsFor(user.userId, from, bot) : null;
  if (apps) options.apps = apps;
  if (apps?.hint) options.extraSystemHint = [options.extraSystemHint, apps.hint].filter(Boolean).join("\n\n");
  if (perm === "act") options.extraSystemHint = [options.extraSystemHint, WHOLE_JOB].filter(Boolean).join("\n\n");
  options.readOnly = !free;
  // Only now and then another brain than the one picked runs it. What it is told, what it may do and what the end of its
  // reply means go by that one; a yes that did not lift this turn does not lift it because of the change.
  let ran: string = runtime, proven = asks;
  options.runsOn = (id) => {
    ran = id;
    proven = perm === "ask" && checked(id);
    const may = free && (perm === "act" || proven);
    return { readOnly: !may, ...(id !== "claude" && perm === "ask" && !may ? { hint: proven ? ASK_ONCE : ONLY_READS } : {}) };
  };
  const lines = billsAgents().includes(bot) || studioAgents().includes(bot) ? lineHint(free ? "act" : perm) : "";
  if (lines) options.extraSystemHint = [options.extraSystemHint, lines].filter(Boolean).join("\n\n");
  return {
    options,
    may: { perm, approved: asks && !!opts.approved },
    finish: (response) => {
      const m = NEEDS_YES.exec(response);
      if (!m || ran === "claude") return response;
      const what = m[1].trim(), said = response.slice(0, m.index).trim() || what;
      if (!proven) return said;
      gate!.offerRerun(user.userId, bot, what, said);
      return older ? `${said}\n\n${ELSEWHERE(said)}` : said;
    },
    close: () => {
      open.close();
      time();
    },
  };
}

/**
 * A turn of the same conversation that comes from somewhere else (a call, the glasses, an older page): what the
 * agent may do is held the same way. Its pace stays its own. `call`: the call it answers, where it is one. `yes`: the questions whose late yes it carries on.
 */
export async function heldTurn<T extends { response: string }>(user: UserConfig | null, bot: string, hint: string | undefined, run: (options: TurnPlan["options"]) => Promise<T>, call: string | null = null, yes: string[] = []): Promise<T & { may?: TurnPlan["may"] }> {
  if (!user) return run(hint ? { extraSystemHint: hint } : {});
  const plan = planTurn(user, bot, { aside: { call, ...(yes.length ? { yes } : {}) } }), { effort: _pace, speed: _lane, extraSystemHint, ...options } = plan.options, said = [hint, extraSystemHint].filter(Boolean).join("\n\n");
  try {
    const r = await run({ ...options, ...(said ? { extraSystemHint: said } : {}) });
    return { ...r, response: plan.finish(r.response), may: plan.may };
  } finally {
    plan.close();
  }
}
