import {
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  useViewport,
} from "@xyflow/react";
import { EDGE_TAG } from "./encoding";
import type { ViewEdge } from "./graphView";
import type { EdgeRoute } from "./layout";

export type MethodEdgeData = { view: ViewEdge; hovered: boolean; route?: EdgeRoute };
export type MethodFlowEdge = Edge<MethodEdgeData, "method">;

/**
 * data_flow: solid arrow, label on hover (always when zoomed in past 1).
 * Other types: thin arrow with a type tag. Inferred: dashed. Merged parallels: ×n badge.
 */
export function MethodEdge(props: EdgeProps<MethodFlowEdge>) {
  const { id, data, markerEnd, selected } = props;
  const { zoom } = useViewport();
  const [bezier, midX, midY] = getBezierPath(props);
  if (!data) return null;
  const { view, hovered, route } = data;
  // ELK's route and label slot keep labels clear of nodes; bezier is only a fallback.
  const path = route
    ? route.points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ")
    : bezier;
  const labelX = route?.label ? route.label.x + route.label.width / 2 : midX;
  const labelY = route?.label ? route.label.y + route.label.height / 2 : midY;
  const dataFlow = view.type === "data_flow";

  const text = dataFlow
    ? hovered || zoom > 1
      ? view.labels.join(" · ")
      : ""
    : EDGE_TAG[view.type];
  const tooltip = view.edges
    .map((e) => `${EDGE_TAG[e.type]}${e.label ? `: ${e.label}` : ""}`)
    .join("\n");

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        interactionWidth={16}
        style={{
          stroke: selected ? "#2c5d8f" : dataFlow ? "#4b4c50" : "#9a988f",
          strokeWidth: (dataFlow ? 1.75 : 1) + (selected ? 1 : 0),
          strokeDasharray: view.inferred ? "5 3" : undefined,
          opacity: view.edges.every((e) => e.review_status === "rejected") ? 0.3 : undefined,
        }}
      />
      {(text || view.count > 1) && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-auto absolute z-10 flex items-center gap-1 rounded-[3px] bg-canvas/90 px-1 text-[11px] whitespace-nowrap text-ink-2"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            title={tooltip}
            data-testid={`edge-label-${id}`}
          >
            {text && <span>{text}</span>}
            {view.count > 1 && (
              <span className="rounded-[3px] bg-line px-1 font-medium">×{view.count}</span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
