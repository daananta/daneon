// @vitest-environment happy-dom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { DaNeonWorkbench } from "@/components/workbench/DaNeonWorkbench";
import { DockviewWorkspace, type DockviewWorkspaceHandle } from "@/components/workbench/DockviewWorkspace";
import { RightSidebar } from "@/components/workbench/right/RightSidebar";
import { GenUiPanel } from "@/panels/genui/GenUiPanel";
import { QuantPanel } from "@/panels/quant/QuantPanel";
import { GRAPH_STORAGE_KEY, useWorkbenchStore, WORKSPACES_STORAGE_KEY } from "@/store/workbenchStore";
import { DEFAULT_NODE_PARAMS, getNodeDimensions } from "@/whiteboard/layout";
import type { WhiteboardNodeItem } from "@/whiteboard/types";
import { DOCK_LAYOUT_V3_STORAGE_KEY } from "../storage-keys";

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/workbench/right/RightSidebar", () => ({ RightSidebar: vi.fn(() => null) }));
vi.mock("@/components/workbench/CoinPickerDropdown", () => ({ CoinPickerDropdown: () => null }));
vi.mock("@/components/terminal/usePoolFull", () => ({ usePoolFull: () => ({}) }));

const node = (id: string, kind: WhiteboardNodeItem["kind"] = "pool-root"): WhiteboardNodeItem => ({
  id, kind, title: id, poolAddress: "", params: { ...DEFAULT_NODE_PARAMS },
});
const graph = (id: string) => ({ nodes: [node(id)], edges: [] });
const legacy = (index: number) => ({
  id: "ws_" + index, name: "Desk " + index, nodeCount: 1, activePoolAddress: "",
  savedAt: new Date(Date.UTC(2026, 10, index + 1)).toISOString(), graph: graph("tab_" + index),
});
const store = useWorkbenchStore.getState;
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

it("loads all 20 legacy /save records without rewriting them, then persists the canonical shape", () => {
  const records = Array.from({ length: 20 }, (_, i) => legacy(i));
  const raw = JSON.stringify(records);
  localStorage.setItem(WORKSPACES_STORAGE_KEY, raw);
  localStorage.setItem("daneon_dock_layout_v1", '{"stale":true}');
  store().hydrateFromStorage();
  expect(localStorage.getItem(WORKSPACES_STORAGE_KEY)).toBe(raw);
  expect(store()).not.toHaveProperty("dockLayoutJson");
  expect(store().savedWorkspaces).toEqual(records.reverse().map(record => ({
    id: record.id, name: record.name, savedAt: record.savedAt, activePoolAddress: "",
    graph: record.graph, dockLayout: null,
  })));

  const newest = { ...store().savedWorkspaces[0], id: "new", name: "New",
    savedAt: "2026-12-01T00:00:00Z", dockLayout: { panels: { dock_stats: {} } } };
  store().setSavedWorkspaces([...store().savedWorkspaces, newest]);
  const persisted = JSON.parse(localStorage.getItem(WORKSPACES_STORAGE_KEY)!);
  expect(persisted).toHaveLength(20);
  expect(persisted[0]).toEqual(newest);
  expect(persisted.at(-1).id).toBe("ws_1");
  expect(persisted[1]).not.toHaveProperty("nodeCount");
  useWorkbenchStore.setState({ savedWorkspaces: [] });
  store().hydrateFromStorage();
  expect(store().savedWorkspaces).toEqual(persisted);
  expect(localStorage.getItem("daneon_dock_layout_v1")).toBe('{"stale":true}');
});

it("keeps a valid graph when dock data is malformed and ignores malformed workspace records", () => {
  localStorage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify([
    null, { ...legacy(1), graph: { nodes: [] } }, { ...legacy(2), dockLayout: [] },
  ]));
  store().hydrateFromStorage();
  expect(store().savedWorkspaces).toHaveLength(1);
  expect(store().savedWorkspaces[0]).toMatchObject({ graph: graph("tab_2"), dockLayout: null });
});

it("restores Dockview only after hydration and immediately persists /load against the new graph", () => {
  let handle: DockviewWorkspaceHandle;
  const noop = () => {};
  function Workspace() {
    const current = useWorkbenchStore(s => s.graph);
    return createElement(DockviewWorkspace, {
      graph: current, pools: [], activePool: null, activePoolAddress: "", focusNodeRequest: null,
      onHandleReady: value => { if (value) handle = value; },
      onCreateNewTab: noop, onEnsureNewTab: noop, onTransformNewTabToPool: noop,
      onTransformNewTabWithSlash: noop, onTransformNewTabWithPrompt: noop, onUpdateNode: noop,
      onRemoveNode: store().removeNode, onEvolveGenUi: noop, onRunPrompt: noop,
      onSelectNode: store().setSelectedNodeId, isWatchlisted: () => false, onToggleWatchlist: noop,
      onSelectRelatedPool: noop, onSelectMarketCoin: noop, onInspectWalletAddress: noop,
    });
  }
  localStorage.setItem(GRAPH_STORAGE_KEY, JSON.stringify(graph("first")));
  const storage = window.localStorage;
  const read = vi.fn((key: string) => storage.getItem(key));
  vi.spyOn(window, "localStorage", "get").mockReturnValue({
    getItem: read, setItem: storage.setItem.bind(storage), removeItem: storage.removeItem.bind(storage),
    key: storage.key.bind(storage), clear: storage.clear.bind(storage), length: storage.length,
  });
  render(createElement(Workspace));
  expect(read).not.toHaveBeenCalledWith(DOCK_LAYOUT_V3_STORAGE_KEY);
  act(() => store().hydrateFromStorage());
  const first = handle!.getLayoutJson()!;
  expect(first.panels).toHaveProperty("node:first");
  act(() => {
    store().setGraph(graph("second"));
    handle.applyLayoutJson(first);
    const saved = JSON.parse(storage.getItem(DOCK_LAYOUT_V3_STORAGE_KEY)!);
    expect(saved.panels).toHaveProperty("node:second");
    expect(saved.panels).not.toHaveProperty("node:first");
  });
  act(() => {
    store().setGraph(graph("legacy"));
    handle.applyLayoutJson(null);
    const saved = JSON.parse(storage.getItem(DOCK_LAYOUT_V3_STORAGE_KEY)!);
    expect(saved.panels).toHaveProperty("node:legacy");
    expect(saved.panels).not.toHaveProperty("node:second");
  });
  expect(read.mock.calls.filter(([key]) => key === DOCK_LAYOUT_V3_STORAGE_KEY)).toHaveLength(1);
  expect(localStorage.getItem("daneon_dock_layout_v1")).toBeNull();
});

it("upserts a workspace by name and leaves unrelated new tabs open when an assistant plan arrives", () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ pools: [] })));
  const launcher = node("launcher", "new-tab");
  localStorage.setItem(GRAPH_STORAGE_KEY, JSON.stringify({ nodes: [launcher], edges: [] }));
  render(createElement(QueryClientProvider, { client },
    createElement(TooltipProvider, null, createElement(DaNeonWorkbench))));
  const sidebar = () => vi.mocked(RightSidebar).mock.calls.at(-1)![0];
  act(() => { sidebar().onRunSlashCommand!({ kind: "save", name: "Desk" }); });
  const id = store().savedWorkspaces[0].id;
  act(() => sidebar().onPlanApplied({
    plannerSource: "local", reply: "", toolTrace: [], action: "tail_chain", newlyAddedNodeIds: ["plan"],
    nextGraph: { nodes: [node("plan", "genui-app")], edges: [] },
  }, "Simulate"));
  expect(store().graph.nodes).toContainEqual(launcher);
  expect(store().selectedNodeId).toBe("plan");
  act(() => { sidebar().onRunSlashCommand!({ kind: "save", name: "desk" }); });
  expect(store().savedWorkspaces).toHaveLength(1);
  expect(store().savedWorkspaces[0]).toMatchObject({ id, name: "desk", graph: store().graph });
  act(() => { store().setGraph(graph("another")); });
  act(() => { sidebar().onRunSlashCommand!({ kind: "load", name: "DESK" }); });
  expect(store().graph).toEqual(store().savedWorkspaces[0].graph);
});

it("renders a closable retired panel and no invented simulation for old tabs", () => {
  const old = { ...node("old", "custom-calc"), boardExpanded: true, width: 490, height: 300 };
  expect(getNodeDimensions(old)).toEqual({ width: 292, height: 248 });
  expect(getNodeDimensions({ ...old, collapsed: true })).toEqual({ width: 292, height: 72 });
  const close = vi.fn();
  render(createElement(QuantPanel, { node: old, onClose: close }));
  expect(screen.getByText("Legacy panel retired")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(close).toHaveBeenCalledOnce();
  render(createElement(GenUiPanel, {
    title: "Missing", pool: null, values: {}, mode: "dock", onChangeValue: () => {},
  }));
  expect(screen.getByRole("status").textContent).toBe("Simulation unavailable for this tab.");
});
