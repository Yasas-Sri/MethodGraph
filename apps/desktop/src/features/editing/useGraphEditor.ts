// Edit dispatcher with undo/redo (ui-spec §8, architecture.md §6). Every change goes to the
// backend as an op batch; its inverse, computed against the graph it applied to, is kept for undo.

import { useCallback, useEffect, useRef, useState } from "react";
import { useBackend } from "../../lib/backend/backendContext";
import { type EditOp, invertEditOps } from "../../lib/backend/editOps";
import { backendError } from "../../lib/backend/errors";
import type { Issue } from "../../lib/backend/Backend";
import type { Graph } from "../../lib/types/generated/graph";

export const UNDO_DEPTH = 200;

interface Entry {
  ops: EditOp[];
  inverse: EditOp[];
}

/** Text fields keep the browser's own Ctrl+Z. */
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/**
 * `edit(ops)` applies a batch; Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z undo and redo. Batches run one at
 * a time, so quick key presses can't interleave. The stacks are per project and live as long as
 * the workspace (cleared on close).
 */
export function useGraphEditor(
  projectId: string,
  graph: Graph | null,
  onGraph: (graph: Graph) => void,
) {
  const backend = useBackend();
  const latest = useRef(graph);
  const undoStack = useRef<Entry[]>([]);
  const redoStack = useRef<Entry[]>([]);
  const queue = useRef(Promise.resolve());
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<Issue[]>([]);

  useEffect(() => {
    latest.current = graph;
  }, [graph]);
  useEffect(() => {
    undoStack.current = [];
    redoStack.current = [];
  }, [projectId]);

  const run = useCallback(
    (kind: "edit" | "undo" | "redo", ops: EditOp[] = []) => {
      queue.current = queue.current.then(async () => {
        const g = latest.current;
        if (!g) return;
        try {
          const entry =
            kind === "edit"
              ? { ops, inverse: invertEditOps(g, ops) }
              : (kind === "undo" ? undoStack.current : redoStack.current).at(-1);
          if (!entry) return;
          const result = await backend.applyEdits(
            projectId,
            kind === "undo" ? entry.inverse : entry.ops,
          );
          latest.current = result.graph;
          onGraph(result.graph);
          setError(null);
          setWarnings(result.warnings);
          if (kind === "undo") {
            undoStack.current.pop();
            redoStack.current.push(entry);
          } else {
            if (kind === "redo") redoStack.current.pop();
            else redoStack.current = [];
            undoStack.current.push(entry);
            if (undoStack.current.length > UNDO_DEPTH) undoStack.current.shift();
          }
        } catch (e) {
          setError(backendError(e).message);
        }
      });
    },
    [backend, projectId, onGraph],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || typing(e.target)) return;
      e.preventDefault();
      run(e.shiftKey ? "redo" : "undo");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [run]);

  const edit = useCallback((ops: EditOp[]) => run("edit", ops), [run]);
  return { edit, error, warnings };
}
