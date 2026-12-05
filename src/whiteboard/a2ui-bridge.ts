import type { AgentToRendererMessage } from "@a2ui/web_core/v1_0";
import { isValidUax31Id, sanitizeNodeId } from "./layout";
import type {
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
} from "./types";

export const WHITEBOARD_CATALOG_ID = "https://daneon.xyz/catalogs/whiteboard-v1.json";
export const WHITEBOARD_SURFACE_ID = "daneon_whiteboard";

const KIND_TO_A2UI_COMPONENT: Record<WhiteboardNodeKind, string> = {
  "pool-root": "WhiteboardPoolRootNode",
  "safety-xray": "WhiteboardSafetyXRayNode",
  "jupiter-routing": "WhiteboardJupiterRoutingNode",
  "clmm-monte-carlo": "WhiteboardClmmMonteCarloNode",
  "rwa-basket": "WhiteboardRwaBasketNode",
  "stress-hedge": "WhiteboardStressHedgeNode",
  "custom-calc": "WhiteboardCustomCalcNode",
  "genui-app": "WhiteboardDynamicGenUiNode",
  "whale-catalyst": "WhiteboardWhaleCatalystNode",
  "multi-compare": "WhiteboardMultiCompareNode",
  "new-tab": "NewTabLauncher",
  portfolio: "PortfolioDashboard",
  "execution-flow": "ExecutionFlowPipeline",
};

function buildSafeIdMap(graph: WhiteboardGraphState): Map<string, string> {
  const map = new Map<string, string>();
  const used = new Set<string>();
  for (const node of graph.nodes) {
    let candidate = sanitizeNodeId(node.id, "node");
    if (used.has(candidate)) {
      let suffix = 2;
      while (used.has(`${candidate}_${suffix}`)) {
        suffix += 1;
      }
      candidate = `${candidate}_${suffix}`;
    }
    used.add(candidate);
    map.set(node.id, candidate);
  }
  return map;
}

function buildNodeComponentDefinition(
  node: WhiteboardNodeItem,
  safeId: string,
  incomingEdgeIds: string[],
  outgoingEdgeIds: string[]
): Record<string, unknown> {
  const basePath = `/nodes/${safeId}`;
  const baseDef: Record<string, unknown> = {
    id: safeId,
    component: KIND_TO_A2UI_COMPONENT[node.kind],
    nodeKind: node.kind,
    title: node.title,
    ...(node.branchLabel ? { branchLabel: node.branchLabel } : {}),
    poolAddress: { "@path": `${basePath}/poolAddress` },
    capitalUsd: { "@path": `${basePath}/params/capitalUsd` },
    collapsed: { "@path": `${basePath}/collapsed` },
    incomingEdges: incomingEdgeIds,
    outgoingEdges: outgoingEdgeIds,
  };

  switch (node.kind) {
    case "pool-root":
      return baseDef;
    case "safety-xray":
      return baseDef;
    case "jupiter-routing":
      return baseDef;
    case "clmm-monte-carlo":
      return {
        ...baseDef,
        rangeMinPct: { "@path": `${basePath}/params/rangeMinPct` },
        rangeMaxPct: { "@path": `${basePath}/params/rangeMaxPct` },
        horizonDays: { "@path": `${basePath}/params/horizonDays` },
      };
    case "rwa-basket":
      return {
        ...baseDef,
        goldWeightPct: { "@path": `${basePath}/params/goldWeightPct` },
        usdcWeightPct: { "@path": `${basePath}/params/usdcWeightPct` },
        horizonDays: { "@path": `${basePath}/params/horizonDays` },
      };
    case "stress-hedge":
      return {
        ...baseDef,
        shockPct: { "@path": `${basePath}/params/shockPct` },
        hedgeShiftPct: { "@path": `${basePath}/params/hedgeShiftPct` },
        rangeMinPct: { "@path": `${basePath}/params/rangeMinPct` },
        rangeMaxPct: { "@path": `${basePath}/params/rangeMaxPct` },
      };
    case "custom-calc":
      return {
        ...baseDef,
        customCalc: { "@path": `${basePath}/customCalc` },
      };
    case "genui-app":
      return {
        ...baseDef,
        genUiApp: { "@path": `${basePath}/genUiApp` },
        genUiValues: { "@path": `${basePath}/genUiValues` },
      };
    case "whale-catalyst":
      return {
        ...baseDef,
        whaleConfig: { "@path": `${basePath}/whaleConfig` },
      };
    case "multi-compare":
      return {
        ...baseDef,
        compareConfig: { "@path": `${basePath}/compareConfig` },
      };
    case "new-tab":
      return baseDef;
    case "portfolio":
      return baseDef;
    case "execution-flow":
      return {
        ...baseDef,
        executionFlowConfig: { "@path": `${basePath}/executionFlowConfig` },
      };
  }
}

/**
 * Pure bridge translating the live Whiteboard DAG into genuine Google A2UI v1.0
 * protocol messages (`createSurface`, `updateDataModel` under `/nodes/<id>`,
 * and `updateComponents` using UAX #31 underscore IDs).
 */
export function buildA2uiGraphMessages(
  graph: WhiteboardGraphState,
  surfaceExists: boolean
): AgentToRendererMessage[] {
  const idMap = buildSafeIdMap(graph);

  const normalizedEdges = graph.edges
    .filter((edge) => idMap.has(edge.source) && idMap.has(edge.target))
    .map((edge, idx) => ({
      id: sanitizeNodeId(edge.id || `edge_${idx + 1}`, "edge"),
      source: idMap.get(edge.source) as string,
      target: idMap.get(edge.target) as string,
      label: edge.label ?? null,
    }));

  const messages: AgentToRendererMessage[] = [];

  if (!surfaceExists) {
    messages.push({
      version: "1.0",
      createSurface: {
        surfaceId: WHITEBOARD_SURFACE_ID,
        catalogId: WHITEBOARD_CATALOG_ID,
        sendDataModel: true,
      },
    });
  }

  const nodeRecords: Record<string, Record<string, unknown>> = {};
  const nodeComponents: Record<string, unknown>[] = [];
  const childIds: string[] = [];

  for (const node of graph.nodes) {
    const safeId = idMap.get(node.id) as string;
    childIds.push(safeId);

    const incomingEdges = normalizedEdges.filter((e) => e.target === safeId);
    const outgoingEdges = normalizedEdges.filter((e) => e.source === safeId);

    const nodeModel = {
      id: safeId,
      kind: node.kind,
      title: node.title,
      branchLabel: node.branchLabel ?? null,
      agentReasoning: node.agentReasoning ?? null,
      poolAddress: node.poolAddress,
      collapsed: Boolean(node.collapsed),
      expanded: Boolean(node.expanded),
      position: node.position ?? { x: 0, y: 0 },
      params: { ...node.params },
      ...(node.customCalc ? { customCalc: node.customCalc } : {}),
      ...(node.genUiApp ? { genUiApp: node.genUiApp } : {}),
      ...(node.genUiValues ? { genUiValues: node.genUiValues } : {}),
      ...(node.compareConfig ? { compareConfig: node.compareConfig } : {}),
      ...(node.whaleConfig ? { whaleConfig: node.whaleConfig } : {}),
      ...(node.executionFlowConfig
        ? { executionFlowConfig: node.executionFlowConfig }
        : {}),
      incomingEdges,
      outgoingEdges,
    };

    nodeRecords[safeId] = nodeModel;

    messages.push({
      version: "1.0",
      updateDataModel: {
        surfaceId: WHITEBOARD_SURFACE_ID,
        path: `/nodes/${safeId}`,
        value: nodeModel,
      },
    });

    nodeComponents.push(
      buildNodeComponentDefinition(
        node,
        safeId,
        incomingEdges.map((e) => e.id),
        outgoingEdges.map((e) => e.id)
      )
    );
  }

  messages.push({
    version: "1.0",
    updateDataModel: {
      surfaceId: WHITEBOARD_SURFACE_ID,
      path: "/edges",
      value: normalizedEdges,
    },
  });

  const rootComponent: Record<string, unknown> = {
    id: "root",
    component: "WhiteboardGraphSurface",
    layoutDirection: "LR",
    nodeCount: graph.nodes.length,
    edgeCount: normalizedEdges.length,
    edges: { "@path": "/edges" },
    children: childIds,
  };

  messages.push({
    version: "1.0",
    updateComponents: {
      surfaceId: WHITEBOARD_SURFACE_ID,
      components: [rootComponent, ...nodeComponents],
    },
  });

  return messages;
}

export interface A2uiGraphInspectorSnapshot {
  specVersion: "1.0";
  surfaceId: string;
  catalogId: string;
  nodeCount: number;
  edgeCount: number;
  nodeIds: string[];
  allIdsValidUax31: boolean;
  messages: AgentToRendererMessage[];
  json: string;
}

/**
 * Generates an inspectable Google A2UI v1.0 wire snapshot for the Right Inspector's
 * Saved & A2UI tab.
 */
export function createA2uiGraphInspectorSnapshot(
  graph: WhiteboardGraphState
): A2uiGraphInspectorSnapshot {
  const messages = buildA2uiGraphMessages(graph, false);
  const idMap = buildSafeIdMap(graph);
  const nodeIds = Array.from(idMap.values());
  const allIdsValidUax31 = nodeIds.every((id) => isValidUax31Id(id));

  return {
    specVersion: "1.0",
    surfaceId: WHITEBOARD_SURFACE_ID,
    catalogId: WHITEBOARD_CATALOG_ID,
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    nodeIds,
    allIdsValidUax31,
    messages,
    json: JSON.stringify(messages, null, 2),
  };
}
