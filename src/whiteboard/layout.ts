import { graphlib, layout as dagreLayout } from "@dagrejs/dagre";
import type {
  WhiteboardEdgeItem,
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
  WhiteboardNodeParams,
} from "./types";

export const NODE_WIDTH = 380;
export const NODE_HEIGHT = 248;
export const POOL_ROOT_WIDTH = 420;
export const POOL_ROOT_HEIGHT = 272;
export const CUSTOM_CALC_WIDTH = 292;
export const CUSTOM_CALC_HEIGHT = 248;
export const GENUI_APP_WIDTH = 420;
export const GENUI_APP_HEIGHT = 286;

export const DEFAULT_NODE_PARAMS: WhiteboardNodeParams = {
  capitalUsd: 5000,
  rangeMinPct: -15,
  rangeMaxPct: 20,
  shockPct: -20,
  hedgeShiftPct: 25,
  goldWeightPct: 30,
  usdcWeightPct: 20,
  horizonDays: 30,
};

export const NODE_KIND_META: Record<
  WhiteboardNodeKind,
  {
    defaultWidth: number;
    defaultHeight: number;
    shortLabel: string;
    defaultTitle: string;
    idPrefix: string;
    accent?: "sky" | "amber" | "cyan" | "emerald" | "rose";
    description: string;
  }
> = {
  "pool-root": {
    defaultWidth: POOL_ROOT_WIDTH,
    defaultHeight: POOL_ROOT_HEIGHT,
    shortLabel: "Chart Card",
    defaultTitle: "Solana Pool Chart",
    idPrefix: "node_pool",
    accent: "sky",
    description: "Live CoinGecko Pro mini-chart card with full-screen expand",
  },
  "safety-xray": {
    defaultWidth: NODE_WIDTH,
    defaultHeight: NODE_HEIGHT,
    shortLabel: "Safety X-Ray",
    defaultTitle: "On-Chain Safety X-Ray",
    idPrefix: "node_safety",
    accent: "amber",
    description: "SPL / Token-2022 authorities, holders & whale tape",
  },
  "jupiter-routing": {
    defaultWidth: NODE_WIDTH,
    defaultHeight: NODE_HEIGHT,
    shortLabel: "Jupiter Route",
    defaultTitle: "Jupiter Slippage & Route",
    idPrefix: "node_jupiter",
    accent: "cyan",
    description: "Multi-hop Jupiter quote vs single-pool depth curve",
  },
  "clmm-monte-carlo": {
    defaultWidth: NODE_WIDTH,
    defaultHeight: NODE_HEIGHT,
    shortLabel: "CLMM Lab",
    defaultTitle: "CLMM Monte Carlo Lab",
    idPrefix: "node_clmm",
    accent: "emerald",
    description: "Concentrated liquidity range, APR, IL & 1,000-path fan",
  },
  "rwa-basket": {
    defaultWidth: NODE_WIDTH,
    defaultHeight: NODE_HEIGHT,
    shortLabel: "RWA Basket",
    defaultTitle: "RWA & Gold Basket",
    idPrefix: "node_rwa",
    accent: "amber",
    description: "Multi-asset 90d correlation, VaR/CVaR & Gold hedge",
  },
  "stress-hedge": {
    defaultWidth: NODE_WIDTH,
    defaultHeight: NODE_HEIGHT,
    shortLabel: "Stress Shield",
    defaultTitle: "Crash Shockwave & Shield",
    idPrefix: "node_stress",
    accent: "rose",
    description: "SOL crash domino impact & PAXG/USDC hedge shield",
  },
  "custom-calc": {
    defaultWidth: CUSTOM_CALC_WIDTH,
    defaultHeight: CUSTOM_CALC_HEIGHT,
    shortLabel: "Custom Calc",
    defaultTitle: "Bespoke Quant Calculator",
    idPrefix: "node_calc",
    accent: "cyan",
    description: "AI-synthesized Goal-Seek, Recovery & RWA Spread calculator",
  },
  "genui-app": {
    defaultWidth: GENUI_APP_WIDTH,
    defaultHeight: GENUI_APP_HEIGHT,
    shortLabel: "Simulation",
    defaultTitle: "Simulation",
    idPrefix: "node_genui",
    accent: "sky",
    description: "Interactive calculator, formula engine, tables & charts",
  },
  "whale-catalyst": {
    defaultWidth: POOL_ROOT_WIDTH,
    defaultHeight: POOL_ROOT_HEIGHT,
    shortLabel: "Whale & Catalyst",
    defaultTitle: "Cá voi & Nến đột biến",
    idPrefix: "node_whale",
    accent: "emerald",
    description: "Synchronized candle spikes, catalyst timeline & Top-3 net-accumulating whale wallets",
  },
  "multi-compare": {
    defaultWidth: POOL_ROOT_WIDTH,
    defaultHeight: POOL_ROOT_HEIGHT,
    shortLabel: "Multi-Compare",
    defaultTitle: "So sánh đa token",
    idPrefix: "node_compare",
    accent: "cyan",
    description: "3 live candlestick charts side-by-side + sortable RSI-14, liquidity & provenance matrix",
  },
  "new-tab": {
    defaultWidth: NODE_WIDTH,
    defaultHeight: NODE_HEIGHT,
    shortLabel: "Tab mới",
    defaultTitle: "Tab mới",
    idPrefix: "node_newtab",
    accent: "sky",
    description: "Arc/Raycast minimalist launcher for Solana charts, slash commands & simulations",
  },
  portfolio: {
    defaultWidth: NODE_WIDTH,
    defaultHeight: NODE_HEIGHT,
    shortLabel: "Danh mục",
    defaultTitle: "Danh mục",
    idPrefix: "node_portfolio",
    accent: "emerald",
    description: "Visual Solana portfolio allocation, live positions PnL, order history & Rebalance",
  },
  "execution-flow": {
    defaultWidth: GENUI_APP_WIDTH,
    defaultHeight: NODE_HEIGHT,
    shortLabel: "Execution Flow",
    defaultTitle: "Luồng thực thi",
    idPrefix: "node_flow",
    accent: "emerald",
    description: "Multi-protocol Solana Mainnet simulation & execution pipeline (Jupiter, Orca, Raydium, Meteora, Kamino, Jito)",
  },
};

export function getNodeDimensions(node: Pick<WhiteboardNodeItem, "kind" | "collapsed">) {
  const meta = NODE_KIND_META[node.kind];
  return { width: meta.defaultWidth, height: node.collapsed ? 72 : meta.defaultHeight };
}

const UAX31_STRICT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Ensures any node or edge identifier is a valid UAX #31 ASCII identifier
 * (letters, digits, underscores only, never starting with a digit).
 */
export function sanitizeNodeId(raw: string, fallbackPrefix = "node"): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!cleaned) {
    return `${fallbackPrefix}_1`;
  }
  const prefixed = /^[0-9]/.test(cleaned) ? `${fallbackPrefix}_${cleaned}` : cleaned;
  return UAX31_STRICT_RE.test(prefixed) ? prefixed : `${fallbackPrefix}_1`;
}

export function isValidUax31Id(id: string): boolean {
  return UAX31_STRICT_RE.test(id);
}

export function createUniqueNodeId(
  prefix: string,
  existingIds: Iterable<string>
): string {
  const safePrefix = sanitizeNodeId(prefix, "node");
  const used = new Set(existingIds);
  let idx = 1;
  while (used.has(`${safePrefix}_${idx}`)) {
    idx += 1;
  }
  return `${safePrefix}_${idx}`;
}

export function normalizeNodeParams(
  partial?: Partial<WhiteboardNodeParams>
): WhiteboardNodeParams {
  const merged = { ...DEFAULT_NODE_PARAMS, ...(partial ?? {}) };
  const clamp = (val: number, min: number, max: number, fallback: number) =>
    Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback;

  const rangeMinPct = clamp(merged.rangeMinPct, -75, -1, DEFAULT_NODE_PARAMS.rangeMinPct);
  const rangeMaxPct = clamp(merged.rangeMaxPct, 1, 150, DEFAULT_NODE_PARAMS.rangeMaxPct);

  return {
    capitalUsd: Math.round(clamp(merged.capitalUsd, 50, 1_000_000, DEFAULT_NODE_PARAMS.capitalUsd)),
    rangeMinPct,
    rangeMaxPct,
    shockPct: clamp(merged.shockPct, -60, 60, DEFAULT_NODE_PARAMS.shockPct),
    hedgeShiftPct: Math.round(clamp(merged.hedgeShiftPct, 0, 80, DEFAULT_NODE_PARAMS.hedgeShiftPct)),
    goldWeightPct: Math.round(clamp(merged.goldWeightPct, 0, 70, DEFAULT_NODE_PARAMS.goldWeightPct)),
    usdcWeightPct: Math.round(clamp(merged.usdcWeightPct, 0, 70, DEFAULT_NODE_PARAMS.usdcWeightPct)),
    horizonDays: Math.round(clamp(merged.horizonDays, 7, 180, DEFAULT_NODE_PARAMS.horizonDays)),
  };
}

/**
 * Computes crisp non-overlapping DAG positions using @dagrejs/dagre.
 */
export function applyDagreLayout(
  graph: WhiteboardGraphState,
  direction: "LR" | "TB" = "LR"
): WhiteboardGraphState {
  if (graph.nodes.length === 0) {
    return { nodes: [], edges: [] };
  }

  const g = new graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "LR" ? 56 : 72,
    ranksep: direction === "LR" ? 96 : 84,
    marginx: 40,
    marginy: 40,
  });

  const nodeIds = new Set<string>();
  const dimsById = new Map<string, { width: number; height: number }>();

  for (const node of graph.nodes) {
    const dims = getNodeDimensions(node);
    nodeIds.add(node.id);
    dimsById.set(node.id, dims);
    g.setNode(node.id, dims);
  }

  const validEdges: WhiteboardEdgeItem[] = [];
  const seenEdgeKeys = new Set<string>();
  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) continue;
    if (edge.source === edge.target) continue;
    const key = `${edge.source}->${edge.target}`;
    if (seenEdgeKeys.has(key)) continue;
    seenEdgeKeys.add(key);
    validEdges.push(edge);
    g.setEdge(edge.source, edge.target);
  }

  dagreLayout(g);

  const positionedNodes: WhiteboardNodeItem[] = graph.nodes.map((node, idx) => {
    const layoutNode = g.node(node.id) as { x?: number; y?: number } | undefined;
    const dims = dimsById.get(node.id) ?? getNodeDimensions(node);

    const x =
      layoutNode && Number.isFinite(layoutNode.x)
        ? Math.round((layoutNode.x as number) - dims.width / 2)
        : idx * (POOL_ROOT_WIDTH + 96);
    const y =
      layoutNode && Number.isFinite(layoutNode.y)
        ? Math.round((layoutNode.y as number) - dims.height / 2)
        : 40;

    return {
      ...node,
      position: { x, y },
    };
  });

  return {
    nodes: positionedNodes,
    edges: validEdges,
  };
}
