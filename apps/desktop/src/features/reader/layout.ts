// ELK layered layout (architecture.md §9). Positions of children are relative to their
// parent container, which is what React Flow expects for nodes with a parentId.

import type { ELK, ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import { EDGE_TAG } from "./encoding";
import type { GraphView, ViewEdge } from "./graphView";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
/** ELK's route for an edge and where its label goes, in absolute (flow) coordinates. */
export interface EdgeRoute {
  points: Point[];
  label: Box | null;
}
export interface Layout {
  /** Node boxes, relative to their parent container (as React Flow expects). */
  boxes: Map<string, Box>;
  edges: Map<string, EdgeRoute>;
}
export type LayoutFn = (view: GraphView) => Promise<Layout>;

/** The longest text an edge label can show (data_flow labels appear on hover/zoom). */
export function edgeLabelText(e: ViewEdge): string {
  return e.type === "data_flow" ? e.labels.join(" · ") : EDGE_TAG[e.type];
}

// 11px label font; generous so real text never outgrows the space ELK reserves.
const CHAR_WIDTH = 6.8;
const LABEL_HEIGHT = 18;
const COUNT_BADGE_WIDTH = 28;

export function edgeLabelSize(e: ViewEdge): { width: number; height: number } | null {
  const text = edgeLabelText(e);
  if (!text && e.count < 2) return null;
  return {
    width: text.length * CHAR_WIDTH + 10 + (e.count > 1 ? COUNT_BADGE_WIDTH : 0),
    height: LABEL_HEIGHT,
  };
}

export const LEAF_SIZE = { width: 184, height: 56 };
export const COLLAPSED_STAGE_SIZE = { width: 240, height: 76 };
const ROOT_OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  "elk.layered.spacing.nodeNodeBetweenLayers": "40",
  "elk.spacing.nodeNode": "24",
  // Labels get their own space in the layered layout, so they never sit under a node.
  "elk.edgeLabels.placement": "CENTER",
  "elk.spacing.edgeLabel": "4",
  // Edge routes in absolute coordinates; node positions stay parent-relative.
  "elk.json.edgeCoords": "ROOT",
};
const CONTAINER_OPTIONS = { "elk.padding": "[top=48,left=16,bottom=16,right=16]" };

export function toElkGraph(view: GraphView): ElkNode {
  const elkNodes = new Map<string, ElkNode>();
  for (const v of view.nodes) {
    const expanded = v.childCount > 0 && !v.collapsed;
    const size = v.collapsed ? COLLAPSED_STAGE_SIZE : LEAF_SIZE;
    elkNodes.set(
      v.node.id,
      expanded
        ? { id: v.node.id, layoutOptions: CONTAINER_OPTIONS, children: [] }
        : { id: v.node.id, ...size },
    );
  }
  const root: ElkNode = { id: "__root", layoutOptions: ROOT_OPTIONS, children: [] };
  for (const v of view.nodes) {
    const parent = (v.parentId && elkNodes.get(v.parentId)) || root;
    parent.children?.push(elkNodes.get(v.node.id) as ElkNode);
  }
  root.edges = view.edges.map((e): ElkExtendedEdge => {
    const size = edgeLabelSize(e);
    return {
      id: e.id,
      sources: [e.source],
      targets: [e.target],
      ...(size ? { labels: [{ id: `${e.id}__label`, text: edgeLabelText(e), ...size }] } : {}),
    };
  });
  return root;
}

export function makeLayout(getElk: () => ELK): LayoutFn {
  return async (view) => {
    const result = await getElk().layout(toElkGraph(view));
    const boxes = new Map<string, Box>();
    const edges = new Map<string, EdgeRoute>();
    const walk = (n: ElkNode) => {
      for (const e of n.edges ?? []) {
        const s = e.sections?.[0];
        const l = e.labels?.[0];
        if (!s) continue;
        edges.set(e.id, {
          points: [s.startPoint, ...(s.bendPoints ?? []), s.endPoint],
          label: l
            ? { x: l.x ?? 0, y: l.y ?? 0, width: l.width ?? 0, height: l.height ?? 0 }
            : null,
        });
      }
      for (const c of n.children ?? []) {
        boxes.set(c.id, { x: c.x ?? 0, y: c.y ?? 0, width: c.width ?? 0, height: c.height ?? 0 });
        walk(c);
      }
    };
    walk(result);
    return { boxes, edges };
  };
}
