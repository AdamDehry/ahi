/** Search: anything of his, from any screen; the web and pictures open in the panel. */
import type { Found, FoundGroup } from "../../../src/app-next/shapes";
import { DOT, S, act, focus, go, onUserLeaves, openSheet, places, render, run, sheets, when } from "./core";
import { iconOf } from "./files";
import { Icon } from "./icons";
import { use } from "./net";
import { Loaded, Mi } from "./parts";
import { getState } from "../store";
import { settingsFound } from "./settings";
import { agent, agents, can, lead } from "./setup";
import { deck, openTab, openable } from "./space";
import { tr, trx } from "./tr";

/** What he can do from here, by its words. `also` = other words he may type for it. */
const DOES = (): Array<{ label: string; icon: string; also?: string; do: () => unknown }> => [
  ...(getState().voiceBots.includes(lead()) ? [{ label: tr("Call {0}", agent(lead()).name), icon: "call", also: tr("phone talk"), do: () => run("call-start", { x: lead() }) }] : []),
  ...(can("listen") ? [{ label: tr("Record a voice note"), icon: "mic", also: tr("audio message"), do: () => run("ask-rec", { x: S.chat }) }] : []),
  ...[...deck(), "team", "settings"].map((id) => ({ label: tr("Open {0}", places[id].title), icon: id, do: () => go(id) })),
  ...openable().map(([k, t]) => ({ label: k === "search" ? t.open![0] : tr("Open {0}", t.open![0].toLowerCase()), icon: t.icon, also: t.open![1], do: () => run("ws-open", { x: k }) })),
  ...agents().map((a) => ({ label: tr("Talk to {0}", a.name), icon: "chat", also: a.role, do: () => run("chat", { x: a.id }) })),
];
const plain = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f\u0591-\u05c7]/g, "").toLowerCase();
export const matches = (q: string, ...text: string[]) => { const t = plain(text.join(" ")); return plain(q).split(/\s+/).filter(Boolean).every((w) => t.includes(w)); };

const OPEN: Record<Found["kind"], (f: Found) => unknown> = {
  message: (f) => run("jump", { x: f.id, k: f.bot }), call: (f) => run("jump", { x: f.id, k: f.bot }),
  work: (f) => go("work", { node: f.id }), project: (f) => go("work", { project: f.id }), idea: (f) => go("work", { workTab: "ideas", idea: f.id }),
  routine: (f) => go("routines", { routine: f.id }), event: (f) => (go("calendar"), openSheet("event", { id: f.id })), file: (f) => openSheet("viewer", { id: f.id, ids: [] }),
};
const ICON: Record<Found["kind"], string> = { message: "chat", call: "call", work: "work", project: "folder", idea: "bolt", routine: "routines", event: "calendar", file: "file" };
interface Doc { path: string; name: string; kind: "folder" | "file" }

act.search = () => {
  if (S.sheet?.type === "search") return;
  openSheet("search", { q: "", tab: "in" });
  focus("q");
};
let typing: ReturnType<typeof setTimeout>;
document.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id !== "q" || S.sheet?.type !== "search") return;
  S.sheet.typed = t.value;
  clearTimeout(typing);
  typing = setTimeout(() => {
    if (S.sheet?.type !== "search") return;
    S.sheet.q = t.value;
    render();
  }, 180);
});
act["search-tab"] = (d) => {
  S.sheet!.q = S.sheet!.typed ?? S.sheet!.q;
  S.sheet!.tab = d.x;
  focus("q");
};
act["search-ask"] = (d) => {
  const q = String(S.sheet?.typed ?? S.sheet?.q ?? "").trim();
  openTab("web", { hist: [`search:${q}|${d.x === "img" ? "images" : "web"}`], i: 0 });
  if (!q) focus("addr");
};
let shown = new Map<string, () => unknown>();
onUserLeaves(() => shown.clear());
act["search-run"] = (d) => {
  const f = shown.get(d.x);
  S.sheet = null;
  return f?.();
};
/** Enter runs the first thing found, or asks the web when he is looking there. */
act["search-enter"] = (_d, el) => {
  const tab = S.sheet?.tab;
  S.sheet!.q = S.sheet!.typed = (el as HTMLInputElement).value;
  if (tab !== "in") return act["search-ask"]({ x: tab });
  document.querySelector<HTMLElement>("#found [data-a=search-run]")?.click();
};

sheets.search = (s) => {
  const q = String(s.q ?? "").trim(), tab = s.tab as "in" | "web" | "img", web = can("search");
  shown = new Map();
  const row = (key: string, icon: string, label: string, sub: string, what: () => unknown) => (shown.set(key, what), <Mi key={key} a="search-run" x={key} icon={icon} label={label} sub={sub || undefined} two={!!sub} />);
  const does = DOES().filter((a) => matches(q, a.label, a.also ?? "")), sets = q ? settingsFound(q) : [];
  const res = use<{ groups: FoundGroup[] }>(tab === "in" && q ? `/app/find?q=${encodeURIComponent(q)}` : null), docs = use<{ entries: Doc[]; more: boolean }>(tab === "in" && q.length > 1 && can("allFiles") ? `/app/docs/find?q=${encodeURIComponent(q)}` : null);
  const group = (label: string, rows: React.ReactNode[], more = 0) => (rows.length ? <section key={label}><h2 className="label">{label}</h2>{rows}{more ? <p className="t-meta">{trx("{0} more. Add a word to narrow it.", more)}</p> : null}</section> : null);
  const own = <>
    {group(tr("Do"), does.slice(0, q ? 5 : 40).map((a) => row(`do:${a.label}`, a.icon, a.label, "", a.do)))}
    {group(tr("Settings"), sets.slice(0, 5).map((x) => row(`set:${x.title}`, x.icon, x.title, x.where, () => go("settings", { set: x.section }))))}
  </>;
  const files = (docs.data?.entries ?? []).slice(0, 6);
  return {
    title: tr("Search"), wide: true,
    body: <>
      <input className="field" id="q" type="search" defaultValue={s.typed ?? s.q} placeholder={tab === "in" ? tr("Messages, calls, work, files, settings") : tab === "web" ? tr("What to look up") : tr("A picture of")} aria-label={tr("Search")} autoComplete="off" enterKeyHint={tab === "in" ? "go" : "search"} data-enter="search-enter" />
      {web && <div className="seg" role="tablist">{([["in", tr("In AHI")], ["web", tr("The web")], ["img", tr("Pictures")]] as const).map(([id, l]) => <button key={id} role="tab" data-a="search-tab" data-x={id} aria-selected={tab === id}>{l}</button>)}</div>}
      {tab !== "in" ? <><Mi a="search-ask" x={tab} icon={tab === "web" ? "globe" : "image"} label={`${tab === "web" ? tr("Search the web") : tr("Find pictures")}${q ? tr(" for “{0}”", q) : ""}`} /><p className="t-meta">{tr("The results open in the panel, beside your conversation.")}</p></>
        : !q ? <div id="found">{own}</div>
        : <div id="found">
            <Loaded res={res} n={4}>{(d) => <>
              {own}
              {d.groups.map((g) => group(g.label, g.items.map((f) => row(`${f.kind}:${f.bot ?? ""}:${f.id}`, f.kind === "file" ? iconOf(f.look ?? "") : ICON[f.kind], f.title, [f.sub, f.at && when(f.at)].filter(Boolean).join(DOT), () => OPEN[f.kind](f))), g.more))}
              {group(tr("All files"), files.map((e) => row(`doc:${e.path}`, e.kind === "folder" ? "folder" : "file", e.name, e.path.split("/").slice(0, -1).join(" / ") || tr("All files"), () => (e.kind === "folder" ? go("library", { libTab: "all", path: e.path }) : openSheet("viewer", { id: `doc:${e.path}`, ids: [] })))))}
              {docs.data === undefined && !docs.error && q.length > 1 && can("allFiles") ? <p className="t-meta" role="status">{tr("Still looking through all files…")}</p> : docs.error ? <p className="t-meta">{tr("All files could not be searched just now.")}</p> : null}
              {!does.length && !sets.length && !d.groups.length && !files.length && (docs.data || docs.error || !can("allFiles")) ? <p className="quiet-line">{trx("Nothing in AHI matches “{0}”.", q)}</p> : null}
              {web && <button className="mi" data-a="search-ask" data-x="web"><Icon name="globe" size={18} /><span className="grow">{trx("Search the web for “{0}”", q)}</span></button>}
            </>}</Loaded>
          </div>}
    </>,
  };
};
