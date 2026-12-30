/** Inbox: one list of what waits for someone, and each source on a page of its own, in its own clothes. */
import type { ReactNode } from "react";
import { useEffect } from "react";
import type { InboxView } from "../../../src/app-next/shapes";
import { addressesIn } from "../../../src/gmail/addresses";
import type { Letter, ThreadRow } from "../../../src/gmail/gmail";
import { DOT, S, act, closeSheet, errText, focus, go, onUserLeaves, openSheet, places, render, sheets, startMessage, toast, when } from "./core";
import { Linked } from "./addresses";
import { Icon } from "./icons";
import { HttpError, get, post, reload, use } from "./net";
import { finger } from "./needs";
import { Av, Dots, Empty, Hero, Loaded, Row, confirm, field, markUrl } from "./parts";
import { agent, can, lead, setup } from "./setup";
import { tr, trx } from "./tr";

/* ── The sources, from what this gateway really has ── */
interface Src { id: string; name: string; mark?: string; icon?: string }
const sources = (): Src[] => [
  can("mail") && { id: "gmail", name: tr("Gmail"), mark: "gmail" },
].filter(Boolean) as Src[];
export const SrcIcon = ({ mark, icon }: { mark?: string; icon?: string }) => (mark && markUrl(mark) ? <img className="brandic" src={markUrl(mark)} alt="" width={22} height={22} /> : <span className="brandic"><Icon name={icon ?? "link"} size={20} /></span>);
const srcOf = (id: string) => sources().find((s) => s.id === id);
const inbox = () => use<InboxView>(sources().length > 0 && "/app/inbox", 90_000);
const Initial = ({ name, hue = "#566770", size = "" }: { name: string; hue?: string; size?: string }) => <span className={`av ${size} mark`} style={{ background: hue }}>{(name.trim()[0] ?? "?").toUpperCase()}</span>;

function All() {
  const res = inbox(), list = sources();
  if (!list.length) return <div className="pad"><Empty icon="inbox" title={tr("Nothing is connected yet")} sub={tr("Mail and messages land here once a source is connected.")}><button className="btn primary" data-a="go" data-x="connections">{tr("Open Connections")}</button></Empty></div>;
  return <div className="pad"><Loaded res={res}>{(v) => <>
    <Hero over={tr("Across every source")} fig={v.waiting.length || tr("Clear")} unit={v.waiting.length ? tr("waiting for someone") : null} under={list.filter((s) => v.counts[s.id as "gmail"]).map((s) => `${v.counts[s.id as "gmail"]} ${s.name}`).join(DOT)} />
    {v.signIn.map((a) => <div className="card" key={a.id} id={`ix-warn-${a.id}`}><div className="top"><Icon name="alert" size={18} /><b className="grow">{trx("{0} needs you to sign in again", a.email)}</b></div><p>{tr("Google ended the sign-in, so its mail does not show here until you do.")}</p><div className="card-acts"><button className="btn primary" data-a="conn-fix" data-x={a.id}>{tr("Sign in")}</button></div></div>)}
    {v.unread.length ? <p className="quiet-line stale" role="status">{trx("{0} did not answer just now, so its mail is missing here.", v.unread.join(tr(" and ")))}{" "}<button className="btn ghost sm" data-a="inbox-again">{tr("Try again")}</button></p> : null}
    <div className="chips">{list.map((s) => <button key={s.id} className="chip" data-a="go-src" data-x={s.id}><SrcIcon {...s} /> {s.name}{v.counts[s.id as "gmail"] ? <> <span className="n">{v.counts[s.id as "gmail"]}</span></> : null}</button>)}</div>
    <h2 className="label sec">{tr("Waiting for someone")}</h2>
    {v.waiting.length ? <div className="list" id="ixlist">{v.waiting.map((i) => <Row key={i.id} id={i.id} lead={<SrcIcon {...srcOf(i.src)} />} title={i.title} sub={<>{i.sub}{i.note ? <span className="t-meta strongish">{i.note}</span> : null}</>} trail={<span className="t-meta num">{when(i.at)}</span>} a="mail-open" x={i.to.mail} />)}</div> : <p className="quiet-line">{tr("Nobody is waiting.")}</p>}
    <p className="t-meta lead">{trx("{0}What {1} already handled stays in its source.", can("mail") ? tr("Mail counts here when it is unread, personal and from the last week. ") : "", agent(lead()).name)}</p>
  </>}</Loaded></div>;
}
act["go-src"] = (d) => go("inbox", { src: d.x });
act["inbox-again"] = () => reload("/app/inbox");

/* ── Gmail ── */
const FOLDERS: Array<[string, string]> = [["inbox", tr("Inbox")], ["starred", tr("Starred")], ["sent", tr("Sent")], ["drafts", tr("Drafts")], ["archive", tr("Archived")], ["all", tr("All mail")], ["spam", tr("Spam")], ["trash", tr("Trash")]];
const split = (ref: string) => { const i = ref.indexOf(":"); return { account: ref.slice(0, i), id: ref.slice(i + 1) }; };
const accounts = () => setup()?.mail ?? [];
const mailbox = (id: string) => accounts().find((a) => a.id === id);
const short = (email: string) => { const [who, host] = email.split("@"); return accounts().filter((a) => a.email.startsWith(`${who}@`)).length > 1 ? `${who}@${host.split(".")[0]}` : `${who}@`; };
const threadUrl = (ref: string) => { const r = split(ref); return `/app/gmail/thread?account=${r.account}&id=${encodeURIComponent(r.id)}`; };
interface Thread { account: string; id: string; subject: string; letters: Letter[] }

function Gmail() {
  if (S.sub.mail) return <Reader key={S.sub.mail} id={String(S.sub.mail)} />;
  const list = accounts(), acct = list.some((a) => a.id === S.sub.acct) ? String(S.sub.acct) : "all", folder = S.sub.folder ?? "inbox", q = String(S.sub.mailq ?? "");
  if (!list.length) return <div className="gm"><Empty icon="inbox" title={tr("No Gmail account yet")} sub={tr("You sign in on Google’s own page. The app never sees your password.")}><button className="btn primary" data-a="conn-fix">{tr("Connect Gmail")}</button></Empty></div>;
  const res = use<{ threads: ThreadRow[] }>(`/app/gmail/threads?account=${acct}&folder=${q ? "all" : folder}&q=${encodeURIComponent(q)}`, 60_000), opened = use<{ opened: Record<string, string> }>("/app/gmail/opened").data?.opened ?? {};
  return <div className="gm">
    <div className="gm-bar"><SrcIcon mark="gmail" /><b>{tr("Gmail")}</b><span style={{ flex: 1 }} /><button className="gm-compose" data-a="compose"><Icon name="edit" size={16} />{" "}{tr("Compose")}</button></div>
    <label className="gm-search"><Icon name="search" size={18} /><input id="gm-q" type="search" placeholder={acct === "all" ? tr("Search mail") : tr("Search {0}", mailbox(acct)?.email)} aria-label={tr("Search mail")} defaultValue={q} data-enter="mail-search" autoComplete="off" enterKeyHint="search" />{q ? <button className="ib sm" data-a="mail-search-off" aria-label={tr("Clear the search")}><Icon name="x" size={16} /></button> : null}</label>
    <div className="chips"><select className="chip" aria-label={tr("Folder")} value={q ? "all" : folder} disabled={!!q} onChange={(e) => { S.sub.folder = e.target.value; render(); }}>{FOLDERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>{[["all", tr("All inboxes")], ...(list.length > 1 ? list.map((a) => [a.id, short(a.email)]) : [])].map(([id, n]) => <button key={id} className={`chip${acct === id ? " on" : ""}`} data-a="sub" data-x="acct" data-k={id} aria-pressed={acct === id}>{n}</button>)}</div>
    <Loaded res={res}>{(v) => v.threads.length ? <div className="gm-list" id="gm-list">{v.threads.map((t) => <button key={`${t.account}${t.id}`} className={`gm-row${t.unread && !((opened[`${t.account}:${t.id}`] ?? "") >= t.at) ? " unread" : ""}`} id={`gm-${t.id}`} data-a="mail-open" data-x={`${t.account}:${t.id}`}><Initial name={t.from} hue="#4A4F54" /><span className="grow"><span className="l1"><b>{t.from}{t.count > 1 ? <>{" "}<span className="t num">{t.count}</span></> : null}</b><span className="t num">{t.attachments ? <Icon name="file" size={13} /> : null}{when(t.at)}</span></span><span className="l2">{t.subject}</span><span className="l3">{t.snippet}</span></span></button>)}</div> : <p className="quiet-line">{q ? tr("No letter matches that.") : tr("Nothing here.")}</p>}</Loaded>
  </div>;
}
act["mail-search"] = () => void (S.sub.mailq = field("gm-q"));
act["mail-search-off"] = () => { delete S.sub.mailq; const el = document.getElementById("gm-q") as HTMLInputElement | null; if (el) el.value = ""; };
act["mail-open"] = (d) => go("inbox", { src: "gmail", mail: d.x });

const size = (n: number) => (n > 1e6 ? tr("{0} MB", (n / 1e6).toFixed(1)) : tr("{0} KB", Math.max(1, Math.round(n / 1000))));
function Reader({ id }: { id: string }) {
  const res = use<Thread>(threadUrl(id)), last = res.data?.letters.at(-1), note = use<{ note: string | null }>(last && `/app/gmail/note?id=${encodeURIComponent(id)}`).data?.note;
  useEffect(() => { if (last) void post("/app/gmail/opened", { id, at: last.at }).then(() => reload("/app/gmail/opened"), () => {}); }, [id, last?.at]);
  return <div className="gm"><Loaded res={res}>{(t) => {
    const mail = mailbox(t.account)?.email ?? "", l = t.letters.at(-1);
    if (!l) return <p className="quiet-line">{tr("This conversation is empty.")}</p>;
    const One = ({ x }: { x: Letter }) => <>
      <div className="rowx"><Initial name={x.from} hue="#4A4F54" /><span className="grow"><b>{x.from}</b><span className="t-meta">{trx("to {0}{1}{2}", x.to.toLowerCase().includes(mail) ? short(mail) : x.to || tr("nobody"), DOT, when(x.at))}</span></span></div>
      <p className="gm-body"><Linked text={x.body} /></p>
      {x.attachments.length ? <div className="chips">{x.attachments.map((a) => <a key={a.part} className="chip" href={`/app/gmail/file?id=${encodeURIComponent(id)}&letter=${encodeURIComponent(x.id)}&part=${encodeURIComponent(a.part)}`} download={a.name}><Icon name="file" size={14} /> {a.name} <span className="t-meta">{size(a.size)}</span></a>)}</div> : null}
    </>;
    return <div className="gm-read" id="gm-read">
      <h2 className="gm-subj">{t.subject}</h2>
      {note ? <div className="mnote"><Av id={lead()} size="s" /><span>{note}</span></div> : null}
      {t.letters.slice(0, -1).map((x) => <details key={x.id} className="gm-old"><summary><b>{x.from}</b><span className="t-meta">{when(x.at)}</span></summary><One x={x} /></details>)}
      <One x={l} />
      <div className="rowx wrap"><button className="gm-btn" data-a="compose" data-x={id}><Icon name="reply" size={16} />{" "}{tr("Reply")}</button>{others(t, l, mail).length > 1 ? <button className="gm-btn" data-a="compose" data-x={id} data-k="all"><Icon name="reply" size={16} />{" "}{tr("Reply all")}</button> : null}<button className="gm-btn" data-a="compose" data-x={id} data-k="fwd"><Icon name="sendto" size={16} />{" "}{tr("Forward")}</button><button className="gm-btn" data-a="mail-archive" data-x={id}>{tr("Archive")}</button><button className="gm-btn" data-a="mail-ask" data-x={id}>{trx("Ask {0}", agent(lead()).name)}</button></div>
    </div>;
  }}</Loaded></div>;
}
const held = (id: string) => use<Thread>(threadUrl(id)).data;
/** The addresses in a line of a letter. One that cannot be read stays as it is, for him to see; a name for a hidden list is nobody. */
const bare = (v: string) => { const { list, odd } = addressesIn(v); return [...list, ...odd.filter((x) => !x.endsWith(":"))]; };
/** Who an answer goes to: the writer, or for his own last letter the ones he wrote to. */
const answerTo = (l: Letter, mail: string) => (l.fromEmail.toLowerCase() === mail ? bare(l.to) : [l.fromEmail]);
const others = (_t: Thread, l: Letter, mail: string) => [...new Set([...answerTo(l, mail), ...bare(l.to), ...bare(l.cc)].map((a) => a.toLowerCase()))].filter((a) => a !== mail);
act["mail-ask"] = (d) => {
  const t = held(d.x), l = t?.letters.at(-1);
  if (l) startMessage(tr("About the email from {0}: ", l.from), { kind: "email", id: d.x, label: t!.subject, action: "ask" }, lead());
};
act["mail-archive"] = async (d) => {
  try {
    await post("/app/gmail/archive", { id: d.x });
  } catch (e) {
    const b = e instanceof HttpError ? e.body : null;
    if (b?.code !== "scope") throw e;
    return confirm({ title: tr("Google has to allow it once"), body: tr("Archiving in {0} needs one more yes from you, on Google’s own page. After that it works here.", mailbox(b.account)?.email), yes: tr("Open Google"), run: () => google(b.account) });
  }
  delete S.sub.mail;
  reload("/app/gmail/threads", "/app/inbox");
  toast(tr("Archived"), () => void post("/app/gmail/unarchive", { id: d.x }).then(() => reload("/app/gmail/threads", "/app/inbox"), (e) => toast(errText(e))));
};

/* ── Google's own sign-in, in a window of its own ── */
let asking = 0;
/** Opens Google's page; what came of it is said here when he is back. */
export function google(account?: string): void {
  open(`/app/gmail/oauth/start?page=1${account ? `&account=${account}` : ""}`, "_blank");
  asking = Date.now();
  void outcome();
}
async function outcome(): Promise<void> {
  while (asking && Date.now() - asking < 10 * 60_000) {
    await new Promise((r) => setTimeout(r, document.hidden ? 4000 : 2000));
    const o = await get<{ outcome: { ok: boolean; message: string } | null }>("/app/gmail/status?outcome=take").then((v) => v.outcome, () => null);
    if (!o) continue;
    asking = 0;
    reload("/app/setup", "/app/gmail", "/app/inbox", "/app/connections");
    toast(o.message);
  }
}
act["conn-fix"] = (d) => google(d.x);

/* ── Writing a letter ── */
interface Letterhead { key: string; ref: string; how: "" | "reply" | "fwd"; from: string; to: string; cc: string; subject: string; body: string; /** The letter a forward carries, as he saw it. */ letter?: Letter }
/** What he was writing stays until it is sent or saved, even if the sheet is closed. */
const writing = new Map<string, Letterhead>();
onUserLeaves(() => (writing.clear(), (asking = 0)));
act.compose = (d) => {
  const id = d.x ?? "", which = `${id}|${d.k ?? ""}`, t = id ? held(id) : null, l = t?.letters.at(-1), mail = t ? (mailbox(t.account)?.email ?? "") : "";
  if (id && !l) return toast(tr("The letter is still loading. Try again in a moment."));
  if (!accounts().length) return google();
  if (!writing.has(which)) {
    const fwd = d.k === "fwd", all = d.k === "all" && l ? others(t!, l, mail) : [], to = l && !fwd ? answerTo(l, mail) : [];
    writing.set(which, { key: crypto.randomUUID(), ref: id, how: id ? (fwd ? "fwd" : "reply") : "", from: t?.account ?? (accounts().some((a) => a.id === S.sub.acct) ? String(S.sub.acct) : accounts()[0].id), to: to.join(", "), cc: all.filter((a) => !to.map((x) => x.toLowerCase()).includes(a)).join(", "), subject: t ? (new RegExp(`^${fwd ? "fwd" : "re"}:`, "i").test(t.subject) ? t.subject : `${fwd ? "Fwd" : "Re"}: ${t.subject}`) : "", body: "", ...(fwd && t ? { letter: t.letters.filter((x) => x.fromEmail.toLowerCase() !== mail).at(-1) ?? l! } : {}) });
  }
  openSheet("compose", { which });
  focus(id && d.k !== "fwd" ? "cm-body" : "cm-to");
};
const body = (m: Letterhead) => ({ account: m.from, to: m.to, cc: m.cc, subject: m.subject, body: m.body, key: m.key, ...(m.how === "reply" ? { reply: m.ref } : m.how === "fwd" ? { forward: m.ref, letter: m.letter?.id } : {}) });
sheets.compose = (s) => {
  const m = writing.get(s.which);
  if (!m) return null;
  const set = (k: "to" | "cc" | "subject" | "body") => (e: { target: { value: string } }) => { m[k] = e.target.value; s.error = ""; if (k === "to") render(); };
  const typing = m.to.split(/[,;]/).pop()!.trim(), people = use<{ people: Array<{ email: string; name: string }> }>(typing.length > 1 && !/@\S+\.\S+/.test(typing) && `/app/gmail/people?q=${encodeURIComponent(typing)}`).data?.people ?? [];
  const files = m.letter?.attachments ?? [];
  return {
    title: m.how === "reply" ? tr("Reply") : m.how === "fwd" ? tr("Forward") : tr("New email"), wide: true, lock: !!s.busy,
    body: <>
      <div className="fl"><span className="label">{tr("From")}</span>{accounts().length > 1 && !m.ref ? <div className="seg" role="tablist">{accounts().map((a) => <button key={a.id} role="tab" aria-selected={m.from === a.id} data-a="compose-from" data-x={a.id}>{short(a.email)}</button>)}</div> : <span>{mailbox(m.from)?.email}</span>}</div>
      <label className="fl"><span className="label">{tr("To")}</span><input className="field" id="cm-to" key={`to${s.n ?? 0}`} defaultValue={m.to} onChange={set("to")} placeholder={tr("Name or address")} autoComplete="off" autoCapitalize="off" inputMode="email" /></label>
      {people.length ? <div className="chips" id="cm-people">{people.map((p) => <button key={p.email} className="chip" data-a="compose-who" data-x={p.email}>{p.name}<span className="t-meta"> {p.email}</span></button>)}</div> : null}
      {m.cc ? <label className="fl"><span className="label">{tr("Cc")}</span><input className="field" id="cm-cc" defaultValue={m.cc} onChange={set("cc")} autoComplete="off" autoCapitalize="off" /></label> : null}
      <label className="fl"><span className="label">{tr("Subject")}</span><input className="field" id="cm-subj" defaultValue={m.subject} onChange={set("subject")} /></label>
      <textarea className="field" id="cm-body" key={`b${s.n ?? 0}`} rows={6} defaultValue={m.body} onChange={set("body")} placeholder={tr("Write, or ask {0} to draft it", agent(lead()).name)} aria-label={tr("Message")} />
      {files.length ? <p className="t-meta">{trx("Goes along: {0}.", files.map((f) => f.name).join(", "))}</p> : null}
      <button className="btn ghost sm" data-a="compose-draft" disabled={!!s.busy}><Av id={lead()} size="s" /> {s.busy === "draft" ? <>{tr("Writing")}{" "}<Dots /></> : m.body.trim() ? tr("Write it better") : tr("Draft it for me")}</button>
      {s.error ? <p className="form-err" role="alert">{s.error}</p> : null}
    </>,
    foot: <><button className="btn quiet" data-a="compose-save" disabled={!!s.busy}>{s.busy === "save" ? tr("Saving") : tr("Save draft")}</button><button className="btn primary" data-a="compose-send" disabled={!!s.busy}><Icon name="sendto" size={16} /> {s.busy === "send" ? tr("Sending") : tr("Send")}</button></>,
  };
};
act["compose-from"] = (d) => { const m = writing.get(S.sheet?.which); if (m) m.from = d.x; };
act["compose-who"] = (d) => {
  const s = S.sheet, m = writing.get(s?.which);
  if (!s || !m) return;
  m.to = [...m.to.split(/[,;]/).slice(0, -1).map((x) => x.trim()).filter(Boolean), d.x].join(", ");
  s.n = (s.n ?? 0) + 1;
};
/** One step at a time on the open letter; what went wrong is said in the sheet and nothing he wrote is lost. */
async function step(kind: "draft" | "save" | "send", fn: (m: Letterhead, s: NonNullable<typeof S.sheet>) => Promise<unknown>): Promise<void> {
  const s = S.sheet, m = writing.get(s?.which);
  if (!s || !m || s.busy) return;
  Object.assign(s, { busy: kind, error: "" });
  render();
  try {
    await fn(m, s);
  } catch (e) {
    s.error = errText(e);
  } finally {
    s.busy = undefined;
    render();
  }
}
const done = (s: object & { which?: string }, words: string) => {
  writing.delete(s.which!);
  if (S.sheet === s || S.sheet?.type === "bio") closeSheet();
  reload("/app/gmail/threads", "/app/gmail/thread?", "/app/inbox");
  toast(words);
};
act["compose-draft"] = () => step("draft", async (m, s) => {
  m.body = (await post<{ text: string }>("/app/gmail/write", { ...body(m), reply: m.how === "reply" ? m.ref : undefined })).text;
  s.n = (s.n ?? 0) + 1;
  toast(tr("{0} drafted it. Change anything.", agent(lead()).name));
});
act["compose-save"] = () => step("save", async (m, s) => {
  await post("/app/gmail/save", body(m));
  done(s, tr("Draft saved in Gmail"));
});
act["compose-send"] = () => step("send", async (m, s) => {
  if (!m.to.trim()) throw new Error(tr("Who is it for?"));
  const send = async (more: object = {}): Promise<void> => {
    try {
      await post("/app/gmail/send", { ...body(m), ...more });
      done(s, tr("Sent from {0}", short(mailbox(m.from)?.email ?? "")));
    } catch (e) {
      const b = e instanceof HttpError ? e.body : null, back = (x: unknown) => openSheet("compose", { which: s.which, error: errText(x) });
      if (b?.code === "lost") return confirm({ title: tr("It may have gone out already"), body: tr("{0} If it is not there, you can send it again.", b.error), yes: tr("Send it again"), run: () => send({ ...more, again: b.again }).catch(back) });
      if (b?.code !== "first") throw e;
      const who = (b.to as string[]).join(tr(" and "));
      if (b.finger) finger({ title: tr("First message"), what: tr("First message to {0}", who), why: tr("You have not written to them before"), options: async () => (await post("/app/gmail/send/challenge", body(m))).options, done: (webauthn) => send({ ...more, webauthn }) });
      else confirm({ title: tr("First message"), body: tr("You have not written to {0} before. Send it?", who), yes: tr("Send"), run: () => send({ ...more, sure: true }).catch(back) });
    }
  };
  await send();
});

places.inbox = {
  title: tr("Inbox"),
  on: () => sources().length > 0,
  saysOff: true,
  back: () => (S.sub.mail || S.sub.src ? (srcOf(String(S.sub.src))?.name ?? "") : ""),
  reading: () => {
    const v = inbox().data;
    return v ? [v.waiting.length ? tr("{0} waiting", v.waiting.length) : tr("Clear"), "", v.waiting.length] : ["", ""];
  },
  view: () => {
    const pages: Record<string, () => ReactNode> = { gmail: Gmail }, at = String(S.sub.src);
    return srcOf(at) ? pages[at]() : <All />;
  },
};
