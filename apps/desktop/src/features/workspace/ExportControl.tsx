// Export (architecture.md: `exports/`): pick a format, write it, show where it went. Mermaid and
// DOT follow the canvas's phase filter; JSON is always the whole graph.

import { useState } from "react";
import { useBackend } from "../../lib/backend/backendContext";
import { backendError } from "../../lib/backend/errors";
import { useReaderStore } from "../reader/readerStore";

const FORMATS = [
  ["json", "JSON"],
  ["mermaid", "Mermaid"],
  ["dot", "DOT"],
] as const;

export function ExportControl({ projectId }: { projectId: string }) {
  const backend = useBackend();
  const [format, setFormat] = useState<(typeof FORMATS)[number][0]>("json");
  const phase = useReaderStore((s) => s.phase);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function run() {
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
    <div className="flex items-center gap-1 text-sm">
      <select
        aria-label="Export format"
        className="rounded border px-1 py-0.5"
        value={format}
        onChange={(e) => setFormat(e.target.value as typeof format)}
      >
        {FORMATS.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
      <button type="button" className="rounded border px-2 py-0.5" onClick={() => void run()}>
        Export
      </button>
      {result && (
        <span
          role={result.ok ? "status" : "alert"}
          className={`max-w-64 truncate text-xs ${result.ok ? "text-neutral-600" : "text-red-700"}`}
          title={result.text}
        >
          {result.text}
        </span>
      )}
    </div>
  );
}
