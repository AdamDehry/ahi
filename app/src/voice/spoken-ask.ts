/**
 * A question of the permission check, asked and answered out loud on a call: Michael names the exact
 * thing, and a clear yes to that question is the approval, for that one thing. Everything else is asked again or
 * left on the screen. One of these per call; index.ts gives it the call's voice and the gate's answer.
 *
 * A yes is narrow on purpose, because a room has other voices and a phone has an echo:
 *   - the whole of what was said is on one short list ("yes", "yes, go ahead with it", "yeah, to run the command"). It is
 *     never compared with what was asked: a yes that says the thing again may carry a condition or only half of it;
 *   - it is not a question ("Go ahead?");
 *   - the question had been heard to its last word, by the timings of that line itself, he began after that and
 *     within a minute of it, and nothing else was said in between;
 *   - nothing said about a question ever holds a yes or a no, so its echo can never be an answer;
 *   - only a change can be said yes to. What takes a fingerprint, and money, a message, publishing or a deed on a
 *     page of the web, stays a tap.
 * A thing is named as it is. What cannot be (a yes or a no in its name, too long, a command that is not read with
 * certainty) is not asked out loud: it goes to the screen.
 * A no is generous, because it only ever stops something: any sentence that opens with a refusal is one, and unless it
 * is nothing but a no, it goes on to the agent as well. It is for the question he had heard, never for the next one.
 * The same thing is asked three times on one call at most, reminders included, however many turns ask for it. Then a
 * line sends it to the screen, a no is waited for a moment longer, and the work goes on without it.
 * A deed on a page of the web is only good while its step waits, so that one is never let go of: it stays on his
 * screen with the work, no voice asks it again, and his no still stops it.
 */
import { echoWords } from "./echo-rule.js";
import { isStop } from "./work-gate.js";

export interface VoiceAsk {
  id: string;
  kind: "change" | "money" | "message" | "publish";
  tool: string;
  title: string;
  /** Exactly what runs. */
  detail: string;
  /** It takes his fingerprint, so a voice cannot answer it. */
  finger: boolean;
  /** It takes his hand for a reason of its own (gate.ts, `byHand`). */
  hand?: boolean;
  /** `title` or `detail` is not all of it, so nothing can be said of what it does. */
  cut?: boolean;
}
interface SpokenAskDeps {
  /** One line into the call, in its own voice. `id`: it is a question, and this is the one saying of it. */
  say(line: string, id?: number): void;
  /** When everything sent so far has been played (ms), null when nothing was. Only for where the question begins. */
  playedUntil(): number | null;
  /**
   * When that very saying was heard to its end; null when it was not. `after`: something else was said since, before `by`.
   * With `some`, as much of it as was heard counts, and `part` says that it was not all of it. `untold`: this is by our
   * clock alone, the app has not said that it played it.
   */
  heard(id: number, by: number, some?: boolean): { from: number; to: number; after: boolean; part?: boolean; untold?: boolean } | null;
  answer(id: string, answer: "yes" | "no", words: string): Promise<void>;
  /**
   * The turn stops holding, the question stays on his list. `else`: he is talking about something else.
   * False: this one is only good while the turn holds, so it does.
   */
  release(id: string, why: "else" | "screen"): boolean;
  now?: () => number;
  log?: (line: string) => void;
}
/** What becomes of what he said: `taken` = it was about the question; `pass` = an ordinary turn. */
export type Heard = "taken" | "pass";

/** How long after the question a yes is still an answer to it. */
const ANSWER_MS = 60_000;
/** A room and a loudspeaker give the last words back this long. */
const ECHO_MS = 2_500;
const REMIND_MS = 40_000;
/** It takes a person this long to hear something and begin to answer it, and his words this long to get here. */
const REACT_MS = 2_500;
const ARRIVE_MS = 1_000;
const MOST_ASKED = 3;
/** Up to so many words that are no answer are asked again; more are something of his own. */
const FEW = 4;
/** How often a yes to what is on his screen is told so. */
const MOST_AGAIN = 2;

const words = (t: string) => t.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/(?<!\p{L})'|'(?!\p{L})/gu, " ").replace(/\s+/g, " ").trim();
/** What people put around an answer without changing it. */
let around = /^$/g;
/** The names of the agents here, whatever they are called: “yes, Michael” is a yes. */
export function setAgentNames(names: string[]): void {
  const any = names.map(words).filter(Boolean).map((n) => `${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|`).join("");
  around = new RegExp(`^(?:(?:um+|uh+|oh|well|so|${any}hey) )+|(?: (?:${any}please|thanks|thank you))+$`, "gu");
}
setAgentNames([]);
const plain = (t: string) => words(t).replace(around, "").trim();

const YES = "yes sir|yes you can|yes you should|yes|yeah|yep|yup|i approve|approved|you can go ahead|go ahead|go for it|you can do it|please do|do it|absolutely|definitely|of course|כן|בטח|קדימה|אני מאשרת?|תעשה את זה|תעשי את זה";
const YES_TAIL = "with it|with that|(?:to )?run it|(?:to )?run (?:the|that) command|עם זה|(?:תריץ|תריצי|להריץ) את (?:זה|הפקודה)";
/** The whole of what was said, or it is no yes. */
const CLEAR_YES = new RegExp(`^(?:(?:sure|okay|ok|please) )*(?:${YES})(?: (?:and )?(?:${YES})| please| sure| okay| ok)*(?: (?:and )?(?:${YES_TAIL}))?$`, "u");
/** One of them written as one word, the way a file is named. */
const GLUED_YES = new RegExp(`^(?:${YES.replace(/ /g, " ?")})$`, "u");

const NO = "no way|no need|no|nope|nah|not (?:now|yet|today)|never ?mind|skip (?:it|that)|leave (?:it|that)|(?:cancel|forget) (?:it|that)|i (?:don't|do not) want(?: (?:it|that|this))?|(?:absolutely|definitely|certainly|of course) not|לא עכשיו|לא|עזוב|עזבי|תעזוב|תעזבי";
const DONT = "don't|do not|dont|never";
/** By itself this word also means "to", so it refuses only before something to do. */
const AL = "אל (?:תעשה|תעשי|תריץ|תריצי|תשלח|תשלחי|תמחק|תמחקי|תכתוב|תכתבי|תשנה|תשני|תפרסם|תפרסמי|תפעיל|תפעילי|תיגע|תגעי|תמשיך|תמשיכי|תתחיל|תתחילי|תפתח|תפתחי|תסגור|תסגרי|תעדכן|תעדכני|תוסיף|תוסיפי)";
const THINKING = /^(?:(?:hm+|mm+|er+|ah+|okay|ok|wait|actually|sorry|please) )+/;
const OPENS_NO = new RegExp(`^(?:${NO}|${DONT}|${AL})(?= |$)`, "u");
/** Opens like a refusal and is none. */
const NOT_A_NO = new RegExp(
  `^(?:no (?:problem|worries|issues?|doubts?|questions?|objections?|one|idea|clue|i (?:didn't|did not|couldn't|can't) (?:hear|get|catch|understand)|i (?:don't|do not) (?:know|understand)|(?:that's|that is|it's|it is) (?:fine|okay|ok|good|all right|alright))` +
  "|(?:don't|do not|dont) (?:worry|stop|wait|hesitate|know|mind|forget|you|we|they|i)|leave (?:it|that) (?:on|there|for|open)|לא (?:משנה|בעיה|נורא|יודעת?|הבנתי|שמעתי))(?= |$)", "u");
/** "No, I mean yes": he takes the no back, but only when all that follows is a whole yes, never a piece of it. */
const TAKEN_BACK = /^no (?:(?:i mean|i meant|i said|wait|actually|sorry) )+(.+)$/;
/** Nothing but a no: there is nothing in it for the agent. */
const ONLY_NO = new RegExp(`^(?:(?:${NO}|(?:${DONT})(?: go ahead| (?:do|run)(?: (?:it|that|this|(?:that|this) one|(?:the|that|this) command))?)?|${AL}(?: (?:את )?(?:זה|הפקודה|כלום))?|and|thanks|thank you|please|תודה)(?: |$))+$`, "u");
const AFTER_NO = new RegExp(`^(?:(?:${NO}) )+`, "u");

/** What an answer is. `only`: it is a no and nothing else. */
function read(text: string): { is: "yes" | "no" | "unclear"; only?: boolean } {
  const said = plain(text), no = said.replace(THINKING, "");
  // "Go ahead?" asks something. It is never an answer.
  if (CLEAR_YES.test(said)) return { is: /[?？؟]/.test(text) ? "unclear" : "yes" };
  // "Hmm. No, don't.": a no after a sound of thinking. Nothing is taken off a yes that way.
  if (!OPENS_NO.test(no) || NOT_A_NO.test(no)) return { is: "unclear" };
  // A whole yes standing behind it: he said both, so he said neither.
  const instead = TAKEN_BACK.exec(no)?.[1];
  if ((instead ? [instead] : [...text.split(/[.,;:!?？؟\n—–…]+/).map(plain), no.replace(AFTER_NO, "")]).some((x) => CLEAR_YES.test(x))) return { is: "unclear" };
  return { is: "no", only: ONLY_NO.test(no) };
}
export const readAnswer = (text: string): "yes" | "no" | "unclear" => read(text).is;

/**
 * Whether any run of words in it would be taken for an answer if it came back through the microphone. What comes back
 * is what it sounds like: no quotes or apostrophes, and "goAhead.md" is two words.
 */
function holdsAnswer(text: string): boolean {
  const apart = text.replace(/\p{Ll}(?=\p{Lu})|\p{L}(?=\d)|\d(?=\p{L})/gu, "$& ");
  return [text, apart, text.replace(/['’‘]/g, ""), apart.replace(/['’‘]/g, "")].some((t) => {
    const w = words(t).split(" ");
    return w.some((x, i) => GLUED_YES.test(x) || [1, 2, 3, 4, 5, 6].some((n) => i + n <= w.length && readAnswer(w.slice(i, i + n).join(" ")) !== "unclear"));
  });
}
/** A pair of quotes only stands around a name. Any other sign is not heard, or not for certain, and it can turn what is said around: "< 500", "-1200", "5\"", "a*". A dash between two letters is none. */
const QUOTES = /"([^"]*)"|“([^“”]*)”|`([^`]*)`/g, UNHEARD = /[^\p{L}\p{M}\p{N}\s.,:;!?'’()/@&%$€£₪…–—-]|(?<![\p{L}\p{N}])[-–—](?=\S)|[-–—](?=[$€£₪(]?\s*\d)(?<!\d[-–—])/u;
/** Said aloud as it is, without markup. Null: something in it would be lost to the ear, it holds a yes or a no, an address with more to it than its host, or it is too long to say whole. */
const aloud = (t: string, most = 110): string | null => {
  let whole = true;
  const s = t.replace(/https?:\/\/(\S+)/gi, (_, it: string) => {
    const bare = it.replace(/[.,;:!?)\]}'"”’»]+$/, "").replace(/\/$/, "");
    whole &&= /^[\w.-]+(?::\d+)?$/.test(bare);
    return bare;
  }).replace(QUOTES, (_, a = "", b = "", c = "") => ` ${a}${b}${c} `).replace(/\s+([.,:;!?])/g, "$1").replace(/\s+/g, " ").trim().replace(/[.!?,;:]+$/, "");
  return !whole || UNHEARD.test(s) || s.length > most || holdsAnswer(s) ? null : s;
};

/** Stands for text that is not a command: something quoted, or what another command gives back. */
const TEXT = "\u0001";
/** A here-document's end: one plain word, bare or in quotes. */
const ENDS = /<<(-?)[ \t]*(?:'([\w. -]+)'|"([\w. -]+)"|([\w.-]+))(?=[\s;|&)]|$)/y;
/** The commands in a line, without what is only text in them. Null when any of it cannot be read with certainty. */
function commandsIn(line: string): string[] | null {
  const out: string[] = [], open: Array<{ end: string; tabs: boolean; runs: boolean }> = [];
  /** Reads from `i` to the closing `until`. In double quotes (`code` false) only what runs inside them counts. */
  const read = (i: number, until: string, code: boolean, deep = 0): number => {
    const opened = open.length;
    let mine = "";
    if (deep > 40) return -1;
    for (; i < line.length; i++) {
      const c = line[i], next = line[i + 1], prev = line[i - 1] ?? " ";
      if (c === until) {
        if (code) out.push(mine);
        // A text of the line around it began in here, or one from in here is still to come: whose it is cannot be told.
        return open.length === opened ? i : -1;
      }
      if (c === "\\") { i++; mine += line[i] === "\n" ? "" : TEXT; continue; }
      if ((c === "$" && next === "(") || c === "`" || (code && c === "(")) {
        const array = c === "(" && prev === "=", sum = c === "$" ? line[i + 2] === "(" : c === "(" && next === "(";
        if (array || sum) return -1;
        i = read(i + (c === "$" ? 2 : 1), c === "`" ? "`" : ")", true, deep + 1);
        if (i < 0) return -1;
        mine += c === "(" && !/[<>]/.test(prev) ? "\n" : TEXT;
        continue;
      }
      if (!code) continue;
      if (c === ")" || (c === "$" && /['"[]/.test(next))) return -1;
      if (c === "'" || c === '"') {
        const to = c === "'" ? line.indexOf("'", i + 1) : read(i + 1, '"', false, deep + 1);
        if (to < 0 || (open.length && line.slice(i, to).includes("\n"))) return -1;
        i = to;
        mine += TEXT;
        continue;
      }
      if (c === "#" && /\s/.test(prev)) {
        const end = line.indexOf("\n", i);
        if (end < 0 && (until || open.length)) return -1;
        i = (end < 0 ? line.length : end) - 1;
        continue;
      }
      if (line.startsWith("<<<", i)) { mine += " "; i += 2; continue; }
      if (line.startsWith("<<", i)) {
        ENDS.lastIndex = i;
        const m = ENDS.exec(line);
        if (!m) return -1;
        open.push({ end: m[2] ?? m[3] ?? m[4], tabs: !!m[1], runs: m[4] !== undefined });
        i += m[0].length - 1;
        continue;
      }
      mine += c;
      while (c === "\n" && open.length) {
        const { end, tabs, runs } = open.shift()!;
        for (let row: string | null = null; row !== end; ) {
          if (i + 1 >= line.length) return -1;
          const to = line.indexOf("\n", i + 1), stop = to < 0 ? line.length : to;
          row = line.slice(i + 1, stop);
          if (tabs) row = row.replace(/^\t+/, "");
          if (runs && /`|\$\(/.test(row)) return -1;
          i = stop;
        }
      }
    }
    if (code) out.push(mine);
    return until ? -1 : i;
  };
  return read(0, "", true) < 0 || open.length ? null : out;
}
const BEFORE = /^(?:(?:do|then|else|elif|if|while|until|sudo|time|!|\{)\s+|[A-Za-z_]\w*\+?=[^\s<>]*(?:\s+|$))*/;
/** Words that start nothing worth naming. */
const SMALL = new Set("cd echo printf for while if then else do done fi esac set export true false test in head tail sort uniq wc cut tr grep sed awk cat ls pwd sleep [ [[ ] ]] : { }".split(" "));
/** They start something else, and what that is stands in their own words. */
const STARTS = new Set("env exec nohup xargs parallel bash sh zsh dash ksh fish eval source command builtin timeout nice ionice setsid stdbuf ssh su doas watch flock chroot script systemd-run busybox trap".split(" "));
/** find starts another program by an option, so each of its words must be readable as it is. Only a pattern may be quoted, where it is surely one: "-newer -name" is not. */
const findsOnly = (rest: string) => rest.split(/\s+/).every((w, i, all) => (/^-i?(?:name|path|regex)$/.test(all[i - 1] ?? "") && !/^-(?!\d|(?:o|or|a|and|not)$)/.test(all[i - 2] ?? "") ? /^[\w./~@%+,:=\u0001-]+$/ : /^(?!-(?:exec|ok))[\w./~@%+,:=<>-]+$/).test(w));
/** The programs a command starts, by their own names. Null when one of them cannot be told. */
function programsOf(line: string): string[] | null {
  const names = new Set<string>();
  for (const part of commandsIn(line)?.flatMap((x) => x.replace(/&>>?|\d*[<>]&[-\d]*/g, " ").split(/[;|&\n]+/)) ?? [TEXT]) {
    const rest = part.trim().replace(BEFORE, ""), word = /^[^\s<>]*/.exec(rest)![0], name = word.split("/").pop()!;
    if (!rest || SMALL.has(word)) continue;
    if (!/^[\w~./+-]+$/.test(word) || !/^[A-Za-z][\w.+-]*$/.test(name) || STARTS.has(name) || (name === "find" && !findsOnly(rest))) return null;
    names.add(name);
  }
  return [...names];
}
const unnamed = (a: Pick<VoiceAsk, "title">) => /^wants to /.test(a.title);
const some = (all: string[], most: number) => all.slice(0, most).join(", ") + (all.length > most ? ` and ${all.length - most} more` : "");
/**
 * The exact thing in words he can judge by ear. A command says what it is for in the agent's own words, so what it
 * really starts and reaches is read off the command itself and said with it. Null: it cannot be said, so it cannot be
 * said yes to either.
 */
export function nameOf(a: Pick<VoiceAsk, "tool" | "title" | "detail" | "cut">): string | null {
  if (a.cut) return null;
  const what = aloud(a.title)?.replace(/^[A-Z](?=[a-z ])/, (c) => c.toLowerCase());
  if (!what) return null;
  if (a.tool.startsWith("mcp__")) {
    const tool = aloud(a.tool.replace(/^mcp__/, "").replace(/__/g, ", ").replace(/_/g, " "), 60);
    return tool && `${what}, with ${tool}`;
  }
  if (a.tool !== "Bash") return unnamed(a) ? null : what;
  // Where it goes is usually written inside quotes, so an address counts wherever it stands.
  const uses = programsOf(a.detail), hosts = [...new Set([...a.detail.matchAll(/https?:\/\/(?:[^\s/@'"]*@)?([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase()))];
  if (!uses || [...uses, ...hosts].some(holdsAnswer) || (unnamed(a) && !uses.length)) return null;
  const reach = hosts.length ? `, reaching ${some(hosts, 2)}` : "";
  // Without a word of its own on what it is for, only what it starts and reaches is said.
  return `run a command${unnamed(a) ? "" : ` to ${what}`}${uses.length ? `. This uses ${some(uses, 3)}${reach}` : reach}`;
}

/** Every line said out loud about a question, on any call, is its own. */
let sayings = 0;
export class SpokenAsks {
  private readonly queue: VoiceAsk[] = [];
  /** The last line about the first of them: a question, or the one that sends it to the screen. */
  private line = "";
  private saying = 0;
  private from = 0;
  /** He had heard what it is about before this line began. */
  private known = false;
  /** When he last really heard a line about it to its end (ms), of the lines whose sound is known of. */
  private heardAt: number | null = null;
  /** That line sends it to the screen: no voice approves it any more, and it is let go once he had time for a no. */
  private leaving = false;
  /** The one that was let go last, for a no that was on its way. */
  private left: { id: string; saying: number; known: boolean; at: number } | null = null;
  /** He talked over the voice since that line. */
  private wasCut = false;
  /** How often the same thing was asked on this call: a file by its place, a command by itself and by its name. */
  private readonly asked = new Map<string, { times: number }>();
  /** What was left on his screen, so that he hears about each. */
  private readonly told = new Set<string>();
  /** It was not let go of, and waits on his screen with the work: the voice is done with it, but for a no. */
  private stays = false;
  private again = 0;
  private reminded = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly now: () => number;
  constructor(private readonly d: SpokenAskDeps) {
    this.now = d.now ?? Date.now;
  }

  /** A turn of this call is waiting on him. */
  get waiting(): boolean {
    return this.queue.length > 0;
  }
  add(a: VoiceAsk): void {
    this.queue.push(a);
    if (this.queue.length === 1) this.next();
  }
  /** Answered on the screen, let go, run out, or its turn is over. */
  settled(id: string): void {
    const i = this.queue.findIndex((x) => x.id === id);
    if (i < 0) return;
    this.queue.splice(i, 1);
    if (i === 0) this.next();
  }
  close(): void {
    this.queue.length = 0;
    this.left = null;
    if (this.timer) clearTimeout(this.timer);
  }
  /** He talked over the voice. */
  cut(): void {
    this.wasCut = this.waiting;
  }

  private byVoice = (a: VoiceAsk) => a.kind === "change" && !a.finger && !a.hand;
  private next(): void {
    if (this.timer) clearTimeout(this.timer);
    this.reminded = this.leaving = this.stays = false;
    this.again = 0;
    this.known = false;
    this.heardAt = null;
    this.saying = 0;
    const a = this.queue[0];
    if (!a) return;
    if (this.timesOf(a).times >= MOST_ASKED) this.leave(a);
    else this.ask();
  }
  /** The very thing. A file is its place, whatever is written in it this time. */
  private itself = (a: VoiceAsk) => (a.tool === "Write" || a.tool === "Edit" ? `${a.kind} file ${a.detail.split("\n")[0]}` : `${a.kind} ${a.tool} ${a.detail}`);
  private keysOf = (a: VoiceAsk) => [this.itself(a), ...(a.tool === "Bash" && !unnamed(a) ? [`${a.kind} ${a.tool}: ${a.title}`] : [])];
  private timesOf(a: VoiceAsk) {
    const keys = this.keysOf(a), t = keys.map((k) => this.asked.get(k)).filter((x) => !!x).sort((x, y) => y.times - x.times)[0] ?? { times: 0 };
    for (const k of keys) this.asked.set(k, t);
    return t;
  }
  /** What is known by now of the last line's sound. One that never sounded moves nothing. */
  private note(by: number | null = this.now()): void {
    const q = by === null ? null : this.d.heard(this.saying, by, true);
    if (q && q.from <= by! && (!q.part || q.to - q.from >= REACT_MS)) this.heardAt = q.to;
  }
  private speak(line: string): void {
    this.note();
    if (!this.stays) this.known = !this.noDoubt(this.saying, this.known, this.now());
    this.line = line;
    this.saying = ++sayings;
    this.from = Math.max(this.now(), this.d.playedUntil() ?? 0);
    this.wasCut = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.d.say(line, this.saying);
  }
  private after(ms: number, then: () => void): void {
    const a = this.queue[0];
    (this.timer = setTimeout(() => { if (this.queue[0] === a) then(); }, ms)).unref?.();
  }
  /** What he said could not be taken: asked again while it may be, then it is his hand. */
  private failed(a: VoiceAsk, before: string): void {
    if (this.timesOf(a).times >= MOST_ASKED) this.leave(a);
    else this.ask(before);
  }
  /** He is told that it is on the screen. Until he has heard that and had a moment to say no, nothing else is asked and the work waits. */
  private leave(a: VoiceAsk, line = this.told.has(this.itself(a)) ? "That one is still waiting on your screen." : "I could not take that by voice, so it is waiting on your screen."): void {
    this.told.add(this.itself(a));
    this.speak(line);
    this.leaving = true;
    const look = () => {
      const q = this.d.heard(this.saying, this.now(), true);
      // A line whose sound never comes is not waited for any longer than it would have taken.
      if (this.now() < (q ? q.to + REACT_MS + ARRIVE_MS : this.from + line.length * 70 + 5_000)) this.after(250, look);
      else this.letGo(a);
    };
    this.after(250, look);
  }
  private letGo(a: VoiceAsk): void {
    this.left = { id: a.id, saying: this.saying, known: this.known, at: this.now() };
    if (!this.d.release(a.id, "screen")) this.stay();
  }
  /** Not let go of. He knows what it is about, or his no would not be for it. */
  private stay(): void {
    this.note();
    this.known ||= this.heardAt !== null;
    this.left = null;
    this.leaving = false;
    this.stays = true;
    if (this.timer) clearTimeout(this.timer);
  }
  private ask(before = ""): void {
    const a = this.queue[0], what = nameOf(a)?.replace(/^wants to /i, "") ?? "";
    // None of these lines may hold a yes or a no: it could come back through the microphone.
    const line = (it: string) => before + (this.byVoice(a) ? `I want to ${it}. Should I?` : `This one needs ${a.finger ? "your fingerprint" : "a tap from you"}${it && `: ${it}`}. It is waiting on your screen.`);
    // What cannot be said is not for a voice to approve. What takes his hand anyway is only announced.
    if (this.byVoice(a) && (!what || holdsAnswer(line(what)))) return this.leave(a);
    const times = ++this.timesOf(a).times;
    this.speak(line(holdsAnswer(line(what)) ? "" : what));
    if (!this.reminded && times < MOST_ASKED) this.after(REMIND_MS, () => { this.reminded = true; this.ask("I am still waiting for your answer. "); });
    // Silence to the end: as long as a yes would still count, then it is his hand. What takes his hand is there already.
    else if (this.byVoice(a)) this.after(this.from - this.now() + this.line.length * 70 + ANSWER_MS, () => this.leave(a));
  }

  /** Over by our clock, and the app never said that it was played: asking again would be as unsure. */
  private untold(began: number | null | undefined): boolean {
    const q = began == null ? null : this.d.heard(this.saying, began);
    return !!q?.untold && began! >= q.to;
  }
  /** Why a yes does not count, or null when it does. */
  private yesDoubt(began: number | null | undefined): string | null {
    if (began == null) return "nobody knows when it was said";
    const q = this.d.heard(this.saying, began);
    if (!q) return "the question was not heard to its end";
    if (began < q.to) return "it was said before the question was over";
    if (q.untold) return "the app did not say it played the question";
    if (began > q.to + ANSWER_MS) return "it was said too long after the question";
    return q.after ? "something else was said after the question" : null;
  }
  /**
   * Why a no is not for this one, or null when it is. He must have heard what it is about, as for a yes; but nobody waits
   * for the end to say no, so over the question it counts once enough of it was heard to answer to. `gone`: when it was
   * let go of, for a line whose sound nobody knows of: then the clock ends it.
   */
  private noDoubt(saying: number, known: boolean, began: number | null | undefined, late = ANSWER_MS, gone = Infinity): string | null {
    if (began == null) return "nobody knows when it was said";
    const q = this.d.heard(saying, began, true);
    if (!q) return !known ? "the question was not heard" : began > gone + late ? "it was let go of before that" : null;
    if (!known && began < (q.part ? q.from + REACT_MS : Math.min(q.to, q.from + REACT_MS))) return "too little of the question was heard";
    if (began > q.to + late) return "it was said too long after the question";
    return q.after ? "something else was said after the question" : null;
  }

  /** The same for one that stays with its step: other talk may lie in between, but it counts only for as long as usual after he last heard that it waits. */
  private lateNo(began: number | null | undefined): string | null {
    if (!this.known) return "it was never heard";
    if (began == null) return "nobody knows when it was said";
    return began > (this.heardAt ?? 0) + ANSWER_MS ? "it was said too long after it was heard that it waits" : null;
  }

  /**
   * What was just played, in its order, coming back through the microphone. Nobody said it, so nobody answers it. Of a
   * question only its end; of the line that sends it to the screen any piece, or a piece would end his time to say no.
   */
  private echo(text: string, began: number | null | undefined): boolean {
    const q = began == null ? null : this.d.heard(this.saying, began, this.leaving), his = echoWords(text), line = echoWords(this.line);
    if (!q || !his.length || began! > q.to + ECHO_MS) return false;
    if (this.leaving) return began! >= q.from && ` ${line.join(" ")} `.includes(` ${his.join(" ")} `);
    return began! > q.to - ECHO_MS && line.slice(-his.length).join(" ") === his.join(" ");
  }
  /** `onScreen`: he had been told it is on the screen, so he is told that it is not any more. */
  private no(id: string, text: string, only: boolean, onScreen: boolean): Heard {
    this.d.log?.(`[ask] ${id} no, out loud`);
    this.left = null;
    if (onScreen && only) this.d.say("All right, I took it off your screen.");
    void this.d.answer(id, "no", text).catch((err) => {
      this.d.log?.(`[ask] ${id} the no was not taken: ${(err as Error).message}`);
      if (onScreen) this.d.say("That did not go through. It is still on your screen.");
    });
    return only ? "taken" : "pass";
  }

  /** `unsure`: he may have said more than this. A yes needs all of his words; a no counts at once. */
  hear(text: string, began: number | null | undefined, unsure = false): Heard {
    if (!text.trim()) return "pass";
    const a = this.queue[0], l = this.left, { is: said, only = false } = read(text), log = (t: string) => this.d.log?.(`[ask] ${a?.id} ${t}`);
    // His no to the one before was still on its way when that one was let go.
    if (l && said === "no" && !this.noDoubt(l.saying, l.known, began, REACT_MS, l.at)) {
      const got = this.no(l.id, text, only, true);
      // It was said over the next question, which he has not heard yet.
      if (a && this.queue[0] === a && this.wasCut && only) this.ask();
      return got;
    }
    // Something else was said: a no after that is not for that one any more.
    this.left = null;
    if (!a) return "pass";
    if (this.stays) this.note(began ?? null);
    // It was said before there was a question.
    if (began != null && began < this.from - 500 && !this.wasCut) return "pass";
    if (this.echo(text, began)) {
      log("the question's own echo");
      return "taken";
    }
    if (said === "no") {
      const why = this.stays ? this.lateNo(began) : this.noDoubt(this.saying, this.known, began, this.leaving ? REACT_MS : ANSWER_MS);
      if (!why) return this.no(a.id, text, only, this.leaving);
      log(`no not taken: ${why}`);
    }
    // It is on his screen, and a voice only takes it off there. Whatever else he says is an ordinary turn.
    if (this.leaving) {
      this.letGo(a);
      this.left = null;
      return "pass";
    }
    if (this.stays) {
      if (said !== "yes") return "pass";
      log("it is on the screen");
      if (this.again++ < MOST_AGAIN) this.speak("It is waiting on your screen.");
      return "taken";
    }
    if (said === "yes") {
      const why = !this.byVoice(a) ? "it takes a hand" : unsure ? "he may have said more than that" : this.yesDoubt(began);
      if (why) {
        log(`yes not taken: ${why}`);
        if (this.byVoice(a) && this.untold(began)) this.leave(a);
        else this.failed(a, this.byVoice(a) ? "Let me be sure. " : "");
        return "taken";
      }
      log("yes, out loud");
      // Answered: the same thing later on this call is a new question. Not when the gate says no to it.
      const keys = this.keysOf(a), times = this.timesOf(a);
      for (const k of keys) this.asked.delete(k);
      void this.d.answer(a.id, "yes", text).catch((err) => {
        log(`the yes was not taken: ${(err as Error).message}`);
        for (const k of keys) this.asked.set(k, times);
        if (this.queue[0] === a) this.leave(a, "That did not go through. It is waiting on your screen.");
      });
      return "taken";
    }
    // "Stop" ends the work the way it always does; the question is on his list.
    if (isStop(text)) return "pass";
    // A few words that are no answer, or a no to something he had not heard yet: asked again.
    if (said === "no" ? only : words(text).split(" ").length <= FEW) {
      log("not a clear answer");
      this.failed(a, said === "no" ? "Let me be sure. " : "I did not get a clear answer. One word is enough. ");
      return "taken";
    }
    // He is saying something of his own. The work stops waiting, so it can be heard and answered.
    log("something else: the question goes to his list");
    if (!this.d.release(a.id, "else")) this.stay();
    return "pass";
  }
}
