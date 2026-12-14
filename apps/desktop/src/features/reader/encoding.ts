// Visual encoding tables (docs/ui-spec.md §3.2). Every property is encoded by shape,
// icon, border style or badge; colour only reinforces it.

import {
  ArrowLeftRight,
  ChevronsRight,
  Circle,
  Database,
  Dumbbell,
  FileText,
  Gauge,
  Grid3x3,
  Layers,
  type LucideIcon,
  Puzzle,
  Box as BoxIcon,
  Ruler,
  Target,
} from "lucide-react";
import type { EdgeType, Node, NodeType } from "../../lib/types/generated/graph";

export const TYPE_ICON: Record<NodeType, LucideIcon> = {
  stage: Layers,
  dataset: Database,
  preprocessing: ChevronsRight,
  augmentation: ChevronsRight,
  algorithm: ChevronsRight,
  model: BoxIcon,
  component: Puzzle,
  representation: Grid3x3,
  training: Dumbbell,
  objective: Target,
  optimizer: Gauge,
  metric: Ruler,
  evaluation: FileText,
  output: FileText,
  baseline: ArrowLeftRight,
  other: Circle,
};

/** Shape family per type. */
const SHAPE: Record<NodeType, string> = {
  stage: "rounded-lg",
  model: "rounded-lg",
  component: "rounded-lg",
  dataset: "rounded-[1.25rem/0.75rem]",
  preprocessing: "rounded-sm",
  augmentation: "rounded-sm",
  algorithm: "rounded-sm",
  metric: "rounded-full",
  objective: "rounded-full",
  optimizer: "rounded-full",
  output: "rounded-md",
  evaluation: "rounded-md",
  baseline: "rounded-md",
  representation: "rounded-md",
  training: "rounded-md",
  other: "rounded-md",
};

export const EDGE_TAG: Record<EdgeType, string> = {
  data_flow: "data flow",
  sequence: "then",
  trained_with: "trained with",
  configured_by: "configured by",
  evaluated_by: "evaluated by",
  compared_against: "compared against",
  derived_from: "derived from",
  related_to: "related to",
};

/** Border style, width, fill and shape for a node box. */
export function nodeChrome(node: Node): string {
  // Baselines use dotted so dashed stays reserved for "inferred".
  const style =
    node.provenance === "inferred"
      ? "border-dashed"
      : node.type === "baseline"
        ? "border-dotted"
        : "border-solid";
  const weight =
    node.contribution === "novel" ? "border-[1.5px] border-novel" : "border border-line-strong";
  const fill = node.contribution === "reused" ? "bg-subtle text-ink-2" : "bg-surface text-ink";
  return `${SHAPE[node.type]} ${style} ${weight} ${fill}`;
}
