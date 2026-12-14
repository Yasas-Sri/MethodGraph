// Export (architecture.md: `exports/`): a menu of formats; the written path is shown after. Mermaid
// and DOT follow the canvas's phase filter; JSON is always the whole graph.

import { ChevronDown, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBackend } from "../../lib/backend/backendContext";
import { backendError } from "../../lib/backend/errors";
import { useReaderStore } from "../reader/readerStore";

const FORMATS = [
  ["json", "JSON", "The whole graph, re-importable"],
  ["mermaid", "Mermaid", "Flowchart text for Markdown"],
  ["dot", "DOT", "Graphviz"],
] as const;

export function ExportControl({ projectId }: { projectId: string }) {
  const backend = useBackend();
  const phase = useReaderStore((s) => s.phase);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  async function run(format: (typeof FORMATS)[number][0]) {
    setOpen(false);
    try {
      setResult({
        ok: true,
        text: `Exported to ${await backend.exportGraph(projectId, format, phase)}`,
      });
    } catch (e) {
      setResult({ ok: false, text: backendError(e).message });
    }
  }

  return (
    <div
      ref={root}
      className="relative flex items-center gap-2"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      {result && (
        <span
          role={result.ok ? "status" : "alert"}
          className={`max-w-56 truncate text-xs ${result.ok ? "text-ink-3" : "text-danger"}`}
          title={result.text}
        >
          {result.text}
        </span>
      )}
      <button
        type="button"
        className="btn"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Download />
        Export
        <ChevronDown className="-mr-0.5 text-ink-3" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Export format"
          className="menu absolute top-full right-0 z-50 mt-1 w-60"
        >
          {FORMATS.map(([format, label, hint]) => (
            <button
              key={format}
              type="button"
              role="menuitem"
              className="menu-item h-auto flex-col items-start gap-0 py-1.5"
              onClick={() => void run(format)}
            >
              <span className="font-medium">{label}</span>
              <span className="text-xs text-ink-3">{hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
