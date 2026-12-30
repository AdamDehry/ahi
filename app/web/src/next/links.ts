/** Links that open a screen: a notification, the address bar, and a link to this app inside a message. */
import { DETAIL, S, act, go, openSheet, phone, places, run, render } from "./core";
import { agents } from "./setup";

export function openLink(url: URL): boolean {
  const q = url.searchParams, hash = url.hash.replace(/^#\/?/, ""), [a, b, c] = hash.split("/").map((x) => decodeURIComponent(x));
  const bot = q.get("bot") ?? q.get("chat");
  if (q.get("review") !== null) {
    go("today");
    const id = q.get("review");
    if (id && id !== "1") S.sub.focusNeed = `item:${id}`;
  } else if (q.get("settings")) go("settings", { set: q.get("settings") === "passkeys" ? "approvals" : q.get("settings")! });
  else if (bot && agents().some((x) => x.id === bot)) run("chat", { x: bot });
  else if (q.get("call")) openSheet("talk", { ref: q.get("call") });
  else if (a === "builds" || (a === "work" && b === "builds")) {
    const id = a === "builds" ? b : c;
    go("work", id ? { node: id } : {});
  } else if (a === "feed") go("work");
  else if (a === "money" && b) go("money", { moneyTab: b });
  else if (a === "review") go("review");
  else if (c && DETAIL.includes(b) && a in places) go(a, { [b]: c });
  else if (["today", "work", "routines", "inbox", "money", "calendar", "library", "connections", "team", "settings"].includes(a)) go(a);
  else return false;
  if (!phone()) S.panel = true;
  render();
  return true;
}
/** Our own addresses written in a message open here, not in a second window; everything else opens outside. */
document.addEventListener("click", (e) => {
  const a = (e.target as Element).closest?.<HTMLAnchorElement>("a[href]");
  if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.button) return;
  const url = new URL(a.href, location.origin), ours = url.origin === location.origin;
  if (ours && (url.hash || url.search) && openLink(url)) return e.preventDefault();
  if (/^https?:$/.test(url.protocol) && url.origin !== location.origin && a.closest("[data-words]")) {
    e.preventDefault();
    if (act["open-url"]) return run("open-url", { x: url.href });
    open(url.href, "_blank", "noopener,noreferrer");
  }
}, true);
