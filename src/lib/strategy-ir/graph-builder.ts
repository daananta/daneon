import { buildGenUiMarketContext, evaluateGenUiApp, type GenUiAppSpec } from "@/lib/genui-engine";
import { applyDagreLayout, createUniqueNodeId, normalizeNodeParams } from "@/whiteboard/layout";
import type {
  WhiteboardEdgeItem,
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeParams,
} from "@/whiteboard/types";
import type { SolanaPool } from "@/lib/types";
import { isGoldRwaAsset } from "./validator";

const MEME_SYMBOLS = new Set([
  "BONK", "WIF", "POPCAT", "PENGU", "FARTCOIN", "TRUMP",
  "BOME", "MEW", "PNUT", "AI16Z", "GOAT", "PIPPIN",
]);

export function inferPresetForAsset(symbol?: string | null): "rwa" | "meme" | "top-solana" {
  const clean = symbol?.trim().toUpperCase();
  if (!clean) return "top-solana";
  if (isGoldRwaAsset(clean) || clean.endsWith("X")) return "rwa";
  if (MEME_SYMBOLS.has(clean)) return "meme";
  return "top-solana";
}

export function extractDefaultGenUiValues(spec: GenUiAppSpec): Record<string, number> {
  const values: Record<string, number> = {};
  for (const inp of spec.inputs) {
    values[inp.key] = inp.defaultValue;
  }
  return values;
}

export function mergePreservedGenUiValues(
  nextSpec: GenUiAppSpec,
  prevValues?: Record<string, number>,
): Record<string, number> {
  const out = extractDefaultGenUiValues(nextSpec);
  if (!prevValues) return out;
  for (const inp of nextSpec.inputs) {
    const prev = prevValues[inp.key];
    if (typeof prev === "number" && Number.isFinite(prev)) {
      out[inp.key] = Math.min(Math.max(prev, inp.min), inp.max);
    }
  }
  return out;
}

export function appendNodeToGraph(params: {
  currentGraph: WhiteboardGraphState;
  poolAddress: string;
  pool: SolanaPool | null;
  nodeKind: "genui-app" | "multi-compare" | "whale-catalyst";
  title: string;
  edgeLabel: string;
  nodeParams?: Partial<WhiteboardNodeParams>;
  genUiApp?: GenUiAppSpec;
  compareConfig?: WhiteboardNodeItem["compareConfig"];
  whaleConfig?: WhiteboardNodeItem["whaleConfig"];
  dedupeTitlePattern?: (n: WhiteboardNodeItem) => boolean;
}): {
  action: "replace" | "tail_chain";
  nextGraph: WhiteboardGraphState;
  newlyAddedNodeIds: string[];
} {
  const {
    currentGraph,
    poolAddress,
    pool,
    nodeKind,
    title,
    edgeLabel,
    nodeParams,
    genUiApp,
    compareConfig,
    whaleConfig,
    dedupeTitlePattern,
  } = params;

  const baseNodes = dedupeTitlePattern
    ? currentGraph.nodes.filter((n) => !dedupeTitlePattern(n))
    : [...currentGraph.nodes];
  const keptIds = new Set(baseNodes.map((n) => n.id));
  const baseEdges = currentGraph.edges.filter(
    (e) => keptIds.has(e.source) && keptIds.has(e.target),
  );

  const usedNodeIds = new Set(baseNodes.map((n) => n.id));
  for (const n of currentGraph.nodes) {
    if (n.executionFlowConfig?.sourceGenUiNodeId) {
      usedNodeIds.add(n.executionFlowConfig.sourceGenUiNodeId);
    }
  }
  const usedEdgeIds = new Set(baseEdges.map((e) => e.id));
  const normalizedParams = normalizeNodeParams(nodeParams);
  const action: "replace" | "tail_chain" = baseNodes.length === 0 ? "replace" : "tail_chain";

  const nodes: WhiteboardNodeItem[] = [...baseNodes];
  const edges: WhiteboardEdgeItem[] = [...baseEdges];
  const newlyAddedNodeIds: string[] = [];

  let parentId: string | null =
    baseNodes.length > 0 ? baseNodes[baseNodes.length - 1].id : null;

  if (action === "replace" && poolAddress) {
    const rootId = createUniqueNodeId("pool-root", usedNodeIds);
    usedNodeIds.add(rootId);
    const sym = pool?.baseSymbol ?? "SOL";
    const qSym = pool?.quoteSymbol ?? "USDC";
    nodes.push({
      id: rootId,
      kind: "pool-root",
      title: `${sym}/${qSym} Chart`,
      poolAddress,
      collapsed: false,
      params: normalizedParams,
    });
    newlyAddedNodeIds.push(rootId);
    parentId = rootId;
  }

  const newId = createUniqueNodeId(nodeKind, usedNodeIds);
  usedNodeIds.add(newId);

  let agentReasoning = title;
  if (genUiApp) {
    const ev = evaluateGenUiApp(genUiApp, undefined, buildGenUiMarketContext(pool));
    agentReasoning = ev.primaryPill
      ? `${ev.primaryPill.label} ${ev.primaryPill.value} · ${genUiApp.inputs.length} controls`
      : `${genUiApp.badge} · ${genUiApp.inputs.length} inputs · ${genUiApp.widgets.length} widgets`;
  }

  const stampedSpec = genUiApp
    ? { ...genUiApp, specId: genUiApp.specId ?? `ir_${Date.now().toString(36)}_${newId}` }
    : undefined;

  nodes.push({
    id: newId,
    kind: nodeKind,
    title,
    agentReasoning,
    poolAddress,
    collapsed: false,
    expanded: true,
    params: normalizedParams,
    ...(stampedSpec
      ? { genUiApp: stampedSpec, genUiValues: extractDefaultGenUiValues(stampedSpec) }
      : {}),
    ...(compareConfig ? { compareConfig } : {}),
    ...(whaleConfig ? { whaleConfig } : {}),
  });
  newlyAddedNodeIds.push(newId);

  if (parentId) {
    let edgeId = `e_${parentId}_${newId}`;
    let seq = 2;
    while (usedEdgeIds.has(edgeId)) edgeId = `e_${parentId}_${newId}_${seq++}`;
    usedEdgeIds.add(edgeId);
    edges.push({
      id: edgeId,
      source: parentId,
      target: newId,
      label: edgeLabel,
    });
  }

  const nextGraph = applyDagreLayout({ nodes, edges }, "LR");
  return { action, nextGraph, newlyAddedNodeIds };
}

export function buildFollowUpPromptsForIR(
  symbol: string,
  capitalDisplay: string,
  isVi: boolean,
): string[] {
  return isVi
    ? [
        `Backtest 90 ngày LP ${symbol}/USDC ±15% vốn ${capitalDisplay}`,
        `Nếu ${symbol} giảm -30% thì danh mục chịu lỗ bao nhiêu?`,
        `So sánh ${symbol}, PAXG và JUP`,
      ]
    : [
        `Run a 90d CoinGecko backtest for ${capitalDisplay} ${symbol}/USDC ±15% LP`,
        `How does this strategy hold up on a -30% ${symbol} crash?`,
        `Compare ${symbol}, PAXG, and JUP`,
      ];
}
