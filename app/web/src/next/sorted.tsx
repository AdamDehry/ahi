/** Ideas and routines stand under the same groups and categories; here is the grouping, and choosing or adding one. */
import type { ReactNode } from "react";
import type { Category, CategoryList } from "../../../src/app-next/shapes";
import { S, act, openSheet, sheets, toast } from "./core";
import { post, reload } from "./net";
import { Mi, field } from "./parts";
import { tr } from "./tr";

/** One group after another, empty ones left out; what has no place yet stands last. */
export function Sorted<T extends { category: string | null }>({ list, in: { groups, categories }, id, children }: { list: T[]; in: CategoryList; id: string; children: (x: T) => ReactNode }) {
  const known = new Set(categories.map((c) => c.id)), loose = list.filter((x) => !x.category || !known.has(x.category));
  const part = (key: string, name: ReactNode, rows: T[]) => <section key={key} aria-label={typeof name === "string" ? name : undefined}>{name}<div className="list" id={`${id}-${key}`}>{rows.map(children)}</div></section>;
  return <div className="sorted" id={id}>
    {groups.map((g) => {
      const cats = categories.filter((c) => c.group === g.id).map((c) => ({ c, rows: list.filter((x) => x.category === c.id) })).filter((x) => x.rows.length);
      return cats.length ? <div key={g.id} className="grp"><h2 className="label sec">{tr(g.name)}</h2>{cats.map(({ c, rows }) => part(c.id, c.name === g.name ? null : <h3 className="cat">{tr(c.name)}</h3>, rows))}</div> : null;
    })}
    {loose.length ? <div className="grp"><h2 className="label sec">{tr("Not sorted yet")}</h2>{part("none", null, loose)}</div> : null}
  </div>;
}
/** The list to choose from. `under` = what stands beneath the chosen one. */
export const Pick = ({ list, on, a, under }: { list: CategoryList; on: string | null; a: string; under?: (c: Category) => ReactNode }) => <div id="catpick">
  {list.groups.map((g) => <div key={g.id}><h3 className="label sec">{tr(g.name)}</h3>{list.categories.filter((c) => c.group === g.id).map((c) => <div key={c.id}><Mi a={a} x={c.id} label={tr(c.name)} on={on === c.id} />{on === c.id ? under?.(c) : null}</div>)}</div>)}
  <div className="sep" /><Mi a="cat-new" icon="plus" label={tr("New category")} />
</div>;

/** Which sheet asked for a new one, so it comes back there with the new one chosen. */
act["cat-new"] = () => openSheet("catnew", { from: S.sheet, name: "", group: "business", error: "" });
type Kind = "idea" | "routine";
const lists: Record<string, { kind: Kind; list: () => CategoryList | null | undefined }> = {};
export const givesCategories = (sheet: string, kind: Kind, list: () => CategoryList | null | undefined) => void (lists[sheet] = { kind, list });
sheets.catnew = (s) => ({
  title: tr("New category"),
  body: <>
    <label className="fl"><span className="label">{tr("Name")}</span><input className="field" id="cat-name" defaultValue={s.name} autoComplete="off" maxLength={40} data-enter="cat-save" /></label>
    <div className="fl"><span className="label">{tr("Under")}</span><div className="seg" role="group">{(lists[s.from?.type]?.list()?.groups ?? []).map((g) => <button key={g.id} data-a="cat-group" data-x={g.id} aria-pressed={s.group === g.id}>{tr(g.name)}</button>)}</div></div>
    {s.error ? <p className="form-err" role="alert">{s.error}</p> : null}
  </>,
  foot: <><button className="btn quiet" data-a="cat-back">{tr("Back")}</button><button className="btn primary" data-a="cat-save" disabled={!!s.busy}>{tr("Add")}</button></>,
});
act["cat-back"] = () => void (S.sheet = S.sheet?.from ?? null);
act["cat-group"] = (d) => {
  S.sheet!.name = field("cat-name");
  S.sheet!.group = d.x;
};
act["cat-save"] = async () => {
  const s = S.sheet!, from = s.from;
  s.name = field("cat-name");
  if (!s.name) return void (s.error = tr("Give it a name."));
  s.busy = true;
  s.error = "";
  try {
    const { category } = await post<{ category: Category }>("/app/categories", { name: s.name, group: s.group });
    await post("/app/categories/put", { kind: lists[from.type].kind, id: from.id, category: category.id });
    reload("/app/ideas", "/app/routines");
    if (S.sheet === s) S.sheet = from;
    toast(tr("Moved to {0}", tr(category.name)));
  } catch (e) {
    s.error = (e as Error).message;
  }
  s.busy = false;
};
/** Puts one under a category. */
export async function moveTo(kind: Kind, id: string, c: Category | undefined): Promise<void> {
  if (!c) return;
  await post("/app/categories/put", { kind, id, category: c.id });
  reload("/app/ideas", "/app/routines");
  toast(tr("Moved to {0}", tr(c.name)));
}
