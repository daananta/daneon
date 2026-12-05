import type { ExecutionFlowConfig } from "@/lib/execution-flow";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";

export type WhiteboardNodeKind =
  | "pool-root"
  | "safety-xray"
  | "jupiter-routing"
  | "clmm-monte-carlo"
  | "rwa-basket"
  | "stress-hedge"
  | "custom-calc"
  | "genui-app"
  | "whale-catalyst"
  | "multi-compare"
  | "new-tab"
  | "portfolio"
  | "execution-flow";

export interface MultiCompareNodeConfig {
  symbols?: string[];
  preset?: "ai-meme" | "rwa" | "top";
  title?: string;
}

export interface WhaleCatalystNodeConfig {
  symbol?: string;
  poolAddress?: string;
  mint?: string;
}

export interface CustomCalcSlider {
  key: "varA" | "varB" | "varC";
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: "$" | "%" | "days" | "x";
}

export interface CustomCalcConfig {
  mode: "goal-seek-lp" | "bag-recovery" | "rwa-weekend-arb";
  formulaNote: string;
  sliders: CustomCalcSlider[];
  values?: Partial<Record<"varA" | "varB" | "varC", number>>;
}

export interface WhiteboardNodeParams {
  capitalUsd: number;
  rangeMinPct: number;
  rangeMaxPct: number;
  shockPct: number;
  hedgeShiftPct: number;
  goldWeightPct: number;
  usdcWeightPct: number;
  horizonDays: number;
}

export interface AgentToolStep {
  id: string;
  tool: string;
  status: "running" | "done";
  label: string;
  summary?: string;
}

export interface WhiteboardNodeItem {
  id: string; // MUST be valid UAX #31 identifier (letters, digits, underscores ONLY, e.g. "node_pool_1")
  kind: WhiteboardNodeKind;
  title: string;
  branchLabel?: string;
  agentReasoning?: string;
  poolAddress: string;
  collapsed?: boolean;
  expanded?: boolean;
  boardExpanded?: boolean;
  params: WhiteboardNodeParams;
  customCalc?: CustomCalcConfig;
  genUiApp?: GenUiAppSpec;
  genUiValues?: Record<string, number>;
  compareConfig?: MultiCompareNodeConfig;
  whaleConfig?: WhaleCatalystNodeConfig;
  executionFlowConfig?: ExecutionFlowConfig;
  position?: { x: number; y: number };
  width?: number;
  height?: number;
}

export interface WhiteboardEdgeItem {
  id: string;
  source: string;
  target: string;
  label?: string;
}

export interface WhiteboardGraphState {
  nodes: WhiteboardNodeItem[];
  edges: WhiteboardEdgeItem[];
}

export type DemoFlowId = "genui-borrow" | "rwa-audit" | "multi-compare";

export interface WhiteboardCanvasProps {
  graph: WhiteboardGraphState;
  pools: SolanaPool[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onChangeGraph: (next: WhiteboardGraphState) => void;
  onDropPool: (pool: SolanaPool, position?: { x: number; y: number }) => void;
  onBranchFromNode: (nodeId: string) => void;
  onRunPrompt?: (prompt: string) => void;
  expandedChartNodeId?: string | null;
  onExpandChartNode?: (nodeId: string) => void;
  expandedGenUiNodeId?: string | null;
  onExpandGenUiNode?: (nodeId: string) => void;
  onLoadDemoFlow?: (flowId: DemoFlowId) => void;
  onExportSnapshot?: () => void;
  onToggleExpandNode?: (nodeId: string) => void;
  focusNodeRequest?: { nodeId: string; seq: number } | null;
  onEvolveGenUi?: (nodeId: string) => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  isWatchlisted?: (poolAddress: string) => boolean;
  onToggleWatchlist?: (pool: SolanaPool) => void;
  onSelectRelatedPool?: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin?: (symbol: string) => void;
  onInspectWalletAddress?: (address: string) => void;
  onOpenInGrid?: (nodeId: string) => void;
}

export {
  DEFAULT_NODE_PARAMS,
  applyDagreLayout,
  createInitialWhiteboardGraph,
} from "./layout";
