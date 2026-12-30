/**
 * The front door: what a signed-out device sees, whichever app its person has. This device's own key first; an
 * access token, or a code from another device, behind one quiet line. Nothing here knows or shows who anybody is.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { WebAuthnAbortService, startAuthentication } from "@simplewebauthn/browser";
import { LANGS, LANG_NAMES, setLang, useLang, useT, type Key } from "../i18n";
import { login } from "../lib/api";
import { isIOS } from "../lib/ios";
import { holdReloads, onUpdateWaits, updateWaits } from "../lib/releaseCheck";
import { finishSignOut } from "../lib/session";
import { onOut, outWaits } from "../lib/signed-out";
import type { UserPublic } from "../lib/types";
import { within } from "../lib/within";
import { opening } from "./opening";
import { signingIn } from "./signing-in";
import "./door.css";

const HAS_KEYS = typeof PublicKeyCredential !== "undefined";
const FACE = isIOS(navigator), METHOD: Key = FACE ? "login.useFace" : /Android/i.test(navigator.userAgent) ? "login.useFinger" : "login.useKey";
const PAIR = /^[a-z0-9]{4}[- ]?[a-z0-9]{4}$/i;
/** How long the server may take to answer one ask. */
const PATIENCE_MS = 15_000;

/** The server said no: to this code, or to this device's key. */
class Refused extends Error {
  constructor(readonly status: number) { super(`${status}`); }
}
async function post<T>(url: string, body: object = {}): Promise<T> {
  return within(PATIENCE_MS, async (signal) => {
    const r = await fetch(url, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", "X-AHI-Review": "1" }, body: JSON.stringify(body), signal });
    if (r.ok) return (await r.json()) as T;
    throw r.status < 500 ? new Refused(r.status) : new Error(`${r.status}`);
  });
}

type At = "idle" | /** the device is asking its owner */ "waiting" | /** the server is asked */ "sending";
interface Said { key: Key; bad?: boolean }

export function Door({ onIn }: { onIn(user: UserPublic): Promise<void> }) {
  const t = useT(), lang = useLang();
  const [at, setAt] = useState<At>("idle"), [said, setSaid] = useState<Said | null>(null);
  const [open, setOpen] = useState(!HAS_KEYS), [token, setToken] = useState("");
  const field = useRef<HTMLInputElement>(null), main = useRef<HTMLButtonElement>(null);
  /** The try that counts. A cancelled one that comes back late changes nothing. */
  const turn = useRef(0);

  const attempt = async (run: (stillOn: () => boolean) => Promise<UserPublic | null>, no: Key, byToken: boolean) => {
    const mine = ++turn.current, stillOn = () => mine === turn.current;
    const end = (s: Said, toField = byToken) => {
      if (!stillOn()) return;
      setAt("idle");
      setSaid(s);
      if (toField) setOpen(true);
      setTimeout(() => (toField ? field : main).current?.focus());
    };
    if (!navigator.onLine) return end({ key: "login.offline", bad: true });
    setSaid(null);
    setAt("sending");
    try {
      // A sign-out that is not through yet would end this sign-in too.
      if (!(await finishSignOut())) return end({ key: "login.unreachable", bad: true });
      if (!stillOn()) return;
      const user = await run(stillOn);
      if (!stillOn()) return;
      if (user) return await onIn(user);
      end({ key: no, bad: true });
    } catch (e) {
      const name = (e as Error)?.name;
      if (e instanceof Refused) end({ key: e.status === 429 ? "login.tooMany" : no, bad: true }, true);
      else if (name === "NotAllowedError" || name === "AbortError") end({ key: "login.cancelled" });
      else if (name === "TimeoutError") end({ key: "login.noAnswer", bad: true });
      else if (!navigator.onLine) end({ key: "login.offline", bad: true });
      else if (e instanceof TypeError || /^\d+$/.test((e as Error)?.message) || byToken) end({ key: "login.unreachable", bad: true });
      else end({ key: "login.keyFailed", bad: true }, true);
    }
  };
  const byKey = () => void attempt(async (stillOn) => {
    setAt("waiting");
    const { options, ref } = await post<{ options: Parameters<typeof startAuthentication>[0]["optionsJSON"]; ref: string }>("/app/session/passkey/options");
    if (!stillOn()) return null;
    const webauthn = await startAuthentication({ optionsJSON: options });
    if (!stillOn()) return null;
    setAt("sending");
    return (await post<{ user: UserPublic }>("/app/session/passkey", { ref, webauthn })).user;
  }, "login.keyUnknown", false);
  const byCode = (code: string) => attempt(async () => (await post<{ user: UserPublic }>("/app/session/code", { code })).user, "login.badCode", true);
  const cancel = () => {
    turn.current++;
    WebAuthnAbortService.cancelCeremony();
    setAt("idle");
    setSaid({ key: "login.cancelled" });
    setTimeout(() => main.current?.focus());
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const typed = token.trim();
    if (at !== "idle") return;
    if (!typed) return field.current?.focus();
    void (PAIR.test(typed) ? byCode(typed) : attempt(() => within(PATIENCE_MS, (signal) => login(typed, signal)), "login.badToken", true));
  };

  // A release that comes now waits (signing-in.ts), and so does one that waited already, for a call or a voice note. It waits
  // for the opened field too (they may be fetching a code) and for a scanned code that is not used yet.
  useEffect(() => {
    const on = at !== "idle" || !!token.trim();
    holdReloads(on || (open && HAS_KEYS) || !!opening.scanned);
    signingIn.set(on);
  }, [at, token, open]);
  useEffect(() => () => {
    holdReloads(false);
    signingIn.set(false);
  }, []);

  useEffect(() => {
    const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!, was = bar.content;
    opening.look();
    const ours = bar.content;
    const dark = matchMedia("(prefers-color-scheme: dark)"), back = () => setSaid((s) => (s?.key === "login.offline" ? null : s));
    dark.addEventListener("change", opening.look);
    addEventListener("online", back);
    const code = opening.scanned;
    opening.scanned = null;
    if (code) void byCode(code);
    return () => {
      dark.removeEventListener("change", opening.look);
      removeEventListener("online", back);
      // The app behind the door is still there and sets its own colour only once.
      if (bar.content === ours) bar.content = was;
    };
  }, []);

  const waits = useSyncExternalStore(onUpdateWaits, updateWaits), leaving = useSyncExternalStore(onOut, outWaits), left = useRef(leaving);
  left.current ||= leaving;
  const busy = at !== "idle", words = at === "waiting" ? { key: "login.confirm" as const } : said ?? (leaving ? { key: "login.outWaits" as const } : left.current && !busy ? { key: "login.out" as const } : null), bad = !!said?.bad && !busy;
  return (
    <main className={`front door${open ? " open" : ""}${words ? " said" : ""}`} aria-label={t("login.signIn")}>
      <nav className="door-lang" aria-label={t("login.language")}>
        {/* By its place and not by its language: after a tap it is the same button with another word, and keeps the focus. */}
        {LANGS.filter((l) => l !== lang).map((l, i) => <button key={i} type="button" lang={l} onClick={() => setLang(l)}>{LANG_NAMES[l]}</button>)}
      </nav>
      <div className="front-in">
        <div className="front-visual">
          <svg className="front-wave" aria-hidden="true"><use href="#front-wave" /></svg>
          <svg className="front-mark" role="img" aria-label="AHI"><use href="#front-mark" /></svg>
        </div>
        <div className="front-entry">
          <h1>{t("login.welcome")}</h1>
          {words && <p id="door-said" role={bad ? "alert" : "status"} className={bad ? "bad" : undefined}>{t(words.key)}</p>}
          {HAS_KEYS && (
            <button ref={main} type="button" className="door-main" onClick={byKey} disabled={busy}>
              <Glyph d={FACE ? FACE_ID : FINGER} size={24} />
              {t(at === "waiting" ? "login.waiting" : at === "sending" ? "login.signingIn" : METHOD)}
            </button>
          )}
          {at === "waiting" ? <button type="button" className="door-link" onClick={cancel} autoFocus>{t("login.cancel")}</button> : HAS_KEYS && (
            <button type="button" className="door-link" aria-expanded={open} aria-controls="door-form" disabled={busy} onClick={() => {
              setOpen(!open);
              setToken(""); // closed = given up: nothing of it stays, and a release that waited for it comes in
              setSaid(null);
              if (!open) setTimeout(() => field.current?.focus());
            }}>
              {t("login.useToken")} <Glyph d="m6 9 6 6 6-6" size={15} />
            </button>
          )}
          {open && at !== "waiting" && (
            <form id="door-form" onSubmit={submit}>
              <div className="door-field">
                <input ref={field} type="password" name="token" placeholder={t("login.placeholder")} aria-label={t("login.field")} autoComplete="current-password" autoCapitalize="off" spellCheck={false} enterKeyHint="go"
                  aria-invalid={said?.bad && said.key !== "login.offline" ? true : undefined} aria-describedby={words ? "door-said door-help" : "door-help"} readOnly={busy} value={token} onChange={(e) => setToken(e.target.value)} />
                <button type="submit" disabled={busy}>{t(busy && !HAS_KEYS ? "login.signingIn" : "login.signIn")}</button>
              </div>
              <small id="door-help">{t("login.help")}</small>
            </form>
          )}
          {waits && <small className="upd" role="status">{t("login.update")}</small>}
        </div>
      </div>
    </main>
  );
}

/** Somebody else is signed in now, and a voice note made here was not sent. Whose it is, is not said. */
export function Unsent({ open, out }: { open(): void; out(): void }) {
  const t = useT();
  return (
    <main className="front door said" aria-label={t("login.unsent")}>
      <div className="front-in">
        <div className="front-visual">
          <svg className="front-wave" aria-hidden="true"><use href="#front-wave" /></svg>
          <svg className="front-mark" role="img" aria-label="AHI"><use href="#front-mark" /></svg>
        </div>
        <div className="front-entry">
          <h1>{t("login.moment")}</h1>
          <p role="status">{t("login.unsentHelp")}</p>
          <button type="button" className="door-main" onClick={out}>{t("login.someoneElse")}</button>
          <button type="button" className="door-link" onClick={open}>{t("login.openAnyway")}</button>
        </div>
      </div>
    </main>
  );
}

const FINGER = "M4 7a10 10 0 0 1 16 0M2 13a10 10 0 0 1 .3-2.6M6 12a6 6 0 0 1 12 0c0 3-.3 6-1.4 8.5M5.6 15q-.4 2-1.2 3M8 21c1.6-2.7 2-6 2-9a2 2 0 1 1 4 0l-.1 3M13.4 18a22 22 0 0 1-1.4 4M21.5 10q.8 3-.2 7";
const FACE_ID = "M3 8V5q0-2 2-2h3m8 0h3q2 0 2 2v3m0 8v3q0 2-2 2h-3m-8 0H5q-2 0-2-2v-3M8 9v1m8-1v1m-4-1v4h-1m-3 2q4 4 8 0";
const Glyph = ({ d, size }: { d: string; size: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round"><path d={d} /></svg>
);
