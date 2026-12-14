// Always-available key to the canvas encoding (ui-spec §3.2), added after the P0 pilot:
// the ★ and ⚠ markers went unnoticed without one. Open until the reader closes it once.
import { ChevronDown, TriangleAlert, User } from "lucide-react";
import type { ReactNode } from "react";
import { EDGE_TAG } from "./encoding";
import { NovelStar, PhaseChip } from "./NodeBadges";

const CLOSED_KEY = "mg.legend.closed";
const swatch = "inline-block h-3.5 w-6 shrink-0 rounded-[3px] bg-surface";

function Row({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <li className="flex min-h-5 items-center gap-2">
      <span className="flex w-[4.75rem] shrink-0 justify-center">{mark}</span>
      <span className="text-ink-2">{children}</span>
    </li>
  );
}

function Line({ dashed = false, thin = false }: { dashed?: boolean; thin?: boolean }) {
  return (
    <svg width="36" height="8" aria-hidden>
      <line
        x1="0"
        y1="4"
        x2="36"
        y2="4"
        stroke={thin ? "#9a988f" : "#4b4c50"}
        strokeWidth={thin ? 1 : 1.75}
        strokeDasharray={dashed ? "5 3" : undefined}
      />
    </svg>
  );
}

/** Relations drawn as thin tagged edges (everything except data flow). */
const RELATIONS = Object.entries(EDGE_TAG)
  .filter(([type]) => type !== "data_flow")
  .map(([, tag]) => tag);

function storedOpen(): boolean {
  try {
    return localStorage.getItem(CLOSED_KEY) !== "1";
  } catch {
    return true;
  }
}

export function Legend() {
  return (
    <details
      open={storedOpen()}
      onToggle={(e) => {
        try {
          localStorage.setItem(CLOSED_KEY, e.currentTarget.open ? "0" : "1");
        } catch {
          // storage unavailable: the legend just opens again next time
        }
      }}
      className="group w-64 rounded-lg border border-line bg-surface/95 text-[11px] leading-tight shadow-sm backdrop-blur-sm"
      aria-label="Legend"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between px-2.5 py-1.5 font-semibold text-ink-2 select-none [&::-webkit-details-marker]:hidden">
        Legend
        <ChevronDown className="size-3.5 text-ink-3 transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-2 border-t border-line px-1 pt-1.5 pb-2">
        <ul className="space-y-0.5">
          <Row mark={<NovelStar />}>New in this paper</Row>
          <Row mark={<span className={`${swatch} border border-line-strong !bg-subtle`} />}>
            Reused from prior work
          </Row>
          <Row
            mark={
              <span className="chip h-4 gap-0.5 bg-warn-soft px-1 text-warn">
                <TriangleAlert className="size-3" />2
              </span>
            }
          >
            Details the paper doesn&apos;t give
          </Row>
          <Row mark={<span className="chip h-4 bg-danger-soft px-1 text-danger">unsupported</span>}>
            No verified quote
          </Row>
          <Row mark={<span className={`${swatch} border border-dashed border-ink-3`} />}>
            Inferred, not stated outright
          </Row>
          <Row mark={<span className={`${swatch} border border-dotted border-ink-3`} />}>
            Baseline
          </Row>
          <Row mark={<User className="size-3.5 text-ink-2" />}>Added by you</Row>
          <Row mark={<PhaseChip phase="training" />}>Only in training</Row>
          <Row mark={<PhaseChip phase="inference" />}>Only at test time</Row>
        </ul>
        <ul className="space-y-0.5 border-t border-line pt-1.5">
          <Row mark={<Line />}>Data flow (label on hover)</Row>
          <Row mark={<Line thin />}>
            <span>
              Other relation, tagged
              <span className="block text-[10px] text-ink-3">{RELATIONS.join(" · ")}</span>
            </span>
          </Row>
          <Row mark={<Line dashed />}>Inferred edge</Row>
          <Row mark={<span className="chip h-4 px-1">×2</span>}>Several edges merged</Row>
        </ul>
      </div>
    </details>
  );
}
