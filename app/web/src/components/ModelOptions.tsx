import type { SettingsPayload } from "../lib/api";
import { MODEL_LABELS } from "../lib/models";

/**
 * The model picker's options for one agent, grouped by provider:
 * Claude, Codex (OpenAI), Gemini — each list refreshed by the gateway from the
 * runtime itself. An older gateway sends only the flat Claude list.
 * The current value always stays selectable, even if its list moved on.
 */
export default function ModelOptions({ settings, runtimes, current }: { settings: SettingsPayload; runtimes?: string[]; current: string }) {
  const groups = settings.modelGroups?.filter((g) => (runtimes ?? ["claude"]).includes(g.runtime) && g.models.length);
  if (!groups?.length) {
    return (
      <>
        {settings.availableModels.map((m) => (
          <option key={m} value={m}>
            {MODEL_LABELS[m] ?? m}
          </option>
        ))}
      </>
    );
  }
  const known = groups.some((g) => g.models.some((m) => m.value === current));
  return (
    <>
      {!known && current && <option value={current}>{MODEL_LABELS[current] ?? current}</option>}
      {groups.map((g) => (
        <optgroup key={g.runtime} label={g.label}>
          {g.models.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}
