/**
 * Settings → What is set up: every brain and voice this AHI can use, linked or not, and the way to link it. The only
 * place an unlinked one is shown. Keys and sign-ins are never typed here: AHI Setup does that, on the computer itself.
 */
import { useEffect, useState } from "react";
import { checkSetup, loadSetup, openSetup, useSetup, type PartState } from "../lib/setup";
import { useT, type Key } from "../i18n";

const WORD: Record<PartState, Key> = { ready: "setup.state.ready", attention: "setup.state.attention", off: "setup.state.off", unavailable: "setup.state.off" };
const WHY: Record<string, Key> = { "signed-out": "setup.why.signedOut", "not-installed": "setup.why.notInstalled", "no-answer": "setup.why.noAnswer" };

export default function SetupSection({ onSaved }: { onSaved: (text?: string) => void }) {
  const t = useT();
  const setup = useSetup();
  const [busy, setBusy] = useState(false);
  useEffect(() => void loadSetup(), []);
  if (!setup?.links) return <div className="rs-card skeleton-card" style={{ minHeight: 200 }} />;
  const { brains, voices, canOpenSetup } = setup.links;
  const open = async (screen: "models" | "voice") => onSaved(t((await openSetup(screen)) ? "setup.opened" : "setup.couldntOpen"));
  const check = async () => {
    setBusy(true);
    await checkSetup();
    setBusy(false);
    onSaved(t("setup.checked"));
  };
  const button = (screen: "models" | "voice", state: PartState, name: string) =>
    canOpenSetup && (
      <button type="button" className={`vault-button${state === "attention" ? " primary" : ""}`} aria-label={t("setup.openFor", { name })} onClick={() => void open(screen)}>
        {t(state === "attention" ? "setup.signIn" : state === "ready" ? "setup.manage" : "setup.link")}
      </button>
    );
  return (
    <>
      <h3>{t("setup.brains")}</h3>
      <div className="rs-card">
        {brains.map((b) => (
          <div key={b.id} className="rs-row">
            <div>
              <strong>{b.label}</strong>
              <p>
                {t(b.state === "attention" && b.why && WHY[b.why] ? WHY[b.why] : WORD[b.state])}
                {b.state === "ready" && !b.runs && ` ${t("setup.waits")}`}
              </p>
            </div>
            {button("models", b.state, b.label)}
          </div>
        ))}
      </div>
      <h3>{t("setup.voices")}</h3>
      <div className="rs-card">
        {voices.map((v) => (
          <div key={v.id} className="rs-row">
            <div>
              <strong>{v.label}</strong>
              <p>
                {t(WORD[v.state])} {t(v.listens ? "setup.voiceBoth" : "setup.voiceSpeaks")}
              </p>
            </div>
            {button("voice", v.state, v.label)}
          </div>
        ))}
      </div>
      {!canOpenSetup && <p className="rs-note">{t(setup.install.kind === "manual" ? "setup.byHand" : "setup.onServer")}</p>}
      <p className="rs-note">
        <button type="button" className="identity-edit-link" disabled={busy} onClick={() => void check()}>
          {t(busy ? "settings.device.checking" : "setup.checkAgain")}
        </button>
      </p>
    </>
  );
}
