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
import { useLanguage } from "@/lib/i18n";
import type { SolanaPool } from "@/lib/types";
import {
  POOL_ROOT_WIDTH,
  applyDagreLayout,
  createDefaultCustomCalcConfig,
  createUniqueNodeId,
} from "./layout";
import type {
  DemoFlowId,
  WhiteboardCanvasProps,
  WhiteboardEdgeItem,
  WhiteboardGraphState,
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
      className="inline-flex items-center rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10.5px] font-medium tabular-nums text-zinc-300"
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
        color: isHighlighted ? "#38bdf8" : "#475569",
      },
      style: {
        stroke: isHighlighted ? "#38bdf8" : "#334155",
        strokeWidth: isHighlighted ? 1.8 : 1.35,
      },
      labelStyle: {
        fill: isHighlighted ? "#e0f2fe" : "#94a3b8",
        fontSize: 10,
        fontWeight: 500,
      },
      labelBgStyle: {
        fill: "#12141c",
        fillOpacity: 0.92,
        stroke: "rgba(255,255,255,0.08)",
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
  expandedChartNodeId,
  onExpandChartNode,
  expandedGenUiNodeId,
  onExpandGenUiNode,
  onLoadDemoFlow,
  onExportSnapshot,
  onToggleExpandNode,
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
}: WhiteboardCanvasProps) {
  const { t } = useLanguage();
  const { fitView, screenToFlowPosition } = useReactFlow<WhiteboardFlowNode, Edge>();
  const [isDragOver, setIsDragOver] = useState(false);
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const demoMenuRef = useRef<HTMLDivElement | null>(null);

  const demoFlowItems = useMemo<
    ReadonlyArray<{
      id: DemoFlowId;
      title: string;
      subtitle: string;
      accent: string;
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
        accent: "text-violet-300",
      },
      {
        id: "rwa-audit",
        title: t("Quét rủi ro RWA Token-2022", "Solana RWA Token-2022 Audit"),
        subtitle: t(
          "Kiểm tra PermanentDelegate trên NVDAx + Rổ vàng PAXG",
          "NVDAx PermanentDelegate X-Ray + PAXG Basket"
        ),
        accent: "text-amber-300",
      },
      {
        id: "multi-compare",
        title: t("So sánh đa tài sản What-If", "Multi-Coin What-If Compare"),
        subtitle: t(
          "Thẻ biểu đồ SOL + cbBTC & 2 nhánh LP Hẹp vs Rộng",
          "SOL + cbBTC Chart Cards & Tight vs Wide LP"
        ),
        accent: "text-sky-300",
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

  // Ephemeral UI state strictly for 60fps dragging & React Flow v13 measured dimensions
  const [dragPositions, setDragPositions] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const [measuredSizes, setMeasuredSizes] = useState<
    Record<string, { width: number; height: number }>
  >({});

  const poolByAddress = useMemo(() => {
    const map = new Map<string, SolanaPool>();
    for (const pool of pools) {
      map.set(pool.address, pool);
    }
    return map;
  }, [pools]);

  const fallbackPool = pools[0] ?? null;

  const clearNodeMeasured = useCallback((nodeId: string) => {
    setMeasuredSizes((prev) => {
      const prefix = `${nodeId}:`;
      let changed = false;
      const copy = { ...prev };
      for (const key of Object.keys(copy)) {
        if (key === nodeId || key.startsWith(prefix)) {
          delete copy[key];
          changed = true;
        }
      }
      return changed ? copy : prev;
    });
  }, []);

  const handleToggleCollapse = useCallback(
    (nodeId: string) => {
      const next: WhiteboardGraphState = {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.id === nodeId
            ? { ...node, collapsed: !node.collapsed, expanded: false }
            : node
        ),
      };
      clearNodeMeasured(nodeId);
      onChangeGraph(next);
    },
    [graph, onChangeGraph, clearNodeMeasured]
  );

  const handleToggleExpand = useCallback(
    (nodeId: string) => {
      clearNodeMeasured(nodeId);
      setDragPositions({});
      if (onToggleExpandNode) {
        onToggleExpandNode(nodeId);
        return;
      }
      // Graceful fallback if parent didn't pass onToggleExpandNode
      const next = applyDagreLayout(
        {
          ...graph,
          nodes: graph.nodes.map((node) =>
            node.id === nodeId
              ? { ...node, expanded: !node.expanded, collapsed: false }
              : node
          ),
        },
        "LR"
      );
      onChangeGraph(next);
    },
    [clearNodeMeasured, onToggleExpandNode, graph, onChangeGraph]
  );

  const handleFocusNode = useCallback(
    (nodeId: string) => {
      requestAnimationFrame(() => {
        fitView({
          nodes: [{ id: nodeId }],
          padding: 0.22,
          maxZoom: 0.72,
          duration: 320,
        });
      });
    },
    [fitView]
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

  const handleUpdateCustomCalc = useCallback(
    (nodeId: string, key: "varA" | "varB" | "varC", value: number) => {
      const next: WhiteboardGraphState = {
        ...graph,
        nodes: graph.nodes.map((node) => {
          if (node.id !== nodeId) return node;
          const pool =
            (node.poolAddress
              ? poolByAddress.get(node.poolAddress)
              : undefined) ?? fallbackPool;
          const baseConfig =
            node.customCalc ??
            createDefaultCustomCalcConfig("goal-seek-lp", pool);
          return {
            ...node,
            customCalc: {
              ...baseConfig,
              values: {
                ...(baseConfig.values ?? {}),
                [key]: value,
              },
            },
          };
        }),
      };
      onChangeGraph(next);
    },
    [graph, poolByAddress, fallbackPool, onChangeGraph]
  );

  const handleUpdateGenUiValue = useCallback(
    (nodeId: string, key: string, value: number) => {
      const next: WhiteboardGraphState = {
        ...graph,
        nodes: graph.nodes.map((node) => {
          if (node.id !== nodeId) return node;
          return {
            ...node,
            genUiValues: {
              ...(node.genUiValues ?? {}),
              [key]: value,
            },
          };
        }),
      };
      onChangeGraph(next);
    },
    [graph, onChangeGraph]
  );

  const handleResetGenUiValues = useCallback(
    (nodeId: string) => {
      const next: WhiteboardGraphState = {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.id === nodeId ? { ...node, genUiValues: {} } : node
        ),
      };
      onChangeGraph(next);
    },
    [graph, onChangeGraph]
  );

  const rfNodes = useMemo<WhiteboardFlowNode[]>(() => {
    return graph.nodes.map((item, idx) => {
      const pool =
        (item.poolAddress ? poolByAddress.get(item.poolAddress) : undefined) ??
        fallbackPool;
      const position =
        dragPositions[item.id] ??
        item.position ?? { x: idx * (POOL_ROOT_WIDTH + 96) + 40, y: 40 };
      const sizeKey = `${item.id}:${item.collapsed ? "c" : item.expanded ? "e" : "n"}`;
      const measured = measuredSizes[sizeKey];
      const watchlisted = pool ? Boolean(isWatchlisted?.(pool.address)) : false;

      return {
        id: item.id,
        type: "daneonNode",
        position,
        selected: selectedNodeId === item.id,
        ...(measured ? { measured } : {}),
        data: {
          item,
          pool,
          isSelected: selectedNodeId === item.id,
          canDelete: true,
          onToggleCollapse: handleToggleCollapse,
          onBranch: onBranchFromNode,
          onDelete: handleDeleteNode,
          onSelect: onSelectNode,
          onToggleExpand: handleToggleExpand,
          onFocusNode: handleFocusNode,
          onEvolveGenUi,
          onExpandChart: onExpandChartNode,
          onExpandGenUi: onExpandGenUiNode,
          onUpdateCustomCalc: handleUpdateCustomCalc,
          onUpdateGenUiValue: handleUpdateGenUiValue,
          onResetGenUiValues: handleResetGenUiValues,
          walletAddress,
          walletProvider,
          onOpenWalletConnect,
          isWatchlisted: watchlisted,
          onToggleWatchlist,
          onSelectRelatedPool,
          onSelectMarketCoin,
          onInspectWalletAddress,
        },
      };
    });
  }, [
    graph.nodes,
    poolByAddress,
    fallbackPool,
    dragPositions,
    measuredSizes,
    selectedNodeId,
    isWatchlisted,
    handleToggleCollapse,
    onBranchFromNode,
    handleDeleteNode,
    onSelectNode,
    handleToggleExpand,
    handleFocusNode,
    onEvolveGenUi,
    onExpandChartNode,
    onExpandGenUiNode,
    handleUpdateCustomCalc,
    handleUpdateGenUiValue,
    handleResetGenUiValues,
    walletAddress,
    walletProvider,
    onOpenWalletConnect,
    onToggleWatchlist,
    onSelectRelatedPool,
    onSelectMarketCoin,
    onInspectWalletAddress,
  ]);

  const rfEdges = useMemo<Edge[]>(
    () => buildFlowEdges(graph.edges, selectedNodeId),
    [graph.edges, selectedNodeId]
  );

  // Smooth auto-fit when topology changes (new AI plan, branch added, new chart card)
  const topologySignature = useMemo(() => {
    const nodeSig = graph.nodes.map((n) => n.id).join(",");
    const edgeSig = graph.edges.map((e) => `${e.source}>${e.target}`).join(",");
    return `${nodeSig}|${edgeSig}`;
  }, [graph.nodes, graph.edges]);

  const hasAnyExpandedNode = useMemo(
    () => graph.nodes.some((n) => Boolean(n.expanded) && !n.collapsed),
    [graph.nodes]
  );

  const fitViewOptions = useMemo(
    () =>
      hasAnyExpandedNode
        ? { padding: 0.22, maxZoom: 0.72 }
        : graph.nodes.length >= 2
          ? { padding: 0.28, maxZoom: 0.9 }
          : { padding: 0.24, maxZoom: 1 },
    [hasAnyExpandedNode, graph.nodes.length]
  );

  const prevTopologyRef = useRef<string>("");
  useEffect(() => {
    if (prevTopologyRef.current !== topologySignature) {
      prevTopologyRef.current = topologySignature;
      if (graph.nodes.length > 0) {
        const frame = requestAnimationFrame(() => {
          fitView(
            hasAnyExpandedNode
              ? { padding: 0.22, maxZoom: 0.72, duration: 280 }
              : graph.nodes.length >= 2
                ? { padding: 0.28, maxZoom: 0.9, duration: 280 }
                : { padding: 0.24, maxZoom: 1, duration: 280 }
          );
        });
        return () => cancelAnimationFrame(frame);
      }
    }
  }, [topologySignature, graph.nodes.length, hasAnyExpandedNode, fitView]);

  // Smoothly frame a specific node at ~70% Whiteboard viewport whenever focusNodeRequest updates (Expand or Focus)
  const lastFocusSeqRef = useRef<number>(-1);
  useEffect(() => {
    if (!focusNodeRequest || focusNodeRequest.seq === lastFocusSeqRef.current) {
      return;
    }
    lastFocusSeqRef.current = focusNodeRequest.seq;
    const targetId = focusNodeRequest.nodeId;
    // Wait 2 animation frames so React Flow measures expanded 1280x680 artboard before framing
    let frame2 = 0;
    const frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        fitView({
          nodes: [{ id: targetId }],
          padding: 0.22,
          maxZoom: 0.72,
          duration: 320,
        });
      });
    });
    return () => {
      cancelAnimationFrame(frame1);
      if (frame2) cancelAnimationFrame(frame2);
    };
  }, [focusNodeRequest, fitView]);

  // Legacy overlay shrink fitView compatibility
  const activeExpandedId = expandedChartNodeId ?? expandedGenUiNodeId ?? null;
  const prevExpandedRef = useRef<string | null>(activeExpandedId);
  useEffect(() => {
    const wasExpanded = Boolean(prevExpandedRef.current);
    const isNowExpanded = Boolean(activeExpandedId);
    prevExpandedRef.current = activeExpandedId;

    if (wasExpanded && !isNowExpanded && graph.nodes.length > 0) {
      const frame = requestAnimationFrame(() => {
        fitView(
          graph.nodes.length >= 2
            ? { padding: 0.28, maxZoom: 0.9, duration: 280 }
            : { padding: 0.24, maxZoom: 1, duration: 320 }
        );
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [activeExpandedId, graph.nodes.length, fitView]);

  const handleNodesChange: OnNodesChange<WhiteboardFlowNode> = useCallback(
    (changes) => {
      const removedIds = new Set<string>();
      const finalPositions = new Map<string, { x: number; y: number }>();
      const liveDragUpdates: Record<string, { x: number; y: number }> = {};
      const dragEndedIds: string[] = [];
      const dimUpdates: Record<string, { width: number; height: number }> = {};

      for (const change of changes) {
        if (change.type === "dimensions" && change.dimensions) {
          dimUpdates[change.id] = {
            width: change.dimensions.width,
            height: change.dimensions.height,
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

      if (Object.keys(dimUpdates).length > 0) {
        const modeById = new Map<string, string>();
        for (const n of graph.nodes) {
          modeById.set(n.id, n.collapsed ? "c" : n.expanded ? "e" : "n");
        }
        setMeasuredSizes((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [id, dims] of Object.entries(dimUpdates)) {
            const key = `${id}:${modeById.get(id) ?? "n"}`;
            const cur = prev[key];
            if (!cur || cur.width !== dims.width || cur.height !== dims.height) {
              next[key] = dims;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }

      if (Object.keys(liveDragUpdates).length > 0 || dragEndedIds.length > 0) {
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
    const laidOut = applyDagreLayout(graph, "LR");
    onChangeGraph(laidOut);
    requestAnimationFrame(() => {
      fitView(
        hasAnyExpandedNode
          ? { padding: 0.22, maxZoom: 0.72, duration: 280 }
          : laidOut.nodes.length >= 2
            ? { padding: 0.28, maxZoom: 0.9, duration: 280 }
            : { padding: 0.24, maxZoom: 1, duration: 280 }
      );
    });
  }, [graph, hasAnyExpandedNode, onChangeGraph, fitView]);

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
    setMeasuredSizes({});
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
        if (!parsed || typeof parsed.address !== "string" || !parsed.baseSymbol) {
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
      className={`relative h-full w-full bg-[#090a0f] transition-colors ${
        isDragOver
          ? "ring-1 ring-inset ring-sky-400/50 bg-sky-500/[0.02]"
          : ""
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
        className="dark bg-[#090a0f]"
        deleteKeyCode={["Backspace", "Delete"]}
      >
        <Background
          variant={BackgroundVariant.Dots}
          color="#222634"
          gap={20}
          size={1.25}
        />

        <Controls
          position="bottom-left"
          showInteractive={false}
          className="!mb-4 !ml-4 !overflow-hidden !rounded-xl !border !border-white/[0.08] !bg-[#12141c]/95 !shadow-xl [&>button]:!border-b [&>button]:!border-white/[0.06] [&>button]:!bg-transparent [&>button]:!text-zinc-300 [&>button:hover]:!bg-white/[0.06] [&>button:hover]:!text-zinc-100 [&>button:last-child]:!border-b-0"
        />

        {/* Quiet Minimalist Top-Left Floating Pill Toolbar */}
        {graph.nodes.length > 0 && (
          <Panel position="top-left" className="!m-3">
            <div className="flex items-center gap-0.5 rounded-2xl border border-white/[0.08] bg-[#12141c]/92 px-1.5 py-1 shadow-xl backdrop-blur-md">
              <button
                type="button"
                onClick={handleAutoLayout}
                title={t("Sắp xếp", "Auto-Layout")}
                aria-label={t("Sắp xếp", "Auto-Layout")}
                className="flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>

              <span className="h-3.5 w-px bg-white/[0.08]" />

              <div ref={demoMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setDemoMenuOpen((v) => !v)}
                  aria-expanded={demoMenuOpen}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    demoMenuOpen
                      ? "bg-violet-500/18 text-violet-200"
                      : "text-violet-300 hover:bg-violet-500/12 hover:text-violet-200"
                  }`}
                >
                  <Play className="h-2.5 w-2.5 fill-current" />
                  {t("Mẫu", "Demos")}
                  <ChevronDown className="h-3 w-3 opacity-80" />
                </button>

                {demoMenuOpen && (
                  <div className="absolute left-0 top-full z-30 mt-2 w-68 rounded-xl border border-white/[0.1] bg-[#11131c]/98 p-1.5 shadow-2xl backdrop-blur-md">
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
                            className="flex flex-col rounded-lg border border-transparent px-2.5 py-1.5 text-left transition-colors hover:border-white/[0.08] hover:bg-white/[0.05]"
                          >
                            <span
                              className={`text-[11px] font-semibold ${flow.accent}`}
                            >
                              {flow.title}
                            </span>
                            <span className="mt-0.5 text-[10px] leading-snug text-zinc-400">
                              {flow.subtitle}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="my-1.5 h-px bg-white/[0.07]" />

                    <div className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setDemoMenuOpen(false);
                          handleCompareBranch();
                        }}
                        className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-sky-300 transition-colors hover:bg-sky-500/10 hover:text-sky-200"
                      >
                        <GitFork className="h-3.5 w-3.5 shrink-0" />
                        {t("+ Tách nhánh so sánh", "+ Compare Branch")}
                      </button>

                      {onExportSnapshot && (
                        <button
                          type="button"
                          onClick={() => {
                            setDemoMenuOpen(false);
                            onExportSnapshot();
                          }}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-white"
                        >
                          <Download className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          {t("Xuất JSON", "Export JSON")}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <span className="h-3.5 w-px bg-white/[0.08]" />

              <button
                type="button"
                onClick={handleReset}
                title={t("Đặt lại", "Reset")}
                aria-label={t("Đặt lại", "Reset")}
                className="flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-200"
              >
                <RotateCcw className="h-3 w-3" />
              </button>

              <span className="h-3.5 w-px bg-white/[0.08]" />

              <ZoomLevelBadge />
            </div>
          </Panel>
        )}
      </ReactFlow>

      {/* Quiet Single-Line Empty State */}
      {graph.nodes.length === 0 && !isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-6">
          <p className="rounded-full border border-white/[0.07] bg-[#11131b]/85 px-4 py-2 text-xs text-zinc-400 backdrop-blur-sm">
            {t(
              "Nhấn ⌘K để mở coin hoặc hỏi AI bên phải.",
              "Press ⌘K to open a coin or ask AI on the right."
            )}
          </p>
        </div>
      )}

      {/* Subtle drag-and-drop overlay indicator */}
      {isDragOver && (
        <div className="pointer-events-none absolute inset-4 flex items-center justify-center rounded-2xl border border-dashed border-sky-400/50 bg-sky-500/[0.04]">
          <div className="rounded-full border border-sky-400/35 bg-[#12141c]/95 px-4 py-1.5 text-xs font-medium text-sky-300 shadow-lg">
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
