import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { nodeChrome, TYPE_ICON } from "./encoding";
import type { ViewNode } from "./graphView";
import { NodeBadges, PhaseChip } from "./NodeBadges";

export type MethodNodeData = { view: ViewNode };
export type MethodFlowNode = Node<MethodNodeData, "method">;

const HANDLE = "!size-1 !min-w-0 !border-0 !bg-transparent";

export function MethodNode({ data, selected }: NodeProps<MethodFlowNode>) {
  const { node } = data.view;
  const Icon = TYPE_ICON[node.type];
  return (
    <div
      className={`relative flex h-full w-full items-center gap-2 px-3 text-[13px] shadow-[0_1px_2px_rgb(0_0_0/0.06)] ${nodeChrome(node)} ${selected ? "ring-2 ring-accent ring-offset-2 ring-offset-canvas" : ""}`}
      title={`${node.name} · ${node.type}${node.provenance === "inferred" ? " · inferred" : ""}`}
    >
      <Handle type="target" position={Position.Left} className={HANDLE} />
      <Icon className="size-4 shrink-0 text-ink-3" aria-label={node.type} />
      <span
        className={`line-clamp-2 min-w-0 flex-1 leading-tight ${node.review_status === "rejected" ? "line-through opacity-50" : ""}`}
      >
        {node.name}
      </span>
      <NodeBadges view={data.view} phase={false} />
      {/* Phase as a tab on the top border, so it never takes room from the name. */}
      <span className="absolute -top-2 left-3">
        <PhaseChip phase={node.phase} />
      </span>
      <Handle type="source" position={Position.Right} className={HANDLE} />
    </div>
  );
}
