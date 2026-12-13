// Validation feedback after an edit (ui-spec §7): the reason a batch was rejected, or the
// warnings the graph has after the last accepted one.

import type { Issue } from "../../lib/backend/Backend";

export function ValidationBar({ error, warnings }: { error: string | null; warnings: Issue[] }) {
  if (error) {
    return (
      <p role="alert" className="border-t bg-red-50 px-3 py-1.5 text-sm text-red-800">
        Not applied: {error}
      </p>
    );
  }
  if (warnings.length === 0) return null;
  return (
    <details role="status" className="border-t bg-amber-50 px-3 py-1.5 text-sm text-amber-900">
      <summary className="cursor-pointer">
        {warnings.length} {warnings.length === 1 ? "warning" : "warnings"}
      </summary>
      <ul className="mt-1 max-h-32 space-y-0.5 overflow-auto">
        {warnings.map((w) => (
          <li key={`${w.code}:${w.item_id ?? ""}:${w.message}`}>
            <strong>{w.code}</strong> {w.message}
          </li>
        ))}
      </ul>
    </details>
  );
}
