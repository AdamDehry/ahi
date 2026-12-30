/**
 * Brain chip: which brain this chat thinks on — Claude, Codex or
 * Gemini, and the model — next to the agent's name. An admin taps it to switch
 * for this chat (or says "use Codex now"); the switch also lands as a line in
 * the thread, and every device's chip follows (gateway "brain-update" event).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Dropdown from "../components/Dropdown";
import { fetchBrain, setBrain, type BrainState } from "../lib/api";
import { BRAIN_UPDATE_EVENT } from "../lib/types";

export default function BrainChip({ bot }: { bot: string }) {
  const [brain, setState] = useState<BrainState | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request for the chat on screen may paint: a slow answer for the
  // previous agent (or an older one for this agent) arriving late is dropped.
  const latest = useRef({ bot, seq: 0 });
  latest.current.bot = bot;
  const apply = useCallback((seq: number, b: BrainState | null | undefined) => {
    if (b && seq === latest.current.seq && b.bot === latest.current.bot) setState(b);
  }, []);
  const load = useCallback(() => {
    const seq = ++latest.current.seq;
    void fetchBrain(bot).then((b) => apply(seq, b));
  }, [bot, apply]);

  useEffect(() => {
    setState(null);
    setError(null);
    load();
    const onUpdate = (e: Event) => {
      if ((e as CustomEvent<{ botName?: string }>).detail?.botName === bot) load();
    };
    window.addEventListener(BRAIN_UPDATE_EVENT, onUpdate);
    return () => window.removeEventListener(BRAIN_UPDATE_EVENT, onUpdate);
  }, [bot, load]);

  if (!brain) return null;
  const why = brain.source === "chat" ? "switched in this chat" : brain.source === "agent" ? "this agent's default" : "default";
  const pick = async (value: string | null) => {
    setOpen(false);
    const seq = ++latest.current.seq;
    const r = await setBrain(bot, value);
    if ("error" in r) setError(r.error);
    else {
      setError(null);
      apply(seq, r);
    }
  };

  const chip = (
    <button
      type="button"
      className={`rd-brain-chip rt-${brain.runtime}${brain.source === "chat" ? " switched" : ""}`}
      aria-label={`Thinking on ${brain.label} (${why})${brain.canSwitch ? ". Change brain" : ""}`}
      title={error ?? `Thinking on ${brain.label} — ${why}`}
      disabled={!brain.canSwitch}
      onClick={() => setOpen(!open)}
    >
      <span className="rd-brain-dot" aria-hidden="true" />
      <span className="rd-brain-label">{brain.label}</span>
      {error && <span className="rd-brain-error" role="status">{error}</span>}
    </button>
  );
  if (!brain.canSwitch) return chip;

  return (
    <Dropdown trigger={chip} open={open} onOpenChange={setOpen} label="BRAIN FOR THIS CHAT">
      <button className={`dropdown-item${brain.source !== "chat" ? " active" : ""}`} onClick={() => void pick(null)}>
        Agent default · {brain.agentDefault}
      </button>
      {(brain.modelGroups ?? [])
        .filter((g) => g.models.length)
        .map((g) => (
          <div key={g.runtime} role="group" aria-label={g.label}>
            <div className="dropdown-divider" />
            <div className="dropdown-label mono-label">{g.label.toUpperCase()}</div>
            {/* Quick switch: the models the gateway marks quick (runtimes/catalog.ts markQuick) plus the current one; Settings has every model. */}
            {g.models.filter((m) => m.quick || m.value === brain.value).map((m) => (
              <button
                key={m.value}
                className={`dropdown-item${brain.source === "chat" && brain.value === m.value ? " active" : ""}`}
                onClick={() => void pick(m.value)}
              >
                {m.label}
              </button>
            ))}
          </div>
        ))}
    </Dropdown>
  );
}
