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

export type AssetCustody = "wallet" | "protocol-supply" | "collateral" | "lp";

export type LendingProtocolId = "kamino" | "marginfi" | "drift";

export interface StepIOContract {
  /** On-chain SPL asset symbol required as input (e.g. "SOL", "USDC", "jitoSOL"). */
  requiredAsset: string;
  /** Custody required at step entry. */
  requiredCustody: AssetCustody;
  /** For `borrow`, collateral already supplied on the same lending protocol needs no withdraw. */
  acceptedSupplyProtocol?: LendingProtocolId;
  /** Optional secondary input asset (e.g. quoteAsset for CLMM LP). */
  secondaryRequiredAsset?: string;
  /** Underlying on-chain SPL asset symbol produced by this step (e.g. "USDC" even if receipt is "kUSDC"). */
  producedAsset: string;
  /** Custody of the produced asset after this step completes. */
  producedCustody: AssetCustody;
  /** Lending protocol hosting the asset when producedCustody === "protocol-supply" or "collateral". */
  custodyProtocol?: LendingProtocolId;
  /** DEX hosting liquidity when producedCustody === "lp". */
  custodyDex?: "orca" | "raydium" | "meteora";
  /** Owning leg ID for deterministic coalesced lowering transitions. */
  legId?: string;
  /** Budget/amount formula used when synthesizing coalesced upstream conversions. */
  budgetFormula?: string;
}

export type EconomicInvariantKind = "same-protocol-same-asset" | "negative-carry";

export interface EconomicInvariantFinding {
  kind: EconomicInvariantKind;
  severity: "warning" | "danger";
  protocol: LendingProtocolId;
  borrowProtocol?: LendingProtocolId;
  asset: string;
  supplyLegId: string;
  borrowLegId: string;
  supplyAprPct?: number;
  borrowAprPct?: number;
  carrySpreadPct?: number;
  title: string;
  message: string;
  warningCode: string;
}

export interface CompileStrategyOptions {
  /** Explicit UI display locale override (single source of truth for EN/VI output). */
  targetLocale?: "vi" | "en";
  /** Snapshot time for locale-only recompilation. Execution checks still use the wall clock. */
  now?: number;
}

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
  /** Output asset symbol passed downstream (may be receipt like kUSDC). */
  outputSymbol?: string;
  /** Underlying on-chain SPL asset produced by this leg (e.g. "USDC" for supply USDC). */
  producedAsset?: string;
  /** Custody state produced by this leg's output step. */
  producedCustody?: AssetCustody;
  /** Lending protocol holding custody when producedCustody === "protocol-supply". */
  custodyProtocol?: LendingProtocolId;
  /** DEX holding liquidity when producedCustody === "lp". */
  custodyDex?: "orca" | "raydium" | "meteora";
  /** Per-step asset & custody I/O contracts consumed by the Execution Lowering Pass. */
  stepContracts?: Record<string, StepIOContract>;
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
  now?: number;
  isVi: boolean;
  primary: PrimaryAssetBinding;
  evidence: GatheredEvidence;
  resolveMint?: (symbol: string) => string | undefined;
  /** Map from uppercase symbol to resolved SolanaPool (when available). */
  poolBySymbol: ReadonlyMap<string, SolanaPool>;
  /** Formula representing initial total wallet equity in USD (e.g. "capitalUsd" or "capitalQty * spotPrice"). */
  totalEquityExpr: string;
  /** Map from legId -> already-compiled fragment (topological compilation order). */
  compiledById: ReadonlyMap<string, CompiledLegFragment>;
  /** Formula for the gross USD amount allocated to each leg (pre-computed for wallet weight sliders or derived share). */
  legBudgetVarById: ReadonlyMap<string, string>;
  /** Exact wallet-token quantity formula for wallet-funded legs when `ir.capital.denomination === "token"`. */
  walletTokenQtyExprById?: ReadonlyMap<string, string>;
  /** Formula for the RETAINED USD valuation budget of each leg after deducting any downstream derived `sharePct`. */
  legRetainedBudgetVarById: ReadonlyMap<string, string>;
  /** True when >=2 wallet-funded legs exist (so wallet_root fans out in Y-shape). */
  hasWalletFanOut: boolean;
  /** Map from borrowLegId -> repay trigger info including prior borrows drawing from the same reserve. */
  repayTriggerByBorrowId: ReadonlyMap<
    string,
    { triggerLegId: string; reserveLegId: string; triggerVar: string; direction: "drop" | "rise"; priorRepayVars: string[] }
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
  economicFindings?: EconomicInvariantFinding[];
}
