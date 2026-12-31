/** What may alert him, how and when: read from and kept on the gateway, which is also where it is enforced. */
import { useEffect, useRef } from "react";
import { playTone } from "../lib/tones";
import { isSubscribed, subscribeThisDevice, type PushSettings, type PushSettingsPatch, type PushSettingsView } from "../lib/push";
import { getState } from "../store";
import { S, phone, render } from "./core";
import { ask, put, reload, use } from "./net";
import { openNeeds } from "./needs";
import { can, type Can } from "./setup";
import { tr } from "./tr";

const URL = "/app/push/settings";
export const alerts = () => use<PushSettingsView>(URL);
const merge = (s: PushSettings, p: PushSettingsPatch): PushSettings => {
  const sources = { ...s.sources };
  for (const [k, v] of Object.entries(p.sources ?? {})) sources[k] = { enabled: v.enabled ?? sources[k]?.enabled ?? true, events: { ...sources[k]?.events, ...v.events } };
  return { ...s, ...p, perAgent: { ...s.perAgent, ...p.perAgent }, quietHours: { ...s.quietHours, ...p.quietHours }, sources } as PushSettings;
};
export async function setAlerts(p: PushSettingsPatch): Promise<void> {
  put<PushSettingsView>(URL, (v) => ({ ...v, settings: merge(v.settings, p) }));
  try {
    const { settings } = await ask("PUT", URL, p);
    put<PushSettingsView>(URL, (v) => ({ ...v, settings: { ...v.settings, ...settings } }));
  } catch (e) {
    reload(URL);
    throw e;
  }
}

/** The switches he sees, each with the gateway's own name for it. One is listed only where something here can send it. */
export const GROUPS: Array<{ id: string; name: string; icon: string; items: Array<[label: string, source: string, event: string, needs?: Can]> }> = [
  { id: "messages", name: tr("Messages"), icon: "mic", items: [[tr("Replies from the team"), "messages", "reply"], [tr("Voice notes"), "messages", "voice"]] },
  { id: "needs", name: tr("Needs you"), icon: "review", items: [[tr("Approvals"), "review", "requests", "review"], [tr("Questions"), "builds", "question", "builds"], [tr("Money"), "review", "money", "review"]] },
  { id: "work", name: tr("Work"), icon: "work", items: [[tr("A build finished"), "builds", "finished", "builds"], [tr("A build failed"), "builds", "failure", "builds"], [tr("A routine failed"), "routines", "failed", "builds"], [tr("Every step"), "builds", "step", "builds"], [tr("Trouble on the server"), "connections", "attention", "review"]] },
  { id: "inbox", name: tr("Inbox"), icon: "inbox", items: [[tr("Gmail"), "gmail", "new", "mail"], [tr("Phone line"), "phone", "call", "phone"]] },
  { id: "calendar", name: tr("Calendar"), icon: "calendar", items: [[tr("Ten minutes before"), "calendar", "reminders", "calendar"], [tr("The team moved something"), "calendar", "changes", "calendar"]] },
  { id: "money", name: tr("Money"), icon: "money", items: [[tr("A bill is due"), "finances", "due", "money"], [tr("A bank needs sign-in"), "vault", "connection", "money"]] },
];
export const groupsHere = () => GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i[3] || can(i[3])) })).filter((g) => g.items.length);

/** Whether this very device gets alerts: the browser knows, not the gateway. */
let here: boolean | null = null;
export const alertsHere = () => here;
export async function lookHere(): Promise<void> {
  here = await isSubscribed();
  render();
}
/** On start: a device that already gets alerts says so again, so the gateway knows which device it is. */
void isSubscribed().then((on) => {
  here = on;
  if (on && getState().user) void subscribeThisDevice().catch(() => {});
  render();
});

/** The tone he picked, when something new reaches him in the open app: a new thing that needs him, or words he is not looking at. */
export function useCue(): void {
  const s = getState(), view = alerts().data?.settings, needs = openNeeds().length, was = useRef<{ needs: number; last: Record<string, string>; at: number } | null>(null);
  const last: Record<string, string> = {};
  for (const [bot, list] of Object.entries(s.threads)) {
    const m = list[list.length - 1];
    if (m?.direction === "out" && !m.meta?.aloud) last[bot] = m.timestamp;
  }
  const key = JSON.stringify(last);
  useEffect(() => {
    const p = was.current;
    was.current = { needs, last, at: p?.at ?? Date.now() };
    if (!p || Date.now() - p.at < 4000 || !view?.sound || s.call) return;
    const reads = (bot: string) => bot === S.chat && document.visibilityState === "visible" && (!phone() || S.phoneView === "line");
    if (needs > p.needs || Object.keys(last).some((b) => last[b] !== p.last[b] && !reads(b))) playTone(view.tone);
  }, [key, needs]);
}
