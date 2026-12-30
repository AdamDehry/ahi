/** What is new, and where things moved: once for each person whose AHI was updated to this app, and any time from Settings. */
import { closeSheet, act, onUserLeaves, openSheet, phone, sheets, S, whyStays } from "./core";
import { getState } from "../store";
import { openEdition, type EditionAnswer } from "../lib/edition";
import { Icon } from "./icons";
import { put, use, post } from "./net";
import { Row, confirm } from "./parts";
import { agent, can, lead, setup } from "./setup";
import { LOC, tr, trx } from "./tr";

const URL_ = "/app/edition";
const edition = () => use<EditionAnswer>(URL_).data;
/** When the old screens go; null when this AHI has none. */
export const classicUntil = (): string | null => edition()?.classicUntil ?? null;
export const lastDay = (iso: string) => new Date(iso).toLocaleDateString(LOC, { weekday: "long", month: "long", day: "numeric" });

sheets.news = () => {
  const name = agent(lead()).name, until = classicUntil(), moved: Array<[string, string, string, boolean]> = [
    ["today", tr("Home"), tr("Now it is Today: what needs you, what was done, and what is ahead."), true],
    ["work", tr("Your work and Builds"), tr("Now they are Work. What waits for your yes is in Review."), can("builds") || can("review")],
    ["library", tr("Documents and files"), tr("Now they are Library."), can("files") || can("allFiles")],
    ["money", tr("Vault and Finances"), tr("Now they are one page, Money."), can("money")],
    ["inbox", tr("Gmail"), tr("Now it is Inbox."), can("mail")],
    ["team", tr("Choosing an agent"), tr("Tap the name at the top of the conversation."), (setup()?.agents.length ?? 0) > 1],
    ["gear", tr("The model an agent uses"), tr("It is inside the message box, with speed and what the agent may do."), !!setup()?.user.admin],
    ["plug", tr("Linking an AI or a voice, and updates"), tr("They are in Settings, under What is set up and Status."), !!setup()?.links],
  ];
  return {
    title: tr("What is new"),
    body: <>
      <p className="t-2">{trx("{0} Everything you had is still here.", phone() ? tr("Your conversation with {0} is the first tab at the bottom. Everything else has its own tab, or is under All.", name) : tr("Your conversation with {0} stays open, and everything else opens beside it.", name))}</p>
      <h2 className="label sec">{tr("Where things moved")}</h2>
      <div className="list flush">{moved.filter((m) => m[3]).map(([icon, was, now]) => <Row key={was} lead={<Icon name={icon} size={18} />} title={was} sub={now} />)}</div>
      <h2 className="label sec">{tr("New")}</h2>
      <div className="list flush">
        <Row lead={<Icon name="check" size={18} />} title={tr("Questions and approvals come to you")} sub={tr("They stand in the conversation and on Today, and one tap answers them.")} />
        <Row lead={<Icon name="finger" size={18} />} title={tr("You decide what an agent may do")} sub={tr("Work without asking, ask first, or only look: for each conversation.")} />
        {can("routines") && <Row lead={<Icon name="repeat" size={18} />} title={tr("Routines")} sub={tr("Ask for something once and have it done every morning, or every Friday.")} />}
      </div>
      {until && <p className="t-meta">{tr("The old view is here until {0}: Settings, then Status.", lastDay(until))}</p>}
    </>,
    foot: <button className="btn primary" data-a="news-ok">{tr("Got it")}</button>,
  };
};
/** Shown over whatever is open, once, and not on top of something he is in the middle of. Closed in any way, it was seen. */
let shown = false;
onUserLeaves(() => void (shown = false));
export function news(): void {
  if (!edition()?.whatsNew || S.sheet) return;
  if (shown) return void seen();
  if (!setup() || getState().call) return;
  shown = true;
  openSheet("news");
}
const seen = () => {
  put<EditionAnswer>(URL_, (v) => ({ ...v, whatsNew: false }));
  return post(URL_, { seen: true }).catch(() => undefined);
};
act["news-ok"] = () => closeSheet();
act["old-view"] = () => confirm({
  title: tr("Use the old view?"), yes: tr("Use the old view"), body: tr("It opens on all your devices, with everything you wrote. You can come back any time from its Settings."),
  run: async () => {
    const no = await openEdition("classic", whyStays);
    if (no) throw new Error(no);
  },
});
