import { locale, tn, useT } from "../../i18n";
import { BOT_LABELS } from "../../lib/types";
import { IconBack } from "../icons";
import { splitRecordText } from "../../lib/voice-reference";
import ReferenceBlocks from "./ReferenceBlocks";
import { fmtDuration, type VoiceSessionMeta } from "./SessionRecordCard";

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });
}

/** A saved reply: what was said, then what was only left on screen. */
function AgentLine({ text }: { text: string }) {
  const { spoken, work } = splitRecordText(text);
  return (
    <>
      {spoken && <div className="voice-history-bubble agent">{spoken}</div>}
      <ReferenceBlocks lines={work} />
    </>
  );
}

export default function VoiceSessionPage({
  bot,
  record,
  onClose,
}: {
  bot: string;
  record: VoiceSessionMeta;
  onClose: () => void;
}) {
  const t = useT();
  const title = BOT_LABELS[bot] ?? bot;
  const started = formatTime(record.startedAt);

  return (
    <section className="voice-history-page" aria-label={t("voice.history.label")}>
      <header className="voice-history-head">
        <button type="button" className="voice-history-back" aria-label={t("voice.history.backToChat")} onClick={onClose}>
          <IconBack />
        </button>
        <div className="voice-history-title">
          <strong>{title}</strong>
          <span className="mono-label">
            {started} · {fmtDuration(record.durationSec)} · {tn("voice.turns", record.turns)}
          </span>
        </div>
        {/* ONE way out, not two. The header used to carry a back-arrow
            AND an X, both wired to the same `onClose` — two controls making the
            same promise, which reads as a choice that isn't one. The arrow wins:
            this is a page pushed over the chat, and back is what a pushed page
            offers. The spacer keeps the 3-column grid symmetric so the title
            stays optically centred, same trick as the mobile Settings header. */}
        <span className="voice-history-back" aria-hidden="true" />
      </header>

      <div className="voice-history-thread">
        {record.transcript.length > 0 ? (
          record.transcript.map((line, i) =>
            line.role === "user" ? (
              <div key={`${line.role}-${i}`} className="voice-history-row user">
                <div className="voice-history-bubble user" dir="auto">{line.text}</div>
              </div>
            ) : (
              <div key={`${line.role}-${i}`} className="voice-history-row agent">
                <div className="voice-history-agent-sig">
                  <span className="agent-dot" data-bot={bot} />
                  <span className="agent-name" data-bot={bot}>{title}</span>
                </div>
                {line.quick && <span className="mono-label">{t("voice.quickReply")}</span>}
                <AgentLine text={line.text} />
              </div>
            ),
          )
        ) : (
          <div className="voice-history-empty mono-label">{t("voice.history.noTranscript")}</div>
        )}
      </div>
    </section>
  );
}
