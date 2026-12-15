import type { WhiteboardGraphState, WhiteboardNodeItem } from "@/whiteboard/types";

/** The execution tab points back to its simulation. A missing or ambiguous
 * selection must not cause an edit to a different tab. */
export function selectedSimulation(nodes: WhiteboardNodeItem[], id?: string | null) {
  const selected = nodes.find(n => n.id === id);
  const apps = nodes.filter(n => n.kind === "genui-app" && n.genUiApp);
  if (selected?.kind === "execution-flow") {
    const sourceId = selected.executionFlowConfig?.sourceGenUiNodeId;
    const expectedSpecId = selected.executionFlowConfig?.specId;
    return apps.find(
      (n) =>
        n.id === sourceId &&
        (!expectedSpecId || n.genUiApp?.specId === expectedSpecId)
    );
  }
  if (selected?.kind === "genui-app") return selected.genUiApp ? selected : undefined;
  if (id && (!selected || selected.kind !== "pool-root")) return;
  return apps.length === 1 ? apps[0] : undefined;
}

/** Other tabs stay in the browser. Only their structure is needed for layout.
 * The UI restores existing nodes by ID when applying a successful plan. */
export function plannerContext(graph: WhiteboardGraphState, selection?: string | null) {
  const selected = selectedSimulation(graph.nodes, selection);
  const nodes = graph.nodes.filter(n => n.kind !== "new-tab" && n.kind !== "portfolio");
  const ids = new Set(nodes.map(n => n.id));
  const currentGraph: WhiteboardGraphState = {
    nodes: nodes.map(n => n === selected ? n : {
      id: n.id, title: n.title, kind: n.kind, params: n.params, poolAddress: n.poolAddress,
      position: n.position, width: n.width, height: n.height,
      ...(n.kind === "execution-flow" && n.executionFlowConfig?.sourceGenUiNodeId
        ? {
            executionFlowConfig: {
              specId: n.executionFlowConfig.specId,
              titleVi: n.executionFlowConfig.titleVi || n.title || "Flow",
              titleEn: n.executionFlowConfig.titleEn || n.title || "Flow",
              sourceGenUiNodeId: n.executionFlowConfig.sourceGenUiNodeId,
              baseSymbol: n.executionFlowConfig.baseSymbol || "",
              baseMint: n.executionFlowConfig.baseMint || "",
              poolAddress: n.executionFlowConfig.poolAddress || n.poolAddress || "",
              steps: [],
            },
          }
        : {}),
    }),
    edges: graph.edges.filter(e => ids.has(e.source) && ids.has(e.target)),
  };
  return { selectedNodeId: selected?.id, currentGraph };
}

export function plannerContextChanged(start: WhiteboardGraphState, latest: WhiteboardGraphState) {
  return start.nodes.length !== latest.nodes.length || start.nodes.some((n, i) => {
    const now = latest.nodes[i];
    return n.id !== now.id || n.genUiApp !== now.genUiApp || n.genUiValues !== now.genUiValues ||
      n.executionFlowConfig !== now.executionFlowConfig;
  }) || JSON.stringify(start.edges) !== JSON.stringify(latest.edges);
}
