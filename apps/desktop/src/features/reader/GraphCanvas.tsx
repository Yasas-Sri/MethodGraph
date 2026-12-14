import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  getNodesBounds,
  useReactFlow,
} from "@xyflow/react";
import {
  ChevronsDownUp,
  ChevronsUpDown,
  PencilRuler,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EditOp } from "../../lib/backend/editOps";
import type { EdgeType, Graph, NodeType } from "../../lib/types/generated/graph";
import {
  addEdgeOps,
  addNodeOps,
  type Box,
  deleteOps,
  dropParent,
  reparentOps,
} from "../editing/structural";
import { workerLayout } from "./elkWorkerLayout";
import {
  ancestorIds,
  buildView,
  initialCollapsed,
  type GraphView,
  type PhaseFilter,
  searchNodes,
} from "./graphView";
import type { Layout, LayoutFn } from "./layout";
import { MethodEdge, type MethodFlowEdge } from "./MethodEdge";
import { Legend } from "./Legend";
import { MethodNode, type MethodFlowNode } from "./MethodNode";
import { useReaderStore } from "./readerStore";
import { StageNode, type StageFlowNode } from "./StageNode";

const nodeTypes = { method: MethodNode, stage: StageNode };
const edgeTypes = { method: MethodEdge };

export interface GraphCanvasProps {
  graph: Graph;
  /** Injected in tests (in-thread ELK); defaults to the Web Worker layout. */
  layout?: LayoutFn;
  /** Keyboard shortcuts (ui-spec §9) only while the Graph tab is showing. */
  active?: boolean;
  /** Offers "Edit graph" (structural editing, ui-spec §7) when given. */
  onEdit?: (ops: EditOp[]) => void;
}

const NODE_TYPES: NodeType[] = [
  "component",
  "algorithm",
  "model",
  "dataset",
  "preprocessing",
  "augmentation",
  "representation",
  "training",
  "objective",
  "optimizer",
  "evaluation",
  "metric",
  "baseline",
  "output",
  "stage",
  "other",
];

const EDGE_TYPES: EdgeType[] = [
  "data_flow",
  "sequence",
  "trained_with",
  "configured_by",
  "evaluated_by",
  "compared_against",
  "derived_from",
  "related_to",
];

type Picker = { kind: "node" } | { kind: "edge"; source: string; target: string };

/** Below this zoom node names get too small to read (13 px text → about 9 px). */
const READABLE_ZOOM = 0.7;
const EDGE_PAD = 32;

const PHASES: [PhaseFilter, string][] = [
  ["all", "All"],
  ["training", "Training"],
  ["inference", "Inference"],
];

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

export function GraphCanvas(props: GraphCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

function Canvas({ graph, layout = workerLayout, active = true, onEdit }: GraphCanvasProps) {
  const [collapsed, setCollapsed] = useState(() => initialCollapsed(graph));
  const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);
  const [laidOut, setLaidOut] = useState<({ view: GraphView } & Layout) | null>(null);
  const phase = useReaderStore((s) => s.phase);
  const setPhase = useReaderStore((s) => s.setPhase);
  // The filter belongs to this graph: another project opens unfiltered.
  useEffect(() => () => setPhase("all"), [setPhase]);
  const [dimReused, setDimReused] = useState(false);
  const [showAuxiliary, setShowAuxiliary] = useState(false);
  const [showMinimap, setShowMinimap] = useState(false);
  const [query, setQuery] = useState("");
  const [hit, setHit] = useState(-1);
  const [centerOn, setCenterOn] = useState<{ id: string; seq: number } | null>(null);
  const centered = useRef(0);
  const searchBox = useRef<HTMLInputElement>(null);
  const editingGraph = useReaderStore((s) => s.editingGraph);
  const reviewing = useReaderStore((s) => s.mode === "review");
  const setEditingGraph = useReaderStore((s) => s.setEditingGraph);
  const editing = editingGraph && onEdit !== undefined;
  const [picker, setPicker] = useState<Picker | null>(null);
  const [drag, setDrag] = useState<{ id: string; position: { x: number; y: number } } | null>(null);
  const view = useMemo(
    () => buildView(graph, collapsed, { phase, showAuxiliary, showRejected: reviewing }),
    [graph, collapsed, phase, showAuxiliary, reviewing],
  );
  const hits = useMemo(() => searchNodes(graph, query), [graph, query]);
  const selection = useReaderStore((s) => s.selection);
  const select = useReaderStore((s) => s.select);

  useEffect(() => {
    let cancelled = false;
    layout(view).then(
      (result) => {
        if (!cancelled) setLaidOut({ view, ...result });
      },
      (err: unknown) => console.error("graph layout failed", err),
    );
    return () => {
      cancelled = true;
    };
  }, [layout, view]);

  // Tiling window managers resize the window after first paint; keep the graph in view.
  const { fitView, getNodes, setViewport, screenToFlowPosition } = useReactFlow();
  const canvasBox = useRef<HTMLDivElement>(null);

  // The whole graph when it fits at a readable size; otherwise a readable zoom starting from the
  // left, where the pipeline begins (graphs are laid out left to right and are often wide).
  const overview = useCallback(
    (duration = 0) => {
      const width = canvasBox.current?.clientWidth ?? 0;
      const height = canvasBox.current?.clientHeight ?? 0;
      const nodes = getNodes();
      if (nodes.length === 0) return;
      const b = getNodesBounds(nodes);
      const fit = Math.min((width - 2 * EDGE_PAD) / b.width, (height - 2 * EDGE_PAD) / b.height);
      if (!(fit > 0) || fit >= READABLE_ZOOM) {
        void fitView({ padding: 0.1, maxZoom: 1, duration });
        return;
      }
      const zoom = READABLE_ZOOM;
      const y = Math.min(EDGE_PAD - b.y * zoom, height / 2 - (b.y + b.height / 2) * zoom);
      void setViewport({ x: EDGE_PAD - b.x * zoom, y, zoom }, { duration });
    },
    [getNodes, fitView, setViewport],
  );

  // First layout: show the overview once the nodes are in the flow.
  const opened = useRef(false);
  useEffect(() => {
    if (!laidOut || opened.current) return;
    opened.current = true;
    requestAnimationFrame(() => overview());
  }, [laidOut, overview]);

  // A phase change reshapes the graph: fit it once the new layout arrives.
  const fittedPhase = useRef(phase);
  useEffect(() => {
    if (laidOut?.view !== view || fittedPhase.current === phase) return;
    fittedPhase.current = phase;
    overview(300);
  }, [laidOut, view, phase, overview]);

  // Search result: once it is laid out, bring it into view.
  useEffect(() => {
    if (!centerOn || centered.current === centerOn.seq || !laidOut?.boxes.has(centerOn.id)) return;
    centered.current = centerOn.seq;
    void fitView({ nodes: [{ id: centerOn.id }], maxZoom: 1.25, padding: 0.4, duration: 300 });
  }, [centerOn, laidOut, fitView]);
  useEffect(() => {
    const refit = () => overview();
    window.addEventListener("resize", refit);
    return () => window.removeEventListener("resize", refit);
  }, [overview]);

  const toggle = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  /** Expand every ancestor (and clear a phase filter that hides it), select it, center on it. */
  const reveal = useCallback(
    (id: string) => {
      const ancestors = ancestorIds(graph, id);
      setCollapsed((prev) => {
        const next = new Set(prev);
        for (const a of ancestors) next.delete(a);
        return next;
      });
      const node = graph.nodes.find((n) => n.id === id);
      if (node && phase !== "all" && node.phase !== phase && node.phase !== "both") setPhase("all");
      select({ kind: "node", id });
      setCenterOn((c) => ({ id, seq: (c?.seq ?? 0) + 1 }));
    },
    [graph, phase, select, setPhase],
  );

  const nextHit = () => {
    if (hits.length === 0) return;
    const i = (hit + 1) % hits.length;
    setHit(i);
    reveal(hits[i] as string);
  };

  // ui-spec §9, Read mode.
  const selectedId = selection?.kind === "node" ? selection.id : null;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        if (typing(e.target)) (e.target as HTMLElement).blur();
        select(null);
        return;
      }
      if (typing(e.target)) return;
      if (editing && (e.key === "Delete" || e.key === "Backspace")) {
        const ops = deleteOps(graph, selection);
        if (ops.length > 0) {
          e.preventDefault();
          onEdit?.(ops);
          select(null);
        }
        return;
      }
      const stage =
        selectedId && laidOut?.view.nodes.find((v) => v.node.id === selectedId && v.childCount > 0);
      const step = (dir: "out" | "in") => {
        const edge = laidOut?.view.edges.find(
          (x) => (dir === "out" ? x.source : x.target) === selectedId,
        );
        if (edge) select({ kind: "node", id: dir === "out" ? edge.target : edge.source });
      };
      const actions: Record<string, () => void> = {
        "/": () => searchBox.current?.focus(),
        f: () => overview(300),
        // In Review mode E is the queue's Edit (ui-spec §9).
        e: () => !reviewing && stage && stage.collapsed && toggle(stage.node.id),
        c: () => stage && !stage.collapsed && toggle(stage.node.id),
        "1": () => setPhase("all"),
        "2": () => setPhase("training"),
        "3": () => setPhase("inference"),
        d: () => setDimReused((v) => !v),
        ArrowRight: () => step("out"),
        ArrowDown: () => step("out"),
        ArrowLeft: () => step("in"),
        ArrowUp: () => step("in"),
      };
      const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (action) {
        e.preventDefault();
        action();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    active,
    selectedId,
    laidOut,
    select,
    overview,
    toggle,
    editing,
    graph,
    selection,
    onEdit,
    reviewing,
    setPhase,
  ]);

  // Node boxes in absolute flow coordinates (layout boxes are parent-relative); expanded stages
  // are the drop targets for re-parenting.
  const dropTargets = useMemo(() => {
    const absolute = new Map<string, Box>();
    if (!laidOut) return { absolute, stages: [] };
    const byId = new Map(laidOut.view.nodes.map((v) => [v.node.id, v]));
    const place = (id: string): Box | undefined => {
      const known = absolute.get(id);
      const box = laidOut.boxes.get(id);
      if (known || !box) return known;
      const parentId = byId.get(id)?.parentId;
      const parent = parentId ? place(parentId) : undefined;
      const abs = { ...box, x: box.x + (parent?.x ?? 0), y: box.y + (parent?.y ?? 0) };
      absolute.set(id, abs);
      return abs;
    };
    const stages = laidOut.view.nodes.flatMap((v) => {
      const box = v.node.type === "stage" && !v.collapsed ? place(v.node.id) : undefined;
      return box ? [{ id: v.node.id, box }] : [];
    });
    for (const v of laidOut.view.nodes) place(v.node.id);
    return { absolute, stages };
  }, [laidOut]);

  const onDrop = (clientX: number, clientY: number, id: string) => {
    setDrag(null);
    if (!onEdit) return;
    const point = screenToFlowPosition({ x: clientX, y: clientY });
    const own = dropTargets.absolute.get(id);
    // Dropped where it already was: a nudge, not a move. (This also keeps a stage out of its own
    // children, which lie inside it; the Stage picker in the inspector can still try, and the
    // backend rejects the cycle with V007.)
    if (own && dropParent([{ id: "", box: own }], point, id) !== null) return;
    const ops = reparentOps(graph, id, dropParent(dropTargets.stages, point, id));
    if (ops.length > 0) onEdit(ops);
  };

  const nodes = useMemo((): (MethodFlowNode | StageFlowNode)[] => {
    if (!laidOut) return [];
    const depth = (id: string | null): number => {
      const parent = id ? laidOut.view.nodes.find((v) => v.node.id === id) : undefined;
      return parent ? 1 + depth(parent.parentId) : 0;
    };
    // React Flow needs parents before their children.
    return [...laidOut.view.nodes]
      .sort((a, b) => depth(a.parentId) - depth(b.parentId))
      .map((v) => {
        const box = laidOut.boxes.get(v.node.id) ?? { x: 0, y: 0, width: 200, height: 64 };
        const base = {
          id: v.node.id,
          position: drag?.id === v.node.id ? drag.position : { x: box.x, y: box.y },
          width: box.width,
          height: box.height,
          style: { width: box.width, height: box.height },
          ...(v.parentId ? { parentId: v.parentId } : {}),
          draggable: editing,
          connectable: editing,
          selected: selection?.kind === "node" && selection.id === v.node.id,
          className: dimReused && v.node.contribution === "reused" ? "opacity-35" : "",
        };
        return v.childCount > 0
          ? { ...base, type: "stage" as const, data: { view: v, onToggle: toggle } }
          : { ...base, type: "method" as const, data: { view: v } };
      });
  }, [laidOut, toggle, selection, dimReused, editing, drag]);

  const edges = useMemo(
    (): MethodFlowEdge[] =>
      (laidOut?.view.edges ?? []).map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        type: "method",
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        selected: selection?.kind === "edge" && e.edges.some((x) => selection.ids.includes(x.id)),
        data: { view: e, hovered: hoveredEdge === e.id, route: laidOut?.edges.get(e.id) },
      })),
    [laidOut, hoveredEdge, selection],
  );

  const setAll = (collapse: boolean) =>
    setCollapsed(
      collapse
        ? new Set(graph.nodes.filter((n) => n.type === "stage").map((n) => n.id))
        : new Set(),
    );

  return (
    <div className="flex h-full flex-col">
      <div
        role="toolbar"
        aria-label="Graph"
        className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-2"
      >
        <div role="group" aria-label="Phase" className="seg">
          {PHASES.map(([p, label]) => (
            <button key={p} type="button" aria-pressed={phase === p} onClick={() => setPhase(p)}>
              {label}
            </button>
          ))}
        </div>
        <form
          role="search"
          className="field flex w-56 items-center gap-1.5 px-2"
          onSubmit={(e) => {
            e.preventDefault();
            nextHit();
          }}
        >
          <Search className="size-3.5 shrink-0 text-ink-3" aria-hidden />
          <input
            ref={searchBox}
            type="search"
            aria-label="Search nodes"
            placeholder="Search"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-3 [&::-webkit-search-cancel-button]:hidden"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHit(-1);
            }}
          />
          {query ? (
            <span className="shrink-0 text-xs text-ink-3 tabular-nums" aria-live="polite">
              {hits.length === 0 ? "no matches" : `${hit + 1 > 0 ? hit + 1 : "–"}/${hits.length}`}
            </span>
          ) : (
            <kbd className="kbd">/</kbd>
          )}
        </form>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Expand all"
            title="Expand all stages"
            onClick={() => setAll(false)}
          >
            <ChevronsUpDown />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Collapse all"
            title="Collapse all stages"
            onClick={() => setAll(true)}
          >
            <ChevronsDownUp />
          </button>
          <ViewMenu
            options={[
              ["Dim reused", dimReused, setDimReused],
              ["Show auxiliary edges", showAuxiliary, setShowAuxiliary],
              ["Minimap", showMinimap, setShowMinimap],
            ]}
          />
          {onEdit && (
            <button
              type="button"
              className="btn"
              aria-pressed={editingGraph}
              onClick={() => {
                setEditingGraph(!editingGraph);
                setPicker(null);
              }}
            >
              <PencilRuler />
              Edit graph
            </button>
          )}
        </div>
      </div>
      <div ref={canvasBox} className="min-h-0 flex-1">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodeClick={(_, n) => select({ kind: "node", id: n.id })}
          onEdgeClick={(_, e) =>
            select({ kind: "edge", ids: e.data?.view.edges.map((x) => x.id) ?? [e.id] })
          }
          onPaneClick={() => select(null)}
          onEdgeMouseEnter={(_, e) => setHoveredEdge(e.id)}
          onEdgeMouseLeave={() => setHoveredEdge(null)}
          nodesConnectable={editing}
          onConnect={(c) => {
            if (c.source !== c.target)
              setPicker({ kind: "edge", source: c.source, target: c.target });
          }}
          onNodeDrag={(_, n) => setDrag({ id: n.id, position: n.position })}
          onNodeDragStop={(e, n) => {
            const p = "changedTouches" in e ? e.changedTouches[0] : e;
            if (p) onDrop(p.clientX, p.clientY, n.id);
          }}
          zoomOnDoubleClick={!editing}
          deleteKeyCode={null}
          onDoubleClick={(e) => {
            const target = e.target instanceof Element ? e.target : null;
            if (editing && target?.classList.contains("react-flow__pane"))
              setPicker({ kind: "node" });
          }}
          minZoom={0.2}
          forceColorMode="light"
          className={editing ? "mg-canvas mg-editing" : "mg-canvas"}
        >
          <Background color="#d6d4ce" gap={20} size={1} />
          <Controls showInteractive={false} position="bottom-left" />
          {showMinimap && <MiniMap pannable zoomable position="top-right" />}
          <Panel position="bottom-right" className="!mb-6">
            <Legend />
          </Panel>
          {editing && picker && (
            <Panel position="top-center">
              <TypePicker
                key={picker.kind === "edge" ? `${picker.source}>${picker.target}` : "node"}
                title={
                  picker.kind === "node"
                    ? "Add node"
                    : `Add edge: ${nodeLabel(graph, picker.source)} → ${nodeLabel(graph, picker.target)}`
                }
                options={picker.kind === "node" ? NODE_TYPES : EDGE_TYPES}
                onCancel={() => setPicker(null)}
                onPick={(type) => {
                  setPicker(null);
                  if (picker.kind === "node") {
                    const added = addNodeOps(graph, type as NodeType);
                    onEdit?.(added.ops);
                    select({ kind: "node", id: added.id });
                  } else {
                    const added = addEdgeOps(graph, picker.source, picker.target, type as EdgeType);
                    onEdit?.(added.ops);
                    select({ kind: "edge", ids: [added.id] });
                  }
                }}
              />
            </Panel>
          )}
        </ReactFlow>
      </div>
    </div>
  );
}

function nodeLabel(graph: Graph, id: string): string {
  return graph.nodes.find((n) => n.id === id)?.name ?? id;
}

/** The type picker for a new node or edge (ui-spec §7). Escape cancels. */
function TypePicker({
  title,
  options,
  onPick,
  onCancel,
}: {
  title: string;
  options: string[];
  onPick: (type: string) => void;
  onCancel: () => void;
}) {
  const [type, setType] = useState(options[0] ?? "");
  return (
    <form
      aria-label={title}
      className="menu flex items-center gap-2 p-2"
      onSubmit={(e) => {
        e.preventDefault();
        onPick(type);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <span className="font-medium">{title}</span>
      <select
        aria-label="Type"
        autoFocus
        value={type}
        className="field"
        onChange={(e) => setType(e.target.value)}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o.replaceAll("_", " ")}
          </option>
        ))}
      </select>
      <button type="submit" className="btn btn-primary">
        Add
      </button>
      <button type="button" className="btn btn-ghost" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

/** "View" options that change only how the canvas looks, in one menu to keep the toolbar to a row. */
function ViewMenu({ options }: { options: [string, boolean, (on: boolean) => void][] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <button
        type="button"
        className="btn btn-ghost"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <SlidersHorizontal />
        View
      </button>
      {open && (
        <div className="menu absolute top-full right-0 z-50 mt-1 w-52">
          {options.map(([label, on, set]) => (
            <label key={label} className="menu-item cursor-pointer">
              <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
              {label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
