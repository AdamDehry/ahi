/**
 * An agent on a real page (browser/live.ts), step by step, while he watches. What needs his yes is decided from
 * the control, from what stands around it, and once more from what is about to leave the page (browser/risk.ts);
 * the words of a page decide nothing. Under "Ask first" and "Work without asking" the same things stop: on a
 * stranger's site there is nothing smaller to ask about than what goes out into the world.
 */
import type { View, Wanted } from "../browser/host.js";
import type { Live } from "../browser/live.js";
import { carries, choiceOf, enterRisk, fenced, goRisk, hostOf, neverTyped, personal, pickRisk, pressRisk, quoted, RECORD, THEIRS, weight, type Control, type Risk } from "../browser/risk.js";
import { PAGE, type AskGate } from "./gate.js";
import type { Perm } from "./shapes.js";

interface Turn { userId: string; bot: string; perm: Perm }
export const LIVE_TOOLS = [
  { name: "look", description: "See the real page they handed you, as it stands now: its words around where they are, and every control with a number. Numbers count until the next look.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "open", description: "Open a real web page beside the conversation, where they watch. For a build's own page give its build id as `build` instead.", inputSchema: { type: "object", properties: { url: { type: "string" }, build: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "click", description: "Press the control with this number from the last look. They see your pointer go there first. What buys, sends, publishes, accepts or deletes waits for their yes by itself.", inputSchema: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] } },
  { name: "type", description: "Write in the field with this number, over what is in it; for a list, the choice to pick, by its words. `enter` presses Enter after it. Never a password, a code or a card number: they type those themselves.", inputSchema: { type: "object", properties: { n: { type: "integer" }, text: { type: "string" }, enter: { type: "boolean" } }, required: ["n", "text"] } },
  { name: "scroll", description: "Move the page down (1) or up (-1) by most of a screen.", inputSchema: { type: "object", properties: { by: { type: "integer" } }, required: ["by"] }, annotations: { readOnlyHint: true } },
  { name: "back", description: "Go back to the page before.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
];

export const LOOK_ONLY = "This conversation is set to Only look, so you can open, follow plain links, scroll and go back here, and press or fill nothing else.";

/** Where its form goes, when that is not the site he is looking at. */
const sendsTo = (c: Control, page: { url: string }): { goes_to?: string; sends_to?: string } => (c.form && !c.form.get && c.form.to && hostOf(c.form.to) !== hostOf(page.url) ? { sends_to: c.form.to.slice(0, 500) } : {});

/** An address an agent wants to open: whether going there does something, or tells a stranger something. The same where a page is only read. */
export function openRisk(url: string, from: { url: string; links: string[] } | null): Risk | null {
  if (!from?.links.includes(url) && neverTyped(url)) throw new Error("That address holds something that looks like a card number or a key. It was not opened.");
  return goRisk(url)
    ?? (carries(url, from?.url ?? null, from?.links ?? []) ? { kind: "message", why: "The address was put together here and could tell that site something." } : null);
}

export class PanelLive {
  private readonly over = new Map<string, AbortController>();
  /** Why what a step was about to send did not go, until the agent is told. */
  private readonly unsent = new Map<string, string>();
  constructor(private readonly live: Live, private readonly gate: AskGate) {}

  /** What an agent is told of a page. */
  told(v: View, state: { status: number; fail: string | null } | null): string {
    const screens = Math.ceil((v.all - v.at - v.high) / v.high);
    return [
      state?.fail ? `It did not open: ${state.fail}. They can try it in their own browser, or read it as plain text, with the buttons they have there.` : state && state.status >= 400 ? `The site answered with ${state.status}. If that is a refusal, say so and leave it: they can open it in their own browser with the button there.` : "",
      `They see it now. ${RECORD} [n] marks a control.`,
      fenced([`Title: ${v.title}\nAddress: ${v.url}`, v.notes.length ? `Since the last look:\n${v.notes.map((n) => `- ${n.replace(/\s+/g, " ")}`).join("\n")}` : "", v.text || "(there are no words on it)"].filter(Boolean).join("\n\n")),
      screens > 0 ? `The page goes on for about ${screens} more screen${screens > 1 ? "s" : ""}.` : "",
    ].filter(Boolean).join("\n\n");
  }
  async look(user: string, tab: string): Promise<string> {
    this.live.doing(user, tab, "Reading the page");
    const seen = this.told(await this.live.look(user, tab), this.live.on(user, tab)?.state ?? null), k = `${user} ${tab}`, why = this.unsent.get(k);
    this.unsent.delete(k);
    return why ? `${why}\n\n${seen}` : seen;
  }

  private async asks(t: Turn, tab: string, url: string, r: Risk, what: string, input: Record<string, unknown>, over?: AbortSignal): Promise<void> {
    if (t.perm === "look") throw new Error(`${r.why} ${LOOK_ONLY}`);
    this.live.doing(t.userId, tab, "Waiting for your yes");
    const k = `${t.userId} ${tab}`, was = tab ? this.live.on(t.userId, tab)?.drive : undefined;
    if (!over) over = (this.over.get(k) ?? this.over.set(k, new AbortController()).get(k)!).signal;
    const yes = await this.gate.askFor(t, { tool: `${PAGE}${hostOf(url)}`, title: `On ${hostOf(url)}: ${what}`, input: { why: r.why, page: url.slice(0, 500), ...input }, kind: r.kind, to: [] }, over);
    if (!yes.allow) throw new Error(yes.message ?? "It was not allowed.");
    const now = tab ? this.live.on(t.userId, tab) : null;
    if (tab && (!now || now.bot !== t.bot || now.drive !== was)) throw new Error("They took the page back. It did not happen.");
  }
  async mayOpen(t: Turn, url: string, from: { tab: string; url: string; view: View | null } | null): Promise<void> {
    const r = openRisk(url, from && { url: from.url, links: from.view?.controls.flatMap((c) => (c.to ? [c.to] : [])) ?? [] });
    if (r) await this.asks(t, from?.tab ?? "", url, r, `open ${quoted(url, 120)}`, { open: url });
    // Another page in that place closes the one there, and what stands in it is gone.
    if (from && (await this.live.wrote(t.userId, from.tab))) await this.asks(t, from.tab, from.url, { kind: "change", why: "You wrote something on this page, and leaving it can lose that." }, "leave this page for another", { open: url });
  }
  /** Where the page itself is about to send something after a step, or asks something of its own: he is asked with the step still in his eyes, once, and with every place it would go to. His yes is for exactly these (host.ts, `answer`). */
  async leaves(t: Turn, tab: string, list: Wanted[], over: AbortSignal): Promise<boolean> {
    const at = this.live.on(t.userId, tab);
    if (!at) return false;
    try {
      // What is asked of him is what the gravest of them takes: they go together.
      const [first] = [...list].sort((a, b) => weight(b.kind) - weight(a.kind)), all = list.reduce((n, x) => n + (x.times ?? 1), 0);
      if (first.words !== undefined) await this.asks(t, tab, first.url, first, `answer OK to ${quoted(first.words, 140)}`, { question: first.words.slice(0, 1000) }, over);
      else await this.asks(t, tab, at.url, first, `let the page send ${all === 1 ? "one thing" : `${all} things`} to ${[...new Set(list.map((x) => hostOf(x.url)))].join(", ")}`, { sends: list.map((x) => `${x.times ? `${x.times} times: ` : ""}${x.why} ${x.how ? `${x.how} ` : ""}${x.url.split("?")[0].slice(0, 300)}${x.does ? ` (${x.does})` : ""}`) }, over);
      return true;
    } catch (e) {
      if (!over.aborted) this.unsent.set(`${t.userId} ${tab}`, (e as Error).message);
      return false;
    }
  }
  /** They took the page back: what was asked about it needs no answer any more. */
  taken(user: string, tab: string): void {
    this.over.get(`${user} ${tab}`)?.abort();
    this.over.delete(`${user} ${tab}`);
    this.unsent.delete(`${user} ${tab}`);
  }

  async use(t: Turn, tab: string, name: string, a: Record<string, unknown>): Promise<string> {
    const at = this.live.on(t.userId, tab);
    if (!at) throw new Error("Their app is not open with this page in it, so nobody would see it. It did not happen.");
    if (name === "look") return this.look(t.userId, tab);
    if (name === "scroll") {
      const by = Number(a.by) < 0 ? -1 : 1;
      this.live.doing(t.userId, tab, by < 0 ? "Scrolling up" : "Scrolling down");
      await this.live.act(t.userId, tab, { do: "scroll", tab, by });
    } else if (name === "back") { this.live.doing(t.userId, tab, "Going back"); if (!(await this.live.act(t.userId, tab, { do: "back", tab }))) return "There is no page before this one."; }
    else {
      const v = at.view, c = v?.controls.find((x) => x.n === Number(a.n)), page = { url: at.url, lang: v?.lang ?? "" };
      if (!v || !c) throw new Error("There is nothing with that number. Look again.");
      if (c.off) throw new Error(`It is switched off on the page right now.${THEIRS}${c.label}`);
      const step = name === "type" ? this.typing(c, String(a.text ?? "").slice(0, 4000), a.enter === true, page) : this.pressing(c, page);
      if (t.perm === "look") {
        if (!step.plain) throw new Error(LOOK_ONLY);
        await this.live.act(t.userId, tab, { do: "follow", tab, n: c.n, look: v.look, to: c.to!, say: `Opening ${quoted(c.label || "a link", 40)}` });
        return this.look(t.userId, tab);
      }
      if (step.risk) await this.asks(t, tab, at.url, step.risk, step.what, { ...step.input, ...(c.near ? { around: c.near.slice(0, 400) } : {}) });
      const o = { tab, n: c.n, look: v.look, say: step.say, yes: step.risk ? { kind: step.risk.kind, ...(step.risk.with ? { with: step.risk.with } : {}), at: [at.url, step.input.goes_to, step.input.sends_to].flatMap((u) => (u ? [hostOf(u)] : [])) } : null, ...(step.risk ? { near: c.near } : {}) };
      await this.live.act(t.userId, tab, name === "type" ? { do: "type", ...o, text: step.text!, enter: a.enter === true } : { do: "press", ...o });
    }
    return this.look(t.userId, tab);
  }
  private pressing(c: Control, page: { url: string; lang: string }) {
    const risk = pressRisk(c, page);
    return { risk, plain: !!c.to && !risk, what: `press ${quoted(c.label || c.what)}`, say: `Pressing ${quoted(c.label || c.what, 40)}`, input: { press: c.label, ...(c.to ? { goes_to: c.to.slice(0, 500) } : {}), ...sendsTo(c, page) }, text: undefined };
  }
  private typing(c: Control, text: string, enter: boolean, page: { url: string; lang: string }) {
    if (c.secret || neverTyped(text)) throw new Error("Passwords, codes and card numbers are typed by them only. Ask them to do it: they tap the page and have it.");
    if (c.his) throw new Error("They filled that in themselves. Ask them before it is changed.");
    if (c.choices) text = choiceOf(c, text);
    // A choice from a list can be the deed itself; letters can already be one where they are his own details.
    const risk = c.choices ? pickRisk(c, text, page) : (enter ? enterRisk(c, page) : null) ?? (personal(text) ? { kind: "message" as const, why: "It writes personal details or a long text into a stranger's page." } : null);
    return { risk, plain: false, what: `${c.choices ? "pick" : "write"} ${quoted(text, 80)}${enter ? " and press Enter" : ""}`, say: `${c.choices ? "Picking" : "Writing"} ${quoted(text, 40)}`, input: { field: c.label, text, enter, ...(enter ? sendsTo(c, page) : {}) }, text };
  }
}
