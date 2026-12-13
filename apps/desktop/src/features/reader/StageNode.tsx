import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { nodeChrome, TYPE_ICON } from "./encoding";
import type { ViewNode } from "./graphView";
import { NodeBadges } from "./NodeBadges";

export type StageNodeData = { view: ViewNode; onToggle: (id: string) => void };
export type StageFlowNode = Node<StageNodeData, "stage">;

const HANDLE = "!size-1 !min-w-0 !border-0 !bg-transparent";

/** A node with children: a box when collapsed, a container with a header bar when expanded. */
export function StageNode({ data, selected }: NodeProps<StageFlowNode>) {
  const { view, onToggle } = data;
  const { node } = view;
  const Icon = TYPE_ICON[node.type];
  const Chevron = view.collapsed ? ChevronRight : ChevronDown;
  return (
    <div
      className={`flex h-full w-full flex-col ${nodeChrome(node)} ${view.collapsed ? "shadow" : "!bg-neutral-50/60"} ${selected ? "ring-2 ring-sky-500 ring-offset-2" : ""}`}
    >
      <Handle type="target" position={Position.Left} className={HANDLE} />
      <div className="flex items-center gap-2 rounded-t-[inherit] border-b border-neutral-300 bg-neutral-100 px-2 py-1.5 text-sm font-semibold">
        <button
          type="button"
          className="nodrag rounded p-0.5 hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-violet-600"
          onClick={() => onToggle(node.id)}
          aria-label={`${view.collapsed ? "Expand" : "Collapse"} ${node.name}`}
          aria-expanded={!view.collapsed}
        >
          <Chevron className="size-4" />
        </button>
        <Icon className="size-4 shrink-0" aria-label={node.type} />
        <span
          className={`line-clamp-2 min-w-0 flex-1 leading-tight ${node.review_status === "rejected" ? "line-through opacity-50" : ""}`}
        >
          {node.name}
        </span>
        <NodeBadges view={view} />
      </div>
      {view.collapsed && (
        <div className="px-3 py-1 text-xs text-neutral-600">
          {view.childCount} {view.childCount === 1 ? "item" : "items"}
        </div>
      )}
      <Handle type="source" position={Position.Right} className={HANDLE} />
    </div>
  );
}
