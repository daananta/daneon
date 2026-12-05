import { describe, expect, it } from "vitest";
import {
  WHITEBOARD_CATALOG_ID,
  WHITEBOARD_SURFACE_ID,
  buildA2uiGraphMessages,
  createA2uiGraphInspectorSnapshot,
} from "@/whiteboard/a2ui-bridge";
import {
  CUSTOM_CALC_HEIGHT,
  CUSTOM_CALC_WIDTH,
  DEFAULT_NODE_PARAMS,
  GENUI_APP_HEIGHT,
  GENUI_APP_WIDTH,
  NODE_COLLAPSED_HEIGHT,
  POOL_ROOT_HEIGHT,
  POOL_ROOT_WIDTH,
  applyDagreLayout,
  createDefaultCustomCalcConfig,
  getNodeDimensions,
  isValidUax31Id,
  sanitizeNodeId,
} from "@/whiteboard/layout";
import type { WhiteboardGraphState, WhiteboardNodeItem } from "@/whiteboard/types";
import { buildLeverageLpCashflowFallbackSpec } from "@/lib/genui-engine";
import type { SolanaPool } from "@/lib/types";

const MOCK_POOL: SolanaPool = {
  address: "pool_sol_usdc_mainnet",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "raydium-clmm",
  dexName: "Raydium CLMM",
  priceUsd: 165.5,
  priceChange24h: 3.2,
  volume24hUsd: 42_000_000,
  reserveUsd: 19_500_000,
  fdvUsd: 84_000_000_000,
  buys24h: 9_800,
  sells24h: 8_900,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 58.2,
  healthScore: 90,
  healthLabel: "Strong",
  isSolPaired: true,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/pool_sol_usdc_mainnet",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

function makeNode(
  overrides: Partial<WhiteboardNodeItem> & Pick<WhiteboardNodeItem, "id" | "kind" | "title">,
): WhiteboardNodeItem {
  return {
    poolAddress: MOCK_POOL.address,
    collapsed: false,
    params: { ...DEFAULT_NODE_PARAMS },
    ...overrides,
  };
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe("UAX #31 identifier enforcement", () => {
  it("validates strict ASCII UAX #31 identifiers and sanitizes malformed IDs", () => {
    expect(isValidUax31Id("node_pool_1")).toBe(true);
    expect(isValidUax31Id("_internal_2")).toBe(true);
    expect(isValidUax31Id("node-pool-1")).toBe(false);
    expect(isValidUax31Id("123_node")).toBe(false);
    expect(isValidUax31Id("node pool")).toBe(false);
    expect(isValidUax31Id("")).toBe(false);

    expect(sanitizeNodeId("pool-root-1")).toBe("pool_root_1");
    expect(sanitizeNodeId("123-node!", "card")).toBe("card_123_node");
    expect(sanitizeNodeId("   ---   ", "genui")).toBe("genui_1");
    expect(sanitizeNodeId("SOL / USDC @ 0.25%")).toBe("SOL_USDC_0_25");
  });

  it("deduplicates colliding sanitized IDs across buildA2uiGraphMessages and edges", () => {
    const graph: WhiteboardGraphState = {
      nodes: [
        makeNode({ id: "my-node", kind: "pool-root", title: "SOL/USDC" }),
        makeNode({ id: "my node", kind: "safety-xray", title: "Safety X-Ray" }),
        makeNode({ id: "99-bad!", kind: "stress-hedge", title: "Stress" }),
      ],
      edges: [
        { id: "edge-1", source: "my-node", target: "my node", label: "Audit" },
        { id: "edge-2", source: "my node", target: "99-bad!", label: "Stress" },
        { id: "dangling-edge", source: "my-node", target: "missing_target" },
      ],
    };

    const snapshot = createA2uiGraphInspectorSnapshot(graph);
    expect(snapshot.allIdsValidUax31).toBe(true);
    expect(snapshot.nodeIds).toEqual(["my_node", "my_node_2", "node_99_bad"]);
    expect(snapshot.nodeIds.every(isValidUax31Id)).toBe(true);

    const edgesMsg = snapshot.messages.find(
      (m) => "updateDataModel" in m && m.updateDataModel.path === "/edges",
    );
    expect(edgesMsg).toBeDefined();
    if (edgesMsg && "updateDataModel" in edgesMsg) {
      const edges = edgesMsg.updateDataModel.value as Array<{ id: string; source: string; target: string }>;
      expect(edges).toHaveLength(2);
      expect(edges.every((e) => isValidUax31Id(e.id))).toBe(true);
      expect(edges[0]).toMatchObject({ id: "edge_1", source: "my_node", target: "my_node_2" });
      expect(edges[1]).toMatchObject({ id: "edge_2", source: "my_node_2", target: "node_99_bad" });
    }
  });
});

describe("buildA2uiGraphMessages & createA2uiGraphInspectorSnapshot", () => {
  const genUiSpec = buildLeverageLpCashflowFallbackSpec(MOCK_POOL);
  const customCalc = createDefaultCustomCalcConfig("goal-seek-lp", MOCK_POOL, { varA: 600, varB: 15 });

  const mixedGraph: WhiteboardGraphState = {
    nodes: [
      makeNode({ id: "node_pool_root", kind: "pool-root", title: "SOL / USDC Chart" }),
      makeNode({
        id: "node_calc_1",
        kind: "custom-calc",
        title: "Goal-Seek LP",
        customCalc,
      }),
      makeNode({
        id: "node_genui_1",
        kind: "genui-app",
        title: "Leveraged LP Cashflow",
        branchLabel: "Branch A",
        genUiApp: genUiSpec,
        genUiValues: { equityUsd: 8000, leverage: 3 },
      }),
    ],
    edges: [
      { id: "edge_pool_calc", source: "node_pool_root", target: "node_calc_1", label: "Goal-Seek" },
      { id: "edge_pool_genui", source: "node_pool_root", target: "node_genui_1", label: "Micro-App" },
    ],
  };

  it("emits createSurface only when surfaceExists is false and serializes pool-root, custom-calc, and genui-app", () => {
    const initialMsgs = buildA2uiGraphMessages(mixedGraph, false);
    const updateMsgs = buildA2uiGraphMessages(mixedGraph, true);

    expect("createSurface" in initialMsgs[0]).toBe(true);
    if ("createSurface" in initialMsgs[0]) {
      expect(initialMsgs[0].version).toBe("1.0");
      expect(initialMsgs[0].createSurface).toEqual({
        surfaceId: WHITEBOARD_SURFACE_ID,
        catalogId: WHITEBOARD_CATALOG_ID,
        sendDataModel: true,
      });
    }
    expect(updateMsgs.some((m) => "createSurface" in m)).toBe(false);
    expect(initialMsgs.length).toBe(updateMsgs.length + 1);

    // Check data model entries for genui-app & custom-calc
    const genUiDataMsg = initialMsgs.find(
      (m) => "updateDataModel" in m && m.updateDataModel.path === "/nodes/node_genui_1",
    );
    expect(genUiDataMsg).toBeDefined();
    if (genUiDataMsg && "updateDataModel" in genUiDataMsg) {
      const val = genUiDataMsg.updateDataModel.value as Record<string, unknown>;
      expect(val.kind).toBe("genui-app");
      expect(val.genUiApp).toEqual(genUiSpec);
      expect(val.genUiValues).toEqual({ equityUsd: 8000, leverage: 3 });
    }

    const calcDataMsg = initialMsgs.find(
      (m) => "updateDataModel" in m && m.updateDataModel.path === "/nodes/node_calc_1",
    );
    expect(calcDataMsg).toBeDefined();
    if (calcDataMsg && "updateDataModel" in calcDataMsg) {
      const val = calcDataMsg.updateDataModel.value as Record<string, unknown>;
      expect(val.kind).toBe("custom-calc");
      expect(val.customCalc).toEqual(customCalc);
    }

    // Check component definitions and @path bindings
    const compMsg = initialMsgs.find((m) => "updateComponents" in m);
    expect(compMsg).toBeDefined();
    if (compMsg && "updateComponents" in compMsg) {
      const comps = compMsg.updateComponents.components as Array<Record<string, unknown>>;
      expect(comps).toHaveLength(4); // root + 3 nodes

      const root = comps.find((c) => c.id === "root");
      expect(root).toMatchObject({
        component: "WhiteboardGraphSurface",
        nodeCount: 3,
        edgeCount: 2,
        children: ["node_pool_root", "node_calc_1", "node_genui_1"],
      });

      const poolComp = comps.find((c) => c.id === "node_pool_root");
      expect(poolComp).toMatchObject({
        component: "WhiteboardPoolRootNode",
        poolAddress: { "@path": "/nodes/node_pool_root/poolAddress" },
        outgoingEdges: ["edge_pool_calc", "edge_pool_genui"],
      });

      const calcComp = comps.find((c) => c.id === "node_calc_1");
      expect(calcComp).toMatchObject({
        component: "WhiteboardCustomCalcNode",
        customCalc: { "@path": "/nodes/node_calc_1/customCalc" },
      });

      const genUiComp = comps.find((c) => c.id === "node_genui_1");
      expect(genUiComp).toMatchObject({
        component: "WhiteboardDynamicGenUiNode",
        branchLabel: "Branch A",
        genUiApp: { "@path": "/nodes/node_genui_1/genUiApp" },
        genUiValues: { "@path": "/nodes/node_genui_1/genUiValues" },
        incomingEdges: ["edge_pool_genui"],
      });
    }
  });

  it("produces a valid JSON inspector snapshot with specVersion 1.0", () => {
    const snap = createA2uiGraphInspectorSnapshot(mixedGraph);
    expect(snap.specVersion).toBe("1.0");
    expect(snap.surfaceId).toBe(WHITEBOARD_SURFACE_ID);
    expect(snap.catalogId).toBe(WHITEBOARD_CATALOG_ID);
    expect(snap.nodeCount).toBe(3);
    expect(snap.edgeCount).toBe(2);
    expect(snap.allIdsValidUax31).toBe(true);
    expect(JSON.parse(snap.json)).toEqual(snap.messages);
  });
});

describe("dagre layout non-overlap for genui-app and pool-root", () => {
  it("reports exact card dimensions for genui-app, pool-root, custom-calc, and collapsed nodes", () => {
    expect(GENUI_APP_WIDTH).toBe(420);
    expect(GENUI_APP_HEIGHT).toBe(286);
    expect(POOL_ROOT_WIDTH).toBe(420);
    expect(POOL_ROOT_HEIGHT).toBe(272);
    expect(getNodeDimensions({ kind: "genui-app", collapsed: false })).toEqual({
      width: GENUI_APP_WIDTH,
      height: GENUI_APP_HEIGHT,
    });
    expect(getNodeDimensions({ kind: "genui-app", collapsed: true })).toEqual({
      width: GENUI_APP_WIDTH,
      height: NODE_COLLAPSED_HEIGHT,
    });
    expect(getNodeDimensions({ kind: "pool-root", collapsed: false })).toEqual({
      width: POOL_ROOT_WIDTH,
      height: POOL_ROOT_HEIGHT,
    });
    expect(getNodeDimensions({ kind: "custom-calc", collapsed: false })).toEqual({
      width: CUSTOM_CALC_WIDTH,
      height: CUSTOM_CALC_HEIGHT,
    });
  });

  it("places chained and branched pool-root + genui-app nodes without any bounding-box overlap", () => {
    const graph: WhiteboardGraphState = {
      nodes: [
        makeNode({ id: "node_pool_1", kind: "pool-root", title: "SOL / USDC" }),
        makeNode({ id: "node_genui_1", kind: "genui-app", title: "Borrow + LP Micro-App" }),
        makeNode({ id: "node_genui_2", kind: "genui-app", title: "DCA Dip Ladder" }),
        makeNode({ id: "node_calc_1", kind: "custom-calc", title: "Goal-Seek LP" }),
        makeNode({ id: "node_stress_1", kind: "stress-hedge", title: "Crash Shield" }),
      ],
      edges: [
        { id: "e1", source: "node_pool_1", target: "node_genui_1" },
        { id: "e2", source: "node_pool_1", target: "node_genui_2" },
        { id: "e3", source: "node_genui_1", target: "node_calc_1" },
        { id: "e4", source: "node_genui_2", target: "node_stress_1" },
      ],
    };

    for (const dir of ["LR", "TB"] as const) {
      const laidOut = applyDagreLayout(graph, dir);
      const boxes = laidOut.nodes.map((n) => {
        const dims = getNodeDimensions(n);
        return { id: n.id, kind: n.kind, x: n.position!.x, y: n.position!.y, w: dims.width, h: dims.height };
      });

      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          expect(
            rectsOverlap(boxes[i], boxes[j]),
            `overlap in ${dir} between ${boxes[i].id} and ${boxes[j].id}`,
          ).toBe(false);
        }
      }

      if (dir === "LR") {
        const poolBox = boxes.find((b) => b.id === "node_pool_1")!;
        const genUi1 = boxes.find((b) => b.id === "node_genui_1")!;
        const genUi2 = boxes.find((b) => b.id === "node_genui_2")!;
        expect(genUi1.x).toBeGreaterThanOrEqual(poolBox.x + poolBox.w + 80);
        expect(genUi2.x).toBeGreaterThanOrEqual(poolBox.x + poolBox.w + 80);
      }
    }
  });
});
