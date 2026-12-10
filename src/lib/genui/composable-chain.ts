import {
  type GenUiAppSpec,
  type GenUiComputedVar,
  type GenUiExecutionEdgeSpec,
  type GenUiExecutionStepProtocol,
  type GenUiExecutionStepSpec,
  type GenUiInputSpec,
  type GenUiWidgetSpec,
} from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import { JITOSOL_MINT } from "@/lib/protocol-simulate";
import { SOL_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import {
  clamp,
  type PromptIntentContext,
  type ShockRangeSpec,
} from "./intent";
import { isTrustedPoolForBaseSymbol } from "./tools";

const MSOL_MINT = "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So";
const BSOL_MINT = "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1";

export interface BuildComposableDeFiChainOptions {
  intentCtx: PromptIntentContext;
  pool: SolanaPool | null;
  isVi: boolean;
  repaired?: boolean;
  prompt?: string;
}

const LOOP_ITERATIONS_RE =
  /(?:lặp(?:\s*lại)?|vòng\s*lặp|loop(?:ing)?|recursive)\s*(?:×|x)?\s*(\d{1,2})\s*(?:vòng|lần|x|×|times?)?|(\d{1,2})\s*(?:vòng\s*lặp|[×x]\s*loops?|loops?)/i;

function detectLoopIterations(promptSource: string): number | undefined {
  if (!promptSource.trim()) return undefined;
  const match = LOOP_ITERATIONS_RE.exec(promptSource);
  if (!match) return undefined;
  const raw = Number(match[1] ?? match[2]);
  if (!Number.isFinite(raw)) return undefined;
  return clamp(Math.round(raw), 2, 6);
}

const REPAY_TRIGGER_RE =
  /(?:(?:giảm|sập|rớt)\s*(?:từ\s*|hơn\s*|trên\s*|>=?\s*)?-?(\d{1,2}(?:\.\d+)?)\s*%|(?:drops?|falls?|crashes?|plunges?)\s*(?:by\s*|over\s*|more\s*than\s*|>=?\s*)?-?(\d{1,2}(?:\.\d+)?)\s*%|(?:<=|dưới|\bsol\b|giá)\s*-(\d{1,2}(?:\.\d+)?)\s*%)/i;

function detectRepayTriggerPct(promptSource: string): number {
  if (!promptSource.trim()) return 25;
  const match = REPAY_TRIGGER_RE.exec(promptSource);
  if (!match) return 25;
  const raw = Number(match[1] ?? match[2] ?? match[3]);
  if (!Number.isFinite(raw)) return 25;
  return clamp(Math.round(raw), 5, 60);
}

export interface ComposableDeFiChainBuildResult {
  spec: GenUiAppSpec;
  title: string;
  edgeLabel: string;
}

function protocolDisplayName(protocol: string | null | undefined): string {
  switch ((protocol ?? "").toLowerCase()) {
    case "jito":
      return "Jito";
    case "marinade":
      return "Marinade";
    case "blazestake":
      return "BlazeStake";
    case "kamino":
      return "Kamino";
    case "marginfi":
      return "Marginfi";
    case "drift":
      return "Drift";
    case "jupiter":
      return "Jupiter";
    case "orca":
      return "Orca";
    case "raydium":
      return "Raydium";
    case "meteora":
      return "Meteora";
    default:
      return "Solana";
  }
}

function buildShockRowValues(
  shockRange: ShockRangeSpec | null,
  lpLowerPct: number,
  lpUpperPct: number,
  extraNegTriggerPct?: number,
): number[] {
  const minPct = shockRange ? Math.round(shockRange.minPct) : -30;
  const maxPct = shockRange ? Math.round(shockRange.maxPct) : 40;

  if (
    minPct === -30 &&
    maxPct === 40 &&
    lpLowerPct === 15 &&
    lpUpperPct === 15 &&
    extraNegTriggerPct === undefined
  ) {
    return [-30, -20, -15, -10, 0, 15, 30, 40];
  }

  const pts = new Set<number>([minPct, 0, maxPct]);

  // Add LP boundary shocks and conditional repay trigger when strictly inside the shock sweep
  if (
    extraNegTriggerPct !== undefined &&
    -extraNegTriggerPct > minPct &&
    -extraNegTriggerPct < 0
  ) {
    pts.add(-Math.round(extraNegTriggerPct));
  }
  if (-lpLowerPct > minPct && -lpLowerPct < 0) pts.add(-Math.round(lpLowerPct));
  if (lpUpperPct > 0 && lpUpperPct < maxPct) pts.add(Math.round(lpUpperPct));

  // Fill clean interior checkpoints on the negative side
  const negSpan = Math.abs(minPct);
  if (negSpan >= 20) {
    const midNeg = -Math.round((negSpan * 0.5) / 5) * 5;
    if (midNeg < 0 && midNeg > minPct) pts.add(midNeg);
  }
  if (negSpan >= 30) {
    const q1 = -Math.round((negSpan * 0.67) / 5) * 5;
    const q2 = -Math.round((negSpan * 0.33) / 5) * 5;
    if (q1 < 0 && q1 > minPct) pts.add(q1);
    if (q2 < 0 && q2 > minPct) pts.add(q2);
  }

  // Fill clean interior checkpoints on the positive side
  if (maxPct >= 20) {
    const midPos = Math.round((maxPct * 0.5) / 5) * 5;
    if (midPos > 0 && midPos < maxPct) pts.add(midPos);
  }
  if (maxPct >= 35) {
    const pHigh = Math.round((maxPct * 0.75) / 5) * 5;
    if (pHigh > 0 && pHigh < maxPct) pts.add(pHigh);
  }

  const sorted = Array.from(pts).sort((a, b) => a - b);
  if (sorted.length <= 8) return sorted;

  // Keep exact endpoints, 0, conditional trigger, LP bounds, and evenly spaced interior points up to 8 rows
  const essential = new Set<number>([minPct, 0, maxPct]);
  if (
    extraNegTriggerPct !== undefined &&
    -extraNegTriggerPct > minPct &&
    -extraNegTriggerPct < 0
  ) {
    essential.add(-Math.round(extraNegTriggerPct));
  }
  if (-lpLowerPct > minPct && -lpLowerPct < 0) essential.add(-Math.round(lpLowerPct));
  if (lpUpperPct > 0 && lpUpperPct < maxPct) essential.add(Math.round(lpUpperPct));

  const trimmed = Array.from(essential);
  for (const val of sorted) {
    if (trimmed.length >= 8) break;
    if (!essential.has(val)) trimmed.push(val);
  }
  return trimmed.sort((a, b) => a - b);
}

function estimateLivePoolBaseApr(pool: SolanaPool | null): number {
  if (!pool) return 35;
  if (
    typeof pool.estimatedBaseApr === "number" &&
    Number.isFinite(pool.estimatedBaseApr) &&
    pool.estimatedBaseApr >= 5
  ) {
    return clamp(Math.round(pool.estimatedBaseApr / 5) * 5, 10, 120);
  }
  if (pool.reserveUsd > 0 && pool.volume24hUsd > 0) {
    const feeRate = (pool.feeTierBps || 25) / 10_000;
    const raw = ((pool.volume24hUsd * feeRate) / pool.reserveUsd) * 365 * 100;
    if (Number.isFinite(raw) && raw >= 5) {
      return clamp(Math.round(raw / 5) * 5, 10, 120);
    }
  }
  return 35;
}

/**
 * Builds a general, parameterized Single-Source-of-Truth composable DeFi chain Micro-App
 * from parsed `PromptIntentContext` (optional liquid staking leg + isolated collateral/borrow leg
 * + optional Jupiter prep swap + optional CLMM LP deployment leg).
 *
 * Uses exact isolated-collateral math (default Kamino Liquidation Threshold 80%, configurable 65–88%),
 * zero-leakage V3 CLMM pairing, smooth hyperbolic APR saturation (<260%), 100% VI/EN localization,
 * and linked `executionSteps[]` verified via both AST (5/5) and Prompt Semantic Fidelity.
 */
export function buildComposableDeFiChainSpec(
  options: BuildComposableDeFiChainOptions,
): ComposableDeFiChainBuildResult {
  const { intentCtx, pool: rawPool, isVi, repaired = false } = options;
  const { params, flags } = intentCtx;

  // Determine active chain legs directly from parsed parameters (zero prompt-specific hardcoding)
  const hasStake =
    params.staking !== null ||
    flags.hasLiquidStaking ||
    params.protocolSteps.some((s) => s.action === "stake");
  const hasBorrow =
    params.lending !== null ||
    flags.hasLeverageOrBorrow ||
    params.protocolSteps.some((s) => s.action === "collateral_borrow");
  const hasLp =
    params.lp !== null ||
    params.lpRange !== null ||
    flags.hasClmmLp ||
    params.protocolSteps.some((s) => s.action === "lp_deposit");
  const paxgLeg = params.allocationLegs.find(
    (leg) => leg.kind === "hedge" || leg.symbol?.toUpperCase() === "PAXG",
  );
  const hasPaxgShield =
    Boolean(paxgLeg) ||
    (params.goldWeightPct !== undefined && params.goldWeightPct > 0) ||
    intentCtx.secondarySymbols.some((s) => s.toUpperCase() === "PAXG") ||
    intentCtx.primarySymbol?.toUpperCase() === "PAXG";

  const reserveLeg = params.allocationLegs.find((leg) => leg.kind === "reserve");
  const hasReserveLeg =
    Boolean(reserveLeg) ||
    params.protocolSteps.some((s) => s.protocol === "reserve" || s.action === "hold");

  const chainPromptSource = [
    options.prompt ?? "",
    ...params.protocolSteps.map((s) => s.clauseText),
  ].join(" ");
  const repayStepClause =
    params.protocolSteps.find((s) => s.action === "repay")?.clauseText ?? "";
  const hasConditionalRepay =
    hasBorrow &&
    hasReserveLeg &&
    (Boolean(repayStepClause) ||
      /(?:trả\s*(?:bớt\s*)?nợ|trả\s*(?:bớt\s*)?vay|tất\s*toán\s*nợ|\brepay(?:ing|ment)?\b|\bpay\s*(?:down|off|back)\b[^.!?;]{0,30}\b(?:debt|loan|kamino|ltv)\b)/i.test(
        chainPromptSource,
      ));
  const repayTriggerDefault = hasConditionalRepay
    ? detectRepayTriggerPct(repayStepClause || chainPromptSource)
    : 25;

  // Distinguish Multi-Branch Portfolio Split (e.g. 50% [Jito->]Kamino->Orca LP + 30% PAXG + 20% USDC Reserve)
  // from Hybrid Staked + Direct-LP Split (e.g. 60% Jito->Kamino / 40% direct Raydium LP).
  const stakeAllocationLeg = params.allocationLegs.find((leg) => leg.kind === "stake");
  const spotAllocationLeg = params.allocationLegs.find((leg) => leg.kind === "spot");
  const lpAllocationLeg = params.allocationLegs.find((leg) => leg.kind === "lp");
  const rawStakeSharePct =
    params.staking?.fractionPct ??
    stakeAllocationLeg?.weightPct ??
    (!hasStake ? spotAllocationLeg?.weightPct : undefined) ??
    (params.allocationLegs.length >= 2 &&
    lpAllocationLeg &&
    lpAllocationLeg.weightPct > 0 &&
    lpAllocationLeg.weightPct < 100
      ? 100 - lpAllocationLeg.weightPct
      : undefined);
  const paxgAllocWeight = paxgLeg?.weightPct ?? params.goldWeightPct;
  const hasDistinctWalletLegs =
    hasReserveLeg ||
    (hasPaxgShield &&
      rawStakeSharePct !== undefined &&
      rawStakeSharePct < 100 &&
      paxgAllocWeight !== undefined &&
      paxgAllocWeight > 0 &&
      rawStakeSharePct + paxgAllocWeight <= 101);
  const isPortfolioBranchSplit =
    hasBorrow &&
    rawStakeSharePct !== undefined &&
    Number.isFinite(rawStakeSharePct) &&
    rawStakeSharePct > 0 &&
    rawStakeSharePct < 100 &&
    hasDistinctWalletLegs;
  const isSplitPrincipal =
    !isPortfolioBranchSplit &&
    hasStake &&
    hasBorrow &&
    hasLp &&
    rawStakeSharePct !== undefined &&
    Number.isFinite(rawStakeSharePct) &&
    rawStakeSharePct > 0 &&
    rawStakeSharePct < 100;
  const stakeShareDefault =
    isPortfolioBranchSplit || isSplitPrincipal
      ? clamp(Math.round(rawStakeSharePct!), 10, 95)
      : 100;

  // Determine protocols & asset symbols
  const principal = params.capital.principal;
  const rawBaseSym =
    principal?.denomination === "token"
      ? principal.unit
      : intentCtx.primarySymbol &&
          !["USDC", "USDT", "PYUSD", "USD", "PAXG"].includes(
            intentCtx.primarySymbol.toUpperCase(),
          )
        ? intentCtx.primarySymbol
        : rawPool && !["ORCA"].includes(rawPool.baseSymbol.toUpperCase())
          ? rawPool.baseSymbol
          : "SOL";
  // When staking an LST (jitoSOL/mSOL/bSOL), the underlying base asset being staked & LP-paired is SOL
  const baseSym =
    hasStake && /^(?:jitosol|msol|bsol)$/i.test(rawBaseSym)
      ? "SOL"
      : rawBaseSym;
  // Strictly enforce base-symbol & non-gold-quote integrity so an ORCA/XAUt0 pool can NEVER leak $3,757 into SOL
  const pool: SolanaPool | null =
    rawPool && isTrustedPoolForBaseSymbol(rawPool, baseSym) ? rawPool : null;
  const spotRef =
    pool && Number.isFinite(pool.priceUsd) && pool.priceUsd > 0 ? pool.priceUsd : 100;
  const quoteSym = params.lp?.pairSymbols?.[1] ?? pool?.quoteSymbol ?? "USDC";

  const rawLstHint =
    params.staking?.outputSymbol ??
    (params.staking?.protocol === "marinade"
      ? "mSOL"
      : (params.staking?.protocol as string | null | undefined) === "blazestake" ||
          /^bsol$/i.test(rawBaseSym) ||
          intentCtx.secondarySymbols.some((s) => /^bsol$/i.test(s))
        ? "bSOL"
        : /^msol$/i.test(rawBaseSym) ||
            intentCtx.secondarySymbols.some((s) => /^msol$/i.test(s))
          ? "mSOL"
          : "jitoSOL");
  const stakeProtocolRaw =
    params.staking?.protocol ??
    (hasStake
      ? rawLstHint.toLowerCase() === "msol"
        ? "marinade"
        : rawLstHint.toLowerCase() === "bsol"
          ? "blazestake"
          : "jito"
      : null);
  const stakeName = protocolDisplayName(
    rawLstHint.toLowerCase() === "bsol" ? "blazestake" : stakeProtocolRaw
  );
  const lstSym = rawLstHint;
  const isJitoNativeStake =
    (stakeProtocolRaw === "jito" || stakeProtocolRaw === null) &&
    lstSym.toLowerCase() === "jitosol";
  const lstMint =
    lstSym.toLowerCase() === "msol"
      ? MSOL_MINT
      : lstSym.toLowerCase() === "bsol"
        ? BSOL_MINT
        : JITOSOL_MINT;
  const collateralSym = hasStake
    ? lstSym
    : params.lending?.collateralSymbol ?? baseSym;

  const lendProtocolRaw = params.lending?.protocol ?? (hasBorrow ? "kamino" : null);
  const lendName = protocolDisplayName(lendProtocolRaw);
  const borrowSym = params.lending?.borrowSymbol ?? "USDC";
  const isKaminoLend = lendProtocolRaw === "kamino" || lendProtocolRaw === null;
  const externalLendUrl =
    lendProtocolRaw === "marginfi"
      ? "https://app.marginfi.com"
      : lendProtocolRaw === "drift"
        ? "https://app.drift.trade"
        : null;

  const lpProtocolRaw: "orca" | "raydium" | "meteora" =
    params.lp?.protocol ??
    (pool?.dexId?.toLowerCase().includes("raydium")
      ? "raydium"
      : pool?.dexId?.toLowerCase().includes("meteora")
        ? "meteora"
        : "orca");
  const lpDexName = protocolDisplayName(lpProtocolRaw);

  // Determine principal slider (USD slider for multi-branch USD portfolios; native token slider otherwise)
  const useUsdPrincipalSlider =
    (isPortfolioBranchSplit || isSplitPrincipal) &&
    principal?.denomination === "usd" &&
    principal.amount > 0;
  const capitalUsdDefault = useUsdPrincipalSlider
    ? Math.max(500, Math.round(principal.amount))
    : 0;
  const capitalUsdStep =
    capitalUsdDefault >= 10_000 && capitalUsdDefault % 1_000 === 0
      ? 1_000
      : capitalUsdDefault % 500 === 0
        ? 500
        : capitalUsdDefault % 100 === 0
          ? 100
          : 50;
  const capitalUsdMin = Math.min(capitalUsdStep, 500);
  const capitalUsdMax = useUsdPrincipalSlider
    ? Math.max(100_000, Math.ceil((capitalUsdDefault * 5) / capitalUsdStep) * capitalUsdStep)
    : 100_000;

  const rawTokenQty =
    principal?.denomination === "token" && principal.amount > 0
      ? principal.amount
      : principal?.denomination === "usd" && principal.amount > 0
        ? Math.max(1, Math.round((principal.amount / spotRef) * 10) / 10)
        : params.capital.resolvedUsd && params.capital.resolvedUsd > 0
          ? Math.max(1, Math.round((params.capital.resolvedUsd / spotRef) * 10) / 10)
          : 100;

  const qtyStep =
    rawTokenQty < 5
      ? 0.1
      : rawTokenQty % 10 === 0
        ? 10
        : rawTokenQty % 5 === 0
          ? 5
          : 1;
  const qtyDefault = Math.round(rawTokenQty / qtyStep) * qtyStep || qtyStep;
  const qtyMin = qtyStep;
  const qtyMax =
    rawTokenQty < 5
      ? Math.max(10, Math.ceil(qtyDefault * 5))
      : Math.max(500, Math.ceil((qtyDefault * 5) / qtyStep) * qtyStep);

  // Numeric defaults grounded directly in parsed prompt params
  const stakeApyDefault =
    Math.round(clamp(params.staking?.aprPct ?? 7, 0.5, 20) * 2) / 2;
  const stakeApyMax = Math.max(20, Math.ceil(stakeApyDefault * 2));

  const collateralBaseUsdForLtv = useUsdPrincipalSlider
    ? capitalUsdDefault * (stakeShareDefault / 100)
    : qtyDefault * (stakeShareDefault / 100) * spotRef;
  const inferredLtvFromExplicitBorrow =
    params.lending?.ltvPct === undefined &&
    params.lending?.explicitBorrowUsd &&
    collateralBaseUsdForLtv > 0
      ? clamp((params.lending.explicitBorrowUsd / collateralBaseUsdForLtv) * 100, 5, 80)
      : undefined;
  const ltvDefault = clamp(
    Math.round(params.lending?.ltvPct ?? inferredLtvFromExplicitBorrow ?? 40),
    5,
    80,
  );
  const borrowAprDefault =
    Math.round(clamp(params.lending?.borrowAprPct ?? 8, 0.5, 50) * 2) / 2;
  const borrowAprMax = Math.max(50, Math.ceil(borrowAprDefault * 2));
  const liqThresholdDefault = clamp(
    Math.round(params.lending?.liquidationLtvPct ?? 80),
    65,
    88,
  );

  const lowerRangeDefault = clamp(
    Math.round(params.lpRange?.lowerPct ?? 15),
    5,
    60,
  );
  const upperRangeDefault = clamp(
    Math.round(params.lpRange?.upperPct ?? lowerRangeDefault),
    5,
    120,
  );
  const isAsymmetricRange =
    Boolean(params.lpRange && !params.lpRange.symmetric) ||
    lowerRangeDefault !== upperRangeDefault;

  // Always honor an explicit swapPct slider when the user specifies a borrow-swap split (even on split-principal chains);
  // auto-pair at exact V3 wBase only when no explicit swap % was given on hybrid split-principal or asymmetric ranges.
  const hasExplicitSwapPct = params.lp?.borrowSwapToBasePct !== undefined;
  const useExplicitSwapSlider =
    hasLp && hasBorrow && (hasExplicitSwapPct || (!isSplitPrincipal && !isAsymmetricRange));
  const optimalV3BasePct = clamp(
    Math.round(computeClmmBaseWeight(lowerRangeDefault, upperRangeDefault) * 100),
    5,
    95,
  );
  const swapPctDefault = clamp(
    Math.round(params.lp?.borrowSwapToBasePct ?? optimalV3BasePct),
    0,
    100,
  );

  const paxgPctDefault = clamp(
    Math.round(paxgLeg?.weightPct ?? params.goldWeightPct ?? params.hedgeShiftPct ?? 25),
    5,
    60,
  );

  const holdDaysDefault = clamp(Math.round(params.horizonDays ?? 30), 7, 180);

  const baseAprDefault = params.lp?.lpAprPct
    ? clamp(Math.round(params.lp.lpAprPct / 5) * 5, 10, 160)
    : estimateLivePoolBaseApr(pool);
  const baseAprMax = Math.max(180, Math.ceil((baseAprDefault * 2) / 20) * 20);

  const shockRows = buildShockRowValues(
    params.shockRange,
    lowerRangeDefault,
    upperRangeDefault,
    hasConditionalRepay ? repayTriggerDefault : undefined,
  );
  const shockSliderMin = Math.min(
    -50,
    Math.floor((Math.min(...shockRows) - 10) / 5) * 5,
  );
  const shockSliderMax = Math.max(
    80,
    Math.ceil((Math.max(...shockRows) + 10) / 5) * 5,
  );

  const rangeLowExpr = isAsymmetricRange ? "lowerRangePct" : "rangePct";
  const rangeHighExpr = isAsymmetricRange ? "upperRangePct" : "rangePct";
  const hasLstDepeg = hasStake && hasBorrow && !isPortfolioBranchSplit;

  // Guarantee total slider count <= 12 (GenUiAppSpecSchema cap) across every chain topology
  const coreInputCount =
    3 +
    (isSplitPrincipal || isPortfolioBranchSplit ? 1 : 0) +
    (hasStake ? 1 : 0) +
    (hasBorrow ? 2 : 0) +
    (hasLstDepeg ? 1 : 0) +
    (hasPaxgShield ? 1 : 0) +
    (useExplicitSwapSlider ? 1 : 0) +
    (hasLp ? (isAsymmetricRange ? 3 : 2) : 0);
  let optionalSlots = Math.max(0, 12 - coreInputCount);
  const preferLiqThresholdSlider =
    hasBorrow && params.lending?.liquidationLtvPct !== undefined;
  let includeRepayTriggerSlider = false;
  let includeLiqThresholdSlider = false;
  let includeBaseAprSlider = false;
  if (hasConditionalRepay && optionalSlots > 0) {
    includeRepayTriggerSlider = true;
    optionalSlots -= 1;
  }
  if (preferLiqThresholdSlider && optionalSlots > 0) {
    includeLiqThresholdSlider = true;
    optionalSlots -= 1;
  }
  if (hasLp && optionalSlots > 0) {
    includeBaseAprSlider = true;
    optionalSlots -= 1;
  }
  if (hasBorrow && !includeLiqThresholdSlider && optionalSlots > 0) {
    includeLiqThresholdSlider = true;
    optionalSlots -= 1;
  }
  const repayTriggerExpr = includeRepayTriggerSlider
    ? "repayTriggerPct"
    : String(repayTriggerDefault);
  const liqThresholdExpr = includeLiqThresholdSlider
    ? "liqThresholdPct"
    : String(liqThresholdDefault);
  const baseAprExpr = includeBaseAprSlider
    ? "baseAprPct"
    : String(baseAprDefault);

  // ── 1. Inputs (strictly <= 12 sliders, exact step alignment) ───────────
  const inputs: GenUiInputSpec[] = [
    useUsdPrincipalSlider
      ? {
          key: "capitalUsd",
          label: isVi ? "Vốn ban đầu ($)" : "Initial Capital ($)",
          kind: "slider",
          min: capitalUsdMin,
          max: capitalUsdMax,
          step: capitalUsdStep,
          defaultValue: capitalUsdDefault,
          unit: "$",
        }
      : {
          key: "solQty",
          label: isVi ? `Số lượng ${baseSym} ban đầu` : `Initial ${baseSym} Principal`,
          kind: "slider",
          min: qtyMin,
          max: qtyMax,
          step: qtyStep,
          defaultValue: qtyDefault,
          unit: baseSym,
        },
    ...(isSplitPrincipal || isPortfolioBranchSplit
      ? [
          {
            key: "stakeSharePct",
            label: hasStake
              ? isVi
                ? `Tỷ trọng Stake ${stakeName} (%)`
                : `${stakeName} Staked Collateral (%)`
              : isVi
                ? `Tỷ trọng Thế chấp ${lendName} (%)`
                : `${lendName} Collateral Share (%)`,
            kind: "slider" as const,
            min: isPortfolioBranchSplit ? 0 : 10,
            max: 100,
            step: 1,
            defaultValue: stakeShareDefault,
            unit: "%",
          },
        ]
      : []),
  ];

  if (hasStake) {
    inputs.push({
      key: "stakeApyPct",
      label: isVi ? `Lãi suất Stake ${stakeName} (%/năm)` : `${stakeName} Staking APY (%)`,
      kind: "slider",
      min: 0,
      max: stakeApyMax,
      step: 0.5,
      defaultValue: stakeApyDefault,
      unit: "%",
    });
  }

  if (hasBorrow) {
    inputs.push(
      {
        key: "ltvPct",
        label: isVi ? `Tỷ lệ vay LTV ${lendName} (%)` : `${lendName} Borrow LTV (%)`,
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: ltvDefault,
        unit: "%",
      },
      {
        key: "borrowAprPct",
        label: isVi ? `Lãi vay ${borrowSym} ${lendName} (%/năm)` : `${lendName} ${borrowSym} Borrow APR (%)`,
        kind: "slider",
        min: 0,
        max: borrowAprMax,
        step: 0.5,
        defaultValue: borrowAprDefault,
        unit: "%",
      },
    );
    if (includeLiqThresholdSlider) {
      inputs.push({
        key: "liqThresholdPct",
        label: isVi ? `Ngưỡng thanh lý ${lendName} (%)` : `${lendName} Liq. Threshold (%)`,
        kind: "slider",
        min: 65,
        max: 88,
        step: 1,
        defaultValue: liqThresholdDefault,
        unit: "%",
      });
    }
  }

  if (hasLstDepeg) {
    inputs.push({
      key: "lstDepegPct",
      label: isVi ? `Lệch neo ${lstSym} (%)` : `${lstSym} Depeg Stress (%)`,
      kind: "slider",
      min: 0,
      max: 10,
      step: 0.5,
      defaultValue: 0,
      unit: "%",
    });
  }

  if (hasPaxgShield) {
    inputs.push({
      key: "paxgPct",
      label: isVi ? "Khiên Vàng PAXG (%)" : "PAXG Gold Shield (%)",
      kind: "slider",
      min: 0,
      max: isPortfolioBranchSplit ? 80 : 60,
      step: 1,
      defaultValue: paxgPctDefault,
      unit: "%",
    });
  }

  if (includeRepayTriggerSlider) {
    inputs.push({
      key: "repayTriggerPct",
      label: isVi ? `Ngưỡng trả nợ ${lendName} (%)` : `${lendName} Repay Trigger (%)`,
      kind: "slider",
      min: 5,
      max: 60,
      step: 1,
      defaultValue: repayTriggerDefault,
      unit: "%",
    });
  }

  if (useExplicitSwapSlider) {
    inputs.push({
      key: "swapPct",
      label: isVi
        ? `Đổi ${borrowSym} → ${baseSym} (Jupiter)`
        : `${borrowSym} → ${baseSym} Swap (Jupiter)`,
      kind: "slider",
      min: 0,
      max: 100,
      step: 1,
      defaultValue: swapPctDefault,
      unit: "%",
    });
  }

  if (hasLp) {
    if (isAsymmetricRange) {
      inputs.push(
        {
          key: "lowerRangePct",
          label: isVi ? `Biên dưới LP ${lpDexName} (%)` : `${lpDexName} LP Lower Bound (%)`,
          kind: "slider",
          min: 5,
          max: 60,
          step: 1,
          defaultValue: lowerRangeDefault,
          unit: "%",
        },
        {
          key: "upperRangePct",
          label: isVi ? `Biên trên LP ${lpDexName} (%)` : `${lpDexName} LP Upper Bound (%)`,
          kind: "slider",
          min: 5,
          max: 120,
          step: 1,
          defaultValue: upperRangeDefault,
          unit: "%",
        },
      );
    } else {
      inputs.push({
        key: "rangePct",
        label: isVi ? `Khung giá LP ${lpDexName} (±%)` : `${lpDexName} CLMM LP Range (±%)`,
        kind: "slider",
        min: 5,
        max: 60,
        step: 1,
        defaultValue: lowerRangeDefault,
        unit: "%",
      });
    }

    if (includeBaseAprSlider) {
      inputs.push({
        key: "baseAprPct",
        label: isVi ? `APR nền pool ${lpDexName} (%)` : `${lpDexName} Pool Reference APR (%)`,
        kind: "slider",
        min: 5,
        max: baseAprMax,
        step: 1,
        defaultValue: baseAprDefault,
        unit: "%",
      });
    }

    inputs.push({
      key: "timeInRangePct",
      label: isVi ? "Thời gian trong khung (%)" : "Time in Range (%)",
      kind: "slider",
      min: 10,
      max: 100,
      step: 1,
      defaultValue: 75,
      unit: "%",
    });
  }

  inputs.push(
    {
      key: "holdDays",
      label: isVi ? "Kỳ hạn mô phỏng (ngày)" : "Simulation Horizon (days)",
      kind: "slider",
      min: 7,
      max: 180,
      step: 1,
      defaultValue: holdDaysDefault,
      unit: isVi ? "ngày" : "d",
    },
    {
      key: "shockPct",
      label: isVi ? `Kịch bản giá ${baseSym} (%)` : `${baseSym} Price Shock (%)`,
      kind: "slider",
      min: shockSliderMin,
      max: shockSliderMax,
      step: 1,
      defaultValue: 0,
      unit: "%",
    },
  );

  // ── 2. Exact Closed-Form AST Formulas (Zero-Leakage Isolated Collateral + V3 CLMM) ──
  const isAnySplit = isSplitPrincipal || isPortfolioBranchSplit;
  const totalPrincipalVar = isAnySplit ? "initialEquityUsd" : "initialCollateralUsd";
  const collateralBaseVar = isAnySplit ? "stakedCollateralUsd" : "initialCollateralUsd";
  const collateralQtyVar = isAnySplit ? "stakedSolQty" : "solQty";

  const computed: GenUiComputedVar[] = [
    ...(isPortfolioBranchSplit
      ? [
          ...(useUsdPrincipalSlider
            ? [
                { key: "initialEquityUsd", formula: "capitalUsd" },
                { key: "solQty", formula: "safeDiv(capitalUsd, max(spotPrice, 0.000001))" },
              ]
            : [{ key: "initialEquityUsd", formula: "solQty * spotPrice" }]),
          {
            key: "stakedCollateralUsd",
            formula: hasPaxgShield
              ? "safeDiv(initialEquityUsd * stakeSharePct, max(100, stakeSharePct + paxgPct))"
              : "initialEquityUsd * (stakeSharePct / 100)",
          },
          { key: "stakedSolQty", formula: "safeDiv(stakedCollateralUsd, max(spotPrice, 0.000001))" },
          {
            key: "reservePct",
            formula: hasPaxgShield
              ? "max(100 - stakeSharePct - paxgPct, 0)"
              : "max(100 - stakeSharePct, 0)",
          },
          { key: "reserveUsdcUsd", formula: "initialEquityUsd * (reservePct / 100)" },
        ]
      : isSplitPrincipal
        ? [
            ...(useUsdPrincipalSlider
              ? [
                  { key: "initialEquityUsd", formula: "capitalUsd" },
                  { key: "solQty", formula: "safeDiv(capitalUsd, max(spotPrice, 0.000001))" },
                ]
              : [{ key: "initialEquityUsd", formula: "solQty * spotPrice" }]),
            { key: "stakedSolQty", formula: "solQty * (stakeSharePct / 100)" },
            { key: "directSolQty", formula: "solQty * (max(100 - stakeSharePct, 0) / 100)" },
            { key: "stakedCollateralUsd", formula: "stakedSolQty * spotPrice" },
            { key: "directSolUsd0", formula: "directSolQty * spotPrice" },
          ]
        : [{ key: "initialCollateralUsd", formula: "solQty * spotPrice" }]),
    { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
    {
      key: "jitoGrowth",
      formula: hasStake
        ? "1 + (stakeApyPct / 100) * (holdDays / 365)"
        : "1",
    },
    ...(hasLstDepeg
      ? [{ key: "lstPegFactor", formula: "max(1 - lstDepegPct / 100, 0.5)" }]
      : []),
    {
      key: "collateralValUsd",
      formula: hasLstDepeg
        ? `${collateralQtyVar} * jitoGrowth * simPrice * lstPegFactor`
        : `${collateralQtyVar} * jitoGrowth * simPrice`,
    },
    {
      key: "stakingYieldUsd",
      formula: hasLstDepeg
        ? `${collateralQtyVar} * (jitoGrowth - 1) * simPrice * lstPegFactor`
        : `${collateralQtyVar} * (jitoGrowth - 1) * simPrice`,
    },
  ];

  if (hasBorrow) {
    computed.push(
      { key: "borrowUsd", formula: `${collateralBaseVar} * (ltvPct / 100)` },
      {
        key: "borrowCostUsd",
        formula: "borrowUsd * (borrowAprPct / 100) * (holdDays / 365)",
      },
      ...(isPortfolioBranchSplit && hasConditionalRepay
        ? [
            { key: "grossDebtUsd", formula: "borrowUsd + borrowCostUsd" },
            {
              key: "repayUsedUsd",
              formula: `if(shockPct <= -${repayTriggerExpr}, min(reserveUsdcUsd, grossDebtUsd), 0)`,
            },
            { key: "totalDebtUsd", formula: "max(grossDebtUsd - repayUsedUsd, 0)" },
            {
              key: "reserveAfterRepayUsd",
              formula: "max(reserveUsdcUsd - repayUsedUsd, 0)",
            },
          ]
        : isPortfolioBranchSplit
          ? [
              { key: "totalDebtUsd", formula: "borrowUsd + borrowCostUsd" },
              { key: "reserveAfterRepayUsd", formula: "reserveUsdcUsd" },
            ]
          : [{ key: "totalDebtUsd", formula: "borrowUsd + borrowCostUsd" }]),
      {
        key: "horizonLtvPct",
        formula: "clamp(pct(totalDebtUsd, max(collateralValUsd, 0.01)), 0, 200)",
      },
      {
        key: "healthFactor",
        formula: `if(totalDebtUsd > 0.01, safeDiv(collateralValUsd * (${liqThresholdExpr} / 100), totalDebtUsd), 99)`,
      },
      {
        key: "liquidationPrice",
        formula: hasLstDepeg
          ? `if(totalDebtUsd > 0.01, safeDiv(totalDebtUsd, max(${collateralQtyVar} * jitoGrowth * lstPegFactor * (${liqThresholdExpr} / 100), 0.000001)), 0)`
          : `if(totalDebtUsd > 0.01, safeDiv(totalDebtUsd, max(${collateralQtyVar} * jitoGrowth * (${liqThresholdExpr} / 100), 0.000001)), 0)`,
      },
      {
        key: "liqPenaltyUsd",
        formula:
          "if(healthFactor < 1, min(collateralValUsd, totalDebtUsd * 0.05), 0)",
      },
      ...(isAnySplit
        ? []
        : [
            {
              key: "unencumberedCollateralUsd",
              formula: `max(${collateralBaseVar} - borrowUsd, 0)`,
            },
          ]),
      {
        key: "kaminoNetEquityUsd",
        formula: "max(collateralValUsd - totalDebtUsd - liqPenaltyUsd, 0)",
      },
    );
  } else {
    computed.push(
      { key: "borrowUsd", formula: "0" },
      { key: "borrowCostUsd", formula: "0" },
      { key: "totalDebtUsd", formula: "0" },
      { key: "horizonLtvPct", formula: "0" },
      { key: "healthFactor", formula: "99" },
      { key: "liquidationPrice", formula: "0" },
      { key: "liqPenaltyUsd", formula: "0" },
      { key: "kaminoNetEquityUsd", formula: "collateralValUsd" },
    );
  }

  const activePoolFundingExpr = hasBorrow ? "borrowUsd" : collateralBaseVar;

  if (isPortfolioBranchSplit) {
    if (hasPaxgShield) {
      computed.push(
        {
          key: "paxgCapUsd",
          formula: "safeDiv(initialEquityUsd * paxgPct, max(100, stakeSharePct + paxgPct))",
        },
        {
          key: "paxgValUsd",
          formula:
            "paxgCapUsd * (1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25))",
        },
      );
    } else {
      computed.push(
        { key: "paxgCapUsd", formula: "0" },
        { key: "paxgValUsd", formula: "0" },
      );
    }
    computed.push({
      key: "lpBudgetUsd",
      formula: activePoolFundingExpr,
    });
  } else if (hasPaxgShield) {
    computed.push(
      {
        key: "paxgCapUsd",
        formula: `${activePoolFundingExpr} * (paxgPct / 100)`,
      },
      {
        key: "paxgValUsd",
        formula:
          "paxgCapUsd * (1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25))",
      },
      // Computed independently from paxgPct (no dependency on paxgCapUsd) so breakdown stays pure
      {
        key: "lpBudgetUsd",
        formula: isSplitPrincipal
          ? `directSolUsd0 + ${activePoolFundingExpr} * (max(100 - paxgPct, 0) / 100)`
          : `${activePoolFundingExpr} * (max(100 - paxgPct, 0) / 100)`,
      },
    );
  } else {
    computed.push(
      { key: "paxgCapUsd", formula: "0" },
      { key: "paxgValUsd", formula: "0" },
      {
        key: "lpBudgetUsd",
        formula: isSplitPrincipal
          ? `directSolUsd0 + ${activePoolFundingExpr}`
          : activePoolFundingExpr,
      },
    );
  }

  if (hasLp) {
    computed.push(
      { key: "pa", formula: `spotPrice * max(1 - ${rangeLowExpr} / 100, 0.05)` },
      { key: "pb", formula: `spotPrice * (1 + ${rangeHighExpr} / 100)` },
      { key: "sqrtP0", formula: "sqrt(max(spotPrice, 0.000001))" },
      { key: "sqrtPa", formula: "sqrt(max(pa, 0.000001))" },
      { key: "sqrtPb", formula: "sqrt(max(pb, 0.000001))" },
      {
        key: "unitBase0",
        formula: "max(safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb), 0.000001)",
      },
      { key: "unitQuote0", formula: "max(sqrtP0 - sqrtPa, 0.000001)" },
      {
        key: "unitVal0",
        formula: "max(unitQuote0 + spotPrice * unitBase0, 0.000001)",
      },
      {
        key: "wBase",
        formula: "clamp(safeDiv(spotPrice * unitBase0, unitVal0), 0.05, 0.95)",
      },
      ...(isSplitPrincipal && !useExplicitSwapSlider
        ? [
            { key: "targetLpBaseUsd", formula: "lpBudgetUsd * wBase" },
            {
              key: "swapSolToUsdcUsd",
              formula: "max(directSolUsd0 - targetLpBaseUsd, 0)",
            },
            {
              key: "swapUsdcToSolUsd",
              formula: "max(targetLpBaseUsd - directSolUsd0, 0)",
            },
            {
              key: "swapToBaseUsd",
              formula: "abs(targetLpBaseUsd - directSolUsd0)",
            },
            { key: "lpPrincipalUsd", formula: "lpBudgetUsd" },
            { key: "idleBorrowPct", formula: "0" },
          ]
        : isSplitPrincipal && useExplicitSwapSlider
          ? [
              { key: "swapSolToUsdcUsd", formula: "0" },
              {
                key: "swapUsdcToSolUsd",
                formula: hasPaxgShield
                  ? "borrowUsd * (max(100 - paxgPct, 0) / 100) * (swapPct / 100)"
                  : "borrowUsd * (swapPct / 100)",
              },
              { key: "swapToBaseUsd", formula: "swapUsdcToSolUsd" },
              {
                key: "usdcKeptUsd",
                formula: hasPaxgShield
                  ? "max(borrowUsd * (max(100 - paxgPct, 0) / 100) - swapUsdcToSolUsd, 0)"
                  : "max(borrowUsd - swapUsdcToSolUsd, 0)",
              },
              {
                key: "lpPrincipalUsd",
                formula:
                  "min(safeDiv(directSolUsd0 + swapUsdcToSolUsd, wBase), safeDiv(usdcKeptUsd, max(1 - wBase, 0.05)))",
              },
              { key: "lpBaseUsedUsd", formula: "lpPrincipalUsd * wBase" },
              { key: "lpQuoteUsedUsd", formula: "lpPrincipalUsd * max(1 - wBase, 0.05)" },
              {
                key: "residualIdleUsd0",
                formula: "max(lpBudgetUsd - lpPrincipalUsd, 0)",
              },
              {
                key: "idleBorrowPct",
                formula: "if(borrowUsd > 0.01, pct(residualIdleUsd0, borrowUsd), 0)",
              },
            ]
          : [
              {
                key: "swapToBaseUsd",
                formula: useExplicitSwapSlider
                  ? "lpBudgetUsd * (swapPct / 100)"
                  : "lpBudgetUsd * wBase",
              },
              {
                key: "usdcKeptUsd",
                formula: "max(lpBudgetUsd - swapToBaseUsd, 0)",
              },
              {
                key: "lpPrincipalUsd",
                formula: useExplicitSwapSlider
                  ? "min(safeDiv(swapToBaseUsd, wBase), safeDiv(usdcKeptUsd, max(1 - wBase, 0.05)))"
                  : "lpBudgetUsd",
              },
              { key: "lpBaseUsedUsd", formula: "lpPrincipalUsd * wBase" },
              { key: "lpQuoteUsedUsd", formula: "lpPrincipalUsd * max(1 - wBase, 0.05)" },
              {
                key: "residualIdleUsd0",
                formula: "max(lpBudgetUsd - lpPrincipalUsd, 0)",
              },
              ...(hasBorrow
                ? [
                    {
                      key: "idleBorrowPct",
                      formula: "if(borrowUsd > 0.01, pct(residualIdleUsd0, borrowUsd), 0)",
                    },
                  ]
                : []),
            ]),
      { key: "liqL", formula: "safeDiv(lpPrincipalUsd, unitVal0)" },
      {
        key: "lpPosUsd",
        formula:
          "if(simPrice <= pa, liqL * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice, if(simPrice >= pb, liqL * (sqrtPb - sqrtPa), liqL * (2 * sqrt(max(simPrice, 0.000001)) - sqrtPa - safeDiv(simPrice, sqrtPb))))",
      },
      { key: "lpHodlUsd", formula: "liqL * (unitBase0 * simPrice + unitQuote0)" },
      {
        key: "ilUsd",
        formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - lpHodlUsd, 0))",
      },
      {
        key: "ilPct",
        formula: "if(lpHodlUsd > 0.01, pct(ilUsd, lpHodlUsd), 0)",
      },
      {
        key: "rawConc",
        formula:
          "safeDiv(2, max(2 - sqrt(safeDiv(pa, max(spotPrice, 0.000001))) - sqrt(safeDiv(spotPrice, max(pb, 0.000001))), 0.04))",
      },
      {
        key: "anchoredBaseApr",
        formula: `if(${baseAprExpr} <= 200, ${baseAprExpr}, 200 + safeDiv(40 * (${baseAprExpr} - 200), 40 + (${baseAprExpr} - 200)))`,
      },
      {
        key: "effAprPct",
        formula:
          "if(lpPrincipalUsd <= 0.01 || simPrice <= pa || simPrice >= pb, 0, safeDiv(260 * anchoredBaseApr * safeDiv(rawConc, 10.3787), max((260 - anchoredBaseApr) + anchoredBaseApr * safeDiv(rawConc, 10.3787), 0.01)))",
      },
      {
        key: "lpFeesUsd",
        formula:
          "if(simPrice <= pa || simPrice >= pb, 0, lpPrincipalUsd * (effAprPct / 100) * (holdDays / 365) * (timeInRangePct / 100))",
      },
      ...(isSplitPrincipal && !useExplicitSwapSlider
        ? [
            {
              key: "lpNetValUsd",
              formula: "lpPosUsd + lpFeesUsd",
            },
          ]
        : [
            {
              key: "residualValUsd",
              formula: isSplitPrincipal
                ? "max(directSolUsd0 + swapUsdcToSolUsd - lpBaseUsedUsd, 0) * safeDiv(simPrice, max(spotPrice, 0.000001)) + max(usdcKeptUsd - lpQuoteUsedUsd, 0)"
                : "max(swapToBaseUsd - lpBaseUsedUsd, 0) * safeDiv(simPrice, max(spotPrice, 0.000001)) + max(usdcKeptUsd - lpQuoteUsedUsd, 0)",
            },
            {
              key: "lpNetValUsd",
              formula: "lpPosUsd + residualValUsd + lpFeesUsd",
            },
          ]),
    );
  } else {
    computed.push(
      { key: "lpPrincipalUsd", formula: "0" },
      { key: "effAprPct", formula: "0" },
      { key: "lpFeesUsd", formula: "0" },
      { key: "lpNetValUsd", formula: hasBorrow ? "lpBudgetUsd" : "0" },
    );
  }

  const grossEquityExpr = isPortfolioBranchSplit
    ? hasPaxgShield
      ? "kaminoNetEquityUsd + lpNetValUsd + paxgValUsd + reserveAfterRepayUsd"
      : "kaminoNetEquityUsd + lpNetValUsd + reserveAfterRepayUsd"
    : hasBorrow
      ? hasPaxgShield
        ? "kaminoNetEquityUsd + lpNetValUsd + paxgValUsd"
        : "kaminoNetEquityUsd + lpNetValUsd"
      : hasLp
        ? hasPaxgShield
          ? "lpNetValUsd + paxgValUsd + (stakingYieldUsd * (max(100 - paxgPct, 0) / 100) * wBase)"
          : "lpNetValUsd + (stakingYieldUsd * wBase)"
        : hasPaxgShield
          ? "(collateralValUsd * (max(100 - paxgPct, 0) / 100)) + paxgValUsd"
          : "collateralValUsd";

  computed.push(
    {
      key: "txFrictionUsd",
      formula: hasLp
        ? "swapToBaseUsd * 0.0012 + paxgCapUsd * 0.0012 + 1.5"
        : "paxgCapUsd * 0.0012 + 1.5",
    },
    {
      key: "totalEquityUsd",
      formula: `max((${grossEquityExpr}) - txFrictionUsd, 0)`,
    },
    { key: "netPnlUsd", formula: `totalEquityUsd - ${totalPrincipalVar}` },
    {
      key: "netRoeAprPct",
      formula:
        `safeDiv(netPnlUsd, max(${totalPrincipalVar}, 1)) * safeDiv(365, max(holdDays, 1)) * 100`,
    },
    {
      key: "holdBasePnlUsd",
      formula: `solQty * simPrice - ${totalPrincipalVar}`,
    },
    { key: "vsHoldSolUsd", formula: "netPnlUsd - holdBasePnlUsd" },
  );

  // ── 3. Widgets (4 KPIs + Alert + Gauge + Chart + Clean Breakdown + Shock Matrix) ──
  const widgets: GenUiWidgetSpec[] = [
    {
      type: "kpi-grid",
      title: isVi ? "Tổng quan chiến lược" : "Strategy Summary",
      items: [
        ...(hasBorrow
          ? [
              {
                label: isVi
                  ? `Giá thanh lý ${lendName}`
                  : `${lendName} Liquidation Price`,
                formula: "liquidationPrice",
                format: "price" as const,
              },
            ]
          : [
              {
                label: isVi
                  ? `Giá trị vị thế (${baseSym})`
                  : `Position Value (${baseSym})`,
                formula: "totalEquityUsd",
                format: "usd" as const,
              },
            ]),
        {
          label: isVi ? "Lợi nhuận ròng kỳ hạn" : "Horizon Net PnL",
          formula: "netPnlUsd",
          format: "usd_signed",
          positiveWhen: "gt0",
        },
        ...(hasBorrow
          ? [
              {
                label: isVi ? `Health Factor (${lendName})` : `${lendName} Health Factor`,
                formula: "healthFactor",
                format: "number" as const,
                positiveWhen: "gt0" as const,
              },
            ]
          : [
              {
                label: isVi ? "APR hiệu dụng LP" : "Effective LP APR",
                formula: "effAprPct",
                format: "pct" as const,
                positiveWhen: "gt0" as const,
              },
            ]),
        {
          label: isVi ? "ROE ròng quy năm" : "Net ROE (%/yr)",
          formula: "netRoeAprPct",
          format: "pct_signed",
          positiveWhen: "gt0",
        },
      ],
    },
  ];

  if (hasBorrow) {
    widgets.push(
      {
        type: "alert",
        conditionFormula: "healthFactor < 1.25",
        severity: "danger",
        title: isVi
          ? `Rủi ro thanh lý ${lendName}`
          : `${lendName} Liquidation Risk`,
        message: isVi
          ? `Health Factor dưới 1.25 ở kịch bản này — giảm LTV hoặc thêm ${collateralSym} thế chấp.`
          : `Health Factor below 1.25 here — lower LTV or add ${collateralSym} collateral.`,
        metricFormula: "healthFactor",
        metricFormat: "number",
      },
      ...(hasLp
        ? [
            {
              type: "alert" as const,
              conditionFormula: "idleBorrowPct >= 20",
              severity: "warning" as const,
              title: isVi
                ? "Vốn vay nằm ngoài pool LP"
                : "Idle Borrowed Capital",
              message: isVi
                ? `Hơn 20% ${borrowSym} vay chưa vào pool LP — chỉnh tỷ lệ đổi Jupiter để tối ưu.`
                : `Over 20% of borrowed ${borrowSym} sits outside LP — adjust Jupiter swap split.`,
              metricFormula: "idleBorrowPct",
              metricFormat: "pct" as const,
            },
          ]
        : []),
      ...(isPortfolioBranchSplit
        ? [
            {
              type: "alert" as const,
              conditionFormula: hasPaxgShield
                ? "stakeSharePct + paxgPct > 100"
                : "stakeSharePct > 100",
              severity: "warning" as const,
              title: isVi
                ? "Tổng tỷ trọng vượt 100%"
                : "Total Weight Exceeds 100%",
              message: isVi
                ? "Giảm tỷ trọng nhánh Stake hoặc PAXG để tổng vốn phân bổ không vượt 100%."
                : "Lower Stake or PAXG weight so total portfolio allocation stays within 100%.",
              metricFormula: hasPaxgShield
                ? "max(stakeSharePct + paxgPct - 100, 0)"
                : "max(stakeSharePct - 100, 0)",
              metricFormat: "pct" as const,
            },
          ]
        : []),
      {
        type: "gauge",
        label: isVi ? `LTV ${lendName}` : `${lendName} LTV`,
        valueFormula: "horizonLtvPct",
        min: 0,
        max: 100,
        warnAt: 60,
        dangerAt: 75,
        format: "pct",
      },
    );
  }

  const chartMin = Math.min(-50, shockSliderMin);
  const chartMax = Math.max(60, Math.min(300, shockSliderMax));
  widgets.push({
    type: "chart",
    title: isVi
      ? `PnL so với giữ ${baseSym}`
      : `PnL vs Hold ${baseSym}`,
    chartType: "area",
    xVar: "shockPct",
    xMin: chartMin,
    xMax: chartMax,
    steps: 23,
    xLabel: isVi ? `Kịch bản giá ${baseSym}` : `${baseSym} Price Shock`,
    xFormat: "pct_signed",
    yFormat: "usd_signed",
    referenceXFormula: "shockPct",
    referenceXLabel: isVi ? "Kịch bản" : "Shock",
    zeroLine: true,
    series: [
      {
        key: "chainPnl",
        label: isVi ? "Chiến lược" : "Strategy",
        formula: "netPnlUsd",
        color: "emerald",
      },
      {
        key: "holdPnl",
        label: isVi ? `Giữ ${baseSym}` : `Hold ${baseSym}`,
        formula: "holdBasePnlUsd",
        color: "sky",
      },
    ],
  });

  if (isPortfolioBranchSplit) {
    widgets.push({
      type: "breakdown",
      title: isVi ? "Phân bổ vốn các nhánh" : "Multi-Branch Capital Split",
      items: [
        {
          label: hasStake
            ? isVi
              ? `Stake ${stakeName} → ${lendName}${hasLp ? ` → ${lpDexName}` : ""}`
              : `${stakeName} Stake → ${lendName}${hasLp ? ` → ${lpDexName}` : ""}`
            : isVi
              ? `Thế chấp ${baseSym} → ${lendName}${hasLp ? ` → ${lpDexName}` : ""}`
              : `${baseSym} Collateral → ${lendName}${hasLp ? ` → ${lpDexName}` : ""}`,
          formula: "stakedCollateralUsd",
          format: "usd",
          color: "sky",
        },
        ...(hasPaxgShield
          ? [
              {
                label: "PAXG",
                formula: "paxgCapUsd",
                format: "usd" as const,
                color: "amber" as const,
              },
            ]
          : []),
        {
          label: isVi ? `${borrowSym} dự phòng` : `${borrowSym} Reserve`,
          formula: "reserveUsdcUsd",
          format: "usd",
          color: "emerald",
        },
      ],
    });
  } else if (hasBorrow && hasLp && hasPaxgShield) {
    widgets.push({
      type: "breakdown",
      title: isVi
        ? `Phân bổ ${borrowSym} vay`
        : `Borrowed ${borrowSym} Split`,
      items: [
        {
          label: isVi ? `Vốn LP ${lpDexName}` : `${lpDexName} LP Capital`,
          formula: "lpPrincipalUsd",
          format: "usd",
          color: "emerald",
        },
        {
          label: isVi ? "PAXG" : "PAXG",
          formula: "paxgCapUsd",
          format: "usd",
          color: "amber",
        },
        ...(useExplicitSwapSlider
          ? [
              {
                label: isVi ? `${borrowSym} dự phòng` : `${borrowSym} Reserve`,
                formula: "residualIdleUsd0",
                format: "usd" as const,
                color: "sky" as const,
              },
            ]
          : []),
      ],
    });
  } else if (!hasBorrow && hasLp && hasPaxgShield) {
    widgets.push({
      type: "breakdown",
      title: isVi ? "Phân bổ vốn" : "Capital Split",
      items: [
        {
          label: isVi ? `Vốn LP ${lpDexName}` : `${lpDexName} LP Capital`,
          formula: "lpPrincipalUsd",
          format: "usd",
          color: "emerald",
        },
        {
          label: "PAXG",
          formula: "paxgCapUsd",
          format: "usd",
          color: "amber",
        },
      ],
    });
  } else if (isSplitPrincipal && hasBorrow && hasLp) {
    widgets.push({
      type: "breakdown",
      title: isVi
        ? `Phân bổ ${baseSym} gốc (Stake & LP trực tiếp)`
        : `${baseSym} Principal Split (Staked vs Direct LP)`,
      items: [
        {
          label: isVi
            ? `Stake ${stakeName} → ${lendName}`
            : `${stakeName} Stake → ${lendName}`,
          formula: "stakedCollateralUsd",
          format: "usd",
          color: "sky",
        },
        {
          label: isVi
            ? `${baseSym} trực tiếp vào LP ${lpDexName}`
            : `Direct ${baseSym} to ${lpDexName} LP`,
          formula: "directSolUsd0",
          format: "usd",
          color: "emerald",
        },
      ],
    });
  } else if (hasBorrow && hasLp) {
    widgets.push({
      type: "breakdown",
      title: isVi ? "Cơ cấu vốn" : "Capital Structure",
      items: [
        {
          label: isVi
            ? `Thế chấp ròng (${lendName})`
            : `Net Collateral (${lendName})`,
          formula: "unencumberedCollateralUsd",
          format: "usd",
          color: "sky",
        },
        {
          label: isVi
            ? `${borrowSym} vay (${lpDexName} LP)`
            : `Borrowed ${borrowSym} (${lpDexName} LP)`,
          formula: "borrowUsd",
          format: "usd",
          color: "emerald",
        },
      ],
    });
  } else if (hasBorrow && hasPaxgShield) {
    widgets.push({
      type: "breakdown",
      title: isVi
        ? `Phân bổ ${borrowSym} vay`
        : `Borrowed ${borrowSym} Split`,
      items: [
        {
          label: "PAXG",
          formula: "paxgCapUsd",
          format: "usd",
          color: "amber",
        },
        {
          label: isVi ? `${borrowSym} dự phòng` : `${borrowSym} Reserve`,
          formula: "lpBudgetUsd",
          format: "usd",
          color: "sky",
        },
      ],
    });
  } else if (hasBorrow) {
    widgets.push({
      type: "breakdown",
      title: isVi
        ? `Thế chấp & Nợ ${lendName}`
        : `${lendName} Collateral & Debt`,
      items: [
        {
          label: isVi ? `Vốn ròng ${lendName}` : `${lendName} Net Equity`,
          formula: "kaminoNetEquityUsd",
          format: "usd",
          color: "emerald",
        },
        {
          label: isVi ? `Nợ ${borrowSym}` : `${borrowSym} Debt`,
          formula: "totalDebtUsd",
          format: "usd",
          color: "amber",
        },
      ],
    });
  }

  widgets.push({
    type: "scenario-table",
    title: isVi ? `Sốc giá ${baseSym}` : `${baseSym} Price Shocks`,
    rowVar: "shockPct",
    rowValues: shockRows,
    rowLabel: isVi ? "Sốc giá" : "Shock",
    rowLabelFormat: "pct_signed",
    columns: [
      {
        label: isVi ? `Giá ${baseSym}` : `${baseSym} Price`,
        formula: "simPrice",
        format: "price",
      },
      ...(hasBorrow
        ? [
            {
              label: "Health Factor",
              formula: "healthFactor",
              format: "number" as const,
            },
          ]
        : []),
      ...(hasLp
        ? [
            {
              label: "IL (%)",
              formula: "ilPct",
              format: "pct_signed" as const,
              highlightNegative: true,
            },
          ]
        : []),
      {
        label: isVi ? "PnL ròng" : "Net PnL",
        formula: "netPnlUsd",
        format: "usd_signed",
        highlightNegative: true,
      },
      {
        label: isVi ? `So với giữ ${baseSym}` : `vs Hold ${baseSym}`,
        formula: "vsHoldSolUsd",
        format: "usd_signed",
        highlightNegative: true,
      },
    ],
  });

  // ── 4. Linked Multi-Protocol Execution Steps & 2D DAG Edges (Single Source of Truth) ──
  const detectedLoopIterations = detectLoopIterations(chainPromptSource);
  const loopIterations =
    detectedLoopIterations !== undefined &&
    hasBorrow &&
    !isSplitPrincipal &&
    !isPortfolioBranchSplit
      ? detectedLoopIterations
      : undefined;

  const executionSteps: GenUiExecutionStepSpec[] = [];
  let prevStepId: string | undefined;

  if (hasStake) {
    const stakeUsesNonPaxgLeg = !hasBorrow && hasPaxgShield;
    executionSteps.push({
      id: "step_stake",
      protocol: isJitoNativeStake ? "jito" : "jupiter",
      action: isJitoNativeStake ? "stake" : "swap",
      fundingSource: "wallet",
      ...(isPortfolioBranchSplit ? { branchGroup: "branch_yield" } : {}),
      ...(loopIterations ? { loopIterations } : {}),
      title: isJitoNativeStake
        ? isVi
          ? `Stake ${baseSym} qua ${stakeName} nhận ${lstSym}`
          : `Stake ${baseSym} via ${stakeName} for ${lstSym}`
        : isVi
          ? `Đổi ${baseSym} → ${lstSym} (${stakeName}) qua Jupiter`
          : `Swap ${baseSym} → ${lstSym} (${stakeName}) via Jupiter`,
      subtitle: isJitoNativeStake
        ? isVi
          ? `Stake ${baseSym} → ${lstSym} trên ${stakeName}`
          : `Stake ${baseSym} → ${lstSym} on ${stakeName}`
        : isVi
          ? `Đổi ${baseSym} sang ${lstSym} (${stakeName}) qua Jupiter v6`
          : `Swap ${baseSym} into ${lstSym} (${stakeName}) via Jupiter v6`,
      inputSymbol: baseSym,
      outputSymbol: lstSym,
      inputMint: SOL_MINT,
      outputMint: lstMint,
      amountFormula: stakeUsesNonPaxgLeg ? "lpBudgetUsd" : collateralBaseVar,
      tokenAmountFormula: stakeUsesNonPaxgLeg
        ? "solQty * (max(100 - paxgPct, 0) / 100)"
        : collateralQtyVar,
      tokenAmountUnit: baseSym,
      conditionFormula: stakeUsesNonPaxgLeg ? "lpBudgetUsd >= 1" : `${collateralBaseVar} >= 1`,
    });
    prevStepId = "step_stake";
  }

  if (hasBorrow) {
    const borrowSubtitleVi = externalLendUrl
      ? `Thực thi trực tiếp trên ${lendName} (${externalLendUrl}) — ký TX Mainnet trong ứng dụng hỗ trợ Kamino Lend`
      : `Thế chấp ${collateralSym} · Vay ${borrowSym}`;
    const borrowSubtitleEn = externalLendUrl
      ? `Execute directly on ${lendName} (${externalLendUrl}) — in-app Mainnet TX signing supports Kamino Lend`
      : `Supply ${collateralSym} · Borrow ${borrowSym}`;
    executionSteps.push({
      id: "step_borrow",
      protocol: isKaminoLend ? "kamino" : "reserve",
      action: "borrow",
      fundingSource: hasStake ? "prior-step" : "wallet",
      ...(prevStepId ? { dependsOnStepId: prevStepId, dependsOnStepIds: [prevStepId] } : {}),
      ...(isPortfolioBranchSplit ? { branchGroup: "branch_yield" } : {}),
      ...(loopIterations ? { loopIterations } : {}),
      title: isVi
        ? `Thế chấp ${collateralSym} trên ${lendName} vay ${borrowSym}`
        : `Collateralize ${collateralSym} on ${lendName} & Borrow ${borrowSym}`,
      subtitle: isVi ? borrowSubtitleVi : borrowSubtitleEn,
      inputSymbol: collateralSym,
      outputSymbol: borrowSym,
      amountFormula: "borrowUsd",
      collateralAmountFormula: collateralBaseVar,
      collateralSymbol: collateralSym,
      // Never assume 1 SOL === 1 jitoSOL (1 jitoSOL ≈ 1.31 SOL); only emit tokenAmountFormula when collateral is 1:1 base asset
      ...(!hasStake
        ? { tokenAmountFormula: collateralQtyVar, tokenAmountUnit: collateralSym }
        : {}),
      ...(externalLendUrl ? { deepLinkUrl: externalLendUrl } : {}),
      conditionFormula: "borrowUsd >= 1",
    });
    prevStepId = "step_borrow";
  }

  if (hasPaxgShield && !isPortfolioBranchSplit) {
    executionSteps.push({
      id: "step_swap_paxg",
      protocol: "jupiter",
      action: "swap",
      fundingSource: hasBorrow ? "borrowed" : "wallet",
      ...(hasBorrow && prevStepId
        ? { dependsOnStepId: "step_borrow", dependsOnStepIds: ["step_borrow"] }
        : {}),
      title: isVi ? `Đổi ${borrowSym} → PAXG` : `Swap ${borrowSym} → PAXG`,
      subtitle: isVi ? "Mua PAXG qua Jupiter" : "Buy PAXG via Jupiter",
      inputSymbol: borrowSym,
      outputSymbol: "PAXG",
      amountFormula: "paxgCapUsd",
      conditionFormula: "paxgCapUsd >= 1",
    });
  }

  const wantsSwapStep =
    hasLp &&
    (hasBorrow ||
      hasPaxgShield ||
      params.protocolSteps.some((s) => s.action === "swap" || s.protocol === "jupiter"));
  const needsLoopSwapStep = Boolean(
    loopIterations && hasBorrow && !hasLp && !wantsSwapStep,
  );

  let activeSplitRebalanceStepId: string | undefined;
  if (wantsSwapStep) {
    if (isSplitPrincipal) {
      const totalPrincipalDefaultUsd = useUsdPrincipalSlider
        ? capitalUsdDefault
        : qtyDefault * spotRef;
      const directSolUsd0Default =
        totalPrincipalDefaultUsd * (Math.max(100 - stakeShareDefault, 0) / 100);
      const stakedCollateralUsdDefault =
        totalPrincipalDefaultUsd * (stakeShareDefault / 100);
      const borrowUsdDefault = hasBorrow
        ? stakedCollateralUsdDefault * (ltvDefault / 100)
        : 0;
      const activePoolFundingDefault = hasBorrow
        ? borrowUsdDefault
        : stakedCollateralUsdDefault;
      const borrowForLpDefault =
        activePoolFundingDefault *
        (hasPaxgShield ? Math.max(100 - paxgPctDefault, 0) / 100 : 1);
      const lpBudgetUsdDefault = directSolUsd0Default + borrowForLpDefault;
      const targetLpBaseUsdDefault =
        lpBudgetUsdDefault *
        computeClmmBaseWeight(lowerRangeDefault, upperRangeDefault);
      const swapSolToUsdcDefault = useExplicitSwapSlider
        ? 0
        : Math.max(directSolUsd0Default - targetLpBaseUsdDefault, 0);
      const swapUsdcToSolDefault = useExplicitSwapSlider
        ? borrowForLpDefault * (swapPctDefault / 100)
        : Math.max(targetLpBaseUsdDefault - directSolUsd0Default, 0);
      activeSplitRebalanceStepId =
        swapSolToUsdcDefault >= 1
          ? "step_rebalance_sell"
          : swapUsdcToSolDefault >= 1
            ? "step_rebalance_buy"
            : undefined;

      executionSteps.push(
        {
          id: "step_rebalance_sell",
          protocol: "jupiter",
          action: "swap",
          fundingSource: "lp-prep",
          ...(prevStepId ? { dependsOnStepId: prevStepId, dependsOnStepIds: [prevStepId] } : {}),
          title: isVi
            ? `Cân bằng ${baseSym} → ${quoteSym} qua Jupiter`
            : `Rebalance ${baseSym} → ${quoteSym} via Jupiter`,
          subtitle: isVi
            ? `Đổi phần ${baseSym} dư sang ${quoteSym} khớp tỷ lệ V3`
            : `Swap excess ${baseSym} to ${quoteSym} for exact V3 ratio`,
          inputSymbol: baseSym,
          outputSymbol: quoteSym,
          amountFormula: "swapSolToUsdcUsd",
          tokenAmountFormula: "safeDiv(swapSolToUsdcUsd, max(spotPrice, 0.000001))",
          tokenAmountUnit: baseSym,
          conditionFormula: "swapSolToUsdcUsd >= 1",
        },
        {
          id: "step_rebalance_buy",
          protocol: "jupiter",
          action: "swap",
          fundingSource: "lp-prep",
          ...(prevStepId ? { dependsOnStepId: prevStepId, dependsOnStepIds: [prevStepId] } : {}),
          title: isVi
            ? `Cân bằng ${quoteSym} → ${baseSym} qua Jupiter`
            : `Rebalance ${quoteSym} → ${baseSym} via Jupiter`,
          subtitle: isVi
            ? `Đổi phần ${quoteSym} vay sang ${baseSym} khớp tỷ lệ V3`
            : `Swap borrowed ${quoteSym} to ${baseSym} for exact V3 ratio`,
          inputSymbol: quoteSym,
          outputSymbol: baseSym,
          amountFormula: "swapUsdcToSolUsd",
          conditionFormula: "swapUsdcToSolUsd >= 1",
        },
      );
      prevStepId =
        activeSplitRebalanceStepId ?? (hasBorrow ? "step_borrow" : prevStepId);
    } else {
      executionSteps.push({
        id: "step_swap",
        protocol: "jupiter",
        action: "swap",
        fundingSource: "lp-prep",
        ...(prevStepId ? { dependsOnStepId: prevStepId, dependsOnStepIds: [prevStepId] } : {}),
        ...(loopIterations ? { loopIterations } : {}),
        feedsLpStepId: "step_lp",
        title: isVi
          ? `Đổi ${borrowSym} sang ${baseSym} qua Jupiter`
          : `Swap ${borrowSym} to ${baseSym} via Jupiter`,
        subtitle: isVi
          ? `Đổi ${borrowSym} → ${baseSym} qua Jupiter`
          : `Swap ${borrowSym} → ${baseSym} via Jupiter`,
        inputSymbol: borrowSym,
        outputSymbol: baseSym,
        amountFormula: "swapToBaseUsd",
        conditionFormula: "swapToBaseUsd >= 1",
      });
      prevStepId = "step_swap";
    }
  } else if (needsLoopSwapStep) {
    const loopSwapAmountFormula = hasPaxgShield ? "lpBudgetUsd" : "borrowUsd";
    executionSteps.push({
      id: "step_swap",
      protocol: "jupiter",
      action: "swap",
      fundingSource: "borrowed",
      dependsOnStepId: "step_borrow",
      dependsOnStepIds: ["step_borrow"],
      loopIterations,
      title: isVi
        ? `Đổi ${borrowSym} sang ${baseSym} qua Jupiter`
        : `Swap ${borrowSym} to ${baseSym} via Jupiter`,
      subtitle: isVi
        ? `Hoán đổi ${borrowSym} vay sang ${baseSym} để lặp lại vòng thế chấp`
        : `Swap borrowed ${borrowSym} back to ${baseSym} for the next loop`,
      inputSymbol: borrowSym,
      outputSymbol: baseSym,
      amountFormula: loopSwapAmountFormula,
      conditionFormula: `${loopSwapAmountFormula} >= 1`,
    });
    prevStepId = "step_swap";
  }

  if (hasLp) {
    const lpStepProtocol: GenUiExecutionStepProtocol = lpProtocolRaw;
    const lpDependsOnStepId = isSplitPrincipal
      ? activeSplitRebalanceStepId ?? (hasBorrow ? "step_borrow" : prevStepId)
      : hasBorrow
        ? prevStepId
        : hasStake
          ? "step_stake"
          : prevStepId;
    const lpDependsOnStepIds: string[] = [];
    if (isSplitPrincipal) {
      if (hasBorrow) lpDependsOnStepIds.push("step_borrow");
      if (
        activeSplitRebalanceStepId &&
        !lpDependsOnStepIds.includes(activeSplitRebalanceStepId)
      ) {
        lpDependsOnStepIds.push(activeSplitRebalanceStepId);
      }
    } else if (hasBorrow && wantsSwapStep) {
      lpDependsOnStepIds.push("step_borrow", "step_swap");
    } else if (lpDependsOnStepId) {
      lpDependsOnStepIds.push(lpDependsOnStepId);
    }
    executionSteps.push({
      id: "step_lp",
      protocol: lpStepProtocol,
      action: "lp",
      fundingSource: isSplitPrincipal
        ? "lp-prep"
        : hasBorrow
          ? "borrowed"
          : hasStake
            ? "prior-step"
            : "wallet",
      ...(lpDependsOnStepId ? { dependsOnStepId: lpDependsOnStepId } : {}),
      ...(lpDependsOnStepIds.length > 0 ? { dependsOnStepIds: lpDependsOnStepIds } : {}),
      title: isVi
        ? `Nạp LP ${baseSym}/${quoteSym} trên ${lpDexName}`
        : `Deposit ${baseSym}/${quoteSym} CLMM LP on ${lpDexName}`,
      subtitle: isSplitPrincipal
        ? isVi
          ? `Ghép ${baseSym} trực tiếp & ${borrowSym} vay trên ${lpDexName}`
          : `Pair direct ${baseSym} + borrowed ${borrowSym} on ${lpDexName}`
        : isVi
          ? `Nạp cặp ${baseSym}/${quoteSym} trên ${lpDexName}`
          : `Add ${baseSym}/${quoteSym} LP on ${lpDexName}`,
      inputSymbol: baseSym,
      secondaryInputSymbol: quoteSym,
      outputSymbol: `${baseSym}/${quoteSym}`,
      amountFormula: "lpPrincipalUsd",
      rangeLowFormula: rangeLowExpr,
      rangeHighFormula: rangeHighExpr,
      conditionFormula: "lpPrincipalUsd >= 1",
      ...(pool?.address &&
      pool.baseSymbol?.toUpperCase() === baseSym.toUpperCase() &&
      (pool.quoteSymbol ?? "USDC").toUpperCase() === quoteSym.toUpperCase()
        ? { poolAddress: pool.address }
        : {}),
    });
  }

  if (isPortfolioBranchSplit) {
    if (hasPaxgShield) {
      executionSteps.push({
        id: "step_swap_paxg",
        protocol: "jupiter",
        action: "swap",
        fundingSource: "wallet",
        branchGroup: "branch_defense",
        title: isVi ? `Đổi ${borrowSym} → PAXG` : `Swap ${borrowSym} → PAXG`,
        subtitle: isVi ? "Mua PAXG qua Jupiter" : "Buy PAXG via Jupiter",
        inputSymbol: borrowSym,
        outputSymbol: "PAXG",
        amountFormula: "paxgCapUsd",
        conditionFormula: "paxgCapUsd >= 1",
      });
    }
    executionSteps.push({
      id: "step_hold_reserve",
      protocol: "reserve",
      action: "hold",
      fundingSource: "wallet",
      branchGroup: "branch_reserve",
      title: isVi ? `Giữ ${borrowSym} dự phòng` : `Hold ${borrowSym} Reserve`,
      subtitle: isVi
        ? `Giữ phần vốn dự phòng bằng ${borrowSym}`
        : `Keep reserve capital in ${borrowSym}`,
      inputSymbol: borrowSym,
      outputSymbol: borrowSym,
      amountFormula: "reserveUsdcUsd",
      conditionFormula: "reserveUsdcUsd >= 1",
    });
    if (hasConditionalRepay) {
      const repayTriggerDisplay = includeRepayTriggerSlider
        ? "{{repayTriggerPct}}"
        : String(repayTriggerDefault);
      executionSteps.push({
        id: "step_repay_kamino",
        protocol: isKaminoLend ? "kamino" : "reserve",
        action: "repay",
        fundingSource: "prior-step",
        dependsOnStepId: "step_hold_reserve",
        dependsOnStepIds: ["step_hold_reserve", "step_borrow"],
        branchGroup: "branch_reserve",
        title: isVi
          ? `Trả nợ ${lendName} hạ LTV`
          : `Repay ${lendName} Debt to Lower LTV`,
        subtitle: isVi
          ? `Kích hoạt khi ${baseSym} giảm ≥ ${repayTriggerDisplay}%`
          : `Triggers if ${baseSym} drops ≥ ${repayTriggerDisplay}%`,
        inputSymbol: borrowSym,
        outputSymbol: borrowSym,
        amountFormula: "min(reserveUsdcUsd, grossDebtUsd)",
        conditionFormula: "reserveUsdcUsd >= 1 && borrowUsd >= 1",
      });
    }
  }

  const executionEdges: GenUiExecutionEdgeSpec[] = [];
  if (isPortfolioBranchSplit) {
    executionEdges.push({
      id: hasStake ? "edge_wallet_stake" : "edge_wallet_borrow",
      from: "wallet_root",
      to: hasStake ? "step_stake" : "step_borrow",
      kind: "split",
      label: baseSym,
      amountFormula: collateralBaseVar,
      sharePctFormula: hasPaxgShield
        ? "pct(stakedCollateralUsd, max(initialEquityUsd, 1))"
        : "stakeSharePct",
    });
    if (hasPaxgShield) {
      executionEdges.push({
        id: "edge_wallet_paxg",
        from: "wallet_root",
        to: "step_swap_paxg",
        kind: "split",
        label: "PAXG",
        amountFormula: "paxgCapUsd",
        sharePctFormula: "pct(paxgCapUsd, max(initialEquityUsd, 1))",
      });
    }
    executionEdges.push({
      id: "edge_wallet_reserve",
      from: "wallet_root",
      to: "step_hold_reserve",
      kind: "split",
      label: borrowSym,
      amountFormula: "reserveUsdcUsd",
      sharePctFormula: "reservePct",
    });
    if (hasStake && hasBorrow) {
      executionEdges.push({
        id: "edge_stake_borrow",
        from: "step_stake",
        to: "step_borrow",
        kind: "handoff",
        label: lstSym,
        amountFormula: collateralBaseVar,
      });
    }
    if (hasBorrow && wantsSwapStep) {
      executionEdges.push(
        {
          id: "edge_borrow_swap",
          from: "step_borrow",
          to: "step_swap",
          kind: "split",
          label: borrowSym,
          amountFormula: "swapToBaseUsd",
          sharePctFormula: "pct(swapToBaseUsd, max(borrowUsd, 1))",
        },
        {
          id: "edge_swap_lp",
          from: "step_swap",
          to: "step_lp",
          kind: "merge",
          label: baseSym,
          amountFormula: "lpBaseUsedUsd",
        },
        {
          id: "edge_borrow_lp_quote",
          from: "step_borrow",
          to: "step_lp",
          kind: "merge",
          label: quoteSym,
          amountFormula: "lpQuoteUsedUsd",
          sharePctFormula: "pct(lpQuoteUsedUsd, max(borrowUsd, 1))",
        },
      );
    }
    if (hasConditionalRepay) {
      const repayTriggerDisplay = includeRepayTriggerSlider
        ? "{{repayTriggerPct}}"
        : String(repayTriggerDefault);
      executionEdges.push({
        id: "edge_reserve_repay",
        from: "step_hold_reserve",
        to: "step_repay_kamino",
        kind: "conditional",
        label: borrowSym,
        conditionLabel: isVi
          ? `Nếu ${baseSym} -${repayTriggerDisplay}%`
          : `If ${baseSym} -${repayTriggerDisplay}%`,
        amountFormula: "min(reserveUsdcUsd, grossDebtUsd)",
      });
    }
  } else if (isSplitPrincipal) {
    executionEdges.push(
      {
        id: "edge_wallet_stake",
        from: "wallet_root",
        to: "step_stake",
        kind: "split",
        label: baseSym,
        amountFormula: collateralBaseVar,
        sharePctFormula: "stakeSharePct",
      },
      {
        id: "edge_wallet_rebalance_sell",
        from: "wallet_root",
        to: "step_rebalance_sell",
        kind: "split",
        label: baseSym,
        amountFormula: "swapSolToUsdcUsd",
        sharePctFormula: "pct(swapSolToUsdcUsd, max(initialEquityUsd, 1))",
      },
      {
        id: "edge_wallet_lp_direct",
        from: "wallet_root",
        to: "step_lp",
        kind: "split",
        label: baseSym,
        amountFormula: "max(directSolUsd0 - swapSolToUsdcUsd, 0)",
        sharePctFormula:
          "pct(max(directSolUsd0 - swapSolToUsdcUsd, 0), max(initialEquityUsd, 1))",
      },
      {
        id: "edge_stake_borrow",
        from: "step_stake",
        to: "step_borrow",
        kind: "handoff",
        label: lstSym,
        amountFormula: collateralBaseVar,
      },
    );
    if (hasPaxgShield) {
      executionEdges.push({
        id: "edge_borrow_paxg",
        from: "step_borrow",
        to: "step_swap_paxg",
        kind: "split",
        label: borrowSym,
        amountFormula: "paxgCapUsd",
        sharePctFormula: "pct(paxgCapUsd, max(borrowUsd, 1))",
      });
    }
    executionEdges.push(
      {
        id: "edge_rebalance_sell_lp",
        from: "step_rebalance_sell",
        to: "step_lp",
        kind: "merge",
        label: quoteSym,
        amountFormula: "swapSolToUsdcUsd",
      },
      {
        id: "edge_borrow_rebalance_buy",
        from: "step_borrow",
        to: "step_rebalance_buy",
        kind: "split",
        label: borrowSym,
        amountFormula: "swapUsdcToSolUsd",
        sharePctFormula: "pct(swapUsdcToSolUsd, max(borrowUsd, 1))",
      },
      {
        id: "edge_rebalance_buy_lp",
        from: "step_rebalance_buy",
        to: "step_lp",
        kind: "merge",
        label: baseSym,
        amountFormula: "swapUsdcToSolUsd",
      },
      {
        id: "edge_borrow_lp_quote",
        from: "step_borrow",
        to: "step_lp",
        kind: "merge",
        label: quoteSym,
        amountFormula: "max(lpBudgetUsd - directSolUsd0 - swapUsdcToSolUsd, 0)",
        sharePctFormula:
          "pct(max(lpBudgetUsd - directSolUsd0 - swapUsdcToSolUsd, 0), max(borrowUsd, 1))",
      },
    );
  } else {
    if (hasStake && hasBorrow) {
      executionEdges.push({
        id: "edge_stake_borrow",
        from: "step_stake",
        to: "step_borrow",
        kind: "handoff",
        label: lstSym,
        amountFormula: collateralBaseVar,
      });
    }
    if (hasBorrow && wantsSwapStep) {
      executionEdges.push(
        {
          id: "edge_borrow_swap",
          from: "step_borrow",
          to: "step_swap",
          kind: "split",
          label: borrowSym,
          amountFormula: "swapToBaseUsd",
          sharePctFormula: "pct(swapToBaseUsd, max(borrowUsd, 1))",
        },
        {
          id: "edge_swap_lp",
          from: "step_swap",
          to: "step_lp",
          kind: "merge",
          label: baseSym,
          amountFormula: "lpBaseUsedUsd",
        },
        {
          id: "edge_borrow_lp_quote",
          from: "step_borrow",
          to: "step_lp",
          kind: "merge",
          label: quoteSym,
          amountFormula: "lpQuoteUsedUsd",
          sharePctFormula: "pct(lpQuoteUsedUsd, max(borrowUsd, 1))",
        },
      );
    } else if (needsLoopSwapStep) {
      const loopSwapAmountFormula = hasPaxgShield ? "lpBudgetUsd" : "borrowUsd";
      executionEdges.push({
        id: "edge_borrow_swap",
        from: "step_borrow",
        to: "step_swap",
        kind: hasPaxgShield ? "split" : "handoff",
        label: borrowSym,
        amountFormula: loopSwapAmountFormula,
        ...(hasPaxgShield
          ? { sharePctFormula: `pct(${loopSwapAmountFormula}, max(borrowUsd, 1))` }
          : {}),
      });
    }
    if (hasBorrow && hasPaxgShield) {
      executionEdges.push({
        id: "edge_borrow_paxg",
        from: "step_borrow",
        to: "step_swap_paxg",
        kind: "split",
        label: borrowSym,
        amountFormula: "paxgCapUsd",
        sharePctFormula: "pct(paxgCapUsd, max(borrowUsd, 1))",
      });
    }
    if (loopIterations) {
      const loopHeadId = hasStake ? "step_stake" : "step_borrow";
      const loopTailId =
        wantsSwapStep || needsLoopSwapStep
          ? "step_swap"
          : hasLp
            ? "step_lp"
            : "step_borrow";
      if (loopTailId !== loopHeadId) {
        executionEdges.push({
          id: "edge_loop_back",
          from: loopTailId,
          to: loopHeadId,
          kind: "loop-back",
          label: isVi ? `Lặp ×${loopIterations}` : `Loop ×${loopIterations}`,
          amountFormula: "borrowUsd",
        });
      }
    }
  }

  // Build concise, parameter-agnostic bilingual title & badge
  const chainLabelParts: string[] = [];
  if (hasStake) chainLabelParts.push(stakeName);
  if (hasBorrow) chainLabelParts.push(lendName);
  if (wantsSwapStep || needsLoopSwapStep || hasPaxgShield) chainLabelParts.push("Jupiter");
  if (hasLp) chainLabelParts.push(lpDexName);
  if (hasPaxgShield) chainLabelParts.push("PAXG");
  if (isPortfolioBranchSplit && hasReserveLeg) chainLabelParts.push(borrowSym);
  const chainStr = chainLabelParts.join(" → ");

  const rawBadge = isVi ? `Chuỗi ${chainStr}` : `${chainStr} Chain`;
  const badge = rawBadge.length <= 60 ? rawBadge : rawBadge.slice(0, 57) + "...";

  const rawSubtitle = isVi
    ? `${chainStr} · ${baseSym} (${collateralSym} thế chấp tách biệt)`
    : `${chainStr} · ${baseSym} (isolated ${collateralSym} collateral)`;
  const subtitle =
    rawSubtitle.length <= 180 ? rawSubtitle : rawSubtitle.slice(0, 177) + "...";

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge,
    subtitle,
    inputs,
    computed,
    widgets,
    executionSteps,
    ...(executionEdges.length > 0 ? { executionEdges } : {}),
    ...(pool?.baseSymbol ? { swapTargetSymbol: pool.baseSymbol } : { swapTargetSymbol: baseSym }),
    ...(pool?.address ? { swapTargetPoolAddress: pool.address } : {}),
  };

  const audited = verifyAndAttachMathAudit(spec, pool, repaired);
  const semanticFidelity = verifySpecSemanticFidelity(intentCtx, audited, pool);
  const finalSpec: GenUiAppSpec = audited.mathAudit
    ? {
        ...audited,
        mathAudit: {
          ...audited.mathAudit,
          semanticFidelity,
        },
      }
    : audited;

  const displayStepCount =
    isSplitPrincipal && wantsSwapStep
      ? Math.max(1, executionSteps.length - 1)
      : executionSteps.length;
  const title = isVi
    ? `Chuỗi ${displayStepCount} bước · ${chainStr}`
    : `${displayStepCount}-Step Chain · ${chainStr}`;

  return {
    spec: finalSpec,
    title,
    edgeLabel: isVi ? `Chuỗi ${displayStepCount} bước` : `${displayStepCount}-Step Chain`,
  };
}
