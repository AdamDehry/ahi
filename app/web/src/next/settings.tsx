/** Settings: one page, every switch does what it says. Some follow the device, most follow the person. */
import type { ReactNode } from "react";
import { KEEP_KEY } from "../lib/cache";
import { LANGS, LANG_NAMES, getLang, setLang, type Lang } from "../i18n";
import { saveLanguage } from "../lib/prefs";
import { canInstall, install, installed, onInstall } from "../lib/install";
import { pushSupport, subscribeThisDevice, unsubscribeThisDevice } from "../lib/push";
import { qr } from "../../../src/qr";
import { stays, staysIn, type Stays } from "../lib/releaseCheck";
import { signOut } from "../lib/session";
import { addThisDevice, removePasskey, webauthnSupported, type Passkey } from "../lib/review";
import { playTone } from "../lib/tones";
import { IGNORE_ALL_KEY, canIgnoreAll } from "../lib/voicemode";
import { actions } from "../store";
import type { DeviceView, Prefs } from "../../../src/app-next/shapes";
import { alerts, alertsHere, groupsHere, lookHere, setAlerts } from "./alerts";
import { captions } from "./calls";
import { S, act, bioName, closeSheet, count, go, openSheet, phone, places, render, save, sheets, spaceW, startMessage, toast, when, whyStays } from "./core";
import { Icon } from "./icons";
import { HoldToTalk, holdsToTalk, Linked, Updates } from "./linked";
import { LiveRow } from "./live";
import { GoAheads, finger, openNeeds } from "./needs";
import { type HttpError, post, put, reload, use } from "./net";
import { Loaded, Row, Sec, Switch, Tag, confirm, form, link } from "./parts";
import { classicUntil, lastDay } from "./news";
import { agent, agents, can, lead, setup } from "./setup";
import { LOC, said, tr, trx } from "./tr";

declare const __BUILT__: string;

/* ── What a switch is, and where it is kept ── */
const prefs = () => use<Prefs>("/app/prefs").data;
const setPref = async (p: Partial<Prefs>) => {
  put<Prefs>("/app/prefs", (v) => ({ ...v, ...p }));
  try {
    const v = await post<Prefs>("/app/prefs", p);
    put<Prefs>("/app/prefs", () => v);
  } catch (e) {
    reload("/app/prefs");
    throw e;
  }
};
const local = (k: string, first = true) => { const v = localStorage.getItem(k); return v === null ? first : v !== "0"; };
interface Sw { on: () => boolean | undefined; set: (v: boolean) => unknown }
const device = (k: string, first = true): Sw => ({ on: () => local(k, first), set: (v) => localStorage.setItem(k, v ? "1" : "0") });
const mine = (k: "routineq" | "lockLeave" | "maskShare" | "ring" | "selfclear"): Sw => ({ on: () => prefs()?.[k], set: (v) => setPref({ [k]: v }) });
const say = (get: (s: NonNullable<ReturnType<typeof alerts>["data"]>["settings"]) => boolean, patch: (v: boolean) => Parameters<typeof setAlerts>[0]): Sw => ({ on: () => { const s = alerts().data?.settings; return s && get(s); }, set: (v) => setAlerts(patch(v)) });
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const SW: Record<string, Sw> = {
  awake: device("ahi-call-awake"), follow: device("ahi-follow"), hum: device("ahi-hum", false), ignoreAll: device(IGNORE_ALL_KEY, false),
  captions: { on: captions, set: () => act["call-cc"]({}) },
  ring: mine("ring"), maskShare: mine("maskShare"), lockLeave: mine("lockLeave"), routineq: mine("routineq"), selfclear: mine("selfclear"),
  sound: say((s) => s.sound, (v) => ({ sound: v })), vibrate: say((s) => s.vibration, (v) => ({ vibration: v })), shabbat: say((s) => s.shabbat, (v) => ({ shabbat: v })), urgent: say((s) => s.urgent, (v) => ({ urgent: v })),
  quiet: say((s) => s.quietHours.enabled, (v) => ({ quietHours: { enabled: v, tz: zone() } })),
  push: {
    on: () => alertsHere() ?? undefined,
    set: async (v) => {
      const no = v ? await subscribeThisDevice() : (await unsubscribeThisDevice(), null);
      await lookHere();
      reload("/app/push/settings");
      if (no) throw new Error(no);
      // One switch for this device; the older app could also turn every device off at once.
      if (v && alerts().data?.settings.enabled === false) await setAlerts({ enabled: true });
    },
  },
  keepLocal: {
    on: () => local(KEEP_KEY),
    set: async (v) => {
      localStorage.setItem(KEEP_KEY, v ? "1" : "0");
      actions.keepAgain();
      // Pictures and voice notes the browser kept go too; the app's own files stay, so it still opens.
      if (!v && "caches" in window) for (const k of await caches.keys()) if (!k.includes("precache")) await caches.delete(k);
      toast(v ? tr("Chats are kept on this device again.") : tr("Nothing of your chats is kept on this device. Without a connection it opens empty."));
    },
  },
};
act.set = (d) => { const s = SW[d.x]; return s.set(!s.on()); };
const St = ({ k, title, sub }: { k: string; title: string; sub?: ReactNode }) => { const on = SW[k].on(); return <Row title={title} sub={sub} trail={<Switch a="set" x={k} on={!!on} label={title} disabled={on === undefined} />} />; };
const Pick = ({ k, title, cur, opts }: { k: string; title: string; cur: string; opts: Array<[string, string]> }) => <Row title={title} trail={<span className="seg sm" role="group" aria-label={title}>{opts.map(([v, l]) => <button key={v} data-a="set-pick" data-x={k} data-k={v} aria-selected={cur === v}>{tr(l)}</button>)}</span>} />;
/** The app opens again in the language picked; nothing on the page is lost for it. */
async function speak(to: Lang): Promise<void> {
  if (to === getLang()) return;
  const why = stays();
  if (why) throw new Error(whyStays(why));
  if (!(await saveLanguage(to))) throw new Error(tr("The language was not changed. Try again in a moment."));
  sessionStorage.setItem(BACK, JSON.stringify({ place: S.place, sub: { set: "appearance" } }));
  setLang(to);
}
act["set-pick"] = (d) => {
  if (d.x === "lang") return speak(d.k as Lang);
  if (d.x === "engine") return setPref({ engine: d.k });
  if (d.x === "tone") return playTone(d.k), setAlerts({ tone: d.k });
  Object.assign(S, { [d.x]: d.k });
  save();
};
/** Whether this browser can leave out what other apps play: asked once a visit, and again until it can say. */
const ears: { can: boolean | null; asked: boolean } = { can: null, asked: false };
const IgnoreAll = () => {
  if (!ears.asked) { ears.asked = true; void canIgnoreAll().then((v) => { ears.can = v; if (v === null) setTimeout(() => (ears.asked = false), 5000); render(); }); }
  const title = tr("Ignore sound from other apps");
  // Switched on stays switchable, whatever the browser says now.
  return ears.can || local(IGNORE_ALL_KEY, false)
    ? <St k="ignoreAll" title={title} sub={tr("Asks this device to leave out a video or music from any app during a call. From your next call. If they stop hearing you well, switch it off.")} />
    : <Row title={title} sub={ears.can === null ? tr("This browser says if it can after your first call here.") : tr("This browser cannot. It leaves out only what plays in the browser itself.")} />;
};

/* ── The sections ── */
const clock = (t: string) => new Date(`2027-01-01T${t}`).toLocaleTimeString(LOC, { hour: "numeric", minute: "2-digit" }).replace(":00", "");
const Notifications = () => (
  <Loaded res={alerts()} n={8}>{(v) => {
    const s = v.settings, fit = pushSupport(), able = v.configured && fit === "ok";
    return <>
      <div className="list">
        {able ? <St k="push" title={tr("Alerts on this device")} sub={s.deviceCount ? tr("On for {0}", count(s.deviceCount, "device")) : tr("Not on for any device yet")} />
          : fit === "needs-install" ? <Row title={tr("Alerts on this device")} sub={tr("iPhone allows them once the app is on your Home Screen.")} a="sheet" x="install" />
          : <Row title={tr("Alerts on this device")} sub={v.configured ? tr("This browser does not support them.") : tr("They are not set up on this server yet.")} />}
        <Row title={tr("See what an alert looks like here")} a="sheet" x="alert" />
      </div>
      <Sec>{tr("What may alert you")}</Sec>
      <div className="list">{groupsHere().map((g) => {
        const open = !!S.sub[`ns-${g.id}`], isOn = (i: (typeof g.items)[number]) => s.sources[i[1]]?.enabled !== false && s.sources[i[1]]?.events[i[2]] !== false;
        return (
          <div className="nsrc" id={`ns-${g.id}`} key={g.id}>
            <button className="rowx" data-a="tog" data-x={`ns-${g.id}`} aria-expanded={open}><Icon name={g.icon} size={18} /><b className="grow">{g.name}</b><span className="t-meta">{trx("{0} of {1} on", g.items.filter(isOn).length, g.items.length)}</span><Icon name={open ? "up" : "down"} size={16} /></button>
            {open && <div className="list flush">{g.items.map((i) => <Row key={i[0]} title={i[0]} trail={<Switch a="ns" x={i[1]} k={i[2]} on={isOn(i)} label={i[0]} />} />)}</div>}
          </div>
        );
      })}</div>
      <Sec>{tr("How")}</Sec>
      <div className="list">
        <St k="sound" title={tr("Sound")} />
        {s.sound && <Pick k="tone" title={tr("Tone")} cur={s.tone} opts={["Horizon", "Brass", "Soft", ...(["Horizon", "Brass", "Soft"].includes(s.tone) ? [] : [s.tone])].map((t) => [t, t])} />}
        {S.os === "ios" ? <Row title={tr("Vibration")} sub={tr("Not available to a web app on iPhone.")} /> : <St k="vibrate" title={tr("Vibration")} />}
      </div>
      <p className="t-meta">{tr("The tone plays while the app is open. An alert on the lock screen uses the device’s own sound.")}</p>
      <Sec>{tr("When")}</Sec>
      <div className="list">
        <St k="quiet" title={tr("Quiet hours")} sub={tr("Alerts are held, then delivered together when quiet hours end.")} />
        {s.quietHours.enabled && <Row title={tr("From {0} until {1}", clock(s.quietHours.start), clock(s.quietHours.end))} a="quiet-edit" />}
        {can("restDays") && <St k="shabbat" title={tr("Hold everything over Shabbat and Yom Tov")} sub={tr("The team keeps working. The list waits for you.")} />}
        <St k="urgent" title={tr("Let through what cannot wait")} sub={can("restDays") ? tr("Only approvals the team is stopped on, and never over Shabbat.") : tr("Only approvals the team is stopped on.")} />
      </div>
    </>;
  }}</Loaded>
);
act.ns = (d) => {
  const src = alerts().data!.settings.sources[d.x], on = src?.enabled !== false && src?.events[d.k] !== false;
  // A whole app switched off in the older settings: turning one thing on turns on only that one.
  const rest = src?.enabled === false ? Object.fromEntries(Object.keys(src.events).map((e) => [e, false])) : {};
  return setAlerts({ sources: { [d.x]: { enabled: true, events: { ...rest, [d.k]: !on } } } });
};
act["quiet-edit"] = () => {
  const q = alerts().data!.settings.quietHours;
  form({ title: tr("Quiet hours"), fields: [{ key: "start", label: tr("From"), type: "time", value: q.start }, { key: "end", label: tr("Until"), type: "time", value: q.end }], run: async (v) => {
    if (!v.start || !v.end) return tr("Both times are needed.");
    if (v.start === v.end) return tr("These are the same time.");
    await setAlerts({ quietHours: { start: v.start, end: v.end, tz: zone() } });
  } });
};
interface Keys { passkeys: Passkey[]; enroll_open_until: string | null }
const keys = () => use<Keys>("/app/review/passkeys", 10_000);
/** Can this page register one? Never over plain http, nor at a number for an address. */
const canAdd = () => isSecureContext && webauthnSupported() && !/^[\d.]+$|:/.test(location.hostname);
const Approvals = () => (
  <>
    <p className="t-meta lead">{trx("One tap settles almost everything. Three kinds of action also ask for your {0}:", bioName())}</p>
    <div className="list">{[tr("Anything that spends money"), tr("A message to someone you have not emailed yourself"), tr("Anything that goes live, unless you gave that job a go-ahead")].map((t) => <Row key={t} lead={<Icon name="finger" size={18} />} title={t} />)}</div>
    <p className="t-meta">{tr("In a conversation set to work without asking, commands run without a question. Putting something live asks, unless you told them to take that job all the way and gave it one yes; then it runs until the day on that card. Money and messages to someone new always ask.")}</p>
    <p className="t-meta">{tr("This check guards against ordinary mistakes. It reads what an agent is about to run, not what a script it wrote does inside, so it does not hold back an agent that hides what it does.")}</p>
    <GoAheads />
    <Sec>{tr("Passkeys")}</Sec>
    <Loaded res={keys()} n={2}>{(v) => <>
      {v.passkeys.length ? <div className="list" id="pklist">{v.passkeys.map((p) => <Row key={p.id} lead={<Icon name="lock" size={18} />} title={p.label} sub={p.last_used ? tr("Last used {0}", when(p.last_used)) : tr("Added {0}", when(p.created))} trail={<button className="btn ghost sm" data-a="passkey-rm" data-x={p.id}>{tr("Remove")}</button>} />)}</div> : <p className="quiet-line">{tr("No passkey yet. Until you add one, nothing that spends money and no go-ahead for a whole job can be approved. The other two take one tap.")}</p>}
      {!canAdd() && <p className="quiet-line" id="pk-where">{trx("None can be added on this page. A browser allows it only where AHI is open at an https address, or at {0} on the computer AHI runs on. AHI Setup gives it an https address, under Access anywhere.", <bdi dir="ltr">localhost</bdi>)}</p>}
      {!v.passkeys.length && !v.enroll_open_until && <p className="t-meta">{trx("The first one needs a window {0} opens for fifteen minutes.", agent(lead()).name)}{" "}<button className="btn ghost sm" data-a="passkey-ask">{trx("Ask {0}", agent(lead()).name)}</button></p>}
      <button className="btn quiet wide" data-a="passkey-add" disabled={S.sub.busyKey || !canAdd()}><Icon name="plus" size={16} />{" "}{tr("Add this device")}</button>
    </>}</Loaded>
    {can("builds") && <>
      <Sec>{tr("Standing yes")}</Sec>
      <div className="list"><Row title={tr("Shipping always waits for you")} sub={tr("Even a fix that passed every check. It takes one tap in Review.")} trail={<Tag>{tr("Always")}</Tag>} /><St k="routineq" title={tr("Routines speak only when something fails")} /></div>
    </>}
  </>
);
const keyJob = async (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) => {
  S.sub.busyKey = true;
  render();
  try {
    const r = await fn();
    toast(r.ok ? done : r.error);
  } finally {
    delete S.sub.busyKey;
    reload("/app/review/passkeys");
  }
};
act["passkey-add"] = () => { const v = keys().data; return keyJob(() => addThisDevice(!!v?.passkeys.length, !!v?.enroll_open_until), tr("This device can approve now.")); };
act["passkey-rm"] = (d) => {
  const p = keys().data?.passkeys.find((x) => x.id === d.x);
  confirm({ title: tr("Remove “{0}”?", p?.label), body: tr("It can no longer approve or sign in. Your {0} confirms it.", bioName()), yes: tr("Remove"), bad: true, run: () => keyJob(() => removePasskey(d.x), "Removed.") });
};
act["passkey-ask"] = () => startMessage(tr("Open the window so I can add this device’s passkey."), { kind: "start", id: "passkey", label: tr("A passkey for this device"), action: "ask" }, lead());

const people = () => setup()?.people ?? [];
const SET: Record<string, () => ReactNode> = {
  appearance: () => <>
    <div className="list picks">
      <Pick k="theme" title={tr("Light or dark")} cur={S.theme} opts={[["auto", "Follow device"], ["light", "Stone"], ["dark", "Night"]]} />
      <Pick k="size" title={tr("Text size")} cur={S.size} opts={[["std", "Standard"], ["large", "Large"]]} />
      <Pick k="motion" title={tr("Motion")} cur={S.motion} opts={[["auto", "Follow device"], ["full", "Full"], ["reduced", "Reduced"]]} />
      <Pick k="msg" title={tr("The team’s messages")} cur={S.msg} opts={[["plain", "On the page"], ["bubbles", "In bubbles"]]} />
    </div>
    <div className="list picks"><Pick k="lang" title={tr("Language")} cur={getLang()} opts={LANGS.map((l) => [l, LANG_NAMES[l]])} /></div>
    <p className="t-meta">{tr("The team answers in it too. What you write shows in its own direction.")}</p>
  </>,
  calls: () => {
    const p = prefs(), s = setup(), name = agent(lead()).name;
    return <>
      <div className="list">
        <St k="awake" title={tr("Keep the screen awake on a call")} sub={"wakeLock" in navigator ? tr("So the phone does not lock and cut the microphone.") : tr("This browser cannot hold the screen.")} />
        <St k="captions" title={tr("Captions")} sub={tr("Your words as you speak, theirs as they speak.")} />
        <St k="follow" title={tr("Light up each word as it is spoken")} />
        {s?.user.owner && p && <Row title={tr("Standby wakes on")} sub={tr("“{0}”{1}. On standby the call stays connected and nothing is acted on.", name, p.wake ? tr(" or “{0}”", p.wake) : "")} a="wake-edit" />}
      </div>
      <div className="list">
        {s && p && (s.engines.length > 1 ? <Pick k="engine" title={tr("Call engine")} cur={p.engine} opts={s.engines.map((e) => [e.id, e.label])} /> : <Row title={tr("Call engine")} sub={tr("Standard. A second one is not set up here.")} />)}
        <St k="hum" title={tr("Small listening sounds")} sub={tr("A quiet “mm-hm” so you know you are heard.")} />
        <IgnoreAll />
        {can("ring") && <St k="ring" title={tr("{0} may ring your phone", name)} sub={tr("For wake-up calls and things that cannot wait.")} />}
        <HoldToTalk />
        <Row title={tr("Voice notes")} sub={tr("Recording continues if you leave the screen. A failed send keeps the audio here.")} />
      </div>
    </>;
  },
  notifications: () => <Notifications />,
  approvals: () => <Approvals />,
  privacy: () => (
    <div className="list">
      {can("money") && <><St k="maskShare" title={tr("Hide money while you share your screen")} />{can("vault") && <St k="lockLeave" title={tr("Lock Money when you leave it")} />}</>}
      <Row title={tr("Amounts never appear in alerts")} sub={tr("Alerts say what needs you, not how much.")} trail={<Tag>{tr("Always")}</Tag>} />
      <St k="keepLocal" title={tr("Keep a copy of chats on this device")} sub={tr("So the app opens instantly and works offline.")} />
      <Row title={tr("Private agents stay private")} sub={tr("An agent marked private is hidden from every other person.")} trail={<Tag>{tr("Always")}</Tag>} />
    </div>
  ),
  devices: () => <>
    <Loaded res={use<{ devices: DeviceView[] }>("/app/devices", 60_000)} n={3}>{(v) => <div className="list" id="devlist">{[...v.devices].sort((a, b) => Number(b.here) - Number(a.here)).map((d) => <Row key={d.id} lead={<Icon name={d.kind === "phone" ? "phone" : "laptop"} size={18} />} title={d.here ? tr("This device") : said(d.name)} sub={d.here ? tr("{0}\u00a0· signed in", said(d.name)) : tr("Last here {0}", when(d.seen))} trail={d.here ? <Tag tone="ok">{tr("Here")}</Tag> : <button className="btn ghost sm" data-a="device-out" data-x={d.id} data-k={d.name}>{tr("Sign out")}</button>} />)}</div>}</Loaded>
    <div className="list">
      {installed() ? <Row title={tr("The app is installed on this device")} sub={tr("It opens in its own window.")} trail={<Tag tone="ok">{tr("Installed")}</Tag>} /> : <Row title={tr("Install the app on this device")} sub={{ ios: tr("Add to Home Screen. Alerts only work after this."), android: tr("One tap. Adds alerts with Approve buttons."), mac: tr("Its own window and Dock icon."), win: tr("Its own window, on the taskbar.") }[S.os]} a="sheet" x="install" />}
      {setup()?.user.owner && <Row title={tr("Name under the icon")} sub={tr("“{0}” on every device. Another name tells two AHIs on one phone apart.", use<{ name: string }>("/app/install-name", 300_000).data?.name ?? "AHI")} a="name-edit" />}
      <Row title={tr("Give another device its own access")} sub={tr("Shows a code to scan. No token to type.")} a="pair" />
      <Row title={tr("Your recovery key")} sub={tr("Lets you back in if you lose every device. Keep it in a password manager.")} a="key-show" />
    </div>
  </>,
  account: () => {
    const u = setup()?.user;
    return <>
      <div className="list">
        <Row lead={<Icon name="user" size={18} />} title={u?.name ?? tr("You")} sub={u?.owner ? tr("Owner") : u?.admin ? tr("Admin") : tr("Member")} />
        {people().map((p) => <Row key={p.name} title={p.name} sub={p.admin ? tr("Sees the team’s work. Nothing private of yours.") : tr("Sees their own chats and their own bills. Nothing of yours.")} trail={<Tag>{p.admin ? tr("Admin") : tr("Member")}</Tag>} />)}
        {u?.owner && <Row title={tr("Invite someone")} sub={tr("They get their own {0}, with their own memory. {1} sets it up after your yes.", agent(lead()).name, agent(lead()).name)} a="invite" />}
      </div>
      <button className="btn danger wide" data-a="signout">{tr("Sign out")}</button>
    </>;
  },
  about: () => {
    const h = use<{ uptime?: number }>("/ui/health", 60_000).data, d = use<{ usedPct?: number; warnPct?: number }>(setup()?.user.admin && "/app/server", 300_000).data, net = link(), at = new Date(__BUILT__), until = classicUntil(), version = setup()?.install.version;
    return <>
      <div className="list">
        <Row title={tr("The team’s server")} sub={h?.uptime !== undefined && net === "open" ? tr("Up for {0}", long(h.uptime)) : tr("It does not answer right now")} trail={h && net === "open" ? <Tag tone="ok">{tr("Running")}</Tag> : <Tag tone="bad">{tr("No answer")}</Tag>} />
        <Row title={tr("Connection")} sub={net === "open" ? tr("Live") : net === "offline" ? tr("Offline") : tr("Reconnecting")} trail={net === "open" ? <Tag tone="ok">{tr("Online")}</Tag> : <Tag tone={net === "offline" ? "bad" : ""}>{net === "offline" ? tr("Offline") : tr("One moment")}</Tag>} />
        {d?.usedPct !== undefined && <Row title={tr("Storage")} sub={<>{trx("{0}% used", d.usedPct)}<span className="bar ink"><i style={{ "--v": `${d.usedPct}%` } as React.CSSProperties} /></span></>} />}
        <LiveRow />
        <Row title={version ? tr("Version {0}", version) : tr("Version")} sub={tr("Made {0}, {1}", at.toLocaleDateString(LOC, { month: "long", day: "numeric", year: "numeric" }), at.toLocaleTimeString(LOC, { hour: "numeric", minute: "2-digit" }))} />
      </div>
      {S.sub.updating ? <div className="card" id="updating" role="status"><span className="state gold">{S.sub.updating}</span><p>{tr("The app opens again by itself and returns to this screen.")}</p></div> : <button className="btn quiet wide" data-a="update"><Icon name="refresh" size={16} />{" "}{tr("Reload the app")}</button>}
      <Updates />
      <div className="list">
        <Row title={tr("What is new")} sub={tr("And where things moved")} a="sheet" x="news" />
        {until && <Row title={tr("Use the old view")} sub={tr("Here until {0}.", lastDay(until))} a="old-view" />}
      </div>
    </>;
  },
  linked: () => <Linked />,
  advanced: () => (
    <div className="list">
      <Row title={tr("Typed commands")} sub={tr("/search and /images still work in any message.")} />
      {setup()?.user.admin && <Row title={tr("Past sessions")} sub={tr("Every agent’s earlier work, word for word")} a="sessions" x="" />}
      <Row title={tr("Start every conversation fresh")} sub={tr("Clears working memory for all agents. Messages stay.")} a="fresh" x="all" />
      {setup()?.user.admin && <St k="selfclear" title={tr("Tidy long sessions automatically")} sub={tr("So an agent never slows down or loops.")} />}
    </div>
  ),
};
const long = (sec: number) => (sec < 3600 ? count(Math.max(1, Math.round(sec / 60)), "minute") : sec < 172_800 ? count(Math.round(sec / 3600), "hour") : count(Math.round(sec / 86_400), "day"));
const SECTIONS: Array<[string, string, string]> = [["appearance", tr("Appearance"), "sun"], ["calls", tr("Calls and voice"), "call"], ["notifications", tr("Notifications"), "bell"], ["approvals", tr("Approvals"), "finger"], ["privacy", tr("Privacy"), "eye"], ["devices", tr("Devices"), "phone"], ["account", tr("Account"), "user"], ["linked", tr("What is set up"), "plug"], ["about", tr("Status"), "info"], ["advanced", tr("Advanced"), "gear"]];
/** What each section holds, for Search: the same words the rows carry. */
const holds = (): Record<string, string[]> => ({
  appearance: [tr("Light or dark"), tr("Text size"), tr("Motion"), tr("The team’s messages"), tr("Language")], calls: [tr("Keep the screen awake on a call"), tr("Captions"), tr("Light up each word as it is spoken"), tr("Standby wakes on"), tr("Call engine"), tr("Small listening sounds"), tr("Ignore sound from other apps", "Voice notes"), ...(holdsToTalk() ? [tr("Hold to talk")] : [])],
  notifications: [tr("Alerts on this device"), tr("What may alert you"), tr("Sound"), tr("Tone"), tr("Vibration"), tr("Quiet hours"), ...(can("restDays") ? [tr("Hold everything over Shabbat and Yom Tov")] : []), tr("Let through what cannot wait")], approvals: [tr("Passkeys and fingerprints"), tr("Shipping always waits for you")],
  privacy: [tr("Hide money while you share your screen"), tr("Lock Money when you leave it"), tr("Keep a copy of chats on this device"), tr("Private agents stay private")], devices: [tr("Install the app on this device"), tr("Give another device its own access"), tr("Your recovery key"), tr("Signed-in devices")], account: [tr("Invite someone"), tr("Sign out")],
  linked: [tr("AIs"), tr("Voices")], about: [tr("Updates"), tr("The team’s server"), tr("Connection"), tr("Storage"), tr("Version"), tr("Reload the app"), tr("What is new"), ...(classicUntil() ? [tr("Use the old view")] : [])], advanced: [tr("Typed commands"), tr("Past sessions"), tr("Start every conversation fresh"), tr("Tidy long sessions automatically")],
});
export const settingsFound = (q: string) => sections().flatMap(([section, name, icon]) => [name, ...holds()[section]].filter((title) => q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => `${title} ${name}`.toLowerCase().includes(w))).map((title) => ({ section, title, icon, where: tr("Settings\u00a0· {0}", name) })));
const GROUPS = [3, 4, 3]; // everyday, access, the system
const sections = () => SECTIONS.filter(([id]) => (id !== "approvals" || can("review")) && (id !== "linked" || !!setup()?.links) && (id !== "calls" || can("speak") || can("listen")));
const title = (id: string) => SECTIONS.find((s) => s[0] === id)?.[1] ?? tr("Settings");
/* In a narrow panel, as on a phone, it is the list first and then one section; with room, the list stays beside it. */
const stacked = () => spaceW() < 620;
places.settings = {
  title: tr("Settings"),
  view: () => {
    const one = stacked(), here = sections(), cur = here.some((s) => s[0] === S.sub.set) ? (S.sub.set as string) : one ? "" : "appearance";
    let at = 0;
    const nav = <nav className="setnav" aria-label={tr("Settings")}>{GROUPS.map((n) => <div className="list" key={n}>{SECTIONS.slice(at, (at += n)).filter((s) => here.includes(s)).map(([id, name, icon]) => <button key={id} className="row" data-a="sub" data-x="set" data-k={id} aria-current={cur === id}><Icon name={icon} size={18} /><span className="grow"><b>{name}</b></span><Icon name="chev" size={16} /></button>)}</div>)}</nav>;
    if (one) return <div className="pad" id="setbody">{cur ? <>{!phone() && <h2 className="t-title">{title(cur)}</h2>}{SET[cur]()}</> : nav}</div>;
    return <div className="pad setgrid">{nav}<div className="setbody" id="setbody"><h2 className="t-title">{title(cur)}</h2>{SET[cur]()}</div></div>;
  },
  back: () => (S.sub.set && stacked() ? (phone() ? title(S.sub.set) : tr("Settings")) : ""),
};
act["wake-edit"] = () => {
  const name = agent(lead()).name;
  form({ title: tr("Standby wakes on"), note: tr("An agent’s own name always works. Add one more word that also wakes {0}.", name), fields: [{ key: "wake", label: tr("One more word"), value: prefs()?.wake, hint: tr("Or leave it empty") }], run: (v) => setPref({ wake: v.wake }) });
};
act.invite = () => startMessage(tr("Set someone up with their own access: "), { kind: "start", id: "invite", label: tr("Someone new"), action: "ask" }, lead());

/* ── Devices ── */
act["device-out"] = (d) => confirm({
  title: tr("Sign out {0}?", d.k), yes: tr("Sign out"), bad: true, body: tr("It is signed out now, even if it is in someone’s hand, and gets no more alerts. It will need a new code, a passkey or your token to come back."),
  run: async () => {
    const v = await post<{ devices: DeviceView[] }>("/app/devices/out", { id: d.x });
    put("/app/devices", () => v);
    toast(tr("{0} is signed out.", d.k));
  },
});
async function makeCode(webauthn?: unknown): Promise<void> {
  openSheet("pair");
  const s = S.sheet!;
  try {
    Object.assign(s, await post<{ code: string; until: string }>("/app/devices/code", { webauthn }));
  } catch (e) {
    s.error = (e as Error).message;
  }
  render();
}
/** A code lets another device in, so whoever has a passkey is asked for it first; without one it is made right away. */
act.pair = async () => {
  const ask = async () => (await post<{ options: unknown }>("/app/devices/code/challenge")).options;
  let first: unknown = await ask();
  if (!first) return makeCode();
  finger({
    title: tr("Give a device access?"), what: tr("The code lets another device in as you, so first show it is you. Your other devices are told when it is used."),
    // Each try needs a question of its own.
    options: async () => {
      const mine = first;
      first = null;
      return mine ?? ask();
    },
    done: makeCode,
  });
};
/** Its owner reads it here after a passkey check; without a passkey, on the computer AHI runs on. */
act["key-show"] = () => finger({
  title: tr("Show your recovery key?"), what: tr("Anyone who has it can open your AHI. Make sure nobody else sees this screen. Your other devices are told."),
  options: async () => {
    try {
      return (await post<{ options: unknown }>("/app/devices/key/challenge")).options;
    } catch (e) {
      if ((e as HttpError).body?.code === "no-passkey") openSheet("key-where");
      throw e;
    }
  },
  done: async (webauthn) => {
    const { key } = await post<{ key: string }>("/app/devices/key", { webauthn });
    openSheet("key");
    S.sheet!.key = key;
  },
});
const changeKey = () => <details className="t-2"><summary>{tr("If someone else has seen it")}</summary><p>{tr("Signing a device out does not cancel the key. On the computer AHI runs on: quit AHI, open that file, replace the key with a new long one of your own (40 letters and digits, made by a password manager), save, and open AHI again. Then sign out every device you do not know, here.")}</p></details>;
const KEY_FILE = "AHI_OS/state/users.json";
act["key-copy"] = async () => {
  try {
    await navigator.clipboard.writeText(S.sheet!.key as string);
    toast(tr("Copied. Paste it into your password manager."));
  } catch {
    toast(tr("Copying is not allowed here. Select the key and copy it."));
  }
};
sheets.key = (s) => ({
  title: tr("Your recovery key"),
  body: <><p className="t-2">{tr("On the sign-in page choose “Use a token or code” and type it there.")}</p><p className="field" dir="ltr" style={{ overflowWrap: "anywhere", userSelect: "all", height: "auto" }}>{s.key as string}</p><p className="t-meta">{tr("On the computer AHI runs on it is in your AHI folder, in this file:")} <bdi dir="ltr">{KEY_FILE}</bdi></p>{changeKey()}</>,
  foot: <><button className="btn quiet" data-a="key-copy">{tr("Copy")}</button><button className="btn primary" data-a="sheet-close">{tr("Done")}</button></>,
});
sheets["key-where"] = () => ({
  title: tr("Your recovery key"),
  body: <><p className="t-2">{tr("It is shown here only after a passkey check, and you have no passkey yet.")}{can("fingerprint") ? ` ${tr("You can add one under Approvals.")}` : ""}</p><p className="t-2">{tr("Until then, look on the computer AHI runs on. Open your AHI folder and then this file. The key is the long text after “token”, beside your name.")}</p><p className="field" dir="ltr" style={{ overflowWrap: "anywhere", height: "auto" }}>{KEY_FILE}</p>{changeKey()}</>,
  foot: <button className="btn primary" data-a="sheet-close">{tr("Done")}</button>,
});
sheets.pair = (s) => {
  const url = s.code && `${location.origin}/?pair=${s.code}`, m = url ? qr(url) : null, n = m ? m.length + 4 : 0, old = s.until && Date.parse(s.until) < Date.now();
  return {
    title: tr("Give a device access"),
    body: <div className="bio">
      {s.error ? <p className="form-err" role="alert">{s.error}</p> : !s.code ? <p className="t-meta" role="status">{tr("Making a code")}</p> : old ? <p className="t-2">{tr("This code is too old now.")}</p> : <>
        {m && <div className="qr svg" role="img" aria-label={tr("A code to scan")}><svg viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges"><path fill="#10202A" d={m.flatMap((r, y) => r.map((v, x) => (v ? `M${x + 2} ${y + 2}h1v1h-1z` : ""))).join("")} /></svg></div>}
        <b className="code-big">{s.code}</b>
        <p className="t-meta">{tr("Scan it with the other device’s camera, or open AHI there and type the code where it asks for your token. It works once, for ten minutes.")}</p>
      </>}
    </div>,
    foot: <>{(s.error || old) && <button className="btn quiet" data-a="pair">{tr("New code")}</button>}<button className="btn primary" data-a="sheet-close">{tr("Done")}</button></>,
  };
};
onInstall(render);
act["name-edit"] = () => form({
  title: tr("Name under the icon"), note: tr("A device that has the app already may keep the old name until it is installed there again."),
  fields: [{ key: "name", label: tr("Name"), value: use<{ name: string }>("/app/install-name").data?.name, hint: "AHI" }],
  run: async (v) => { const to = await post<{ name: string }>("/app/install-name", { name: v.name }); put("/app/install-name", () => to); toast(tr("The name is changed.")); },
});
const STEPS: Record<string, string[]> = {
  ios: [tr("Open this page in Safari."), tr("Tap the Share button at the bottom."), tr("Choose “Add to Home Screen”."), tr("Open AHI from your Home Screen and turn on alerts in Settings.")],
  android: [tr("Tap Install below."), tr("AHI appears with your other apps."), tr("Turn on alerts in Settings. They arrive with Approve and Open buttons.")],
  mac: [tr("Tap Install below."), tr("AHI opens in its own window, with its icon in the Dock."), tr("Keep that window open during a call."), tr("Touch ID confirms approvals.")],
  win: [tr("Tap Install below."), tr("AHI opens in its own window, with its icon on the taskbar."), tr("Keep that window open during a call."), tr("Windows Hello confirms approvals.")],
};
const MENU: Record<string, string> = { android: tr("Open the browser’s menu and choose “Install app” or “Add to Home screen”."), mac: tr("In Safari choose File, then “Add to Dock”. In Chrome or Edge use the install icon in the address bar."), win: tr("In Chrome or Edge use the install icon in the address bar.") };
sheets.install = () => {
  const ready = canInstall(), steps = S.os === "ios" || ready ? STEPS[S.os] : [MENU[S.os], ...STEPS[S.os].slice(1)];
  return { title: tr("Install on this device"), body: <ol className="steps plain">{steps.map((t) => <li key={t}><i className="dot" /><span>{t}</span></li>)}</ol>, foot: ready ? <button className="btn primary" data-a="install">{tr("Install")}</button> : <button className="btn primary" data-a="sheet-close">{tr("Got it")}</button> };
};
act.install = async () => {
  const yes = await install();
  if (yes) closeSheet();
  toast(yes ? tr("Installed. Find AHI {0}.", phone() ? tr("with your other apps") : tr("with your other programs")) : tr("Not installed. You can do it any time from here."));
};

/* ── An alert, as this device shows it ── */
sheets.alert = () => {
  const os = S.os, btns = os !== "ios", n = openNeeds()[0], who = n ? n.from : (agents()[1]?.id ?? lead());
  return {
    title: tr("An alert on {0}", { ios: "iPhone", android: tr("Android"), mac: tr("Mac"), win: tr("Windows") }[os]),
    body: <>
      <div className={`osalert ${os}`} id="osalert"><div className="rowx"><img className="appic" src="/original-1/icon-192.png" alt="" /><span className="grow"><b>{trx("{0} needs a yes", agent(who).name)}</b><span>{tr("Open the app to see what it is.")}</span></span><span className="t-meta">{tr("now")}</span></div>
        {btns && <div className="rowx acts2"><button data-a="alert-approve">{tr("Approve")}</button><button data-a="alert-open">{tr("Open")}</button></div>}</div>
      <p className="t-meta">{trx("{0} No amounts ever appear in an alert.", { ios: tr("iPhone does not allow buttons on a web app’s alert. Tapping it opens straight onto what needs you."), android: tr("On Android you can approve from the alert itself. Anything that needs your fingerprint opens the app first."), mac: tr("On the Mac, Chrome and Edge put both buttons on the alert. Safari shows it without them, and tapping it opens the app."), win: tr("On Windows the alert carries both buttons and waits in the notification centre.") }[os])}</p>
    </>,
    foot: <>{!btns && <button className="btn quiet" data-a="alert-open">{tr("Tap the alert")}</button>}{can("push") && <button className="btn primary" data-a="alert-send">{tr("Send a real one here")}</button>}</>,
  };
};
act["alert-approve"] = () => toast(tr("On a real one, that is the whole answer. This one is only a picture, so nothing was approved."));
act["alert-open"] = () => go("today");
act["alert-send"] = async () => {
  await post("/app/alerts/test");
  toast(tr("Sent. It should be on your screen in a moment."));
};

/* ── Status, and leaving ── */
const BACK = "ahi-next-back";
act.update = async () => {
  const why = stays();
  if (why) return toast(whyStays(why));
  if (link() !== "open") return toast(tr("You are offline. Reload it when you are back."));
  S.sub.updating = tr("One moment");
  render();
  // Where he was, for the start after the restart.
  sessionStorage.setItem(BACK, JSON.stringify({ place: S.place, sub: { set: "about" }, said: "Reloaded. You are back where you were." }));
  let late: Stays | null = null;
  const wait = (ms: number) => new Promise<undefined>((r) => setTimeout(r, ms));
  try {
    const reg = await Promise.race([navigator.serviceWorker?.getRegistration(), wait(10_000)]);
    await Promise.race([reg?.update().catch(() => {}), wait(20_000)]);
    if (reg?.installing || reg?.waiting) {
      S.sub.updating = tr("Restarting");
      render();
      // The page restarts by itself when the new version takes over (main.tsx); this is for a browser that never says so.
      await wait(12_000);
    }
    late = stays(); // he may have started to talk or write meanwhile
    if (!late) {
      location.reload();
      await wait(15_000);
    }
  } catch (e) {
    console.warn("[update]", e);
  }
  sessionStorage.removeItem(BACK);
  delete S.sub.updating;
  toast(late ? whyStays(late) : tr("The restart did not come. Try again in a moment."));
};
try {
  const back = JSON.parse(sessionStorage.getItem(BACK) ?? "null");
  sessionStorage.removeItem(BACK);
  if (back) {
    go(back.place, back.sub);
    if (back.said) toast(back.said);
  }
} catch {
  /* nothing to go back to */
}
act.signout = () => confirm({
  title: tr("Sign out?"), yes: tr("Sign out"), bad: true, body: tr("This device stops getting alerts. You will need a code from another device, a passkey or your token to come back."),
  run: async () => {
    const why = staysIn();
    if (why) throw new Error(whyStays(why));
    signOut();
  },
});
