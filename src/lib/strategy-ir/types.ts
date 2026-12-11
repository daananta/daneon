import type {
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiInputSpec,
  GenUiWidgetSpec,
} from "@/lib/genui-engine";
import type { GatheredEvidence } from "@/lib/genui/types";
import type { SolanaPool } from "@/lib/types";
import type { StrategyIR, StrategyLeg } from "./schema";

export interface PrimaryAssetBinding {
  symbol: string;
  mint: string;
  priceUsd: number;
  poolAddress?: string;
  pool: SolanaPool | null;
}

/**
 * Fragment emitted by each LEGO leg compiler and merged cleanly by `compiler.ts`.
 */
export interface CompiledLegFragment {
  legId: string;
  kind: StrategyLeg["kind"];
  /** Formula evaluating this leg's initial capital deployed (USD) at t=0. */
  initialCapitalVar?: string;
  /** Formula evaluating this leg's TOTAL gross asset value (USD) at (shockPct, horizonDays).
   *  For `borrow` legs, omit `assetValueVar` and provide `debtValueVar` instead (Zero Double-Count!).
   */
  assetValueVar?: string;
  /** Formula evaluating this leg's TOTAL debt owed (USD) at (shockPct, horizonDays). */
  debtValueVar?: string;
  /** Formula evaluating accrued yield/fee income (USD) for breakdown & KPI attribution. */
  yieldIncomeVar?: string;
  /** Formula evaluating borrow interest cost (USD) for breakdown & KPI attribution. */
  interestCostVar?: string;
  /** Formula evaluating impermanent loss (USD, ALWAYS <= 0) for CLMM LP legs. */
  ilUsdVar?: string;
  /** Optional liquidation price variable (USD) for isolated borrow legs. */
  liqPriceVar?: string;
  /** Optional health factor variable for isolated borrow legs. */
  healthFactorVar?: string;
  /** Optional leverage multiplier variable for looped borrow legs. */
  leverageMultiplierVar?: string;
  /** Primary execution step ID produced by this leg (for downstream `dependsOnStepIds` & edges). */
  entryStepId?: string;
  /** Terminal execution step ID whose output feeds downstream legs. */
  outputStepId?: string;
  /** Output asset symbol passed downstream. */
  outputSymbol?: string;
  /** Sliders introduced by this leg (subject to global <= 12 budget). */
  inputs: GenUiInputSpec[];
  /** Computed variables in topological order. */
  computed: GenUiComputedVar[];
  /** Execution steps emitted by this leg. */
  executionSteps: GenUiExecutionStepSpec[];
  /** Explicit 2D DAG edges internal to this leg (or connecting to its parent). */
  executionEdges: GenUiExecutionEdgeSpec[];
  /** Optional leg-specific breakdown items (asset-level, never aggregate totals). */
  breakdownItems: Array<{
    label: string;
    formula: string;
    format: "usd" | "usd_signed" | "pct" | "pct_signed" | "price" | "number";
    color?: "sky" | "emerald" | "rose" | "amber" | "violet";
  }>;
  /** Optional leg-specific KPI highlights. */
  kpiHighlights: Array<{
    label: string;
    formula: string;
    format: "usd" | "usd_signed" | "pct" | "pct_signed" | "price" | "number";
    positiveWhen?: "gt0" | "lt0" | "neutral";
    subtitle?: string;
  }>;
  /** Optional leg-specific widgets (alerts, gauges, extra scenario columns). */
  extraAlerts: Extract<GenUiWidgetSpec, { type: "alert" }>[];
  extraGauges: Extract<GenUiWidgetSpec, { type: "gauge" }>[];
  extraScenarioCols: Array<{
    label: string;
    formula: string;
    format: "usd" | "usd_signed" | "pct" | "pct_signed" | "price" | "number";
    highlightNegative?: boolean;
  }>;
  /** Optional reference markers for the main payoff chart (e.g. SL, TP, Liq Price, Pa/Pb). */
  chartRefX?: { formula: string; label: string; color?: string };
}

export interface LegCompileContext {
  ir: StrategyIR;
  isVi: boolean;
  primary: PrimaryAssetBinding;
  evidence: GatheredEvidence;
  /** Map from uppercase symbol to resolved SolanaPool (when available). */
  poolBySymbol: ReadonlyMap<string, SolanaPool>;
  /** Formula representing initial total wallet equity in USD (e.g. "capitalUsd" or "capitalQty * spotPrice"). */
  totalEquityExpr: string;
  /** Map from legId -> already-compiled fragment (topological compilation order). */
  compiledById: ReadonlyMap<string, CompiledLegFragment>;
  /** Formula for the USD amount allocated to each leg (pre-computed for wallet weight sliders or derived share). */
  legBudgetVarById: ReadonlyMap<string, string>;
  /** True when >=2 wallet-funded legs exist (so wallet_root fans out in Y-shape). */
  hasWalletFanOut: boolean;
  /** Map from borrowLegId -> repay trigger info including prior borrows drawing from the same reserve. */
  repayTriggerByBorrowId: ReadonlyMap<
    string,
    { triggerLegId: string; reserveLegId: string; triggerVar: string; priorRepayVars: string[] }
  >;
  /** Map from legId -> all downstream leg IDs that draw funding from this leg. */
  downstreamFundedByLegId: ReadonlyMap<string, string[]>;
  /** Map from legId -> total downstream sharePct drawn from this leg (0..100). */
  downstreamShareByLegId: ReadonlyMap<string, number>;
  /** Effective primary asset shock multiplier variable name ("shockRatio"). */
  shockRatioVar: string;
  /** Effective primary asset simulated price variable name ("simPrice"). */
  simPriceVar: string;
  /** Horizon days variable name ("horizonDays"). */
  horizonVar: string;
}

export interface CompileStrategyResult {
  spec: import("@/lib/genui-engine").GenUiAppSpec;
  primary: PrimaryAssetBinding;
  title: string;
  edgeLabel: string;
  replySummary: string;
}
