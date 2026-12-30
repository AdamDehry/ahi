/**
 * Conversation header: avatar, name, role with the live connection
 * dot and word (kept from the old top bar), and Gallery (Media,
 * Files, Links). On a phone: Back top-left leaves the conversation
 * (WhatsApp-style), and Search opens the full-width agent picker
 * (FINAL: no permanent agent strip on mobile).
 */
import { actions, useAppState } from "../store";
import { connectionDisplay } from "../lib/connection";
import { BOT_LABELS, botSubtitle } from "../lib/types";
import { useT } from "../i18n";
import { Icon } from "./icons";
import { IconMedia } from "../components/icons";
import { AgentAvatar } from "./AgentRail";
import { leaveChat } from "./history";
import BrainChip from "./BrainChip";

export default function ChatHeader({ bot, phone = false }: { bot: string; phone?: boolean }) {
  const t = useT();
  const s = useAppState();
  const { label, dot } = connectionDisplay(s.connection, s.restartingAt);
  const online = dot === "open";
  return (
    <header className={`rd-chat-header${phone ? " phone" : ""}`}>
      {phone && (
        <button type="button" className="rd-chat-control rd-chat-back" aria-label={t("common.back")} onClick={leaveChat}>
          <Icon name="arrow-left" />
        </button>
      )}
      <div className="rd-chat-identity">
        <AgentAvatar bot={bot} />
        <div>
          <div className="rd-chat-name">
            {BOT_LABELS[bot] ?? bot}
            <BrainChip bot={bot} />
          </div>
          <div className="rd-chat-role">
            <span className={`rd-status-dot ${dot}`} aria-hidden="true" />
            {online ? botSubtitle(bot) || t("chat.agentFallbackRole") : <span className="rd-status-word">{label.toLowerCase()}</span>}
          </div>
        </div>
      </div>
      {phone && (
        <button type="button" className="rd-chat-control" aria-label={t("chat.chooseAgent")} onClick={actions.popMobile}>
          <Icon name="search" />
        </button>
      )}
      <button
        type="button"
        className={`rd-chat-control${s.mediaPanelOpen ? " on" : ""}`}
        aria-label={t("media.panelLabel")}
        aria-pressed={s.mediaPanelOpen}
        onClick={() => actions.toggleMediaPanel()}
      >
        {/* The original rounded gallery mark from the current app (FINAL took it from there). */}
        <IconMedia />
      </button>
    </header>
  );
}
