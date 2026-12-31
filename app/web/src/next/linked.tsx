/**
 * What this AHI is linked to, for its owner: every AI and voice it can use, linked or not, and the way to link one.
 * The only place an unlinked one is shown. Keys and sign-ins are never typed here: AHI Setup does that, on the
 * computer that runs AHI. Also what a conversation says when its AI is signed out, and the newer AHI, if there is one.
 */
import type { UpdatesPayload } from "../lib/api";
import { S, act, count, go, render, toast } from "./core";
import { Icon } from "./icons";
import { post, put, use } from "./net";
import { Row, Sec, Tag } from "./parts";
import { agent, can, setup, type Setup } from "./setup";
import { LOC, tr } from "./tr";

type State = NonNullable<Setup["links"]>["brains"][number]["state"];
const WORD: Record<State, string> = { ready: tr("Connected."), attention: tr("Needs you."), off: tr("Not connected."), unavailable: tr("Not connected.") };
const WHY: Record<string, string> = {
  "signed-out": tr("Signed out. Sign in again to use it."), "not-installed": tr("Its program is missing on this computer. Install it again in AHI Setup."),
  "no-answer": tr("It did not answer. Check again in a moment."),
};
export const whyBrain = (why: string | null) => (why && WHY[why]) || WORD.attention;

/** Why an agent cannot answer right now, or null when it can. Before the first look at this computer nothing is claimed. */
export function mute(bot: string): string | null {
  const s = setup(), a = agent(bot), b = s?.brains.find((x) => x.id === a.brain);
  if (!s || !a.brain || b?.ready) return null;
  if (b) return b.why === "signed-out" ? tr("{0} is signed out, so {1} cannot answer.", b.label, a.name) : b.why === "not-installed" ? tr("{0} is missing on the computer that runs AHI, so {1} cannot answer.", b.label, a.name) : null;
  return s.links?.brains.find((x) => x.id === a.brain)?.state === "off" ? tr("No AI is linked yet, so {0} cannot answer.", a.name) : null;
}
export const Mute = ({ bot }: { bot: string }) => {
  const why = mute(bot);
  return why ? <div className="card short mute" role="status"><p>{why}</p>{setup()?.links ? <div className="card-acts"><button className="btn primary sm" data-a="linked">{tr("Link it")}</button></div> : <p className="t-meta">{tr("The owner of this AHI can sign it in again.")}</p>}</div> : null;
};

export function Linked() {
  const s = setup(), l = s?.links;
  if (!l) return null;
  const button = (screen: string, state: string, name: string) => l.canOpenSetup && (
    <button className={`btn sm ${state === "attention" ? "primary" : "quiet"}`} data-a="setup-open" data-x={screen} aria-label={tr("{0}: open AHI Setup", name)}>{state === "attention" ? tr("Sign in") : state === "ready" ? tr("Manage") : tr("Link")}</button>
  );
  return <>
    <p className="t-2">{tr("Menus show only what is connected here. Link more whenever you like.")}</p>
    <Sec>{tr("AIs")}</Sec>
    <div className="list" id="linked-brains">{l.brains.map((b) => <Row key={b.id} title={b.label} trail={((b.runs || b.state !== "off") && button("models", b.state, b.label)) || (b.state === "ready" ? <Tag tone="ok">{tr("Connected")}</Tag> : null)}
      sub={<>{b.state === "attention" ? whyBrain(b.why) : WORD[b.state]}{!b.runs && <> {tr("Agents cannot work on it in this version of AHI.")}</>}</>} />)}</div>
    <Sec>{tr("Voices")}</Sec>
    <div className="list" id="linked-voices">{l.voices.map((v) => <Row key={v.id} title={v.label} trail={button("voice", v.state, v.label) || (v.state === "ready" ? <Tag tone="ok">{tr("Connected")}</Tag> : null)}
      sub={<>{WORD[v.state as State]} {v.listens ? tr("Speaks and listens.") : tr("Speaks.")}</>} />)}</div>
    {!l.canOpenSetup && <p className="t-meta">{s.install.kind === "manual" ? tr("This server was started by hand: it uses the programs, sign-ins and keys of the account it runs under.") : tr("To link or change one, open AHI Setup on the server that runs AHI.")}</p>}
    <button className="btn quiet wide" data-a="setup-check" disabled={!!S.sub.checking}><Icon name="refresh" size={16} /> {S.sub.checking ? tr("Checking…") : tr("Check again")}</button>
  </>;
}
/** Is there a row for Hold to talk? For the owner, where AHI can hear; the AHI app for Linux has none. */
export const holdsToTalk = () => {
  const s = setup();
  return can("listen") && !!s?.links && !(s.links.canOpenSetup && s.install.system === "linux");
};
/** Hold to talk belongs to the AHI app on a computer, not to this page: where it can be opened, or where it is found. */
export function HoldToTalk() {
  const l = setup()?.links;
  if (!l || !holdsToTalk()) return null;
  return <Row title={tr("Hold to talk")} sub={l.canOpenSetup ? tr("Hold a key on your computer, speak, and let go. The answer is spoken there.") : tr("Hold a key on your computer, speak, and let go. It is in the AHI app for Mac and Windows: AHI’s icon, then Hold to talk.")}
    trail={l.canOpenSetup ? <button className="btn quiet sm" data-a="talk-open">{tr("Open")}</button> : null} />;
}
act["talk-open"] = async () => toast(await post("/app/setup/open", { screen: "talk" }).then(() => tr("It is open on the computer that runs AHI."), () => tr("It did not open. Choose Hold to talk from AHI’s icon on that computer.")));
act.linked = () => go("settings", { set: "linked" });
act["setup-open"] = async (d) => toast(await post("/app/setup/open", { screen: d.x }).then(() => tr("AHI Setup is open on the computer that runs AHI."), () => tr("AHI Setup did not open. Open it from the AHI icon in the tray.")));
act["setup-check"] = async () => {
  S.sub.checking = "1";
  render();
  try {
    const v = await post<Setup>("/app/setup/check");
    put<Setup>("/app/setup", () => v);
    toast(tr("Checked just now."));
  } finally {
    delete S.sub.checking;
    render();
  }
};

/* ── A newer AHI, and newer skills ── */
const URL_ = "/ui/updates";
export function Updates() {
  const mine = !!setup()?.user.admin, res = use<UpdatesPayload>(mine && URL_), v = res.data, busy = S.sub.upd;
  if (!mine) return null;
  const n = v?.skills?.length ?? 0;
  return <>
    <Sec>{tr("Updates")}</Sec>
    <div className="list" id="updates">
      <Row title={v?.appUpdate && v.latest ? tr("AHI {0} is ready", v.latest.version) : tr("AHI itself")}
        sub={!v ? (res.error ? tr("Updates are unavailable right now.") : tr("Checking…")) : !v.configured ? tr("This AHI does not know where to look for updates.") : v.error ? tr("Updates are unavailable right now.")
          : v.appUpdate && v.latest ? tr("Download it on the computer that runs AHI and open it. Everything you have stays.") : tr("You have the newest one.")}
        trail={v?.appUpdate && v.latest ? <a className="btn primary sm" href={v.latest.url} target="_blank" rel="noopener noreferrer">{tr("Download")}</a>
          : <button className="btn quiet sm" data-a="upd-check" disabled={!!busy || !v?.configured}>{busy === "check" ? tr("Checking…") : tr("Check now")}</button>} />
      {v?.configured && !v.error ? <Row title={tr("Skills")} sub={n ? `${count(n, "newer skill")}: ${v.skills!.map((s) => s.name).join(", ")}` : tr("Up to date.")}
        trail={n ? <button className="btn primary sm" data-a="upd-skills" disabled={!!busy}>{busy === "skills" ? tr("Updating…") : tr("Update skills")}</button> : null} /> : null}
    </div>
    {v?.latest && v.appUpdate && v.latest.publishedAt ? <p className="t-meta">{tr("Published {0}.", new Date(v.latest.publishedAt).toLocaleDateString(LOC, { month: "long", day: "numeric" }))}</p> : null}
  </>;
}
const during = async (what: string, run: () => Promise<void>) => {
  S.sub.upd = what;
  render();
  try {
    await run();
  } finally {
    delete S.sub.upd;
    render();
  }
};
const look = async () => { const v = await fetch(`${URL_}?refresh=1`).then((r) => (r.ok ? (r.json() as Promise<UpdatesPayload>) : null), () => null); if (v) put<UpdatesPayload>(URL_, () => v); else throw new Error(tr("Updates are unavailable right now.")); };
act["upd-check"] = () => during("check", look);
act["upd-skills"] = () => during("skills", async () => {
  const r = await post<{ installed?: string[]; keptOwn?: string[] }>("/ui/updates/skills"), kept = r.keptOwn ?? [];
  toast(`${tr("Updated: {0}.", count(r.installed?.length ?? 0, "skill"))}${kept.length ? ` ${tr("Your own copy of {0} was kept.", kept.join(", "))}` : ""}`);
  await look().catch(() => undefined);
});
