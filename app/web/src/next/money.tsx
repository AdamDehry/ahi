/**
 * Money: the goal first, the records behind it. It opens with his fingerprint and locks when he leaves; the
 * lock is the gateway's, so nothing here holds a figure while it is shut. Nothing on this page moves money.
 */
import type { ReactNode } from "react";
import type { Bill } from "../../../src/bills";
import type { GoalView, Suggestion } from "../../../src/vault/goal";
import type { Picture, PictureAccount, PictureItem } from "../../../src/vault/picture";
import type { NamedSecret, StoredDocument } from "../../../src/vault/types";
import type { CostEntry } from "../lib/types";
import { openPlaidLink } from "../lib/vault";
import { copyText } from "../lib/messageActions";
import { pickFiles } from "./composer";
import { DOT, S, act, bioName, cap, closeSheet, count, day, money, onLeave, onUserLeaves, openSheet, places, render, sheets, startMessage, toast, when } from "./core";
import { Icon } from "./icons";
import { finger } from "./needs";
import { HttpError, ask, forget, get, onLocked, post, reload, use } from "./net";
import { Empty, HeadRow, Loaded, Row, RowWith, Seg, Tag, confirm, form, type Field } from "./parts";
import { agent, can, lead } from "./setup";
import { tr, trx } from "./tr";

interface Vault extends Picture {
  provider: { name: string; configured: boolean };
  passkeys: number;
  documents: StoredDocument[];
  initialized: boolean;
  goal: GoalView | null;
  suggestions: Suggestion[];
  secrets: NamedSecret[];
  /** Ended here, and not confirmed by the bank yet. */
  ending?: Array<{ id: string; institution: string; /** Its key is not on this server any more. */ lost?: boolean }>;
  owner_labels: Record<string, string>;
}
type Bills = { bills: Bill[]; settings: { remindDaysBefore: number | null; currency?: string } };
const V = "/app/vault", MINE = "owner";
const vault = <T = any,>(method: string, path: string, body: unknown = {}) => ask<T>(method, `${V}${path}`, body, { "X-AHI-Vault": "1" });
const fresh = () => reload(V, "/app/bills", "/ui/cost", "/app/today");
const held = () => use<Vault>(S.vaultOpen ? V : null).data;
/** An AHI without a vault key has no accounts, records or banks, and nothing to lock: its costs and bills are open, as they were. */
const plain = () => !can("vault");
const bills = () => use<Bills>(S.vaultOpen || plain() ? "/app/bills" : null).data?.bills ?? [];
/** While his screen is shared the sums are covered, if he wants that (Settings, Privacy). */
const usd = (n: number | null | undefined) => (n === null || n === undefined ? tr("Not known") : money(n, !Number.isInteger(n)));
/** A bill, in the money his bills are in. */
const billSum = (n: number | null | undefined, currency?: string) => (!currency || currency === "USD" ? usd(n) : exact(n, currency));
/** What a bank says, to the cent: without them a right figure looks wrong beside the bank's own app. */
const exact = (n: number | null | undefined, currency?: string | null) => (n === null || n === undefined ? tr("Not known") : money(n, true, currency));
const cover = (t: string) => (S.hide || S.masked ? t.replace(/\$[\d,.]*\d|\b\d[\d,.]*(?= [A-Z]{3,}\b)/g, (x) => x.replace(/\d/g, "•")) : t);
const date = (iso: string) => day(`${iso}T12:00:00`);
const prefs = () => use<{ lockLeave: boolean }>("/app/prefs").data;

/* ── The lock ── */
/** Goes up each time it locks: whatever was still on its way then does not open or show anything after. */
let round = 0;
/** The secret on screen. `gone` runs however its sheet is closed: the value is let go, not only covered. */
let shown: { type: "shown"; name: string; value: string; gone: () => void } | null = null;
function letGo(): void {
  round++;
  shown?.gone();
  if (S.place === "money" || S.sheet?.type === "shown") S.sheet = null;
  S.vaultOpen = false;
  for (const p of [V, "/app/bills", "/ui/cost"]) forget(p);
}
onUserLeaves(letGo);
/** Locked from somewhere else, or left alone too long: it is as if he locked it here. */
onLocked(() => S.vaultOpen && (letGo(), render()));
const open = () => {
  S.vaultOpen = true;
  fresh();
};
act["vault-open"] = async () => {
  try {
    // It is locked on the gateway before it asks, so only his finger opens it, here or in the app of before.
    await vault("POST", "/lock");
  } catch (e) {
    if (!(e instanceof HttpError) || (e.body?.code !== "no-passkey" && e.status !== 423)) throw e;
    if (e.body?.code === "no-passkey") return open();
  }
  const mine = round;
  finger({
    title: tr("Unlock Money"), what: tr("Opens your accounts, bills and records."),
    options: async () => (await vault("POST", "/passkey/challenge", { purpose: "unlock" })).options,
    done: async (webauthn) => {
      await vault("POST", "/unlock", { webauthn, lease: true });
      // He left while it was opening: it is locked again, and nothing of it is read.
      if (mine !== round || S.place !== "money") return void vault("POST", "/lock").catch(() => {});
      open();
    },
  });
};
function shut(say = false): void {
  const was = S.vaultOpen;
  letGo();
  if (!was) return;
  void vault("POST", "/lock").catch(() => {});
  if (say) toast(tr("Locked"));
}
act["vault-lock"] = () => shut(true);
onLeave(() => prefs()?.lockLeave !== false && shut());
addEventListener("pagehide", () => {
  if (S.vaultOpen) void fetch(`${V}/lock`, { method: "POST", keepalive: true, headers: { "X-AHI-Vault": "1", "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
  letGo(); // the browser can bring this page back as it was
});
let away = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") away = Date.now();
  // A minute away is leaving; the trip to his bank and back is not.
  else if (away && Date.now() - away > 5 * 60_000 && prefs()?.lockLeave !== false) (shut(), render());
});
const Locked = () => (
  <div className="pad center" id="locked"><Icon name="lock" size={34} /><h2 className="t-title">{tr("Money is locked")}</h2><p className="t-meta">{trx("It opens with your {0} and locks again when you leave.", bioName())}</p>
    <button className="btn primary lg" data-a="vault-open"><Icon name="finger" size={18} />{" "}{tr("Unlock")}</button></div>
);
act.hide = () => void (S.hide = !S.hide);

/* ── The goal ── */
const STATE: Record<GoalView["state"], string> = { done: tr("You are there."), pace: tr("On pace."), behind: tr("Behind the pace."), early: tr("Just started."), open: tr("No date set."), past: tr("The date has passed.") };
function Goal({ v }: { v: Vault }) {
  const g = v.goal, eye = <><button className="ib sm" data-a="hide" aria-label={S.hide ? tr("Show the numbers") : tr("Hide the numbers")} aria-pressed={S.hide}><Icon name={S.hide ? "eyeoff" : "eye"} size={18} /></button><button className="ib sm" data-a="vault-lock" aria-label={tr("Lock")}><Icon name="lock" size={18} /></button></>;
  if (!g) return <div className="goal" id="goal"><div className="rowx"><span className="label grow">{tr("Goal")}</span>{eye}</div><p className="t-2">{tr("Set what you are working toward, and this page keeps the count from your real accounts.")}</p><div className="rowx"><button className="btn primary sm" data-a="goal-edit">{tr("Set a goal")}</button></div></div>;
  const debts = g.counts === "debts", moved = debts ? tr("paid") : tr("saved");
  return (
    <div className="goal" id="goal">
      <div className="rowx"><span className="label">{trx("Goal{0}{1}", DOT, g.name)}</span><span className="grow" />{eye}</div>
      <p className="fig num" data-hero><b>{usd(Math.round(g.left))}</b><small>{tr("left")}</small></p>
      <div className="dayarc goalpath" role="img" aria-label={tr("{0} percent of the way to {1}", g.pct, g.name)}><div className="track"><i className="past" style={{ width: `${g.pct}%` }} /><i className="sun" style={{ left: `${g.pct}%` }} /></div><div className="ends"><span>{trx("Started at {0}", usd(Math.round(g.start)))}</span><span>{g.name}{g.by ? `${DOT}${date(g.by)}` : ""}</span></div></div>
      <p className="two-tone"><b>{STATE[g.state]}</b> {g.month === null ? tr("This month shows once there is an earlier balance to compare.") : tr("{0} this month, {1} since you started.", g.month < 0 ? tr("{0} more {1}", usd(-Math.round(g.month)), debts ? tr("owed") : tr("spent")) : `${usd(Math.round(g.month))} ${moved}`, g.since_start < 0 ? tr("none") : usd(Math.round(g.since_start)))}{g.need && (g.state === "behind" || g.state === "early") ? tr(" It takes {0} a month.", usd(Math.round(g.need))) : ""}{g.unknown ? tr(" {0} no balance yet.", count(g.unknown, "account has", "accounts have")) : ""}</p>
      <div className="rowx"><button className="btn ghost sm" data-a="goal-edit">{tr("Change the goal")}</button><button className="btn ghost sm" data-a="goal-ask">{trx("Ask {0}", agent(lead()).name)}</button></div>
    </div>
  );
}
act["goal-edit"] = () => {
  const g = held()?.goal;
  form({
    title: tr("Your goal"),
    fields: [
      { key: "name", label: tr("Goal"), value: g?.name, hint: tr("For example: Debt-free") },
      { key: "counts", label: tr("What it counts"), value: g?.counts ?? "debts", options: [["debts", tr("What I owe, down to zero")], ["cash", tr("Cash I have, up to a sum")]] },
      { key: "target", label: tr("The sum to reach"), value: g ? String(g.target) : "", hint: tr("0 for a debt you want gone"), type: "number" },
      { key: "by", label: tr("Target date"), value: g?.by ?? "", type: "date" },
      { key: "start", label: tr("Where you started"), value: g ? String(g.start) : "", hint: tr("Empty: where you stand today"), type: "number" },
    ],
    note: tr("What is left always comes from your accounts. An account's own page says whether it counts."),
    run: async (f) => {
      await vault("PUT", "/goal", { ...f, target: f.target || undefined, start: f.start || undefined });
      fresh();
      toast(tr("Goal saved"));
    },
  });
};
act["goal-ask"] = () => startMessage(tr("About my goal: "), { kind: "goal", id: "goal", label: held()?.goal?.name ?? tr("Your goal"), action: "ask" });

/* ── Overview ── */
/** His own and his businesses in one figure, cash against debts; a line for each under it, and everyone else's apart. */
function Stand({ v }: { v: Vault }) {
  const s = v.stand, line = (x: (typeof s.lines)[number]) => <Row key={x.owner} id={`st-${x.owner}`} title={`${x.owner === "unknown" ? tr("No owner yet") : x.label}${x.pct === 100 ? "" : tr(", your {0}%", x.pct)}`} sub={<>{trx("has {0}{1}owes {2}{3}", exact(x.have), DOT, exact(x.owe), x.unknown ? tr("{0}{1} not known", DOT, count(x.unknown, "balance")) : "")}</>} trail={<b className="num amt">{exact(x.net)}</b>} a="sub" x="moneyTab" k="accounts" />;
  const foreign = v.owners.flatMap((o) => o.accounts).filter((a) => a.currency && a.active && !a.disconnected);
  const apart = foreign.length > 0 && <p className="quiet-line" id="stand-foreign"><Icon name="alert" size={16} /><span>{tr("Not in dollars, so in no total here: {0}.", foreign.map((a) => `${nameOf(a)}, ${exact(a.kind === "liability" && a.amount !== null ? -a.amount : a.amount, a.currency)}`).join("; "))}</span></p>;
  if (!s.lines.length && !s.apart.length) return <>{apart}<p className="quiet-line">{tr("Nothing to count yet. Connect a bank, or add an account by hand.")}</p></>;
  return <>
    <div className="list" id="stand">
      <Row title={tr("Have")} sub={tr("Cash in every account")} trail={<b className="num amt">{exact(s.have)}</b>} />
      <Row title={tr("Owe")} sub={tr("Cards and loans")} trail={<b className="num amt">{exact(-s.owe)}</b>} />
      <Row title={tr("Net")} trail={<b className="num amt">{exact(s.net)}</b>} />
    </div>
    {apart}
    {s.debts !== "bank" && <p className="quiet-line" id="nodebts"><Icon name="alert" size={16} /><span>{s.debts === "none" ? tr("No debts are connected yet, so this looks better than it is.") : tr("No card or loan comes from a bank yet. The debts here were typed in.")}</span>{v.provider.configured && <button className="btn ghost sm" data-a="sub" data-x="moneyTab" data-k="banks">{tr("Connect them")}</button>}</p>}
    {s.lines.length > 0 && <div className="list" id="stand-each">{s.lines.map(line)}</div>}
    {s.other > 0 && <p className="t-meta lead" id="stand-other">{trx("Also yours, and not cash: {0} in property and investments.", usd(s.other))}</p>}
    {s.apart.length > 0 && <><h2 className="label sec">{tr("Not in this total")}</h2><div className="list" id="stand-apart">{s.apart.map(line)}</div></>}
  </>;
}
const LABEL: Record<Suggestion["act"], string> = { bank: tr("Open in my bank"), signin: tr("Sign in"), accounts: tr("Show me"), ask: tr("Ask about it") };
function Overview({ v }: { v: Vault }) {
  const flags = v.flags.filter((f) => !f.acked_at && f.kind !== "needs_relink");
  return <>
    <h2 className="label sec">{trx("From {0} this week", agent(lead()).name)}</h2>
    {v.suggestions.length ? <div className="stack">{v.suggestions.map((s) => (
      <div className="card" key={s.id} id={`sg-${s.id}`}><p className="strong">{cover(s.text)}</p><p>{cover(s.why)}</p>
        <div className="card-acts"><button className={`btn ${s.act === "bank" ? "primary" : "quiet"}`} data-a="suggest" data-x={s.id}>{s.act === "bank" && <Icon name="finger" size={18} />}{s.act === "bank" && !bills().find((b) => b.id === s.to)?.link ? tr("Add its page") : LABEL[s.act]}</button><button className="btn ghost" data-a="suggest-no" data-x={s.id}>{tr("Not now")}</button></div></div>
    ))}</div> : <p className="quiet-line">{tr("Nothing needs you with the money right now.")}</p>}
    {flags.length > 0 && <><h2 className="label sec">{tr("Worth a look")}</h2><div className="list">{flags.map((f) => <RowWith key={f.id} id={`fl-${f.id}`} title={cover(f.title)} sub={<>{cover(f.detail)}{DOT}{when(f.raised_at)}</>} trail={<button className="btn ghost sm" data-a="flag-seen" data-x={f.id}>{tr("Seen")}</button>} />)}</div></>}
    <Unplaced v={v} />
    <h2 className="label sec">{tr("Where you stand")}</h2>
    <Stand v={v} />
  </>;
}
act.suggest = (d) => {
  const s = held()?.suggestions.find((x) => x.id === d.x);
  if (!s) return fresh();
  if (s.act === "bank") return pay(s.to!);
  if (s.act === "signin") return bankSignin(s.to!);
  if (s.act === "accounts") return void (S.sub.moneyTab = "accounts");
  startMessage(tr("About this: {0} ", cover(s.text)), { kind: "goal", id: "goal", label: cover(s.text).slice(0, 80), action: "ask" });
};
act["suggest-no"] = async (d) => {
  await vault("POST", "/suggestions/quiet", { id: d.x });
  fresh();
  toast(tr("Not raised again this month"), async () => (await vault("POST", "/suggestions/quiet", { id: d.x, undo: true }), fresh()));
};
act["flag-seen"] = async (d) => (await vault("POST", `/flags/${d.x}/ack`), fresh());

/* ── Accounts: his own first; everyone else's under their own name, never added together ── */
const nameOf = (a: PictureAccount) => `${a.institution}${a.last4 && !a.institution.includes(a.last4) ? tr(" ending {0}", a.last4) : ""}`;
const soft = (t: string) => cap(t.replace(/_/g, " "));
const stood = (x: { as_of: string | null; stale?: boolean }) => (x.as_of ? `${x.stale ? tr("Last known ") : ""}${date(x.as_of)}` : tr("No date"));
function Accounts({ v }: { v: Vault }) {
  const sum = (a: PictureAccount) => <b className="num amt">{(a.connected || a.disconnected || a.currency ? exact : usd)(a.amount === null ? null : a.kind === "liability" ? -a.amount : a.amount, a.currency)}</b>;
  const out = (a: PictureAccount) => (a.waits ? tr("{0}looks the same as another one, so not counted yet", DOT) : a.currency ? tr("{0}not in dollars, so not counted", DOT) : "");
  const row = (a: PictureAccount, sub: string) => a.disconnected
    ? <RowWith key={a.id} id={`mr-${a.id}`} title={nameOf(a)} sub={<><Tag>{a.left ? tr("Not from the bank any more") : tr("Disconnected")}</Tag>{trx("{0}{1}not counted", a.as_of ? `${DOT}${date(a.as_of)}` : "", DOT)}</>} a="acc-edit" x={a.id} trail={<>{sum(a)}<button className="btn ghost sm" data-a="acc-del" data-x={a.id}>{tr("Delete")}</button></>} />
    : <Row key={a.id} id={`mr-${a.id}`} title={nameOf(a)} sub={<>{sub}{DOT}{a.omitted ? tr("the bank left it out last time{0}still counted", DOT) : a.connected ? tr("from the bank") : stood(a)}{out(a)}</>} trail={sum(a)} a="acc-edit" x={a.id} />;
  const groups = [...v.owners].sort((x, y) => Number(y.owner === MINE) - Number(x.owner === MINE));
  return <>
    <Unplaced v={v} />
    {groups.map((o) => { const has = o.accounts.filter((a) => a.kind !== "liability"), owes = o.accounts.filter((a) => a.kind === "liability"), own = o.owner === MINE;
      return <section key={o.owner} id={`own-${o.owner}`}>
        {!own && <HeadRow title={o.label}><span className="t-meta num">{exact(o.totals.net)}</span></HeadRow>}
        {has.length > 0 && <>{own && <h2 className="label sec">{tr("Accounts")}</h2>}<div className="list">{has.map((a) => row(a, soft(a.subtype)))}</div></>}
        {owes.length > 0 && <>{own && <h2 className="label sec">{tr("Debts")}</h2>}<div className="list">{owes.map((a) => row(a, a.apr_pct ? tr("{0}% interest", a.apr_pct) : soft(a.subtype)))}</div></>}
        {o.items.length > 0 && <>{own && <h2 className="label sec">{tr("Property and the rest")}</h2>}<div className="list">{o.items.map((i) => <Row key={i.id} id={`mi-${i.id}`} title={i.name} sub={<>{soft(i.kind)}{DOT}{stood(i)}</>} trail={<b className="num amt">{usd(i.amount === null ? null : i.side === "liability" ? -i.amount : i.amount)}</b>} a="item-edit" x={i.id} />)}</div></>}
      </section>; })}
    {!v.owners.length && <Empty icon="money" title={tr("No accounts yet")} sub={tr("Connect a bank, or add one by hand.")} />}
    <button className="btn quiet wide" data-a="acc-edit" data-x="new"><Icon name="plus" size={16} />{" "}{tr("Add an account or a debt")}</button>
    <button className="btn ghost wide" data-a="item-edit" data-x="new"><Icon name="plus" size={16} />{" "}{tr("Add a house, a car or something else you own")}</button>
  </>;
}
/* Whose each account is. A bank gives one sign-in for all of them; who they belong to is for him to say. */
type Came = { id: string; name: string; last4: string | null; owner: string; is_new: boolean; like: PictureAccount["like"] };
const nobody = (a: PictureAccount) => a.owner === "unknown" && a.connected, alike = (a: PictureAccount) => !!a.like && a.active && !a.disconnected;
const waiting = (v: Vault) => v.owners.flatMap((o) => o.accounts).filter((a) => nobody(a) || alike(a));
/** Under an account that looks the same as another one here: is it? Until he says, only one of them counts. */
const twin = (id: string, like: PictureAccount["like"]) => like ? <span className="card" id={`tw-${id}`}>
  <span>{tr("It looks the same as {0}{1}. Is it the same account?", `${like.name}${like.last4 && !like.name.includes(like.last4) ? tr(" ending {0}", like.last4) : ""}`, like.owner === "unknown" ? "" : ` (${held()?.owner_labels[like.owner] ?? like.owner})`)}</span>
  <span className="card-acts"><button type="button" className="btn primary sm" data-a="acc-same" data-x={id} data-k={like.id} data-id="yes">{tr("The same one")}</button><button type="button" className="btn quiet sm" data-a="acc-same" data-x={id} data-k={like.id} data-id="no">{tr("Another one")}</button></span></span> : undefined;
act["acc-same"] = async (d) => {
  const same = d.id === "yes", s = S.sheet, r = await vault<{ like?: PictureAccount["like"] }>("POST", `/accounts/${d.x}/same`, { as: d.k, same });
  fresh();
  toast(same ? tr("Kept as one account") : tr("Kept as two accounts"));
  if (S.sheet !== s || s?.type !== "form") return;
  const all = s.o.fields as Field[], of = all.find((f) => f.key === d.x) ?? all.find((f) => f.extra);
  if (!of) return;
  if (!same) of.extra = twin(d.x, r.like ?? null);
  // One record from now on, the one that was here: this one's question is over.
  else if (of.key === d.x && all.length > 1) s.o.fields = all.filter((f) => f !== of);
  else closeSheet();
};
function Unplaced({ v }: { v: Vault }) {
  const all = waiting(v), n = all.filter(nobody).length, two = all.filter(alike), out = two.filter((a) => a.waits).length;
  return all.length ? <div className="card" id="unplaced">
    {n > 0 && <><p className="strong">{n === 1 ? tr("One account has no owner yet.") : tr("{0} accounts have no owner yet.", n)}</p><p>{tr("They count in no total until you say whose they are.")}</p></>}
    {two.length > 0 && <><p className="strong" id="alike">{two.length === 1 ? tr("One account looks the same as another one here.") : tr("{0} accounts look the same as others here.", two.length)}</p><p>{out ? tr("Only one of the two is counted until you say if they are the same.") : tr("Say if they are the same.")}</p></>}
    <div className="card-acts"><button className="btn primary" data-a="acc-place">{!n ? tr("Take a look") : n === 1 ? tr("Say whose it is") : tr("Say whose they are")}</button></div></div> : null;
}
function place(o: { title: string; bank?: string; note?: ReactNode; ask: Came[] }): void {
  const v = held();
  if (!v) return;
  form({
    title: o.title, note: o.note, save: o.ask.length ? tr("Save") : tr("Done"),
    fields: o.ask.map((a) => ({ key: a.id, label: `${o.bank ? a.name.replace(`${o.bank} — `, "") : a.name}${a.last4 && !a.name.includes(a.last4) ? tr(" ending {0}", a.last4) : ""}`, value: a.owner, extra: twin(a.id, a.like), options: [["unknown", tr("Whose is it?")], ...Object.entries(v.owner_labels).filter(([k]) => k !== "unknown")] })),
    run: async (f) => {
      const owners = Object.fromEntries(Object.entries(f).filter(([, k]) => k !== "unknown"));
      if (Object.keys(owners).length) await vault("POST", "/accounts/place", { owners });
      fresh();
      if (o.ask.length) toast(Object.keys(owners).length === Object.keys(f).length ? tr("Saved") : tr("Saved. The rest wait under Accounts."));
    },
  });
}
act["acc-place"] = () => { const v = held(); if (v) place({ title: tr("Whose is it?"), ask: waiting(v).map((a) => ({ id: a.id, name: a.institution, last4: a.last4, owner: a.owner, is_new: true, like: alike(a) ? a.like : null })) }); };
const ownerField = (v: Vault, value = MINE): Field => ({ key: "owner", label: tr("Whose it is"), value, options: Object.entries(v.owner_labels).filter(([k]) => k !== "unknown" || value === "unknown") });
const n = (t: string) => (t === "" ? null : t), usable = (t: string) => !t || Number.isFinite(Number(t.replace(/[$,\s]/g, "")));
act["acc-edit"] = (d) => {
  const v = held(), a = v?.owners.flatMap((o) => o.accounts).find((x) => x.id === d.x), g = v?.goal, fed = !!a && (a.connected || a.disconnected);
  if (!v) return;
  const counts = !!a && !!g && a.owner === MINE && !a.disconnected && (g.counts === "debts" ? a.kind === "liability" : a.kind === "asset" && a.subtype === "cash");
  form({
    title: a ? nameOf(a) : tr("Add an account or a debt"),
    note: a?.omitted ? tr("The bank left this account out of its last answer. It still counts, at the last balance it gave. If a check a day later leaves it out too, it goes out of your totals. If you ended it, you can delete it now.") : a?.connected ? tr("The balance comes from the bank, and changes by itself. {0}", a.note ?? "") : a?.left ? tr("Its bank does not give this account any more. If you unticked it there, that is why; Add accounts or cards, under Banks, brings it back. This is the last balance it gave, and it counts in no total.") : a?.disconnected ? tr("Its bank is disconnected. This is the last balance it gave, and it counts in no total.") : a?.note ?? undefined,
    fields: [
      ...(fed ? [] : [{ key: "institution", label: tr("Name"), value: a?.institution, hint: tr("For example: Checking") }] as Field[]),
      ...(a ? [] : [{ key: "kind", label: tr("What it is"), value: "asset", options: [["asset", tr("Money I have")], ["liability", tr("Money I owe")]] }] as Field[]),
      ...(fed ? [] : [{ key: "amount", label: tr("Balance"), value: a?.amount === null || !a ? "" : String(a.amount), type: "number" }] as Field[]),
      ...(!a || a.kind === "liability" ? [{ key: "apr_pct", label: tr("Interest, percent a year"), value: a?.apr_pct === null || !a ? "" : String(a.apr_pct), type: "number" }, { key: "min_payment", label: tr("Least to pay each month"), value: a?.min_payment === null || !a ? "" : String(a.min_payment), type: "number" }] as Field[] : []),
      { ...ownerField(v, a?.owner), extra: a && alike(a) ? twin(a.id, a.like) : undefined },
      ...(counts ? [{ key: "goal", label: tr("Counts toward {0}", g!.name), value: g!.skip.includes(a!.id) ? "no" : "yes", options: [["yes", tr("Yes")], ["no", tr("No, leave it out")]] }] as Field[] : []),
    ],
    more: a && (!a.connected || a.omitted) ? { label: tr("Delete"), a: "acc-del", x: a.id } : undefined,
    run: async (f) => {
      if ("institution" in f && !f.institution) return tr("Give it a name.");
      if (![f.amount ?? "", f.apr_pct ?? "", f.min_payment ?? ""].every(usable)) return tr("Use numbers for the sums.");
      const { goal, institution, kind, ...rest } = f;
      const body: Record<string, unknown> = { ...Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, k === "owner" ? x : n(x)])), ...(institution ? { institution } : {}) };
      // A balance he looked at and saved is true as of today; other changes leave its date alone.
      if (a && String(a.amount ?? "") === (f.amount ?? "")) delete body.amount;
      else if ("amount" in f) body.as_of = new Date().toLocaleDateString("en-CA");
      if (a) await vault("PUT", `/accounts/${a.id}`, body);
      else await vault("POST", "/accounts", { ...body, kind });
      if (goal && g && (goal === "no") !== g.skip.includes(a!.id)) await vault("PUT", "/goal", { name: g.name, counts: g.counts, target: g.target, by: g.by, start: g.start, skip: goal === "no" ? [...g.skip, a!.id] : g.skip.filter((x) => x !== a!.id) });
      fresh();
      toast(tr("Saved"));
    },
  });
};
act["acc-del"] = (d) => confirm({ title: tr("Delete this account?"), body: tr("It goes from your totals, with its history. This cannot be undone."), yes: tr("Delete"), bad: true, run: async () => (await vault("DELETE", `/accounts/${d.x}`), fresh(), toast(tr("Deleted"))) });
const KINDS: Array<[PictureItem["kind"], string]> = [["real_estate", tr("A house or land")], ["vehicle", tr("A car")], ["entity_share", tr("A share of a business")], ["crypto_holding", tr("Crypto")], ["receivable", tr("Money owed to me")], ["contingent", tr("Something that may come due")], ["other", tr("Something else")]];
act["item-edit"] = (d) => {
  const v = held(), i = v?.owners.flatMap((o) => o.items).find((x) => x.id === d.x);
  if (!v) return;
  form({
    title: i?.name ?? tr("Something you own"), note: i?.note ?? undefined,
    fields: [{ key: "name", label: tr("Name"), value: i?.name, hint: tr("For example: The house") }, { key: "kind", label: tr("What it is"), value: i?.kind ?? "real_estate", options: KINDS }, { key: "amount", label: tr("Worth"), value: i?.amount === null || !i ? "" : String(i.amount), type: "number" }, ownerField(v, i?.owner)],
    more: i ? { label: tr("Delete"), a: "item-del", x: i.id } : undefined,
    run: async (f) => {
      if (!f.name) return tr("Give it a name.");
      const body = { ...f, amount: n(f.amount), side: i?.side ?? (f.kind === "contingent" ? "contingent" : "asset"), as_of: i && String(i.amount ?? "") === f.amount ? i.as_of : new Date().toLocaleDateString("en-CA") };
      await vault(i ? "PUT" : "POST", i ? `/items/${i.id}` : "/items", body);
      fresh();
      toast(tr("Saved"));
    },
  });
};
act["item-del"] = (d) => confirm({ title: tr("Delete this?"), body: tr("It goes from your totals. This cannot be undone."), yes: tr("Delete"), bad: true, run: async () => (await vault("DELETE", `/items/${d.x}`), fresh(), toast(tr("Deleted"))) });

/* ── Bills ── */
type Due = Bill & { due?: string | null; paid?: boolean };
const paid = (b: Due) => !!b.paid;
/** What is due first comes first; one that comes once and is paid goes to the end. */
const turn = (b: Due) => (!b.due || (b.recurring === "once" && paid(b)) ? "9" : b.due);
function BillRow({ b, remind, currency }: { b: Due; remind: number | null; currency?: string }) {
  const sub = paid(b) ? <Tag tone="ok">{tr("Paid")}</Tag> : !b.active ? tr("Paused") : <>{b.due ? tr("Due {0}", date(b.due)) : tr("No due date")}{b.autopay ? tr("{0}on autopay", DOT) : remind !== null ? tr("{0}{1} reminds you {2} before", DOT, agent(lead()).name, count(remind, "day")) : ""}</>;
  return <RowWith id={`bl-${b.id}`} title={b.name} sub={sub} a="bill-edit" x={b.id} trail={<><b className="num amt">{billSum(b.amount, currency)}</b>{paid(b) || b.autopay || !b.active ? null : b.link ? <button className="btn quiet sm" data-a="bill-pay" data-x={b.id}>{tr("Open in bank")}</button> : <button className="btn ghost sm" data-a="bill-edit" data-x={b.id}>{tr("Add its page")}</button>}</>} />;
}
function Bills() {
  const res = use<Bills>("/app/bills");
  return <Loaded res={res}>{(d) => <>
    {d.bills.length ? <div className="list">{[...(d.bills as Due[])].sort((x, y) => turn(x).localeCompare(turn(y))).map((b) => <BillRow key={b.id} b={b} remind={d.settings.remindDaysBefore} currency={d.settings.currency} />)}</div> : <Empty icon="money" title={tr("No bills yet")} sub={tr("Add one and it shows on Today before it is due.")} />}
    <button className="btn quiet wide" data-a="bill-edit" data-x="new"><Icon name="plus" size={16} />{" "}{tr("Add a bill")}</button>
    <button className="btn ghost wide" data-a="bill-remind">{d.settings.remindDaysBefore === null ? tr("Remind me before a bill is due") : tr("Reminders come {0} before", count(d.settings.remindDaysBefore, "day"))}</button>
    <p className="t-meta lead">{tr("“Open in bank” opens the bank’s own page and hands you the sum to type. The app never moves money by itself.")}</p>
  </>}</Loaded>;
}
const find = (id: string) => bills().find((b) => b.id === id) as Due | undefined;
act["bill-edit"] = (d) => {
  const b = find(d.x);
  form({
    title: b?.name ?? tr("Add a bill"),
    fields: [
      { key: "name", label: tr("Name"), value: b?.name, hint: tr("For example: Electric") }, { key: "amount", label: tr("Amount"), value: b?.amount === null || !b ? "" : String(b.amount), type: "number" },
      { key: "recurring", label: tr("How often"), value: b?.recurring ?? "monthly", options: [["monthly", tr("Every month")], ["weekly", tr("Every week")], ["yearly", tr("Every year")], ["once", tr("Once")]] },
      { key: "dueDate", label: tr("Due"), value: b?.due ?? b?.dueDate ?? "", type: "date" }, { key: "link", label: tr("Where it is paid"), value: b?.link ?? "", hint: "https://", type: "url" },
      { key: "autopay", label: tr("On autopay"), value: b?.autopay ? "yes" : "no", options: [["no", tr("No")], ["yes", tr("Yes")]] },
      ...(b ? [{ key: "active", label: tr("Paused"), value: b.active ? "no" : "yes", options: [["no", tr("No")], ["yes", tr("Yes")]] }] as Field[] : []),
    ],
    more: b ? { label: tr("Delete"), a: "bill-del", x: b.id } : undefined,
    run: async (f) => {
      if (!f.name) return tr("Give it a name.");
      if (!usable(f.amount)) return tr("Use a number for the amount.");
      if (f.link && !/^https?:\/\//i.test(f.link)) f.link = `https://${f.link}`;
      // Every month on the 31st stays the 31st: the day is kept only when he moved the date.
      const same = b && f.dueDate === (b.due ?? b.dueDate ?? "") && f.recurring === b.recurring;
      const body = { name: f.name, amount: f.amount, recurring: f.recurring, link: f.link, autopay: f.autopay === "yes", ...(b ? { active: f.active !== "yes" } : {}), ...(same ? {} : { dueDate: f.dueDate || null, dueDay: f.recurring === "monthly" && f.dueDate ? Number(f.dueDate.slice(8)) : null }) };
      await ask(b ? "PUT" : "POST", b ? `/app/bills/${b.id}` : "/app/bills", body);
      fresh();
      toast(tr("Saved"));
    },
  });
};
act["bill-del"] = (d) => {
  const b = find(d.x);
  confirm({ title: tr("Delete {0}?", b?.name ?? tr("this bill")), body: tr("Its reminders stop too."), yes: tr("Delete"), bad: true, run: async () => {
    await ask("DELETE", `/app/bills/${d.x}`);
    fresh();
    toast(tr("Deleted"), b && (async () => (await post("/app/bills", b), fresh())));
  } });
};
act["bill-remind"] = () => form({ title: tr("Reminders"), fields: [{ key: "days", label: tr("Before a bill is due"), value: String(use<Bills>("/app/bills").data?.settings.remindDaysBefore ?? "none"), options: [["none", tr("No reminder")], ["0", tr("The same day")], ["1", tr("1 day")], ["3", tr("3 days")], ["7", tr("7 days")], ["14", tr("14 days")]] }], run: async (f) => (await ask("PUT", "/app/bills/settings", { remindDaysBefore: f.days === "none" ? null : Number(f.days) }), fresh(), toast(tr("Saved"))) });

async function pay(id: string): Promise<void> {
  const b = find(id);
  if (!b?.link) return void run("bill-edit", id);
  // The date he sees now goes along: what he says is paid later is this one, also when the next one is up by then.
  const due = b.due, gone = (r: { url: string; amount: number | null; currency?: string }) => openSheet("bank", { id, url: r.url, amount: r.amount, currency: r.currency, due });
  if ((await get<{ finger: boolean }>("/app/bills/confirm")).finger) finger({ title: tr("Confirm the handoff to your bank"), what: b.name, why: tr("spends money"), options: async () => (await post("/app/bills/pay/challenge", { id })).options, done: async (webauthn) => gone(await post("/app/bills/pay", { id, webauthn })) });
  else confirm({ title: tr("Pay {0}?", b.name), body: tr("Your bank opens on its own page. You confirm the payment there."), yes: tr("Go on"), run: async () => gone(await post("/app/bills/pay", { id, sure: true })) });
}
const run = (a: string, x: string) => act[a]({ a, x } as never);
act["bill-pay"] = (d) => pay(d.x);
sheets.bank = (s) => {
  const b = find(s.id), host = new URL(s.url).host.replace(/^www\./, "");
  return {
    title: b?.name ?? tr("Your bank"),
    body: <>
      <div className="list flush"><Row title={tr("Amount")} trail={<b className="num amt">{billSum(s.amount, s.currency)}</b>} />{s.due && <Row title={tr("Due")} trail={<span>{date(s.due)}</span>} />}<Row title={tr("Page")} trail={<span>{host}</span>} /></div>
      <p className="t-meta">{s.went ? tr("When the bank says it went through, mark it here so nobody reminds you again.") : tr("Your bank opens on its own page. You type the sum and confirm the payment there.")}</p>
      {s.amount !== null && <button className="btn quiet wide" data-a="bank-copy" data-x={String(s.amount)}><Icon name="copy" size={16} />{" "}{tr("Copy the amount")}</button>}
    </>,
    foot: s.went ? <><button className="btn quiet" data-a="sheet-close">{tr("Not yet")}</button><button className="btn primary" data-a="bill-paid" data-x={s.id} data-k={s.due ?? undefined}>{tr("It is paid")}</button></>
      : <><button className="btn quiet" data-a="sheet-close">{tr("Cancel")}</button><a className="btn primary" href={s.url} target="_blank" rel="noopener noreferrer" data-a="bank-go">{trx("Open {0}", host)}</a></>,
  };
};
act["bank-copy"] = async (d) => toast((await copyText(d.x)) ? tr("Amount copied") : tr("This browser would not copy it"));
act["bank-go"] = () => void (S.sheet && (S.sheet.went = true));
act["bill-paid"] = async (d) => {
  const one = { id: d.x, due: d.k };
  await post("/app/bills/paid", one);
  closeSheet();
  fresh();
  toast(tr("Marked paid"), async () => (await post("/app/bills/paid", { ...one, undo: true }), fresh()));
};

/* ── What it costs to run the team ── */
const COSTS = "/ui/costs";
const each = (c: CostEntry) => c.monthly_cost_fixed ?? c.monthly_cost_estimate ?? 0;
function Costs() {
  const res = use<{ entries: CostEntry[]; from_copy?: { day: string; kept: boolean } | null }>(COSTS), cats = use<{ categories: Array<{ key: string; label: string }> }>("/ui/cost-categories").data?.categories ?? [];
  return <Loaded res={res}>{(d) => { const on = d.entries.filter((e) => e.active && !(e as { duplicate_of?: string }).duplicate_of), groups = [...cats.filter((c) => on.some((e) => e.bucket === c.key))];
    return <>
      <p className="t-meta lead">{tr("What it costs to run things each month.")}</p>
      {d.from_copy && <p className="card" id="costs-copy" role="status">{d.from_copy.kept ? tr("The list of costs was damaged, so this one goes on from the copy of {0}. What was changed after that is missing here. The damaged list is kept.", day(d.from_copy.day)) : tr("The list of costs was gone, so this one goes on from the copy of {0}. What was changed after that is missing here.", day(d.from_copy.day))}</p>}
      {on.length ? groups.map((g) => { const list = on.filter((e) => e.bucket === g.key).sort((x, y) => each(y) - each(x)); return <section key={g.key}>
        {groups.length > 1 && <HeadRow title={g.label}><span className="t-meta num">{usd(Math.round(list.reduce((t, e) => t + each(e), 0)))}</span></HeadRow>}
        <div className="list">{list.map((e) => <Row key={e.id} id={`cost-${e.id}`} title={e.service} sub={e.used_for ?? undefined} trail={<b className="num amt">{e.monthly_cost_fixed === null && e.monthly_cost_estimate !== null ? tr("about {0}", usd(each(e))) : usd(each(e))}</b>} a="cost-edit" x={e.id} />)}</div></section>; }) : <Empty icon="money" title={tr("No costs yet")} sub={tr("Add what you pay for each month.")} />}
      {on.length > 0 && <div className="list"><Row id="cost-total" title={tr("Total")} trail={<b className="num amt">{usd(Math.round(on.reduce((t, e) => t + each(e), 0)))}</b>} /></div>}
      <button className="btn quiet wide" data-a="cost-edit" data-x="new"><Icon name="plus" size={16} />{" "}{tr("Add a cost")}</button>
    </>; }}</Loaded>;
}
act["cost-edit"] = (d) => {
  const e = use<{ entries: CostEntry[] }>(COSTS).data?.entries.find((x) => x.id === d.x), cats = use<{ categories: Array<{ key: string; label: string }> }>("/ui/cost-categories").data?.categories ?? [];
  form({
    title: e?.service ?? tr("Add a cost"),
    fields: [{ key: "service", label: tr("Name"), value: e?.service, hint: tr("For example: Server") }, { key: "sum", label: tr("A month"), value: e ? String(each(e)) : "", type: "number" }, { key: "used_for", label: tr("What it is for"), value: e?.used_for ?? "" }, { key: "bucket", label: tr("Belongs to"), value: e?.bucket ?? cats[0]?.key, options: cats.map((c) => [c.key, c.label]) }],
    more: e ? { label: tr("Delete"), a: "cost-del", x: e.id } : undefined,
    run: async (f) => {
      if (!f.service) return tr("Give it a name.");
      if (!f.sum || !usable(f.sum)) return tr("Say what it costs a month.");
      const guess = !!e && e.monthly_cost_fixed === null && e.monthly_cost_estimate !== null, sum = Number(f.sum.replace(/[$,\s]/g, ""));
      const body = { category: tr("Other"), cost_type: "subscription", billing_url: null, notes: null, active: true, ...e, service: f.service, used_for: f.used_for || null, bucket: f.bucket, monthly_cost_fixed: guess ? null : sum, monthly_cost_estimate: guess ? sum : (e?.monthly_cost_estimate ?? null) };
      await ask(e ? "PUT" : "POST", e ? `${COSTS}/${encodeURIComponent(e.id)}` : COSTS, body);
      fresh();
      toast(tr("Saved"));
    },
  });
};
act["cost-del"] = (d) => {
  const e = use<{ entries: CostEntry[] }>(COSTS).data?.entries.find((x) => x.id === d.x);
  confirm({ title: tr("Delete {0}?", e?.service ?? tr("this cost")), body: tr("It goes from the total."), yes: tr("Delete"), bad: true, run: async () => {
    await ask("DELETE", `${COSTS}/${encodeURIComponent(d.x)}`);
    fresh();
    toast(tr("Deleted"), e && (async () => (await ask("POST", COSTS, e), fresh())));
  } });
};

/* ── Records and secrets ── */
function Records({ v }: { v: Vault }) {
  const numbers = v.owners.flatMap((o) => o.accounts).filter((a) => a.has_secret_number);
  const Secret = ({ id, name, sub, x }: { id: string; name: string; sub: string; x: string }) => <RowWith id={`sc-${id}`} lead={<Icon name="lock" size={18} />} title={name} sub={sub} trail={<><button className="btn quiet sm" data-a="secret" data-x={x}><Icon name="finger" size={14} />{" "}{tr("Show")}</button><button className="ib sm" data-a="secret-del" data-x={x} aria-label={tr("Delete {0}", name)}><Icon name="trash" size={16} /></button></>} />;
  return <>
    <h2 className="label sec">{tr("Statements and papers")}</h2>
    {v.documents.length ? <div className="list">{v.documents.map((r) => <RowWith key={r.id} id={`rc-${r.id}`} lead={<Icon name="file" size={18} />} title={r.filename} sub={<>{r.filename.split(".").pop()!.toUpperCase()}{DOT}{r.bytes > 1e6 ? tr("{0} MB", (r.bytes / 1e6).toFixed(1)) : tr("{0} KB", Math.max(1, Math.round(r.bytes / 1000)))}{DOT}{day(r.uploaded_at)}</>} a="record" x={r.id} trail={<button className="ib sm" data-a="record-del" data-x={r.id} aria-label={tr("Delete {0}", r.filename)}><Icon name="trash" size={16} /></button>} />)}</div> : <p className="quiet-line">{tr("No papers yet.")}</p>}
    <button className="btn quiet wide" data-a="record-add"><Icon name="plus" size={16} />{" "}{tr("Add a statement or a paper")}</button>
    <h2 className="label sec">{tr("Secrets")}</h2>
    {numbers.length + v.secrets.length ? <div className="list">{v.secrets.map((s) => <Secret key={s.id} id={s.id} name={s.name} sub={tr("Shown for a moment, with your {0}", bioName())} x={`secrets/${s.id}`} />)}{numbers.map((a) => <Secret key={a.id} id={a.id} name={tr("{0}, full number", nameOf(a))} sub={tr("Shown for a moment, with your {0}", bioName())} x={`accounts/${a.id}`} />)}</div> : <p className="quiet-line">{tr("Nothing kept yet.")}</p>}
    <button className="btn quiet wide" data-a="secret-add"><Icon name="plus" size={16} />{" "}{tr("Keep a secret")}</button>
    <p className="t-meta lead">{trx("Papers and secrets are locked with their own key on your server. {0} cannot read a secret.", agent(lead()).name)}</p>
  </>;
}
act.record = (d) => {
  const r = held()?.documents.find((x) => x.id === d.x), url = `${V}/docs/${d.x}`;
  if (r) openSheet("record", { r, url });
};
sheets.record = ({ r, url }) => ({
  title: r.filename, wide: true,
  body: r.mime.startsWith("image/") ? <a className="vimg" href={url} target="_blank" rel="noopener" aria-label={tr("Open full size")}><img src={url} alt={r.filename} /></a> : <div className="vdoc"><Icon name="file" size={30} /><p className="t-meta">{r.parsed?.summary ? cover(r.parsed.summary) : tr("It opens on its own page.")}</p></div>,
  foot: <><button className="btn quiet" data-a="sheet-close">{tr("Close")}</button><a className="btn primary" href={url} target="_blank" rel="noopener">{tr("Open")}</a></>,
});
act["record-del"] = (d) => confirm({ title: tr("Delete this paper?"), body: tr("It cannot be brought back."), yes: tr("Delete"), bad: true, run: async () => (await vault("DELETE", `/docs/${d.x}`), fresh(), toast(tr("Deleted"))) });
act["record-add"] = () => pickFiles("application/pdf,image/*,.csv,.txt", false, (files) => void (async () => {
  for (const f of files) {
    const fd = new FormData();
    fd.append("file", f);
    fd.append("kind", /credit|experian|equifax|transunion/i.test(f.name) ? "credit-report" : "statement");
    fd.append("owner", MINE);
    try {
      const r = await vault<{ already?: boolean }>("POST", "/docs", fd);
      toast(r.already ? tr("{0} is here already", f.name) : tr("{0} is kept", f.name));
    } catch (e) {
      toast(`${f.name}: ${(e as Error).message}`);
    }
  }
  fresh();
})());
const challenge = (purpose: string, id?: string) => async () => (await vault("POST", "/passkey/challenge", { purpose, id })).options;
const needsKey = () => (held()?.passkeys ? false : (toast(tr("Add your {0} in Settings first, under Approvals.", bioName())), true));
act["secret-add"] = () => needsKey() || form({
  title: tr("Keep a secret"), save: tr("Go on"), fields: [{ key: "name", label: tr("Name"), hint: tr("For example: Safe combination") }, { key: "value", label: tr("The secret"), rows: 3 }], note: tr("It is locked the moment you save it, and shown only with your fingerprint."),
  run: (f) => {
    if (!f.name || !f.value) return tr("It needs a name and the secret itself.");
    setTimeout(() => (finger({ title: tr("Keep it"), what: tr("Locks “{0}”", f.name), options: challenge("secret", "new"), done: async (webauthn) => (await vault("POST", "/secrets", { ...f, webauthn }), fresh(), toast(tr("Kept"))) }), render()));
  },
});
act.secret = (d) => {
  const [kind, id] = d.x.split("/"), name = kind === "secrets" ? held()?.secrets.find((s) => s.id === id)?.name : tr("the full number");
  const mine = round;
  finger({ what: tr("Show “{0}” for a moment", name), options: challenge("reveal", id), done: async (webauthn) => {
    const r = await vault<{ value: string }>("POST", `/${kind}/${id}/reveal`, { webauthn }), s = { type: "shown" as const, name: name!, value: r.value, gone: () => { s.value = ""; if (shown === s) shown = null; } };
    if (mine !== round) return;
    shown?.gone();
    shown = s;
    setTimeout(() => shown === s && ((S.sheet = s), render()), 500);
    setTimeout(() => shown === s && (closeSheet(), s.gone(), render()), 30_500);
  } });
};
sheets.shown = (s) => ({ title: cap(s.name), body: <><p className="secret num" id="secret" dir="auto">{s.value}</p><p className="t-meta">{tr("It goes away by itself in half a minute.")}</p></>, foot: <><button className="btn quiet" data-a="secret-copy">{tr("Copy")}</button><button className="btn primary" data-a="sheet-close">{tr("Done")}</button></> });
act["secret-copy"] = async () => toast((await copyText(S.sheet?.value ?? "")) ? tr("Copied") : tr("This browser would not copy it"));
act["secret-del"] = (d) => confirm({ title: tr("Delete this secret?"), body: tr("It cannot be brought back."), yes: tr("Delete"), bad: true, run: async () => (await vault("DELETE", d.x.startsWith("accounts/") ? `/${d.x}/secret` : `/${d.x}`), fresh(), toast(tr("Deleted"))) });

/* ── Banks ── */
function Banks({ v }: { v: Vault }) {
  const on = v.connections, ending = v.ending ?? [];
  return <>
    {ending.length > 0 && <div className="list" id="ending">{ending.map((b) => <RowWith key={b.id} id={`be-${b.id}`} lead={<Icon name="money" size={18} />} title={tr(b.institution)} sub={<><Tag tone="warn">{tr("Not ended at the bank yet")}</Tag>{b.lost ? tr("{0}Disconnected here, and nothing is read from it. Its key is not on this server any more, so only you can end it, on the bank’s own site.", DOT) : tr("{0}Disconnected here, and nothing is read from it. The bank has not confirmed its side; that is tried again by itself.", DOT)}</>} trail={!b.lost && <button className="btn quiet sm" data-a="bank-end" data-x={b.id}>{tr("Try again")}</button>} />)}</div>}
    {on.length ? <div className="list">{on.map((b) => { const bad = b.status === "needs_relink", failed = !bad && b.last_refresh_ok === false; return <RowWith key={b.id} id={`bk-${b.id}`} lead={<Icon name="money" size={18} />} title={tr(b.institution)} sub={<>{bad ? <Tag tone="bad">{tr("Needs sign-in")}</Tag> : failed ? <Tag tone="warn">{tr("Did not answer")}</Tag> : `${tr("Connected")}${DOT}${count(b.accounts, "account")}`}{b.last_refresh_at ? tr("{0}checked {1}", DOT, when(b.last_refresh_at)) : ""}</>} trail={<>{bad && <button className="btn primary sm" data-a="bank-fix" data-x={b.id}>{tr("Sign in")}</button>}<button className="btn ghost sm" data-a="bank-off" data-x={b.id}>{tr("Disconnect")}</button></>} foot={bad ? undefined : <button className="btn quiet sm" data-a="bank-more" data-x={b.id}><Icon name="plus" size={14} />{" "}{tr("Add accounts or cards")}</button>} />; })}</div> : <Empty icon="money" title={tr("No bank connected")} sub={tr("Balances then come in by themselves.")} />}
    {v.provider.configured ? <button className="btn quiet wide" data-a="connect-bank"><Icon name="plus" size={16} />{" "}{tr("Connect a bank")}</button> : <p className="t-meta lead">{tr("Connecting a bank is not set up on this server yet. You can still add accounts by hand.")}</p>}
    {on.length > 0 && <button className="btn ghost wide" data-a="bank-check" disabled={checking}>{checking ? tr("Asking the banks") : tr("Check the balances now")}</button>}
    {on.length > 0 && !v.owners.some((o) => o.accounts.some((a) => a.connected && a.subtype === "credit_card")) && <p className="t-meta lead" id="nocards">{tr("No cards have come in.")} {MORECARDS}</p>}
    <p className="t-meta lead">{tr("You sign in on the bank’s own page. The app never sees your password, and it can only read.")}</p>
  </>;
}
const MORECARDS = tr("Add accounts or cards opens the bank’s page again: leave what is ticked there, and tick the cards too. If your cards are not on that page, they are under another sign-in, and that one has to be connected as well.");
let checking = false;
act["bank-check"] = async () => {
  checking = true;
  render();
  try {
    const r = await vault<{ refreshed: number; failed: number }>("POST", "/refresh");
    toast(r.failed ? tr("{0} did not answer", count(r.failed, "bank")) : tr("Balances are up to date"));
  } finally {
    checking = false;
    fresh();
  }
};
async function link(body: Record<string, unknown>, webauthn: unknown): Promise<void> {
  const mine = round, s = await vault<{ session: string; link_token: string | null; instructions: string }>("POST", "/connect/start", { ...body, webauthn });
  // The bank's sign-in takes the whole screen; what is under it waits.
  setTimeout(() => void (async () => {
    closeSheet();
    const token = s.link_token ? await openPlaidLink(s.link_token) : null;
    if (token === null) return (toast(tr("Not connected. Nothing changed.")), render());
    try {
      const r = await vault<{ institution: string; came: Came[]; cards: boolean; waiting?: boolean }>("POST", "/connect/complete", { session: s.session, payload: token }), had = r.came.filter((a) => !a.is_new), ask = r.came.filter((a) => a.owner === "unknown" || a.like);
      fresh();
      if (r.waiting) return toast(tr("Your bank is connected. It has not given its accounts yet; they come in with the next check."));
      if (body.connection && !body.add && !ask.length) return toast(tr("{0} is signed in again", r.institution));
      const name = (a: Came) => `${a.name.replace(`${r.institution} — `, "")}${a.last4 ? tr(" ending {0}", a.last4) : ""}`, labels = held()?.owner_labels ?? {};
      if (mine !== round || S.place !== "money") return toast(tr("{0} is connected.{1}", r.institution, ask.length ? tr(" Open Money to say whose each account is.") : ""));
      place({ title: tr("{0} is connected", r.institution), bank: r.institution, ask, note: <span id="came">
        {r.came.length ? tr("{0} came in.{1}", count(r.came.length, "account"), ask.length ? tr(" Say whose each one is.") : "") : tr("No accounts came in. Nothing was ticked on the bank’s page.")}
        {had.length > 0 && <><br />{trx("Here already, as you had set: {0}.", had.map((a) => `${name(a)}${a.owner === "unknown" ? "" : ` (${labels[a.owner] ?? a.owner})`}`).join(", "))}</>}
        {!r.cards && <><br /><b>{tr("No cards came in.")}</b> {MORECARDS}</>}
      </span> });
      return render();
    } catch (e) {
      toast((e as Error).message);
    }
    fresh();
  })(), 700);
}
const connectNew = () => finger({ title: tr("Connect a bank"), what: tr("Lets the app read the balances. It can never move money."), options: challenge("connect"), done: (w) => link({}, w) });
act["connect-bank"] = () => {
  const v = held();
  if (!v || needsKey()) return;
  // A second sign-in at a bank he has can end the first one. More accounts there go on the link that is there.
  if (v.connections.length) return openSheet("connect", {});
  connectNew();
};
act["connect-new"] = () => connectNew();
sheets.connect = () => ({
  title: tr("Connect a bank"),
  body: <><p className="t-2">{tr("For another account or a card at a bank that is here already, add it there.")}</p>{held()?.connections.map((b) => <button key={b.id} className="mi" data-a={b.status === "needs_relink" ? "bank-fix" : "bank-more"} data-x={b.id}><Icon name="money" size={18} /><span className="grow">{b.institution}</span><small>{b.status === "needs_relink" ? tr("Sign in") : tr("Add accounts")}</small></button>)}<div className="sep" /><button className="mi" data-a="connect-new"><Icon name="plus" size={18} /><span className="grow">{tr("Another bank, or another sign-in")}</span></button></>,
});
act["bank-more"] = (d) => {
  const b = held()?.connections.find((c) => c.id === d.x);
  if (b && !needsKey()) finger({ title: tr("Add accounts at {0}", b.institution), what: tr("The bank opens its own page. Leave what is ticked there, and tick what you want to add."), options: challenge("connect"), done: (w) => link({ connection: b.id, add: true }, w) });
};
export function bankSignin(id: string): void {
  const b = held()?.connections.find((c) => c.id === id);
  if (b && !needsKey()) finger({ title: tr("Sign in at {0}", b.institution), what: tr("The bank opens its own sign-in."), options: challenge("connect"), done: (w) => link({ connection: id }, w) });
}
act["bank-fix"] = (d) => bankSignin(d.x);
act["bank-off"] = (d) => {
  const b = held()?.connections.find((c) => c.id === d.x);
  confirm({ title: tr("Disconnect {0}?", b?.institution ?? tr("this bank")), body: tr("Its key is destroyed at the bank’s side too. The last balances stay, and stop changing. To come back you sign in again."), yes: tr("Disconnect"), bad: true, run: () => bankOff(d.x, b?.institution ?? tr("The bank")) });
};
/** Off here at once. What the bank's own side says of it is said too. */
async function bankOff(id: string, name: string): Promise<void> {
  const r = await vault<{ provider_revoked: boolean; lost?: boolean }>("POST", `/connections/${id}/disconnect`);
  fresh();
  toast(r.provider_revoked ? tr("{0} is disconnected", name) : r.lost ? tr("{0} is disconnected here. Its key is not on this server any more, so only you can end it, on the bank’s own site.", name) : tr("{0} is disconnected here. The bank has not confirmed its side yet; that is tried again by itself.", name));
}
act["bank-end"] = (d) => bankOff(d.x, held()?.ending?.find((b) => b.id === d.x)?.institution ?? tr("The bank"));

/* ── The page ── */
const TABS: Array<[string, string]> = [["overview", tr("Overview")], ["accounts", tr("Accounts")], ["bills", tr("Bills")], ["costs", tr("Costs")], ["records", tr("Records")], ["banks", tr("Banks")]];
function Money() {
  const res = use<Vault>(S.vaultOpen ? V : null), tab = S.sub.moneyTab ?? "overview";
  if (plain()) return <div className="pad"><Seg name="moneyTab" tabs={TABS.filter(([k]) => k === "costs" || k === "bills").reverse()} first="costs" />{tab === "bills" ? <Bills /> : <Costs />}</div>;
  if (!S.vaultOpen) return <Locked />;
  return <Loaded res={res} n={6}>{(v) => <div className="pad">
    <Goal v={v} />
    {!v.passkeys && <p className="t-meta lead" id="nolock">{trx("This page has no real lock yet. Add your {0} in Settings, under Approvals, and it opens only with that.", bioName())}</p>}
    <Seg name="moneyTab" tabs={TABS} first="overview" />
    {tab === "accounts" ? <Accounts v={v} /> : tab === "bills" ? <Bills /> : tab === "costs" ? <Costs /> : tab === "records" ? <Records v={v} /> : tab === "banks" ? <Banks v={v} /> : <Overview v={v} />}
  </div>}</Loaded>;
}
places.money = { title: tr("Money"), on: () => can("money"), view: () => <Money />, reading: () => [plain() ? "" : S.vaultOpen ? tr("Open") : tr("Locked"), ""] };
