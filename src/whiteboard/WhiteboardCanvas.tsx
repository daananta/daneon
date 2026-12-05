"use client";

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  useViewportStore,
  type Connection,
  type Edge,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react";
import {
  ChevronDown,
  Download,
  GitFork,
  LayoutGrid,
  Play,
  RotateCcw,
} from "lucide-react";
import { UiTooltip } from "@/components/ui/Tooltip";
import { useLanguage } from "@/lib/i18n";
import type { SolanaPool } from "@/lib/types";
import {
  POOL_ROOT_WIDTH,
  applyDagreLayout,
  createUniqueNodeId,
  getBoardPanelDimensions,
} from "./layout";
import type {
  DemoFlowId,
  WhiteboardCanvasProps,
  WhiteboardEdgeItem,
  WhiteboardGraphState,
  WhiteboardNodeItem,
} from "./types";
import {
  WHITEBOARD_NODE_TYPES,
  type WhiteboardFlowNode,
} from "./WhiteboardNodes";

const ZoomLevelBadge = memo(function ZoomLevelBadge() {
  const zoomPct = useViewportStore((s) => Math.round(s.transform[2] * 100));

  return (
    <span
      data-zoom-level-badge
      data-zoom-pct={zoomPct}
      className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-slate-700"
    >
      {zoomPct}%
    </span>
  );
});

function buildFlowEdges(
  edges: WhiteboardEdgeItem[],
  selectedNodeId: string | null
): Edge[] {
  return edges.map((edge) => {
    const isHighlighted =
      selectedNodeId !== null &&
      (edge.source === selectedNodeId || edge.target === selectedNodeId);

    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      type: "smoothstep",
      animated: isHighlighted,
      label: edge.label,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 14,
        height: 14,
        color: isHighlighted ? "#0284c7" : "#475569",
      },
      style: {
        stroke: isHighlighted ? "#0284c7" : "#475569",
        strokeWidth: isHighlighted ? 1.9 : 1.45,
      },
      labelStyle: {
        fill: isHighlighted ? "#0284c7" : "#1e293b",
        fontSize: 11,
        fontWeight: 500,
      },
      labelBgStyle: {
        fill: "#ffffff",
        fillOpacity: 0.94,
        stroke: isHighlighted
          ? "rgba(2, 132, 199, 0.4)"
          : "rgba(15, 23, 42, 0.18)",
        strokeWidth: 1,
      },
      labelBgPadding: [6, 3] as [number, number],
      labelBgBorderRadius: 6,
    };
  });
}

function WhiteboardCanvasInner({
  graph,
  pools,
  selectedNodeId,
  onSelectNode,
  onChangeGraph,
  onDropPool,
  onBranchFromNode,
  onRunPrompt,
  expandedChartNodeId,
  expandedGenUiNodeId,
  onLoadDemoFlow,
  onExportSnapshot,
  focusNodeRequest,
  onEvolveGenUi,
  walletAddress,
  walletProvider,
  onOpenWalletConnect,
  isWatchlisted,
  onToggleWatchlist,
  onSelectRelatedPool,
  onSelectMarketCoin,
  onInspectWalletAddress,
  onOpenInGrid,
}: WhiteboardCanvasProps) {
  const { t } = useLanguage();
  const { fitView, screenToFlowPosition } = useReactFlow<
    WhiteboardFlowNode,
    Edge
  >();
  const nodesInitialized = useNodesInitialized();
  const [isDragOver, setIsDragOver] = useState(false);
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const demoMenuRef = useRef<HTMLDivElement | null>(null);

  const demoFlowItems = useMemo<
    ReadonlyArray<{
      id: DemoFlowId;
      title: string;
      subtitle: string;
    }>
  >(
    () => [
      {
        id: "genui-borrow",
        title: t("Ứng dụng AI động", "Dynamic AI Micro-App"),
        subtitle: t(
          "Vay USDC thế chấp SOL + rải LP + cảnh báo thanh lý",
          "SOL Borrow + LP Carry + Liquidation Solver"
        ),
      },
      {
        id: "rwa-audit",
        title: t("Quét rủi ro RWA Token-2022", "Solana RWA Token-2022 Audit"),
        subtitle: t(
          "Kiểm tra PermanentDelegate trên NVDAx + Rổ vàng PAXG",
          "NVDAx PermanentDelegate X-Ray + PAXG Basket"
        ),
      },
      {
        id: "multi-compare",
        title: t("So sánh đa tài sản What-If", "Multi-Coin What-If Compare"),
        subtitle: t(
          "Thẻ biểu đồ SOL + cbBTC & 2 nhánh LP Hẹp vs Rộng",
          "SOL + cbBTC Chart Cards & Tight vs Wide LP"
        ),
      },
    ],
    [t]
  );

  useEffect(() => {
    if (!demoMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        demoMenuRef.current &&
        !demoMenuRef.current.contains(event.target as globalThis.Node)
      ) {
        setDemoMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDemoMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [demoMenuOpen]);

  // Ephemeral UI state strictly for 60fps dragging & live corner resizing
  const [dragPositions, setDragPositions] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const [liveResizeDims, setLiveResizeDims] = useState<
    Record<string, { width: number; height: number }>
  >({});
  const pendingResizeDimsRef = useRef<
    Record<string, { width: number; height: number }>
  >({});
  const resizeRafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resizeRafRef.current !== null) {
        cancelAnimationFrame(resizeRafRef.current);
      }
    };
  }, []);

  const poolByAddress = useMemo(() => {
    const map = new Map<string, SolanaPool>();
    for (const pool of pools) {
      map.set(pool.address, pool);
    }
    return map;
  }, [pools]);

  const fallbackPool = pools[0] ?? null;

  const handleUpdateNode = useCallback(
    (
      nodeId: string,
      updater: (prev: WhiteboardNodeItem) => WhiteboardNodeItem
    ) => {
      onChangeGraph({
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.id === nodeId ? updater(node) : node
        ),
      });
    },
    [graph, onChangeGraph]
  );

  const handleResizeNode = useCallback(
    (
      nodeId: string,
      rect: { x: number; y: number; width: number; height: number }
    ) => {
      if (resizeRafRef.current !== null) {
        cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
      delete pendingResizeDimsRef.current[nodeId];

      requestAnimationFrame(() => {
        setLiveResizeDims((prev) => {
          if (!(nodeId in prev)) return prev;
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
        setDragPositions((prev) => {
          if (!(nodeId in prev)) return prev;
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
        onChangeGraph({
          ...graph,
          nodes: graph.nodes.map((node) =>
            node.id === nodeId
              ? {
                  ...node,
                  position: { x: rect.x, y: rect.y },
                  width: rect.width,
                  height: rect.height,
                }
              : node
          ),
        });
      });
    },
    [graph, onChangeGraph]
  );

  const handleFocusNode = useCallback(
    (nodeId: string) => {
      requestAnimationFrame(() => {
        fitView({
          nodes: [{ id: nodeId }],
          padding: 0.16,
          minZoom: 0.75,
          maxZoom: 0.75,
          duration: 300,
        });
      });
    },
    [fitView]
  );

  const handleToggleMinimize = useCallback(
    (nodeId: string) => {
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      const currentlyExpanded = Boolean(target.boardExpanded);

      setLiveResizeDims((prev) => {
        if (!(nodeId in prev)) return prev;
        const next = { ...prev };
        delete next[nodeId];
        return next;
      });

      const rawNext: WhiteboardGraphState = {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.id === nodeId
            ? {
                ...node,
                collapsed: false,
                boardExpanded: !currentlyExpanded,
                width: undefined,
                height: undefined,
              }
            : node
        ),
      };
      // Reflow layout cleanly so neighboring cards never overlap an expanded card
      const laidOut = applyDagreLayout(rawNext, "LR");
      setDragPositions({});
      onChangeGraph(laidOut);

      if (!currentlyExpanded) {
        requestAnimationFrame(() => {
          handleFocusNode(nodeId);
        });
      } else if (!laidOut.nodes.some((n) => Boolean(n.boardExpanded))) {
        requestAnimationFrame(() => {
          fitView({ padding: 0.16, maxZoom: 0.92, duration: 160 });
        });
      }
    },
    [graph, onChangeGraph, handleFocusNode, fitView]
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      const nextNodes = graph.nodes.filter((n) => n.id !== nodeId);
      const nextEdges = graph.edges.filter(
        (e) => e.source !== nodeId && e.target !== nodeId
      );
      onChangeGraph({ nodes: nextNodes, edges: nextEdges });
      if (selectedNodeId === nodeId) {
        onSelectNode(null);
      }
    },
    [graph, selectedNodeId, onChangeGraph, onSelectNode]
  );

  const rfNodes = useMemo<WhiteboardFlowNode[]>(() => {
    return graph.nodes.map((item, idx) => {
      const pool =
        (item.poolAddress ? poolByAddress.get(item.poolAddress) : undefined) ??
        fallbackPool;
      const position =
        dragPositions[item.id] ??
        item.position ?? { x: idx * (POOL_ROOT_WIDTH + 96) + 40, y: 40 };
      const dims = liveResizeDims[item.id] ?? getBoardPanelDimensions(item);

      return {
        id: item.id,
        type: "daneonNode",
        position,
        selected: selectedNodeId === item.id,
        zIndex: item.boardExpanded ? 50 : selectedNodeId === item.id ? 20 : 1,
        width: dims.width,
        height: dims.height,
        style: { width: dims.width, height: dims.height },
        data: {
          item,
          pool,
          allPools: pools,
          isSelected: selectedNodeId === item.id,
          canDelete: true,
          onUpdateNode: handleUpdateNode,
          onResizeNode: handleResizeNode,
          onToggleMinimize: handleToggleMinimize,
          onBranch: onBranchFromNode,
          onDelete: handleDeleteNode,
          onSelect: onSelectNode,
          onFocusNode: handleFocusNode,
          onEvolveGenUi,
          onRunPrompt,
          walletAddress,
          walletProvider,
          onOpenWalletConnect,
          isWatchlisted,
          onToggleWatchlist,
          onSelectRelatedPool,
          onSelectMarketCoin,
          onInspectWalletAddress,
          onOpenInGrid,
        },
      };
    });
  }, [
    graph.nodes,
    pools,
    poolByAddress,
    fallbackPool,
    dragPositions,
    liveResizeDims,
    selectedNodeId,
    handleUpdateNode,
    handleResizeNode,
    handleToggleMinimize,
    onBranchFromNode,
    handleDeleteNode,
    onSelectNode,
    handleFocusNode,
    onEvolveGenUi,
    onRunPrompt,
    walletAddress,
    walletProvider,
    onOpenWalletConnect,
    isWatchlisted,
    onToggleWatchlist,
    onSelectRelatedPool,
    onSelectMarketCoin,
    onInspectWalletAddress,
    onOpenInGrid,
  ]);

  const rfEdges = useMemo<Edge[]>(
    () => buildFlowEdges(graph.edges, selectedNodeId),
    [graph.edges, selectedNodeId]
  );

  const topologySignature = useMemo(() => {
    const nodeSig = graph.nodes.map((n) => n.id).join(",");
    const edgeSig = graph.edges.map((e) => `${e.source}>${e.target}`).join(",");
    return `${nodeSig}|${edgeSig}`;
  }, [graph.nodes, graph.edges]);

  const hasAnyPanelOpen = useMemo(
    () => graph.nodes.some((n) => Boolean(n.boardExpanded)),
    [graph.nodes]
  );

  const fitViewOptions = useMemo(
    () =>
      hasAnyPanelOpen
        ? { padding: 0.18, maxZoom: 0.75 }
        : { padding: 0.16, maxZoom: 0.92 },
    [hasAnyPanelOpen]
  );

  // Auto-fit cleanly on initial Board View mount (once React Flow measures nodes)
  // and whenever topology or total node count changes without an active boardExpanded card.
  const hasInitialFitRef = useRef<boolean>(false);
  const prevTopologyRef = useRef<string>("");
  const prevNodeCountRef = useRef<number>(graph.nodes.length);
  useEffect(() => {
    if (!nodesInitialized || graph.nodes.length === 0) return;

    const isInitialMount = !hasInitialFitRef.current;
    const nodeCountChanged = prevNodeCountRef.current !== graph.nodes.length;
    const topologyChanged = prevTopologyRef.current !== topologySignature;

    if (!isInitialMount && !nodeCountChanged && !topologyChanged) return;

    hasInitialFitRef.current = true;
    prevNodeCountRef.current = graph.nodes.length;
    prevTopologyRef.current = topologySignature;

    if (!isInitialMount && hasAnyPanelOpen) return;

    const frame = requestAnimationFrame(() => {
      fitView({
        padding: 0.16,
        maxZoom: hasAnyPanelOpen ? 0.75 : 0.92,
        duration: 160,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    nodesInitialized,
    topologySignature,
    graph.nodes.length,
    hasAnyPanelOpen,
    fitView,
  ]);

  // Seed with current focusNodeRequest.seq on mount so stale Grid-mode focus
  // requests never hijack initial Board View auto-fit when switching Lưới -> Bảng.
  const lastFocusSeqRef = useRef<number>(focusNodeRequest?.seq ?? -1);
  useEffect(() => {
    if (!focusNodeRequest || focusNodeRequest.seq === lastFocusSeqRef.current) {
      return;
    }
    lastFocusSeqRef.current = focusNodeRequest.seq;
    const targetId = focusNodeRequest.nodeId;
    let frame2 = 0;
    const frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        fitView({
          nodes: [{ id: targetId }],
          padding: 0.16,
          minZoom: 0.75,
          maxZoom: 0.75,
          duration: 300,
        });
      });
    });
    return () => {
      cancelAnimationFrame(frame1);
      if (frame2) cancelAnimationFrame(frame2);
    };
  }, [focusNodeRequest, fitView]);

  const activeExpandedId = expandedChartNodeId ?? expandedGenUiNodeId ?? null;
  const prevExpandedRef = useRef<string | null>(activeExpandedId);
  useEffect(() => {
    const wasExpanded = Boolean(prevExpandedRef.current);
    const isNowExpanded = Boolean(activeExpandedId);
    prevExpandedRef.current = activeExpandedId;

    if (wasExpanded && !isNowExpanded && graph.nodes.length > 0) {
      const frame = requestAnimationFrame(() => {
        fitView({ ...fitViewOptions, duration: 280 });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [activeExpandedId, graph.nodes.length, fitViewOptions, fitView]);

  const handleNodesChange: OnNodesChange<WhiteboardFlowNode> = useCallback(
    (changes) => {
      const removedIds = new Set<string>();
      const finalPositions = new Map<string, { x: number; y: number }>();
      const liveDragUpdates: Record<string, { x: number; y: number }> = {};
      const dragEndedIds: string[] = [];
      const resizingUpdates: Record<string, { width: number; height: number }> =
        {};

      for (const change of changes) {
        if (
          change.type === "dimensions" &&
          change.resizing &&
          change.dimensions
        ) {
          resizingUpdates[change.id] = {
            width: Math.round(change.dimensions.width),
            height: Math.round(change.dimensions.height),
          };
        } else if (change.type === "position" && change.position) {
          const rounded = {
            x: Math.round(change.position.x),
            y: Math.round(change.position.y),
          };
          if (change.dragging) {
            liveDragUpdates[change.id] = rounded;
          } else {
            finalPositions.set(change.id, rounded);
            dragEndedIds.push(change.id);
          }
        } else if (change.type === "remove") {
          removedIds.add(change.id);
        }
      }

      if (Object.keys(resizingUpdates).length > 0) {
        Object.assign(pendingResizeDimsRef.current, resizingUpdates);
        if (resizeRafRef.current === null) {
          resizeRafRef.current = requestAnimationFrame(() => {
            resizeRafRef.current = null;
            const batch = pendingResizeDimsRef.current;
            pendingResizeDimsRef.current = {};
            if (Object.keys(batch).length > 0) {
              setLiveResizeDims((prev) => ({ ...prev, ...batch }));
            }
          });
        }
      }

      if (
        Object.keys(liveDragUpdates).length > 0 ||
        dragEndedIds.length > 0
      ) {
        setDragPositions((prev) => {
          const next = { ...prev, ...liveDragUpdates };
          for (const id of dragEndedIds) {
            delete next[id];
          }
          return next;
        });
      }

      if (removedIds.size > 0 || finalPositions.size > 0) {
        const nextNodes = graph.nodes
          .filter((n) => !removedIds.has(n.id))
          .map((n) => {
            const pos = finalPositions.get(n.id);
            return pos ? { ...n, position: pos } : n;
          });
        const nextEdges =
          removedIds.size > 0
            ? graph.edges.filter(
                (e) => !removedIds.has(e.source) && !removedIds.has(e.target)
              )
            : graph.edges;

        onChangeGraph({ nodes: nextNodes, edges: nextEdges });
        if (selectedNodeId && removedIds.has(selectedNodeId)) {
          onSelectNode(null);
        }
      }
    },
    [graph, selectedNodeId, onChangeGraph, onSelectNode]
  );

  const handleEdgesChange: OnEdgesChange<Edge> = useCallback(
    (changes) => {
      const removedEdgeIds = new Set<string>();
      for (const change of changes) {
        if (change.type === "remove") {
          removedEdgeIds.add(change.id);
        }
      }
      if (removedEdgeIds.size > 0) {
        onChangeGraph({
          ...graph,
          edges: graph.edges.filter((e) => !removedEdgeIds.has(e.id)),
        });
      }
    },
    [graph, onChangeGraph]
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (
        !connection.source ||
        !connection.target ||
        connection.source === connection.target
      ) {
        return;
      }
      const exists = graph.edges.some(
        (e) =>
          e.source === connection.source && e.target === connection.target
      );
      if (exists) return;

      const edgeId = createUniqueNodeId(
        `edge_${connection.source}_${connection.target}`,
        graph.edges.map((e) => e.id)
      );

      onChangeGraph({
        ...graph,
        edges: [
          ...graph.edges,
          {
            id: edgeId,
            source: connection.source,
            target: connection.target,
          },
        ],
      });
    },
    [graph, onChangeGraph]
  );

  const handleAutoLayout = useCallback(() => {
    setDragPositions({});
    setLiveResizeDims({});
    const laidOut = applyDagreLayout(graph, "LR");
    onChangeGraph(laidOut);
    requestAnimationFrame(() => {
      fitView({ ...fitViewOptions, duration: 280 });
    });
  }, [graph, fitViewOptions, onChangeGraph, fitView]);

  const handleCompareBranch = useCallback(() => {
    const preferredTarget =
      (selectedNodeId && graph.nodes.some((n) => n.id === selectedNodeId)
        ? selectedNodeId
        : null) ??
      graph.nodes.find((n) => n.kind === "pool-root")?.id ??
      graph.nodes[0]?.id;

    if (preferredTarget) {
      onBranchFromNode(preferredTarget);
    }
  }, [graph.nodes, selectedNodeId, onBranchFromNode]);

  const handleReset = useCallback(() => {
    setDragPositions({});
    setLiveResizeDims({});
    onChangeGraph({ nodes: [], edges: [] });
    onSelectNode(null);
  }, [onChangeGraph, onSelectNode]);

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    const types = Array.from(event.dataTransfer.types || []);
    if (
      types.includes("application/daneon-pool") ||
      types.includes("text/plain")
    ) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setIsDragOver(true);
    }
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (
      !event.currentTarget.contains(
        event.relatedTarget as globalThis.Node | null
      )
    ) {
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsDragOver(false);

      const raw =
        event.dataTransfer.getData("application/daneon-pool") ||
        event.dataTransfer.getData("text/plain");
      if (!raw) return;

      try {
        const parsed = JSON.parse(raw) as Partial<SolanaPool>;
        if (
          !parsed ||
          typeof parsed.address !== "string" ||
          !parsed.baseSymbol
        ) {
          return;
        }
        const flowPos = screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        });
        onDropPool(parsed as SolanaPool, {
          x: Math.round(flowPos.x - POOL_ROOT_WIDTH / 2),
          y: Math.round(flowPos.y - 60),
        });
      } catch {
        // Ignore non-pool drops cleanly
      }
    },
    [screenToFlowPosition, onDropPool]
  );

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relative h-full w-full bg-[var(--whiteboard-bg,#e6eaf0)] transition-colors ${
        isDragOver ? "ring-2 ring-inset ring-sky-500/40" : ""
      }`}
    >
      <ReactFlow<WhiteboardFlowNode, Edge>
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={WHITEBOARD_NODE_TYPES}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        onNodeClick={(_event, node) => onSelectNode(node.id)}
        onPaneClick={() => onSelectNode(null)}
        fitView
        fitViewOptions={fitViewOptions}
        minZoom={0.18}
        maxZoom={1.5}
        className="bg-[var(--whiteboard-bg,#e6eaf0)]"
        deleteKeyCode={["Backspace", "Delete"]}
      >
        <Background
          id="grid-minor"
          variant={BackgroundVariant.Lines}
          color="rgba(0, 0, 0, 0.11)"
          bgColor="#e6eaf0"
          gap={28}
          lineWidth={1}
        />
        <Background
          id="grid-major"
          variant={BackgroundVariant.Lines}
          color="rgba(0, 0, 0, 0.22)"
          bgColor="transparent"
          gap={112}
          lineWidth={1}
        />

        <Controls
          position="bottom-left"
          showInteractive={false}
          className="!mb-4 !ml-4 !overflow-hidden !rounded-[var(--radius-panel)] !border !border-slate-300/80 !bg-white/90 !shadow-sm backdrop-blur-md [&>button]:!border-b [&>button]:!border-slate-300/80 [&>button]:!bg-transparent [&>button]:!text-slate-700 [&>button:hover]:!bg-slate-100 [&>button:hover]:!text-sky-600 [&>button:last-child]:!border-b-0"
        />

        {graph.nodes.length > 0 && (
          <Panel position="top-left" className="!m-3">
            <div className="flex items-center gap-1 rounded-full border border-slate-300/80 bg-white/90 px-2 py-1 text-slate-800 shadow-sm backdrop-blur-md">
              <UiTooltip content={t("Sắp xếp", "Auto-Layout")}>
                <button
                  type="button"
                  onClick={handleAutoLayout}
                  aria-label={t("Sắp xếp", "Auto-Layout")}
                  className="flex h-6 w-6 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 hover:text-sky-600"
                >
                  <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>

              <span className="h-3.5 w-px bg-slate-300/80" />

              <div ref={demoMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setDemoMenuOpen((v) => !v)}
                  aria-expanded={demoMenuOpen}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    demoMenuOpen
                      ? "bg-sky-50 text-sky-600"
                      : "text-slate-800 hover:bg-slate-100 hover:text-slate-950"
                  }`}
                >
                  <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                  {t("Mẫu", "Demos")}
                  <ChevronDown className="h-3 w-3 opacity-80" aria-hidden="true" />
                </button>

                {demoMenuOpen && (
                  <div className="absolute left-0 top-full z-30 mt-2 w-72 rounded-[var(--radius-panel)] border border-slate-300/80 bg-white/95 p-1.5 text-slate-800 shadow-lg backdrop-blur-md">
                    {onLoadDemoFlow && (
                      <div className="flex flex-col gap-0.5">
                        {demoFlowItems.map((flow) => (
                          <button
                            key={flow.id}
                            type="button"
                            onClick={() => {
                              setDemoMenuOpen(false);
                              onLoadDemoFlow(flow.id);
                            }}
                            className="flex flex-col rounded-[var(--radius-control)] border border-transparent px-2.5 py-1.5 text-left transition-colors hover:border-slate-200 hover:bg-slate-100"
                          >
                            <span className="text-xs font-semibold text-slate-900">
                              {flow.title}
                            </span>
                            <span className="mt-0.5 text-[11px] leading-snug text-slate-500">
                              {flow.subtitle}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="my-1.5 h-px bg-slate-200" />

                    <div className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setDemoMenuOpen(false);
                          handleCompareBranch();
                        }}
                        className="flex items-center gap-2 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left text-[11px] font-medium text-sky-600 transition-colors hover:bg-slate-100"
                      >
                        <GitFork className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        {t("+ Tách nhánh so sánh", "+ Compare Branch")}
                      </button>

                      {onExportSnapshot && (
                        <button
                          type="button"
                          onClick={() => {
                            setDemoMenuOpen(false);
                            onExportSnapshot();
                          }}
                          className="flex items-center gap-2 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950"
                        >
                          <Download className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                          {t("Xuất JSON", "Export JSON")}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <span className="h-3.5 w-px bg-slate-300/80" />

              <UiTooltip content={t("Đặt lại", "Reset")}>
                <button
                  type="button"
                  onClick={handleReset}
                  aria-label={t("Đặt lại", "Reset")}
                  className="flex h-6 w-6 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 hover:text-sky-600"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>

              <span className="h-3.5 w-px bg-slate-300/80" />

              <ZoomLevelBadge />
            </div>
          </Panel>
        )}
      </ReactFlow>

      {graph.nodes.length === 0 && !isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-6">
          <p className="rounded-full border border-slate-300/80 bg-white/90 px-4 py-2 text-xs font-medium text-slate-700 shadow-sm backdrop-blur-sm">
            {t(
              "Nhấn ⌘K để mở coin hoặc hỏi AI bên phải.",
              "Press ⌘K to open a coin or ask AI on the right."
            )}
          </p>
        </div>
      )}

      {isDragOver && (
        <div className="pointer-events-none absolute inset-4 flex items-center justify-center rounded-[var(--radius-panel)] border border-dashed border-sky-500/60 bg-sky-50/70">
          <div className="rounded-full border border-sky-200 bg-white/95 px-4 py-1.5 text-xs font-medium text-sky-600 shadow-sm">
            {t(
              "Thả pool Solana để mở thẻ biểu đồ sống trên bảng",
              "Drop Solana pool to spawn live Chart Card on Whiteboard"
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function WhiteboardCanvas(props: WhiteboardCanvasProps) {
  return (
    <ReactFlowProvider>
      <WhiteboardCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

export default WhiteboardCanvas;
