/**
 * Something Michael puts on his screen (src/app-next/show.ts): a file or a list, open beside the conversation with
 * the call still on. The device he is most likely looking at goes first; it never takes the place of words he is
 * writing, and on a phone nothing opens by itself. A web page opens nowhere by itself: its card in the chat has the
 * whole address and the button. What really happened is told back.
 */
import { getState } from "../store";
import { callView } from "./callState";
import { S, act, overLine, phone, render, toast } from "./core";
import { docUrl } from "./files";
import { forget, post } from "./net";
import { msgId } from "./message";
import { agent } from "./setup";
import { tr } from "./tr";

type Item = { title: string; doc?: string; media?: string; page?: string };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** What it held of the file goes first: it is told that this version is on the screen. */
const open = (i: Item) => (i.doc ? (forget(docUrl(i.doc)), act["doc-beside"]({ x: i.doc })) : act["file-beside"]({ x: i.media! }));
/** Words he has going where the thing would open: a field with the cursor in it, a page of his being written, or an open window. */
const writing = (): boolean => {
  const space = document.getElementById("space"), on = document.activeElement;
  return !!S.sheet || !!(on && space?.contains(on) && on.matches("input, textarea, select, [contenteditable], iframe")) || [...(space?.querySelectorAll("textarea") ?? [])].some((t) => t.value !== t.defaultValue);
};

/** The conversation with him is on the screen and at its end, so a card that comes into it is seen. */
const inChat = (bot: string): boolean => S.chat === bot && !document.querySelector(".tolast") && callView()?.size !== "full" && (phone() ? !S.sheet && (S.phoneView === "line" || overLine()) : !S.full);
const toCard = async (bot: string, url: string): Promise<void> => {
  const m = getState().threads[bot]?.findLast((x) => x.meta?.page?.url === url);
  if (!m) throw new Error(tr("It is not in the chat yet. Try again in a moment."));
  if (callView()?.size === "full") act["call-size"]({ x: "bar" });
  await act.jump({ x: msgId(m), k: bot });
};

export async function showStep(id: string): Promise<void> {
  const front = document.visibilityState === "visible";
  await wait(!front ? 1500 : phone() ? 900 : getState().call ? 0 : 300);
  const { item, bot } = await post<{ item: Item | null; bot: string }>("/app/show/take", { id });
  if (!item) return;
  const did = (how: "beside" | "behind" | "card" | "busy") => post("/app/show/did", { id, how }), ready = () => toast(tr("{0} has “{1}” ready.", agent(bot).name, item.title), () => open(item), tr("Open"));
  if (item.page) {
    const url = item.page;
    if (!inChat(bot)) toast(tr("{0} has a page for you: {1}.", agent(bot).name, item.title), () => toCard(bot, url), tr("See it"));
    return void (await did(document.visibilityState === "visible" ? "card" : "behind"));
  }
  if (phone()) return void (await did("card")); // its card is in the chat
  if (writing()) return ready(), void (await did("busy"));
  // A call or a panel that fills the screen makes room: the conversation stays beside it.
  if (callView()?.size === "full") act["call-size"]({ x: "bar" });
  S.full = false;
  open(item);
  render();
  await did(document.visibilityState === "visible" ? "beside" : "behind");
}
