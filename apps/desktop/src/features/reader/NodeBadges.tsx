import { TriangleAlert, User } from "lucide-react";
import type { Node } from "../../lib/types/generated/graph";
import type { ViewNode } from "./graphView";

/** training / inference chip; `both` and `unknown` show nothing (matches the phase filter). */
export function PhaseChip({ phase }: { phase: Node["phase"] }) {
  if (phase !== "training" && phase !== "inference") return null;
  return (
    <span
      className={`rounded-[3px] px-1 text-[10px] leading-4 font-medium ${phase === "training" ? "bg-train-soft text-train" : "bg-infer-soft text-infer"}`}
      title={phase === "training" ? "Used only in training" : "Used only at inference / test time"}
    >
      {phase}
    </span>
  );
}

/** The ★ for items new in this paper. */
export function NovelStar() {
  return (
    <span
      className="text-[15px] leading-none text-novel"
      title="New in this paper"
      aria-label="novel"
    >
      ★
    </span>
  );
}

/** Phase, novel ★, user-added, missing-details ⚠ count and "unsupported" chip (ui-spec §3.2). */
export function NodeBadges({ view, phase = true }: { view: ViewNode; phase?: boolean }) {
  const { node } = view;
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs">
      {phase && <PhaseChip phase={node.phase} />}
      {node.contribution === "novel" && <NovelStar />}
      {node.provenance === "user_added" && (
        <User className="size-3.5 text-ink-2" aria-label="user added" />
      )}
      {node.missing.length > 0 && (
        <span
          className="flex items-center gap-0.5 rounded-[3px] bg-warn-soft px-1 text-[11px] font-medium text-warn"
          title={node.missing.map((m) => m.field).join(", ")}
          aria-label={`${node.missing.length} missing details`}
        >
          <TriangleAlert className="size-3" />
          {node.missing.length}
        </span>
      )}
      {view.unsupported && (
        <span
          className="rounded-[3px] bg-danger-soft px-1 text-[11px] font-medium text-danger"
          title="No verified evidence"
        >
          unsupported
        </span>
      )}
    </span>
  );
}
