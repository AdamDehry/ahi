import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconCheck, IconCopy } from "../icons";
import { referenceBlocks, tableText, type ReferenceBlock } from "../../lib/voice-reference";

/**
 * Copy, as the FINAL prototype's copyVoiceReference: "Copied" for a moment;
 * where the clipboard is refused, the block's text is selected instead so a
 * keyboard copy still works.
 */
function CopyButton({ text, title }: { text: string; title: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<"idle" | "copied" | "selected">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 1600);
    return () => clearTimeout(t);
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      const body = button.current?.closest(".vref-card")?.querySelector("pre, table");
      const sel = globalThis.getSelection?.();
      if (body && sel) {
        const range = document.createRange();
        range.selectNodeContents(body);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      setState("selected");
    }
  };

  return (
    <button ref={button} type="button" className="vref-copy" aria-label={`Copy ${title}`} onClick={copy}>
      {state === "copied" ? <IconCheck /> : <IconCopy />}
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "selected" ? "Selected · copy with keys" : "Copy"}</span>
    </button>
  );
}

/** A note's `inline code` stays mono, as written. */
function Inline({ text }: { text: string }) {
  const parts = text.split(/`([^`]+)`/);
  return <>{parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : p))}</>;
}

function Card({ title, copyText, children }: { title: string; copyText: string; children: ReactNode }) {
  return (
    <div className="vref-card">
      <div className="vref-head">
        <span>{title}</span>
        <CopyButton text={copyText} title={title} />
      </div>
      {children}
    </div>
  );
}

function Block({ block }: { block: ReferenceBlock }) {
  switch (block.kind) {
    case "copy":
      return (
        <Card title={block.title} copyText={block.text}>
          <pre tabIndex={0}>
            <code>{block.text}</code>
          </pre>
        </Card>
      );
    case "notes":
      return (
        <ul className="vref-card vref-notes">
          {block.rows.map((row, i) => (
            <li key={i}>
              <Inline text={row} />
            </li>
          ))}
        </ul>
      );
    case "table":
      return (
        <Card title={`Table · ${block.rows.length} ${block.rows.length === 1 ? "row" : "rows"}`} copyText={tableText(block.head, block.rows)}>
          <div className="vref-scroll">
            <table>
              <thead>
                <tr>{block.head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr>
              </thead>
              <tbody>
                {block.rows.map((r, i) => (
                  <tr key={i}>{r.map((c, j) => <td key={j}><Inline text={c} /></td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      );
    case "chart": {
      const max = Math.max(...block.rows.map((r) => r.value)) || 1;
      const title = block.head[1] || "Chart";
      return (
        <Card title={title} copyText={tableText(block.head, block.rows.map((r) => [r.label, r.text]))}>
          <table className="vref-chart">
            <caption className="sr-only">{`${block.head[0]} by ${title}`}</caption>
            <tbody>
              {block.rows.map((r, i) => (
                <tr key={i}>
                  <th scope="row">{r.label}</th>
                  <td className="vref-bar" aria-hidden="true">
                    <i style={{ width: `${(r.value / max) * 100}%` }} />
                  </td>
                  <td className="vref-value">{r.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      );
    }
  }
}

/**
 * What a reply left on screen and did not say (FINAL 05 §6): one quiet panel
 * under the reply, on the call and in the saved transcript alike.
 */
export default function ReferenceBlocks({ lines }: { lines: string[] }) {
  const blocks = referenceBlocks(lines);
  if (!blocks.length) return null;
  return (
    <aside className="vref" aria-label="Left on screen, not spoken">
      <div className="vref-label">LEFT ON SCREEN · NOT SPOKEN</div>
      {blocks.map((b, i) => (
        <Block key={i} block={b} />
      ))}
    </aside>
  );
}
