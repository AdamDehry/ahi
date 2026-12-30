/** Library: everything sent and received, his real folders, what he saved, what he added, clips and the plan pages. */
import { copyText } from "../lib/messageActions";
import { thumbSrc } from "../lib/mediaFormat";
import type { MediaRef } from "../lib/types";
import { pickFiles } from "./composer";
import { DOT, S, act, count, openSheet, phone, places, pops, render, sheets, startMessage, toast, when } from "./core";
import { Crumbs, FileRows, Folder, More, iconOf, paged, type Item, type Page } from "./files";
import { Icon } from "./icons";
import { Words } from "./message";
import { ask, post, reload, use } from "./net";
import { Av, Empty, Loaded, Mi, RowWith, form } from "./parts";
import { agent, can } from "./setup";
import { tr } from "./tr";

type TabId = "recent" | "all" | "media" | "saved" | "uploads" | "clips" | "cards";
const TABS: Array<[TabId, string, string]> = [["recent", tr("Recent"), "clock"], ["all", tr("All files"), "folder"], ["media", tr("Media"), "image"], ["saved", tr("Saved"), "bookmark"], ["uploads", tr("Uploads"), "upload"], ["clips", tr("Clips"), "copy"], ["cards", tr("Plans"), "list"]];
const tabs = () => TABS.filter(([k]) => k !== "all" || can("allFiles"));
const now = () => (S.sub.libTab ?? "recent") as TabId;
/** A phone's row holds four; the rest are behind the last button, which carries the name of the one that is open. */
const FIRST = 4;
const first = () => (can("allFiles") ? FIRST : FIRST - 1);
function Tabs() {
  const all = tabs(), cur = now(), few = phone() ? all.slice(0, first()) : all, rest = all.slice(few.length), open = rest.find(([k]) => k === cur);
  return (
    <div className="seg libtabs" role="tablist" aria-label={tr("Library")}>
      {few.map(([k, l]) => <button key={k} role="tab" data-a="lib-tab" data-x={k} aria-selected={cur === k}>{l}</button>)}
      {rest.length > 0 && <button data-a="pop" data-x="libmore" aria-haspopup="menu" aria-selected={!!open} aria-label={open ? tr("{0}. More of the Library", open[1]) : tr("More of the Library")}>{open?.[1] ?? tr("More")} <Icon name="down" size={13} /></button>}
    </div>
  );
}
pops.libmore = () => ({ title: tr("Library"), body: <>{tabs().slice(first()).map(([k, l, ic]) => <Mi key={k} a="lib-tab" x={k} icon={ic} label={l} on={now() === k} />)}</> });
act["lib-tab"] = (d) => {
  S.sub.libTab = d.x;
  for (const k of ["path", "docFind"]) delete S.sub[k];
  S.pop = S.sheet = null;
};
const Looks = () => <>{(["list", "grid"] as const).map((k) => <button key={k} className={`ib sm${(S.sub.libView ?? "list") === k ? " on" : ""}`} data-a="sub" data-x="libView" data-k={k} aria-pressed={(S.sub.libView ?? "list") === k} aria-label={k === "list" ? tr("List") : tr("Grid")} title={k === "list" ? tr("List") : tr("Grid")}><Icon name={k} size={16} /></button>)}</>;
const Grid = ({ items }: { items: Item[] }) => <div className="fgrid" id="files">{items.map((i) => <button key={i.key} className="fcell" data-a="file" data-x={i.media!.id}>{i.kind === "image" ? <span className="thumb"><img src={thumbSrc(i.media as MediaRef)} alt="" loading="lazy" /></span> : <span className="thumb ic"><Icon name={iconOf(i.kind)} size={24} /></span>}<b>{i.media!.originalName}</b><span className="t-meta">{when(i.timestamp)}</span></button>)}</div>;
const NONE: Partial<Record<TabId, [string, string]>> = {
  recent: [tr("No files yet"), tr("What you and the team send each other is kept here.")], media: [tr("No pictures or video yet"), tr("Pictures you send or are sent show up here.")], uploads: [tr("Nothing added yet"), tr("Files you put in from any device are kept here.")],
};
const urlOf = (tab: TabId) => `/app/library?tab=${tab}`;
function Files({ tab }: { tab: "recent" | "media" | "uploads" }) {
  const l = paged(urlOf(tab));
  return <Loaded res={l.res}>{() => (l.items.length ? <>{S.sub.libView === "grid" ? <Grid items={l.items} /> : <FileRows items={l.items} />}<More url={urlOf(tab)} next={l.next} /></> : <Empty icon="library" title={NONE[tab]![0]} sub={NONE[tab]![1]} />)}</Loaded>;
}

/* ── All files ── */
let typing: ReturnType<typeof setTimeout>;
document.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id !== "docs-q") return;
  clearTimeout(typing);
  typing = setTimeout(() => {
    S.sub.docFind = t.value;
    render();
  }, 220);
});
function AllFiles() {
  const path = String(S.sub.path ?? ""), q = String(S.sub.docFind ?? "");
  return <>
    <div className="rowx findrow"><label className="findbox grow"><Icon name="search" size={16} /><input id="docs-q" type="search" placeholder={tr("Find a file or folder by name")} aria-label={tr("Find a file or folder by name")} defaultValue={q} autoComplete="off" enterKeyHint="search" /></label><button className="btn quiet sm" data-a="docs-add" data-x={path}><Icon name="plus" size={14} />{" "}{tr("Folder")}</button></div>
    {q.trim() ? null : <Crumbs path={path} go="docs-open" />}
    <Folder path={path} go="docs-open" find={q} />
  </>;
}
act["docs-open"] = (d) => {
  S.sub.path = d.x;
  S.sub.docFind = "";
  const box = document.getElementById("docs-q") as HTMLInputElement | null;
  if (box) box.value = "";
};
act["docs-add"] = (d) => form({
  title: tr("Add a folder"), save: tr("Add it"), note: tr("It is made in {0}.", d.x ? d.x.split("/").join(" / ") : tr("All files")), fields: [{ key: "name", label: tr("Name") }],
  run: async ({ name }) => {
    if (!name) return tr("Give it a name.");
    await post("/app/docs/folders", { parent: d.x, name });
    reload("/app/docs/tree");
    toast(tr("Folder added"));
  },
});

/* ── Saved, clips, plans ── */
interface Saved { id: string; at: string; kind: "message" | "call" | "page"; bot: string; ref: string; label: string }
const SavedList = () => (
  <Loaded res={use<{ items: Saved[] }>(urlOf("saved"))}>{(d) => (d.items.length ? <div className="list" id="saved">{d.items.map((s) => (
    <RowWith key={s.id} id={`sv-${s.id}`} lead={s.kind === "page" ? <Icon name="globe" size={20} /> : <Av id={s.bot} />} title={s.label} sub={tr("{0}{1}saved {2}", s.kind === "page" ? tr("Web page") : `${s.kind === "call" ? tr("Call") : tr("Message")}${DOT}${agent(s.bot).name}`, DOT, when(s.at))} a={s.kind === "call" ? "saved-call" : s.kind === "page" ? "saved-page" : "jump"} x={s.ref} k={s.bot} trail={<button className="ib" data-a="unsave" data-x={s.id} aria-label={tr("Take it out of Saved")} title={tr("Take it out of Saved")}><Icon name="x" size={16} /></button>} />
  ))}</div> : <Empty icon="bookmark" title={tr("Nothing saved yet")} sub={tr("Save a message or a call from its menu, and it is kept here.")} />)}</Loaded>
);
act["saved-call"] = (d) => openSheet("talk", { ref: d.x, bot: d.k });
act.unsave = async (d) => {
  const was = use<{ items: Saved[] }>(urlOf("saved")).data?.items.find((s) => s.id === d.x);
  await post("/app/saved/remove", { id: d.x });
  reload(urlOf("saved"));
  toast(tr("Taken out of Saved"), was && (() => void post("/app/saved", { kind: was.kind, bot: was.bot, id: was.ref, label: was.label }).then(() => reload(urlOf("saved")), (e) => toast(e.message))));
};

interface Clip { id: string; text: string; created: string }
const CLIPS = "/app/clipboard";
const Clips = () => (
  <Loaded res={use<Clip[]>(CLIPS)}>{(list) => (list.length ? <div className="list" id="clips">{list.map((c) => (
    <div className="row clip" key={c.id} id={`cl-${c.id}`}><span className="grow"><b className="pre" dir="auto">{c.text}</b><span className="t-meta">{when(c.created)}</span></span><button className="ib" data-a="clip-copy" data-x={c.id} aria-label={tr("Copy")} title={tr("Copy")}><Icon name="copy" size={16} /></button><button className="ib" data-a="clip-send" data-x={c.id} aria-label={tr("Put it in a message to {0}", agent(S.chat).name)} title={tr("Put it in a message")}><Icon name="sendto" size={16} /></button><button className="ib" data-a="clip-del" data-x={c.id} aria-label={tr("Delete")} title={tr("Delete")}><Icon name="trash" size={16} /></button></div>
  ))}</div> : <Empty icon="copy" title={tr("No clips yet")} sub={tr("Words you want at hand on every device. Add one and copy it anywhere.")} />)}</Loaded>
);
const clip = (id: string) => use<Clip[]>(CLIPS).data?.find((c) => c.id === id);
act["clip-add"] = () => form({ title: tr("New clip"), save: tr("Keep it"), fields: [{ key: "text", label: tr("Words"), rows: 5 }], run: async ({ text }) => {
  if (!text) return tr("Write or paste something first.");
  await post("/ui/clips", { text });
  reload(CLIPS);
} });
act["clip-copy"] = async (d) => toast((await copyText(clip(d.x)?.text ?? "")) ? tr("Copied") : tr("This device did not allow copying."));
act["clip-send"] = (d) => startMessage(clip(d.x)?.text ?? "", null);
act["clip-del"] = async (d) => {
  const was = clip(d.x);
  await ask("DELETE", `/ui/clips/${encodeURIComponent(d.x)}`);
  reload(CLIPS);
  toast(tr("Clip deleted"), was && (() => void post("/ui/clips", { text: was.text }).then(() => reload(CLIPS), (e) => toast(e.message))));
};

interface Plan { name: string; title: string; about: string; body: string; mtime: number }
const PLANS = "/app/plans", plans = () => use<{ items: Plan[] }>(PLANS), plan = (name: string) => plans().data?.items.find((p) => p.name === name);
const Plans = () => (
  <Loaded res={plans()}>{(d) => (d.items.length ? <div className="stack" id="plans">{d.items.map((p) => (
    <div className="card" key={p.name}><div className="top"><b className="grow">{p.title}</b><span className="t-meta">{p.mtime ? when(p.mtime) : ""}</span><button className="btn ghost sm" data-a="plan-edit" data-x={p.name}><Icon name="edit" size={14} />{" "}{tr("Edit")}</button></div><p className="t-meta">{p.about}</p><div className="clipped"><Words text={p.body.slice(0, 700).replace(/^# .*\n+/, "") || tr("Empty so far.")} /></div><button className="btn quiet sm" data-a="plan-open" data-x={p.name}>{tr("Read it all")}</button></div>
  ))}</div> : <Empty icon="list" title={tr("No plan pages here")} />)}</Loaded>
);
act["plan-open"] = (d) => openSheet("plan", { name: d.x });
act["plan-edit"] = (d) => {
  const p = plan(d.x);
  if (p) openSheet("planedit", { name: d.x, was: p.body, mtime: p.mtime, error: "" });
};
sheets.plan = (s) => {
  const p = plan(s.name);
  return { title: p?.title ?? tr("Plan"), wide: true, tall: true, body: <div className="page"><Words text={p?.body ?? ""} /></div>, foot: <button className="btn quiet" data-a="plan-edit" data-x={s.name}><Icon name="edit" size={16} />{" "}{tr("Edit")}</button> };
};
sheets.planedit = (s) => ({
  title: tr("Edit {0}", plan(s.name)?.title ?? tr("the page")), wide: true, tall: true,
  body: <><textarea className="field planbox" id="plan-text" defaultValue={s.was} aria-label={tr("The page")} dir="auto" spellCheck />{s.error ? <p className="form-err" role="alert">{s.error}</p> : null}</>,
  foot: <><button className="btn quiet" data-a="sheet-close">{tr("Cancel")}</button><button className="btn primary" data-a="plan-save" disabled={!!s.busy}>{s.busy ? tr("Saving") : tr("Save")}</button></>,
});
act["plan-save"] = async () => {
  const s = S.sheet!, content = (document.getElementById("plan-text") as HTMLTextAreaElement).value;
  s.busy = true;
  s.error = "";
  try {
    await ask("PUT", PLANS, { name: s.name, content, mtime: s.mtime });
    reload(PLANS);
    if (S.sheet === s) S.sheet = null;
    toast(tr("Saved"));
  } catch (e) {
    s.error = (e as Error).message;
  }
  s.busy = false;
};

/* ── Adding ── */
act["lib-add"] = () => pickFiles("", false, async (list) => {
  const bad: string[] = [];
  toast(tr("Adding {0}", count(list.length, "file")));
  for (const f of list) {
    const body = new FormData();
    body.append("file", f);
    try {
      await ask("POST", "/ui/upload", body);
    } catch (e) {
      bad.push(`${f.name}: ${(e as Error).message}`);
    }
  }
  reload("/app/library");
  if (bad.length < list.length) S.sub.libTab = "uploads";
  toast(bad.length ? bad.join(" ") : tr("{0} added to Uploads", count(list.length, "file")));
});

places.library = {
  title: tr("Library"),
  back: () => (now() === "all" && S.sub.path ? String(S.sub.path).split("/").pop()! : ""),
  reading: () => { const n = use<Page>(`${urlOf("recent")}&limit=1`).data?.total; return [n ? count(n, "file") : "", ""]; },
  view: () => {
    const tab = now();
    return (
      <div className="pad">
        <div className="rowx"><Tabs /></div>
        {tab === "clips" ? <div className="rowx"><button className="btn quiet sm" data-a="clip-add"><Icon name="plus" size={14} />{" "}{tr("New clip")}</button></div>
          : tab === "all" || tab === "saved" || tab === "cards" ? null
          : <div className="rowx"><button className="btn quiet sm" data-a="lib-add"><Icon name="plus" size={14} />{" "}{tr("Add files")}</button><span className="grow" /><Looks /></div>}
        {tab === "all" ? <AllFiles /> : tab === "saved" ? <SavedList /> : tab === "clips" ? <Clips /> : tab === "cards" ? <Plans /> : <Files tab={tab} />}
      </div>
    );
  },
};
