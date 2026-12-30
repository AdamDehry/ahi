/** Connections: what is connected, what the team may do in each, and a plus on what can be added. */
import type { Allowed, ConnectionView, ConnectionsView } from "../../../src/app-next/shapes";
import type { Deed } from "../../../src/connections/index";
import { S, act, count, errText, focus, go, openSheet, places, render, sheets, startMessage, toast, when, type Tab } from "./core";
import { Icon } from "./icons";
import { SrcIcon, google } from "./inbox";
import { bankSignin } from "./money";
import { get, post, put, reload, use } from "./net";
import { Empty, Loaded, Row, Switch, confirm } from "./parts";
import { agent, can, lead } from "./setup";
import { curTab, openTab, tools } from "./space";
import { tr, trx } from "./tr";

const URL = "/app/connections";
const res = () => use<ConnectionsView>(URL, 120_000);
const held = () => use<ConnectionsView>(URL).data;
const of = (id: string) => held()?.mine.find((c) => c.id === id);
const ICONS: Record<string, string> = { money: "money" };
const MARKS: Record<string, string> = { gmail: "gmail", slack: "slack", notion: "notion", gdrive: "google-drive", gcal: "google-calendar", todoist: "todoist", calendly: "calendly", airtable: "airtable", clickup: "clickup", granola: "granola" };
/** Its own mark where the app carries one, else its first letter. */
const Look = ({ c }: { c: { look: string; name: string } }) => (MARKS[c.look] ? <SrcIcon mark={MARKS[c.look]} /> : ICONS[c.look] ? <SrcIcon icon={ICONS[c.look]} /> : <span className="brandic mark">{c.name[0]}</span>);
const title = (c: ConnectionView) => (c.who ? `${c.name}\u00a0· ${c.who}` : c.name);
const standing = (c: ConnectionView) => (c.locked ? tr("Locked") : c.checked ? tr("Connected\u00a0· {0}", when(c.checked)) : tr("Connected"));

type Offered = ConnectionsView["add"][number];
const Offer = ({ d }: { d: Offered }) => <div className="app" id={`dv-${d.id}`}><Look c={d} /><span className="grow"><b>{tr(d.name)}</b><span className="t-meta">{d.sub}</span></span><button className="ib sm add" data-a="connect" data-x={d.id} aria-label={tr("Connect {0}", d.name)} title={tr("Connect")}><Icon name="plus" size={16} /></button></div>;
/** Opens the conversation with the first message written; he reads it and sends it. */
const askFor = (name: string, id: string) => startMessage(tr("I want {0} connected to AHI. Set it up with me, step by step. Don’t ask me for a password or a key in this chat: I sign in on its own page, and a key goes only where our keys are kept.", name), { kind: "start", id, label: tr("Connect {0}", name).slice(0, 80), action: "ask" }, lead());

/* ── Something that is not on the list: he types its name ── */
act["conn-other"] = () => {
  openSheet("connother", { q: "" });
  focus("cn-q");
};
document.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id !== "cn-q" || S.sheet?.type !== "connother") return;
  S.sheet.q = t.value;
  render();
});
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
sheets.connother = (s) => {
  const v = held(), q = String(s.q).trim().replace(/\s+/g, " "), k = plain(q);
  const hit = (name: string) => plain(name).includes(k), mine = k ? (v?.mine ?? []).filter((c) => hit(c.name)) : [], add = k ? (v?.add ?? []).filter((d) => hit(d.name)) : [];
  const same = [...mine, ...add].some((x) => plain(x.name) === k);
  return {
    title: tr("Connect something else"),
    body: <>
      <input className="field" id="cn-q" type="search" defaultValue={s.q} maxLength={60} placeholder={tr("The name of the service")} aria-label={tr("The name of the service")} autoComplete="off" enterKeyHint="go" data-enter="conn-first" />
      <div id="cn-found">
        {add.map((d) => <Offer key={d.id} d={d} />)}
        {mine.map((c) => <div className="app" key={c.id}><Look c={c} /><span className="grow"><b>{c.name}</b><span className="t-meta">{c.ok ? c.who ?? standing(c) : tr("Needs you to sign in again")}</span></span><button className="ib sm" data-a="sheet" data-x="conn" data-id={c.id} aria-label={tr("What the team may do in {0}", title(c))} title={tr("Manage")}><Icon name="more" size={16} /></button></div>)}
        {k && !same ? <><p className="quiet-line">{add.length || mine.length ? tr("Not the one you mean?") : tr("{0} is not on the list yet.", q)}</p><button className="btn primary" data-a="conn-new" data-x={q}>{trx("Set up {0} with {1}", q, agent(lead()).name)}</button></> : null}
        {!k && <p className="t-meta">{trx("On the list, it connects right here. If not, {0} sets it up with you in the conversation.", agent(lead()).name)}</p>}
      </div>
    </>,
  };
};
act["conn-new"] = (d) => askFor(d.x, "connect");
act["conn-first"] = () => document.querySelector<HTMLElement>("#cn-found button")?.click();

places.connections = {
  title: tr("Connections"),
  on: () => can("connections"),
  reading: () => {
    const v = held(), bad = v?.mine.filter((c) => !c.ok).length ?? 0;
    return !v ? ["", ""] : bad ? [tr("{0} to sign in", bad), "gold", bad] : [count(v.mine.length, "connected", "connected"), ""];
  },
  view: () => (
    <div className="pad wide">
      <Loaded res={res()} n={6}>{(v) => {
        const bad = v.mine.filter((c) => !c.ok), mine = v.mine.filter((c) => c.ok);
        const card = (c: ConnectionView) => <div className="app" id={`cn-${c.id}`} key={c.id}><Look c={c} /><span className="grow"><b>{tr(c.name)}</b><span className="t-meta">{c.who ?? standing(c)}</span></span><button className="ib sm" data-a="sheet" data-x="conn" data-id={c.id} aria-label={tr("What the team may do in {0}", title(c))} title={tr("Manage")}><Icon name="more" size={16} /></button></div>;
        return <>
          {bad.map((c) => <div className="card" id={`cn-${c.id}`} key={c.id}><div className="top"><Look c={c} /><b style={{ flex: 1 }}>{trx("{0} needs you to sign in again", title(c))}</b></div><p>{c.why ?? tr("The team cannot reach it until you do.")}</p><div className="card-acts"><button className="btn primary" data-a="conn-again" data-x={c.id}>{tr("Sign in")}</button><button className="btn quiet" data-a="sheet" data-x="conn" data-id={c.id}>{tr("More")}</button></div></div>)}
          <h2 className="label">{tr("Connected")}</h2>
          {mine.length ? <div className="gal" id="cn-mine">{mine.map(card)}</div> : <Empty icon="plug" title={tr("Nothing is connected yet")} sub={tr("Tap a plus below to begin.")} />}
          <h2 className="label sec">{tr("Add")}</h2>
          {v.add.length || v.other ? <div className="gal" id="cn-more">{v.add.map((d) => <Offer key={d.id} d={d} />)}{v.other && <button className="app other" data-a="conn-other"><span className="brandic"><Icon name="search" size={20} /></span><span className="grow"><b>{tr("Connect something else")}</b><span className="t-meta">{tr("Any other service you use")}</span></span></button>}</div> : <p className="quiet-line">{tr("Everything on offer is connected")}</p>}
          {v.add.length > 0 && <p className="t-meta">{tr("A plus shows what the app will be asked for, then opens its own page. You approve there, and it is connected.")}</p>}
        </>;
      }}</Loaded>
    </div>
  ),
};

/* ── Adding one: what it is asked for, beside the conversation, then the app's own page in his browser ── */
const wanted = (t: Tab) => held()?.add.find((d) => d.id === t.of);
tools.consent = {
  icon: "plug",
  title: (t) => tr("Connect {0}", wanted(t)?.name ?? tr("an app")),
  view: (t) => {
    const d = wanted(t);
    if (!d) return <div className="pg"><div className="pg-in consent"><h1>{held() ? tr("It is connected") : tr("One moment")}</h1><div className="rowx"><button className="btn primary" data-a="go" data-x="connections">{tr("Open Connections")}</button></div></div></div>;
    return (
      <div className="pg"><div className="pg-in consent">
        <Look c={d} /><h1>{trx("AHI wants to connect to {0}", d.kind === "app" ? d.name : d.kind === "mail" ? tr("your Gmail") : tr("your bank"))}</h1>
        <p className="sub">{d.note ?? (d.kind === "bank" ? tr("You sign in on your bank’s own page. AHI never sees your password.") : tr("You approve on {0}, in your own browser. AHI never sees your password.", d.host))}</p>
        <ul>{d.asks.map((x) => <li key={x}><Icon name="check" size={16} /><span>{x}</span></li>)}</ul>
        {t.asked ? <p className="sub" role="status">{trx("Waiting for you to finish on {0}. This page changes by itself.", d.host)}</p> : null}
        <div className="rowx"><button className="btn quiet" data-a="tab-close" data-x={t.id}>{tr("Cancel")}</button><button className="btn primary" data-a="consent-ok" data-x={d.id}>{t.asked ? tr("Open it again") : tr("Continue to {0}", d.kind === "bank" ? tr("your bank") : d.host === "accounts.google.com" ? tr("Google") : d.name)}</button></div>
      </div></div>
    );
  },
};
act.connect = (d) => {
  S.sheet = null;
  S.tabs = S.tabs.filter((t) => t.kind !== "consent");
  openTab("consent", { of: d.x });
};
act["consent-ok"] = (d) => {
  const kind = held()?.add.find((x) => x.id === d.x)?.kind;
  if (kind === "mail") return google();
  if (kind === "bank") return go("money", { moneyTab: "banks" });
  signIn(d.x);
};
let asking = 0;
/** The app's own page, in a window of its own; what came of it is said here. */
function signIn(id: string): void {
  open(`${URL}/start?id=${encodeURIComponent(id)}`, "_blank");
  const t = curTab(), mine = (asking = Date.now());
  if (t?.kind === "consent") t.asked = true;
  void (async () => {
    while (asking === mine && Date.now() - mine < 10 * 60_000) {
      await new Promise((r) => setTimeout(r, document.hidden ? 4000 : 1500));
      const o = await get<{ outcome: { ok: boolean; message: string; asks?: boolean } | null }>(`${URL}/outcome`).then((v) => v.outcome, () => null);
      if (!o) continue;
      asking = 0;
      reload(URL);
      if (o.ok && S.tabs.some((x) => x.kind === "consent")) {
        S.tabs = S.tabs.filter((x) => x.kind !== "consent");
        go("connections");
      } else S.tabs.forEach((x) => x.kind === "consent" && delete x.asked);
      toast(o.ok && o.asks ? tr("{0} Every step there asks you first. Turn on Prepare in it to begin.", o.message) : o.ok ? tr("{0} The team may read there; nothing else until you say so.", o.message) : o.message);
      render();
    }
  })();
}
act["conn-again"] = (d) => {
  const c = of(d.x);
  if (c?.kind === "mail") return google(c.id.slice(5));
  if (c?.kind === "bank") return bankSignin(c.id.slice(5));
  signIn(d.x.replace(/^app-/, ""));
};

/* ── What the team may do in one of them ── */
const WHAT: Array<[keyof Allowed, string]> = [["read", tr("Read")], ["draft", tr("Prepare")], ["send", tr("Act")]];
const fixed = { always: tr("Always"), never: tr("Never") };
sheets.conn = (s) => {
  const c = of(s.id);
  if (!c) return { title: tr("Connection"), body: <p className="t-2">{tr("It is not connected any more.")}</p> };
  return {
    title: c.name,
    body: <>
      <div className="rowx"><Look c={c} /><span className="grow">{c.who ?? standing(c)}</span></div>
      <h2 className="label">{tr("What the team may do here")}</h2>
      <div className="list flush">{WHAT.map(([k, l]) => <Row key={k} title={l} sub={c.says[k]} trail={typeof c.may[k] === "boolean" ? <Switch a="conn-may" x={`${c.id}:${k}`} on={c.may[k] as boolean} label={tr("{0} in {1}", l, title(c))} /> : <span className="t-meta">{fixed[c.may[k] as "always"]}</span>} />)}</div>
      {c.kind === "mail" && <p className="t-meta">{tr("This is about the mailbox as this app opens it. A mail tool set up on the server itself is not changed here.")}</p>}
      {c.deeds ? <button className="mi" data-a="sheet" data-x="deeds" data-id={c.id}><Icon name="activity" size={18} /><span className="grow">{tr("What the team did here")}</span></button> : c.open ? <button className="mi" data-a="conn-open" data-x={c.id}><Icon name="activity" size={18} /><span className="grow">{tr("What the team did here")}</span></button> : null}
    </>,
    foot: <>{c.off && <button className="btn danger" data-a="conn-off" data-x={c.id}>{tr("Disconnect")}</button>}<button className="btn primary" data-a="sheet-close">{tr("Done")}</button></>,
  };
};
act["conn-may"] = async (d) => {
  const [id, k] = d.x.split(":"), c = of(id);
  if (!c) return;
  const may = { ...c.may, [k]: !c.may[k as "read"] }, was = c.may;
  put<ConnectionsView>(URL, (v) => ({ ...v, mine: v.mine.map((x) => (x.id === id ? { ...x, may } : x)) }));
  try {
    const v = await post<ConnectionsView>(`${URL}/may`, { id, ...may });
    put<ConnectionsView>(URL, () => v);
  } catch (e) {
    put<ConnectionsView>(URL, (v) => ({ ...v, mine: v.mine.map((x) => (x.id === id ? { ...x, may: was } : x)) }));
    throw e;
  }
};
act["conn-open"] = (d) => {
  const o = of(d.x)?.open;
  if (o) go(o.place, o.sub ?? {});
};
const HOW: Record<Deed["how"], string> = { ran: tr("Done"), refused: tr("Not allowed"), failed: tr("Did not work"), waits: tr("Waits for your yes") };
sheets.deeds = (s) => {
  const c = of(s.id);
  return {
    title: tr("In {0}", c?.name ?? tr("this app")),
    body: <Loaded res={use<{ deeds: Deed[] }>(`${URL}/deeds?id=${encodeURIComponent(s.id)}`)} n={4}>{(v) => (v.deeds.length ? <div className="list flush" id="deeds">{v.deeds.map((x, i) => <Row key={i} title={x.what} sub={[x.detail && `“${x.detail}”`, agent(x.bot).name, when(x.at)].filter(Boolean).join("\u00a0· ")} trail={<span className="t-meta">{HOW[x.how]}</span>} />)}</div> : <p className="quiet-line">{tr("Nothing yet. Every use is written here as it happens.")}</p>)}</Loaded>,
    foot: <><button className="btn quiet" data-a="sheet" data-x="conn" data-id={s.id}>{tr("Back")}</button><button className="btn primary" data-a="sheet-close">{tr("Done")}</button></>,
  };
};
act["conn-off"] = (d) => {
  const c = of(d.x);
  if (!c) return;
  confirm({
    title: tr("Disconnect {0}?", c.name), yes: tr("Disconnect"), bad: true,
    body: c.kind === "mail" ? tr("Its key is thrown away here, and {0} leaves the Inbox. The mail itself is not touched.", c.who) : tr("Its key is thrown away here and the team can no longer reach it. Nothing in {0} is changed. To come back, connect it again.", c.name),
    run: async () => {
      try {
        if (c.kind === "mail") await post(`/app/gmail/accounts/${c.id.slice(5)}/disconnect`);
        else {
          const r = await post<{ taken: boolean; view: ConnectionsView }>(`${URL}/off`, { id: c.id });
          put<ConnectionsView>(URL, () => r.view);
          if (!r.taken) return toast(tr("{0} is disconnected here. It may still list AHI in its own settings; you can remove it there.", c.name));
        }
        reload(URL, "/app/setup", "/app/gmail", "/app/inbox");
        toast(tr("{0} is disconnected", c.name));
      } catch (e) {
        toast(errText(e));
      }
    },
  });
};
