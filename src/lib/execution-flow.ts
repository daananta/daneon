import { executionIssue } from "./strategy-ir/execution-availability";
import Decimal from "decimal.js";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  evaluateSafeFormula,
} from "@/lib/genui-engine";
import type {
  EvaluatedExecutionEdge,
  EvaluatedGenUiApp,
  GenUiAppSpec,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepFundingSource,
} from "@/lib/genui-engine";
import { localizeGenUiTitle } from "@/lib/genui/localize-spec";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import type { PaperWalletState } from "@/lib/paper-wallet";
import type { ExecutionProtocol } from "@/lib/protocol-simulate";
import {
  JITOSOL_SOLANA_MINT, KNOWN_SYMBOL_MINTS, NVDAX_SOLANA_MINT, PAXG_SOLANA_MINT,
  SOL_MINT, USDC_MINT, USD_PEGGED_MINTS, USD_PEGGED_SYMBOLS,
} from "@/lib/solana-assets";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

export { JITOSOL_SOLANA_MINT, KNOWN_SYMBOL_MINTS, NVDAX_SOLANA_MINT, PAXG_SOLANA_MINT };

export function isStableMint(mint: string): boolean {
  return USD_PEGGED_MINTS.has(mint);
}

export function isStableSymbol(symbol: string | null | undefined): boolean {
  const upper = (symbol ?? "").trim().toUpperCase();
  return upper.length > 0 && USD_PEGGED_SYMBOLS.has(upper);
}

function isKaminoReceiptSymbol(symbol: string | null | undefined): boolean {
  const upper = (symbol ?? "").trim().toUpperCase();
  return /^K(?:SOL|JITOSOL|MSOL)$/.test(upper) || (upper.startsWith("K") && USD_PEGGED_SYMBOLS.has(upper.slice(1)));
}

function resolveMintForSymbol(
  symbol: string,
  explicitMint?: string,
  pool?: SolanaPool | null,
  allPools?: SolanaPool[],
  strictV2 = false,
): string {
  const cleanExplicit = explicitMint?.trim();
  if (cleanExplicit && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanExplicit)) {
    return cleanExplicit;
  }
  const upper = symbol.trim().toUpperCase();
  if (!upper) return "";
  if (isKaminoReceiptSymbol(upper) || upper === "LP") return "";
  if (strictV2) {
    // V2 compiled steps already resolved all unique evidence mints; never guess an omitted unlisted mint by pool array order.
    return KNOWN_SYMBOL_MINTS[upper] ?? "";
  }
  if (pool?.baseSymbol.toUpperCase() === upper && pool.baseMint) {
    return pool.baseMint;
  }
  if (allPools?.length) {
    const distinctMints = new Set(
      allPools
        .filter((p) => p.baseSymbol.toUpperCase() === upper && p.baseMint)
        .map((p) => p.baseMint),
    );
    if (distinctMints.size === 1) return distinctMints.values().next().value ?? "";
    if (distinctMints.size > 1) return "";
  }
  return KNOWN_SYMBOL_MINTS[upper] ?? "";
}

function pickBestPoolForMatch(
  candidates: SolanaPool[],
): SolanaPool | undefined {
  let best: SolanaPool | undefined;
  let bestSuspicious = true;
  let bestReserve = -1;
  for (const p of candidates) {
    if (!p.address) continue;
    const suspicious = Boolean(p.suspiciousFlags && p.suspiciousFlags.length > 0);
    const reserve = Number.isFinite(p.reserveUsd) ? p.reserveUsd : 0;
    if (
      !best ||
      (bestSuspicious && !suspicious) ||
      (bestSuspicious === suspicious && reserve > bestReserve)
    ) {
      best = p;
      bestSuspicious = suspicious;
      bestReserve = reserve;
    }
  }
  return best;
}

function resolvePoolAddressForSymbol(
  symbol: string,
  explicitPoolAddress?: string,
  pool?: SolanaPool | null,
  allPools?: SolanaPool[],
  expectedMint?: string,
  expectedQuoteMint?: string,
  expectedDexProtocol?: "orca" | "raydium" | "meteora",
): string | undefined {
  const upper = symbol.trim().toUpperCase();
  const cleanMint = expectedMint?.trim() || "";
  const cleanQuoteMint = expectedQuoteMint?.trim() || "";
  const cleanExplicit = explicitPoolAddress?.trim();

  const matchesQuote = (p: SolanaPool): boolean => {
    if (!cleanQuoteMint) return true;
    const poolQuoteMint = p.quoteMint?.trim() || USDC_MINT;
    return poolQuoteMint === cleanQuoteMint;
  };

  const matchesDex = (p: SolanaPool): boolean => {
    if (!expectedDexProtocol) return true;
    const dexText = `${p.dexId ?? ""} ${p.dexName ?? ""}`.toLowerCase();
    if (expectedDexProtocol === "orca") {
      return dexText.includes("orca") || dexText.includes("whirlpool");
    }
    return dexText.includes(expectedDexProtocol);
  };

  if (cleanExplicit) {
    const matchedExplicit =
      (pool?.address === cleanExplicit ? pool : undefined) ??
      allPools?.find((p) => p.address === cleanExplicit);
    if (!matchedExplicit) {
      return cleanExplicit;
    }
    const mintOk = cleanMint
      ? matchedExplicit.baseMint === cleanMint &&
        matchesQuote(matchedExplicit) &&
        matchesDex(matchedExplicit)
      : matchedExplicit.baseSymbol.toUpperCase() === upper &&
        matchesQuote(matchedExplicit) &&
        matchesDex(matchedExplicit);
    if (mintOk) {
      return cleanExplicit;
    }
  }

  if (cleanMint) {
    if (
      pool?.baseMint === cleanMint &&
      matchesQuote(pool) &&
      matchesDex(pool) &&
      pool.address
    ) {
      return pool.address;
    }
    if (allPools?.length) {
      const bestByMint = pickBestPoolForMatch(
        allPools.filter(
          (p) =>
            p.baseMint === cleanMint &&
            matchesQuote(p) &&
            matchesDex(p) &&
            p.address,
        ),
      );
      if (bestByMint) return bestByMint.address;
    }
  }

  if (upper) {
    if (
      pool?.baseSymbol.toUpperCase() === upper &&
      pool.address &&
      matchesDex(pool) &&
      (!cleanMint || pool.baseMint === cleanMint)
    ) {
      return pool.address;
    }
    if (allPools?.length) {
      const bestBySym = pickBestPoolForMatch(
        allPools.filter(
          (p) =>
            p.baseSymbol.toUpperCase() === upper &&
            p.address &&
            matchesDex(p) &&
            (!cleanMint || p.baseMint === cleanMint),
        ),
      );
      if (bestBySym) return bestBySym.address;
    }
  }

  return undefined;
}

export type ExecutionStepActionKind =
  | "audit"
  | "buy"
  | "sell"
  | "lp-deposit"
  | "lp-withdraw"
  | "kamino-collateral"
  | "kamino-borrow"
  | "kamino-supply"
  | "kamino-repay"
  | "stake"
  | "unstake"
  | "hold"
  | "external-manual";

export function isExternalManualExecutionStep(step: {
  protocol: ExecutionProtocol;
  actionKind?: ExecutionStepActionKind;
  isExternalManualStep?: boolean;
  titleVi?: string;
  titleEn?: string;
  subtitleVi?: string;
  subtitleEn?: string;
  deepLinkUrl?: string;
}): boolean {
  if (step.actionKind === "external-manual" || step.isExternalManualStep === true) {
    return true;
  }
  if (step.protocol === "reserve") {
    const text = `${step.titleVi ?? ""} ${step.titleEn ?? ""} ${step.subtitleVi ?? ""} ${step.subtitleEn ?? ""} ${step.deepLinkUrl ?? ""}`;
    if (/\b(?:marginfi|mrgn|drift)\b/i.test(text)) {
      return true;
    }
  }
  return false;
}

export function isKaminoBorrowAction(step: {
  protocol: ExecutionProtocol;
  actionKind?: ExecutionStepActionKind;
}): boolean {
  if (step.actionKind === "kamino-borrow" || step.actionKind === "kamino-collateral") {
    return true;
  }
  return (
    step.protocol === "kamino" &&
    step.actionKind !== "kamino-supply" &&
    step.actionKind !== "kamino-repay" &&
    step.actionKind !== "lp-withdraw" &&
    step.actionKind !== "hold"
  );
}

export interface StepAmountDisplay {
  isTokenNative: boolean;
  tokenQty: number | null;
  tokenUnit: string | null;
  ctaAmountText: string;
  metricPrimaryText: string;
  metricUsdApproxText: string | null;
  usdRoundedStr: string;
  isZero: boolean;
}

function formatAdaptiveTokenQty(qty: number): string {
  const abs = Math.abs(qty);
  const maxFrac = abs >= 1 ? 6 : 9;
  return qty.toLocaleString("en-US", { maximumFractionDigits: maxFrac });
}

/**
 * Single source of truth for step amount & unit formatting across BOTH right-side
 * scan metrics and primary CTA buttons (eliminates "$41 SOL" / "Bán $41" bugs).
 */
export function formatStepAmountDisplay(
  step: Pick<
    ExecutionStepSpec,
    "protocol" | "actionKind" | "inputSymbol" | "tokenAmountUi" | "tokenAmountUnit"
  >,
  live: {
    amountUsd: number;
    tokenAmountUi?: number;
    tokenAmountUnit?: string;
  },
): StepAmountDisplay {
  const rawQty = live.tokenAmountUi ?? step.tokenAmountUi;
  const tokenQty =
    typeof rawQty === "number" && Number.isFinite(rawQty) && rawQty > 0
      ? rawQty
      : null;
  const rawUnit = (live.tokenAmountUnit ?? step.tokenAmountUnit ?? "").trim();
  const inferredUnit =
    rawUnit || (!isStableSymbol(step.inputSymbol) ? step.inputSymbol.trim() : "");
  const tokenUnit = inferredUnit || null;
  const usdVal = Number.isFinite(live.amountUsd) && live.amountUsd > 0 ? live.amountUsd : 0;
  const usdRoundedStr = usdVal.toLocaleString("en-US", { maximumFractionDigits: 6 });

  const isBorrow = isKaminoBorrowAction(step);
  const isNonStableInput = !isStableSymbol(step.inputSymbol);
  const isTokenNativeEligible =
    !isBorrow &&
    step.protocol !== "reserve" &&
    step.actionKind !== "hold" &&
    step.actionKind !== "external-manual" &&
    step.actionKind !== "lp-deposit" &&
    (step.actionKind === "sell" ||
      step.actionKind === "stake" ||
      step.actionKind === "unstake" ||
      step.actionKind === "lp-withdraw" ||
      (step.protocol === "jupiter" && isNonStableInput) ||
      ((step.actionKind === "kamino-supply" || step.actionKind === "kamino-repay") &&
        isNonStableInput));

  const isTokenNative = Boolean(
    isTokenNativeEligible && tokenQty !== null && tokenUnit && !isStableSymbol(tokenUnit),
  );

  if (isTokenNative && tokenQty !== null && tokenUnit) {
    const qtyStr = `${formatAdaptiveTokenQty(tokenQty)} ${tokenUnit}`;
    return {
      isTokenNative: true,
      tokenQty,
      tokenUnit,
      ctaAmountText: qtyStr,
      metricPrimaryText: qtyStr,
      metricUsdApproxText: usdVal >= 1 ? `(~$${usdRoundedStr})` : null,
      usdRoundedStr,
      isZero: false,
    };
  }

  return {
    isTokenNative: false,
    tokenQty,
    tokenUnit,
    ctaAmountText: `$${usdRoundedStr}`,
    metricPrimaryText: `$${usdRoundedStr}`,
    metricUsdApproxText: null,
    usdRoundedStr,
    isZero: usdVal === 0 && tokenQty === null,
  };
}

export type StepEdgeKind =
  | "safety-gate"
  | "data-handoff"
  | "conditional-exit"
  | "parallel-branch";

function cleanAssetBase(symbol: string | null | undefined): string {
  const raw = (symbol ?? "").trim();
  if (!raw) return "";
  return (raw.includes("/") ? raw.split("/")[0] : raw).trim().toUpperCase();
}

/**
 * Classifies the relationship between consecutive steps in a visual execution
 * flowchart so independent parallel allocations never render fake handoff arrows.
 */
export function classifyStepEdge(
  currStep: ExecutionStepSpec,
  nextStep: ExecutionStepSpec,
  allSteps: ReadonlyArray<ExecutionStepSpec>,
): StepEdgeKind {
  if (currStep.protocol === "solana-audit" || currStep.actionKind === "audit") {
    return "safety-gate";
  }

  const currIsBorrow = isKaminoBorrowAction(currStep);
  const nextIsBorrow = isKaminoBorrowAction(nextStep);

  const currOutBase = cleanAssetBase(currStep.outputSymbol);
  const nextInBase = cleanAssetBase(nextStep.inputSymbol);
  const nextOutBase = cleanAssetBase(nextStep.outputSymbol);
  const nextConsumesCurrOutput =
    (Boolean(currStep.outputMint) &&
      (nextStep.inputMint === currStep.outputMint ||
        nextStep.outputMint === currStep.outputMint)) ||
    (Boolean(currOutBase) &&
      (nextInBase === currOutBase || nextOutBase === currOutBase));

  // Independent wallet-funded branch (e.g., 40% Jito / 40% SOL-USDC LP / 20% USDC)
  // never renders a fake token handoff arrow even if an LLM loosely added dependsOnStepId.
  const isIndependentWalletBranch =
    nextStep.fundingSource === "wallet" &&
    currStep.feedsLpStepId !== nextStep.id &&
    !nextStep.fundedByPriorSell &&
    !nextConsumesCurrOutput;

  // Explicit or true capital/asset handoff from currStep -> nextStep
  if (
    !isIndependentWalletBranch &&
    (nextStep.dependsOnStepId === currStep.id ||
      currStep.feedsLpStepId === nextStep.id ||
      (currStep.actionKind === "sell" && Boolean(nextStep.fundedByPriorSell)) ||
      (currIsBorrow &&
        (nextStep.fundingSource === "borrowed" ||
          (nextStep.fundingSource === "lp-prep" &&
            (!nextStep.dependsOnStepId || nextStep.dependsOnStepId === currStep.id)))) ||
      (currStep.protocol === "jito" &&
        currStep.actionKind !== "unstake" &&
        (nextIsBorrow || nextStep.actionKind === "lp-deposit") &&
        nextStep.fundingSource === "prior-step") ||
      (currStep.actionKind === "buy" &&
        nextIsBorrow &&
        nextStep.fundingSource === "prior-step" &&
        Boolean(currStep.outputMint) &&
        currStep.outputMint === nextStep.inputMint))
  ) {
    return "data-handoff";
  }

  // Buy / DCA / Stake / LP acquisition followed by Sell / Take-Profit / Exit leg on the same asset
  const nextIsExit =
    nextStep.actionKind === "sell" ||
    nextStep.actionKind === "unstake" ||
    nextStep.actionKind === "lp-withdraw";
  if (nextIsExit) {
    const nextInBase = cleanAssetBase(nextStep.inputSymbol);
    const currOutBase = cleanAssetBase(currStep.outputSymbol);
    const matchesCurr =
      (Boolean(nextStep.inputMint) &&
        Boolean(currStep.outputMint) &&
        nextStep.inputMint === currStep.outputMint) ||
      (Boolean(nextInBase) && nextInBase === currOutBase);
    const currIsAcq =
      currStep.actionKind === "buy" ||
      currStep.actionKind === "stake" ||
      currStep.actionKind === "lp-deposit";
    if (currIsAcq && matchesCurr) {
      return "conditional-exit";
    }
    const currIdx = allSteps.findIndex((s) => s.id === currStep.id);
    if (currIdx >= 0) {
      const hasPriorAcq = allSteps.slice(0, currIdx + 1).some((s) => {
        const isAcq =
          s.actionKind === "buy" ||
          s.actionKind === "stake" ||
          s.actionKind === "lp-deposit";
        if (!isAcq) return false;
        return (
          (Boolean(nextStep.inputMint) &&
            Boolean(s.outputMint) &&
            nextStep.inputMint === s.outputMint) ||
          (Boolean(nextInBase) && nextInBase === cleanAssetBase(s.outputSymbol))
        );
      });
      if (hasPriorAcq) {
        return "conditional-exit";
      }
    }
  }

  return "parallel-branch";
}

interface AuditTargetToken {
  symbol: string;
  mint: string;
  poolAddress?: string;
}

/**
 * Selects the highest-priority token to audit in Step 1 (Solana RPC Safety Gate).
 * Prioritizes non-native, non-stable tokens (PAXG, BONK, NVDAx, WIF, JUP, etc.)
 * over native SOL so baskets like SOL + PAXG + USDC audit PAXG rather than SOL.
 */
export function selectAuditTargetToken(params: {
  steps: ReadonlyArray<{
    protocol: ExecutionProtocol;
    action?: string;
    actionKind?: ExecutionStepActionKind;
    inputSymbol: string;
    outputSymbol: string;
    inputMint?: string;
    outputMint?: string;
    poolAddress?: string;
  }>;
  pool: SolanaPool | null;
  allPools?: SolanaPool[];
}): AuditTargetToken | null {
  const { steps, pool, allPools = [] } = params;
  const candidates: AuditTargetToken[] = [];
  const seenMints = new Set<string>();

  const pushCandidate = (
    rawSym: string | undefined,
    explicitMint: string | undefined,
    explicitPoolAddr: string | undefined,
  ) => {
    const clean = (rawSym ?? "").trim();
    if (!clean) return;
    const sym = clean.includes("/") ? clean.split("/")[0].trim() : clean;
    const upper = sym.toUpperCase();
    if (!upper || upper === "LP" || USD_PEGGED_SYMBOLS.has(upper) || isKaminoReceiptSymbol(upper)) {
      return;
    }
    const mint = resolveMintForSymbol(sym, explicitMint, pool, allPools);
    if (!mint || USD_PEGGED_MINTS.has(mint) || seenMints.has(mint)) return;
    seenMints.add(mint);
    const matchedPoolAddr = resolvePoolAddressForSymbol(
      sym,
      explicitPoolAddr,
      pool,
      allPools,
      mint,
    );
    candidates.push({
      symbol: sym,
      mint,
      ...(matchedPoolAddr ? { poolAddress: matchedPoolAddr } : {}),
    });
  };

  for (const s of steps) {
    if (s.protocol === "reserve" || s.action === "hold" || s.actionKind === "hold") {
      continue;
    }
    if (s.protocol === "solana-audit" || s.actionKind === "audit") {
      continue;
    }
    pushCandidate(s.outputSymbol, s.outputMint, s.poolAddress);
    pushCandidate(s.inputSymbol, s.inputMint, s.poolAddress);
  }

  // Priority 1: first non-native, non-stable token (PAXG, BONK, NVDAx, WIF, JUP, jitoSOL, etc.)
  const nonNative = candidates.find(
    (c) =>
      c.mint !== SOL_MINT &&
      c.symbol.toUpperCase() !== "SOL" &&
      c.symbol.toUpperCase() !== "WSOL",
  );
  if (nonNative) return nonNative;

  // Priority 2: native SOL if present in steps
  if (candidates.length > 0) return candidates[0];

  // Fallback: pool base asset if non-stable
  if (pool && pool.baseMint && !USD_PEGGED_MINTS.has(pool.baseMint) && !isStableSymbol(pool.baseSymbol)) {
    return {
      symbol: pool.baseSymbol,
      mint: pool.baseMint,
      ...(pool.address ? { poolAddress: pool.address } : {}),
    };
  }
  return null;
}

export interface ExecutionStepSpec {
  id: string;
  stepNumber: number;
  protocol: ExecutionProtocol;
  actionKind?: ExecutionStepActionKind;
  /** When true, this step targets an external dApp (e.g. Marginfi/Drift) that must be executed manually off-app. */
  isExternalManualStep?: boolean;
  /** When set, this swap step prepares the base-token leg of a subsequent CLMM LP step (prevents capital double-counting). */
  feedsLpStepId?: string;
  /** Explicit borrow step ID targeted by a conditional debt-repayment step. */
  repayTargetStepId?: string;
  /** When true, this swap is funded from proceeds of an earlier sell step in the same pipeline. */
  fundedByPriorSell?: boolean;
  /** Explicit capital provenance for chained/leveraged multi-protocol steps. */
  fundingSource?: GenUiExecutionStepFundingSource;
  /** Explicit upstream step ID whose output feeds this step. */
  dependsOnStepId?: string;
  /** Multiple upstream step IDs whose outputs feed or unlock this step (DAG multi-parent merge). */
  dependsOnStepIds?: string[];
  /** Optional logical branch group identifier for parallel sleeves. */
  branchGroup?: string;
  /** Optional loop iteration count for recursive supply/borrow loops (1..20). */
  loopIterations?: number;
  /** Native token quantity (e.g. 100 SOL) alongside USD notional. */
  tokenAmountUi?: number;
  tokenAmountFormula?: string;
  tokenAmountUnit?: string;
  /** Collateral leg metadata for borrow steps (e.g. Collateral 100 jitoSOL -> Borrow $6,000 USDC). */
  collateralAmountUsd?: number;
  collateralAmountFormula?: string;
  collateralSymbol?: string;
  /** Secondary input asset for 2-asset LP deposits (e.g. SOL + USDC -> Orca LP). */
  secondaryInputSymbol?: string;
  secondaryInputMint?: string;
  titleVi: string;
  titleEn: string;
  subtitleVi: string;
  subtitleEn: string;
  /** Optional raw {{var}} templates preserved when title/subtitle reference dynamic GenUI sliders. */
  titleTemplateVi?: string;
  titleTemplateEn?: string;
  subtitleTemplateVi?: string;
  subtitleTemplateEn?: string;
  inputMint: string;
  inputSymbol: string;
  outputMint: string;
  outputSymbol: string;
  amountUsd: number;
  amountFormula?: string;
  /** Optional AST formula evaluating > 0 when this step is active (auto-hides step when branch slider hits 0%). */
  conditionFormula?: string;
  poolAddress?: string;
  rangePct?: number;
  rangeFormula?: string;
  lowerRangePct?: number;
  upperRangePct?: number;
  lowerRangeFormula?: string;
  upperRangeFormula?: string;
  slippageBps?: number;
  deepLinkUrl: string;
  deepLinkLabel: string;
}

export interface ExecutionFlowConfig {
  titleVi: string;
  titleEn: string;
  sourceGenUiNodeId?: string;
  /** Unique GenUI spec instance ID locking execution state strictly per tab/spec. */
  specId?: string;
  baseSymbol: string;
  baseMint: string;
  poolAddress: string;
  steps: ExecutionStepSpec[];
  edges?: GenUiExecutionEdgeSpec[];
}

/**
 * Single Source of Truth scope key isolating `stepStates` and `StrategyRunRecord`
 * strictly per `(nodeId + specId)` so opening a new strategy tab or replacing a
 * spec ALWAYS starts cleanly in `idle` — never inheriting `✓ Executed` from a prior tab.
 */
export function buildExecutionScopeKey(config: ExecutionFlowConfig): string {
  const nodePart = config.sourceGenUiNodeId?.trim() || "inline";
  if (config.specId?.trim()) {
    return `${nodePart}::${config.specId.trim()}`;
  }
  const stepsSig = config.steps
    .map((s) => `${s.id}:${s.protocol}:${s.actionKind ?? ""}:${s.inputSymbol}>${s.outputSymbol}`)
    .join("|");
  return `${nodePart}::${config.baseSymbol}::${config.titleEn}::${stepsSig}`;
}

export function isMultiStepExecutionPrompt(prompt: string): boolean {
  return /(?:luồng|nhiều\s*tab|từng\s*bước|mô\s*phỏng\s*giao\s*dịch|thực\s*thi|execution\s*flow|step[\s-]*by[\s-]*step|multi[\s-]*tab|pipeline|kết\s*nối[^?.!]{0,36}(?:jupiter|orca|raydium|meteora|kamino|jito)|\bkamino\b|\bjito(?:sol)?\b)/i.test(
    prompt,
  );
}

function getProtocolDisplay(protocol: ExecutionProtocol): {
  label: string;
  deepLinkLabel: string;
} {
  switch (protocol) {
    case "solana-audit":
      return { label: "Solana RPC", deepLinkLabel: "Solscan" };
    case "jupiter":
      return { label: "Jupiter v6", deepLinkLabel: "Jupiter" };
    case "orca":
      return { label: "Orca Whirlpool", deepLinkLabel: "Orca" };
    case "raydium":
      return { label: "Raydium CLMM", deepLinkLabel: "Raydium" };
    case "meteora":
      return { label: "Meteora DLMM", deepLinkLabel: "Meteora" };
    case "kamino":
      return { label: "Kamino Lend", deepLinkLabel: "Kamino" };
    case "jito":
      return { label: "Jito Stake Pool", deepLinkLabel: "Jito" };
    case "reserve":
      return { label: "USDC Reserve", deepLinkLabel: "USDC" };
  }
}

function resolveExternalProtocolLink(
  explicitUrl?: string,
  textHint?: string,
): { deepLinkUrl: string; deepLinkLabel: string } | null {
  const cleanExplicit = explicitUrl?.trim();
  const hint = `${cleanExplicit ?? ""} ${textHint ?? ""}`;
  if (cleanExplicit) {
    try {
      const parsed = new URL(cleanExplicit);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        const label = /\bmarginfi\b|\bmrgn\b/i.test(hint)
          ? "Marginfi"
          : /\bdrift\b/i.test(hint)
            ? "Drift"
            : parsed.hostname.replace(/^www\./, "");
        return { deepLinkUrl: cleanExplicit, deepLinkLabel: label };
      }
    } catch {
      // Fall through to protocol name inference
    }
  }
  if (/\bmarginfi\b|\bmrgn\b/i.test(hint)) {
    return {
      deepLinkUrl: "https://app.marginfi.com",
      deepLinkLabel: "Marginfi",
    };
  }
  if (/\bdrift\b/i.test(hint)) {
    return {
      deepLinkUrl: "https://app.drift.trade",
      deepLinkLabel: "Drift",
    };
  }
  return null;
}

function buildStepDeepLink(
  protocol: ExecutionProtocol,
  outputMint: string,
  poolAddress?: string,
  inputMint = USDC_MINT,
  options?: {
    explicitDeepLinkUrl?: string;
    textHint?: string;
  },
): { deepLinkUrl: string; deepLinkLabel: string } {
  const { deepLinkLabel } = getProtocolDisplay(protocol);
  switch (protocol) {
    case "solana-audit":
      return {
        deepLinkUrl: outputMint
          ? `https://solscan.io/token/${encodeURIComponent(outputMint)}`
          : "https://solscan.io",
        deepLinkLabel,
      };
    case "jupiter":
      return {
        deepLinkUrl:
          inputMint && outputMint
            ? `https://jup.ag/swap/${encodeURIComponent(inputMint)}-${encodeURIComponent(outputMint)}`
            : "https://jup.ag",
        deepLinkLabel,
      };
    case "orca":
      return {
        deepLinkUrl: "https://www.orca.so/pools",
        deepLinkLabel,
      };
    case "raydium":
      return {
        deepLinkUrl: "https://raydium.io/liquidity-pools/",
        deepLinkLabel,
      };
    case "meteora":
      return {
        deepLinkUrl: poolAddress
          ? `https://app.meteora.ag/dlmm/${encodeURIComponent(poolAddress)}`
          : "https://app.meteora.ag",
        deepLinkLabel,
      };
    case "kamino":
      return {
        deepLinkUrl: "https://app.kamino.finance",
        deepLinkLabel,
      };
    case "jito":
      return {
        deepLinkUrl: "https://www.jito.network/staking/",
        deepLinkLabel,
      };
    case "reserve": {
      const externalLink = resolveExternalProtocolLink(
        options?.explicitDeepLinkUrl,
        options?.textHint,
      );
      if (externalLink) return externalLink;
      return {
        deepLinkUrl: `https://solscan.io/token/${encodeURIComponent(USDC_MINT)}`,
        deepLinkLabel,
      };
    }
  }
}

function roundUsd(val: number, fallback: number): number {
  if (!Number.isFinite(val) || val < 0) return fallback;
  return val;
}

export function buildExecutionFlowFromGenUi(params: {
  genUiNode?: WhiteboardNodeItem | null;
  pool: SolanaPool | null;
  allPools?: SolanaPool[];
  prompt?: string;
  isVi?: boolean;
  walletReadOnly?: boolean;
  /** Reuse only within the same render, with the same spec, slider values and market. */
  preEvaluated?: EvaluatedGenUiApp;
}): ExecutionFlowConfig {
  const { genUiNode, pool, allPools = [] } = params;
  const spec = genUiNode?.genUiApp;

  // Only verified, explicit steps may produce a pipeline, including its audit.
  if (spec?.executionSteps?.length && !executionIssue(spec, pool, undefined, { walletReadOnly: params.walletReadOnly, pools: allPools })) {
    const evaluated = params.preEvaluated ?? evaluateGenUiApp(
      spec,
      genUiNode?.genUiValues,
      buildGenUiMarketContext(pool),
    );
    const evalById = new Map(evaluated.executionSteps.map((s) => [s.id, s]));
    const lpStepByOutput = new Map<string, string>();
    for (const s of spec.executionSteps) {
      if (s.action === "lp") {
        const outClean = s.outputSymbol.trim().toUpperCase();
        lpStepByOutput.set(outClean, s.id);
        if (outClean.includes("/")) {
          const basePart = outClean.split("/")[0].trim();
          if (basePart) lpStepByOutput.set(basePart, s.id);
        }
        const inClean = s.inputSymbol.trim().toUpperCase();
        if (inClean && !USD_PEGGED_SYMBOLS.has(inClean)) {
          lpStepByOutput.set(inClean, s.id);
        }
      }
    }

    const firstVolatileStep = spec.executionSteps.find(
      (s) =>
        s.action !== "hold" &&
        s.protocol !== "reserve" &&
        ((!USD_PEGGED_SYMBOLS.has(s.outputSymbol.trim().toUpperCase()) &&
          !isKaminoReceiptSymbol(s.outputSymbol)) ||
          (!USD_PEGGED_SYMBOLS.has(s.inputSymbol.trim().toUpperCase()) &&
            !isKaminoReceiptSymbol(s.inputSymbol))),
    );
    const primarySymRaw = firstVolatileStep
      ? !USD_PEGGED_SYMBOLS.has(firstVolatileStep.outputSymbol.trim().toUpperCase()) &&
        !isKaminoReceiptSymbol(firstVolatileStep.outputSymbol)
        ? firstVolatileStep.outputSymbol
        : firstVolatileStep.inputSymbol
      : pool?.baseSymbol ?? "SOL";
    const primarySym = primarySymRaw.includes("/")
      ? primarySymRaw.split("/")[0].trim()
      : primarySymRaw;
    const primaryMint =
      resolveMintForSymbol(
        primarySym,
        firstVolatileStep &&
          primarySym.toUpperCase() ===
            firstVolatileStep.outputSymbol.trim().toUpperCase()
          ? firstVolatileStep.outputMint
          : firstVolatileStep?.inputMint,
        pool,
        allPools,
      ) ||
      pool?.baseMint ||
      SOL_MINT;
    const primaryPoolAddr =
      resolvePoolAddressForSymbol(
        primarySym,
        // A prep swap may omit its venue, and the node can still point to the pre-edit pool.
        firstVolatileStep?.poolAddress ?? spec.swapTargetPoolAddress ?? genUiNode?.poolAddress,
        pool,
        allPools,
        primaryMint,
      ) ?? "";

    const auditTarget = selectAuditTargetToken({
      steps: spec.executionSteps,
      pool,
      allPools,
    });

    const capKey = [
      "initialCollateralUsd",
      "collateralUsd",
      "capitalUsd",
      "totalCapitalUsd",
      "totalCapital",
      "totalBudgetUsd",
      "portfolioUsd",
      "entryUsd",
      "equityUsd",
      "capital",
      "budgetUsd",
      "amountUsd",
    ].find((k) => typeof evaluated.scope[k] === "number" && evaluated.scope[k] > 0);
    const totalCapUsd = capKey
      ? roundUsd(evaluated.scope[capKey], 1_000)
      : roundUsd(
          evaluated.executionSteps.reduce(
            (acc, s) =>
              s.feedsLpStepId ||
              s.fundingSource === "prior-step" ||
              s.fundingSource === "borrowed" ||
              s.fundingSource === "lp-prep"
                ? acc
                : acc + s.amountUsd,
            0,
          ),
          1_000,
        );

    const ssotSteps: ExecutionStepSpec[] = [];
    let nextNum = 1;

    // Prepend Step 1 Solana RPC Safety Gate (prioritizes non-native non-stable tokens over native SOL)
    if (firstVolatileStep && auditTarget) {
      const auditLink = buildStepDeepLink(
        "solana-audit",
        auditTarget.mint,
        auditTarget.poolAddress,
      );
      const irCapital = spec.strategySource?.ir.capital as
        | { denomination?: unknown; symbol?: unknown }
        | undefined;
      const isTokenUsdcCapital =
        (irCapital?.denomination === "token" &&
          typeof irCapital.symbol === "string" &&
          irCapital.symbol.trim().toUpperCase() === "USDC") ||
        spec.inputs.some((inp) => inp.key === "capitalQty" && inp.unit?.trim().toUpperCase() === "USDC");
      const auditTokenQty =
        isTokenUsdcCapital &&
        typeof evaluated.scope.capitalQty === "number" &&
        Number.isFinite(evaluated.scope.capitalQty) &&
        evaluated.scope.capitalQty > 0
          ? evaluated.scope.capitalQty
          : undefined;
      ssotSteps.push({
        id: "step_1_audit",
        stepNumber: nextNum++,
        protocol: "solana-audit",
        actionKind: "audit",
        titleVi: `Kiểm tra ${auditTarget.symbol}`,
        titleEn: `Verify ${auditTarget.symbol}`,
        subtitleVi: "Mint/Freeze · Top-10 · Thanh khoản",
        subtitleEn: "Mint/Freeze · Top-10 · Liquidity",
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: auditTarget.mint,
        outputSymbol: auditTarget.symbol,
        amountUsd: totalCapUsd,
        ...(capKey ? { amountFormula: capKey } : {}),
        ...(auditTokenQty !== undefined
          ? {
              tokenAmountUi: auditTokenQty,
              tokenAmountFormula: "capitalQty",
              tokenAmountUnit: "USDC",
            }
          : {}),
        ...(auditTarget.poolAddress ? { poolAddress: auditTarget.poolAddress } : {}),
        slippageBps: 50,
        ...auditLink,
      });
    }

    for (const rawStep of spec.executionSteps) {
      const evStep = evalById.get(rawStep.id);
      const rawAction = rawStep.action;
      const rawInSym = rawStep.inputSymbol.trim() || "USDC";
      const rawOutSym =
        rawStep.outputSymbol.trim() ||
        (rawAction === "hold" ? rawInSym : primarySym);

      // Sequential Jito -> LP reconciliation: when an LP step directly consumes an upstream
      // Jito stake step's LST (e.g. jitoSOL) without an intermediate SOL swap prep, label
      // the LP leg cleanly as `jitoSOL/USDC` instead of contradicting `~73.8 jitoSOL -> SOL + USDC`.
      const hasSwapPrepFeedingThisLp =
        rawAction === "lp" &&
        spec.executionSteps.some(
          (other) =>
            other.feedsLpStepId === rawStep.id &&
            other.action === "swap" &&
            (evalById.get(other.id)?.active ?? true),
        );
      const upstreamJitoForLp =
        rawAction === "lp" &&
        rawStep.fundingSource === "prior-step" &&
        !hasSwapPrepFeedingThisLp &&
        rawStep.dependsOnStepId
          ? spec.executionSteps.find(
              (other) =>
                other.id === rawStep.dependsOnStepId &&
                other.protocol === "jito" &&
                other.action !== "withdraw",
            )
          : undefined;
      const upstreamLstSym = upstreamJitoForLp?.outputSymbol.trim() || "";
      const reconcileLpToLst = Boolean(
        upstreamLstSym &&
          !USD_PEGGED_SYMBOLS.has(upstreamLstSym.toUpperCase()) &&
          cleanAssetBase(rawInSym) !== cleanAssetBase(upstreamLstSym),
      );

      const rawOutSymClean = rawOutSym
        .replace(/\s+(?:LP|DLMM|CLMM|WHIRLPOOL)$/i, "")
        .trim();
      const rawQuoteSym =
        rawStep.secondaryInputSymbol?.trim() ||
        (rawOutSymClean.includes("/")
          ? rawOutSymClean.split("/")[1]?.trim() || "USDC"
          : "USDC");

      const baseInSym = reconcileLpToLst ? upstreamLstSym : rawInSym;
      const baseOutSym = reconcileLpToLst ? `${upstreamLstSym}/${rawQuoteSym}` : rawOutSym;
      const rawLpBaseCandidate =
        rawAction === "lp"
          ? rawOutSymClean.includes("/")
            ? rawOutSymClean.split("/")[0].trim()
            : /\blp\b/i.test(rawOutSym) && !USD_PEGGED_SYMBOLS.has(baseInSym.toUpperCase())
              ? baseInSym
              : rawOutSymClean
          : baseOutSym;
      // Guard against degenerate identical LP pairs (e.g. `USDC/USDC` or `USDC + USDC`)
      const hasDegenerateLpPair =
        rawAction === "lp" &&
        (!rawLpBaseCandidate ||
          rawLpBaseCandidate.toUpperCase() === rawQuoteSym.toUpperCase() ||
          (USD_PEGGED_SYMBOLS.has(rawLpBaseCandidate.toUpperCase()) &&
            USD_PEGGED_SYMBOLS.has(rawQuoteSym.toUpperCase())));
      const lpBaseSym = hasDegenerateLpPair
        ? pool?.baseSymbol && !USD_PEGGED_SYMBOLS.has(pool.baseSymbol.toUpperCase())
          ? pool.baseSymbol
          : "SOL"
        : rawLpBaseCandidate;
      const effectiveLpQuoteSym =
        rawAction === "lp" && rawQuoteSym.toUpperCase() === lpBaseSym.toUpperCase()
          ? lpBaseSym.toUpperCase() === "USDC"
            ? "SOL"
            : "USDC"
          : rawQuoteSym;
      const inSym =
        rawAction === "lp" &&
        hasDegenerateLpPair &&
        baseInSym.toUpperCase() === effectiveLpQuoteSym.toUpperCase()
          ? lpBaseSym
          : baseInSym;
      const outSym =
        rawAction === "lp" && hasDegenerateLpPair
          ? `${lpBaseSym}/${effectiveLpQuoteSym}`
          : baseOutSym;
      const strictV2Mints = spec.strategySource?.planVersion === 2;
      const inMint = resolveMintForSymbol(
        inSym,
        reconcileLpToLst ? upstreamJitoForLp?.outputMint : rawStep.inputMint,
        pool,
        allPools,
        strictV2Mints,
      );
      const outMint = resolveMintForSymbol(
        lpBaseSym,
        reconcileLpToLst ? upstreamJitoForLp?.outputMint : rawStep.outputMint,
        pool,
        allPools,
        strictV2Mints,
      );
      const secondaryInputSymbol =
        rawAction === "lp"
          ? effectiveLpQuoteSym
          : rawStep.secondaryInputSymbol?.trim() || undefined;
      const secondaryInputMint = secondaryInputSymbol
        ? resolveMintForSymbol(
            secondaryInputSymbol,
            rawStep.secondaryInputMint,
            pool,
            allPools,
            strictV2Mints,
          )
        : undefined;
      const expectedLpDex =
        rawStep.protocol === "orca" ||
        rawStep.protocol === "raydium" ||
        rawStep.protocol === "meteora"
          ? rawStep.protocol
          : undefined;
      const stepPoolAddr = resolvePoolAddressForSymbol(
        lpBaseSym,
        reconcileLpToLst ? undefined : rawStep.poolAddress,
        pool,
        allPools,
        outMint || undefined,
        secondaryInputMint || undefined,
        expectedLpDex,
      );

      const replacePairInText = (text: string): string => {
        if (!text) return text;
        let next = text;
        if (reconcileLpToLst) {
          const escapedOld = rawInSym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const escapedQuote = rawQuoteSym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          next = next.replace(
            new RegExp(`\\b${escapedOld}\\s*\\/\\s*${escapedQuote}\\b`, "gi"),
            `${upstreamLstSym}/${rawQuoteSym}`,
          );
        }
        if (
          rawAction === "lp" &&
          lpBaseSym.toUpperCase() !== effectiveLpQuoteSym.toUpperCase()
        ) {
          next = next.replace(
            /\b([A-Za-z0-9]+)\s*([/+])\s*\1\b/gi,
            (_m, _dup: string, sep: string) =>
              sep === "+"
                ? `${lpBaseSym} + ${effectiveLpQuoteSym}`
                : `${lpBaseSym}/${effectiveLpQuoteSym}`,
          );
        }
        return next;
      };
      const rawResolvedTitle = replacePairInText(rawStep.title);
      const rawResolvedSubtitle = rawStep.subtitle
        ? replacePairInText(rawStep.subtitle)
        : "";
      const resolvedTitle =
        interpolateTemplateWithScope(rawResolvedTitle, evaluated.scope) ??
        rawResolvedTitle;
      const resolvedSubtitle = rawResolvedSubtitle
        ? (interpolateTemplateWithScope(rawResolvedSubtitle, evaluated.scope) ??
          rawResolvedSubtitle)
        : "";

      const inSymUpper = inSym.toUpperCase();
      const outSymUpper = outSym.toUpperCase();
      const isInStable = USD_PEGGED_SYMBOLS.has(inSymUpper);
      const isOutStable = USD_PEGGED_SYMBOLS.has(outSymUpper);
      const stepSignalText = `${rawStep.id} ${rawStep.title} ${rawStep.subtitle ?? ""}`.toLowerCase();
      const hasBorrowCue =
        /\b(?:borrow|ltv|collateral|debt|leverage)\b|vay\b|thế\s*chấp|đòn\s*bẩy/i.test(
          stepSignalText,
        );
      const hasSupplyCue =
        /\b(?:supply|lend|deposit|earn|yield|vault)\b|gửi\b|cho\s*vay|sinh\s*lời|nạp\s*(?:tiết\s*kiệm|lãi|usdc|vault)/i.test(
          stepSignalText,
        );
      const isKaminoVaultOut =
        isKaminoReceiptSymbol(outSymUpper) || /\bvault\b/i.test(outSymUpper);

      const isExternalManualReserve =
        rawStep.protocol === "reserve" &&
        (rawAction === "borrow" ||
          /\b(?:marginfi|mrgn|drift)\b/i.test(stepSignalText) ||
          Boolean(
            rawStep.deepLinkUrl && /\b(?:marginfi|drift)\b/i.test(rawStep.deepLinkUrl),
          ));

      const actionKind: ExecutionStepActionKind = (() => {
        if (isExternalManualReserve) {
          return "external-manual";
        }
        if (rawStep.protocol === "reserve" || rawAction === "hold") {
          return "hold";
        }
        if (rawAction === "repay") {
          return "kamino-repay";
        }
        if (rawAction === "withdraw") {
          if (rawStep.protocol === "jito") return "unstake";
          if (
            rawStep.protocol === "kamino" &&
            /\brepay\b|trả\s*(?:nợ|vay)/i.test(stepSignalText)
          ) {
            return "kamino-repay";
          }
          return "lp-withdraw";
        }
        if (rawAction === "supply") {
          if (
            rawStep.protocol === "orca" ||
            rawStep.protocol === "raydium" ||
            rawStep.protocol === "meteora"
          ) {
            return "lp-deposit";
          }
          if (rawStep.protocol === "jito") return "stake";
          return "kamino-supply";
        }
        if (rawStep.protocol === "kamino") {
          if (/\brepay\b|trả\s*(?:nợ|vay)/i.test(stepSignalText)) {
            return "kamino-repay";
          }
          if (
            !hasBorrowCue &&
            (isKaminoVaultOut ||
              (isInStable && (hasSupplyCue || outMint === "" || isOutStable)))
          ) {
            return "kamino-supply";
          }
          return "kamino-collateral";
        }
        if (rawAction === "lp") {
          if (/\bwithdraw\b|\bremove\b|rút\s*lp|đóng\s*lp/i.test(stepSignalText)) {
            return "lp-withdraw";
          }
          return "lp-deposit";
        }
        if (rawAction === "borrow") {
          return "kamino-collateral";
        }
        if (rawAction === "stake") {
          if (/\bunstake\b|rút\s*stake/i.test(stepSignalText)) {
            return "unstake";
          }
          return "stake";
        }
        if (isOutStable && !isInStable) {
          return "sell";
        }
        return "buy";
      })();

      let feedsLpStepId = rawStep.feedsLpStepId;
      if (
        !feedsLpStepId &&
        rawAction === "swap" &&
        /lp|prep|orca|raydium|meteora|whirlpool|chuẩn\s*bị/i.test(
          `${rawStep.id} ${rawStep.title} ${rawStep.subtitle ?? ""}`,
        )
      ) {
        feedsLpStepId = lpStepByOutput.get(outSym.toUpperCase());
      }

      const lowerPct = evStep?.rangeLowPct;
      const upperPct = evStep?.rangeHighPct;
      const avgRangePct =
        lowerPct !== undefined && upperPct !== undefined
          ? Math.round(((lowerPct + upperPct) / 2) * 100) / 100
          : lowerPct ?? upperPct;

      const link = buildStepDeepLink(
        rawStep.protocol,
        outMint,
        stepPoolAddr,
        inMint,
        {
          explicitDeepLinkUrl: rawStep.deepLinkUrl,
          textHint: `${rawStep.title} ${rawStep.subtitle ?? ""}`,
        },
      );
      const fallbackSubtitleVi =
        actionKind === "external-manual"
          ? `Mở trực tiếp trên ${link.deepLinkLabel} để thực thi; DaNeon hiện ký trực tiếp on-chain với Kamino Lend`
          : actionKind === "hold"
            ? `Giữ ${outSym} làm dự phòng`
            : actionKind === "kamino-supply"
              ? `Gửi ${inSym} sinh lời trên Kamino Lend`
              : actionKind === "kamino-repay"
                ? `Trả nợ ${inSym} trên Kamino Lend`
                : actionKind === "lp-withdraw"
                  ? rawStep.protocol === "kamino"
                    ? `Rút ${inSym} đang gửi trên Kamino Lend`
                    : `Rút vị thế ${lpBaseSym}/${secondaryInputSymbol ?? "USDC"}`
                  : actionKind === "unstake"
                    ? `Unstake ${inSym} → ${outSym}`
                    : actionKind === "lp-deposit"
                      ? `Nạp cặp ${lpBaseSym}/${secondaryInputSymbol ?? "USDC"}`
                      : "Đồng bộ theo thông số";
      const fallbackSubtitleEn =
        actionKind === "external-manual"
          ? `Execute directly on ${link.deepLinkLabel}; DaNeon currently signs Kamino Lend directly on-chain`
          : actionKind === "hold"
            ? `Hold ${outSym} reserve`
            : actionKind === "kamino-supply"
              ? `Supply ${inSym} to earn yield on Kamino Lend`
              : actionKind === "kamino-repay"
                ? `Repay ${inSym} debt on Kamino Lend`
                : actionKind === "lp-withdraw"
                  ? rawStep.protocol === "kamino"
                    ? `Withdraw supplied ${inSym} from Kamino Lend`
                    : `Withdraw ${lpBaseSym}/${secondaryInputSymbol ?? "USDC"} position`
                  : actionKind === "unstake"
                    ? `Unstake ${inSym} → ${outSym}`
                    : actionKind === "lp-deposit"
                      ? `Add ${lpBaseSym}/${secondaryInputSymbol ?? "USDC"} LP`
                      : "Synced to parameters";

      let repayTargetStepId = rawStep.repayTargetStepId;
      if (!repayTargetStepId && actionKind === "kamino-repay" && spec.executionEdges?.length) {
        const targets = spec.executionEdges
          .filter((e) => e.kind === "repay-target" && e.from === rawStep.id)
          .map((e) => e.to);
        if (targets.length === 1) repayTargetStepId = targets[0];
      }

      ssotSteps.push({
        id: rawStep.id,
        stepNumber: nextNum++,
        protocol: rawStep.protocol,
        actionKind,
        ...(isExternalManualReserve ? { isExternalManualStep: true } : {}),
        ...(feedsLpStepId ? { feedsLpStepId } : {}),
        ...(repayTargetStepId ? { repayTargetStepId } : {}),
        ...(rawStep.fundedByPriorSell ? { fundedByPriorSell: true } : {}),
        ...(rawStep.fundingSource ? { fundingSource: rawStep.fundingSource } : {}),
        ...(rawStep.dependsOnStepId ? { dependsOnStepId: rawStep.dependsOnStepId } : {}),
        ...(rawStep.dependsOnStepIds && rawStep.dependsOnStepIds.length > 0
          ? { dependsOnStepIds: rawStep.dependsOnStepIds }
          : {}),
        ...(rawStep.branchGroup ? { branchGroup: rawStep.branchGroup } : {}),
        ...(rawStep.loopIterations !== undefined
          ? { loopIterations: rawStep.loopIterations }
          : {}),
        ...(evStep?.tokenAmountUi !== undefined
          ? { tokenAmountUi: evStep.tokenAmountUi }
          : {}),
        ...(rawStep.tokenAmountFormula
          ? { tokenAmountFormula: rawStep.tokenAmountFormula }
          : {}),
        ...(rawStep.tokenAmountUnit ? { tokenAmountUnit: rawStep.tokenAmountUnit } : {}),
        ...(evStep?.collateralAmountUsd !== undefined
          ? { collateralAmountUsd: evStep.collateralAmountUsd }
          : {}),
        ...(rawStep.collateralAmountFormula
          ? { collateralAmountFormula: rawStep.collateralAmountFormula }
          : {}),
        ...(rawStep.collateralSymbol
          ? { collateralSymbol: rawStep.collateralSymbol }
          : {}),
        ...(secondaryInputSymbol ? { secondaryInputSymbol } : {}),
        ...(secondaryInputMint ? { secondaryInputMint } : {}),
        titleVi: resolvedTitle,
        titleEn: resolvedTitle,
        subtitleVi: resolvedSubtitle || fallbackSubtitleVi,
        subtitleEn: resolvedSubtitle || fallbackSubtitleEn,
        ...(rawResolvedTitle.includes("{{")
          ? { titleTemplateVi: rawResolvedTitle, titleTemplateEn: rawResolvedTitle }
          : {}),
        ...(rawResolvedSubtitle.includes("{{")
          ? {
              subtitleTemplateVi: rawResolvedSubtitle,
              subtitleTemplateEn: rawResolvedSubtitle,
            }
          : {}),
        inputMint: inMint,
        inputSymbol: inSym,
        outputMint: outMint,
        outputSymbol: outSym,
        amountUsd: evStep?.amountUsd ?? 0,
        amountFormula: rawStep.amountFormula,
        ...(rawStep.conditionFormula
          ? { conditionFormula: rawStep.conditionFormula }
          : {}),
        ...(stepPoolAddr ? { poolAddress: stepPoolAddr } : {}),
        ...(avgRangePct !== undefined ? { rangePct: avgRangePct } : {}),
        ...(lowerPct !== undefined ? { lowerRangePct: lowerPct } : {}),
        ...(upperPct !== undefined ? { upperRangePct: upperPct } : {}),
        ...(rawStep.rangeLowFormula
          ? { lowerRangeFormula: rawStep.rangeLowFormula }
          : {}),
        ...(rawStep.rangeHighFormula
          ? { upperRangeFormula: rawStep.rangeHighFormula }
          : {}),
        slippageBps: rawStep.slippageBps ?? 50,
        ...link,
      });
    }

    const rawFlowTitleVi =
      genUiNode?.title || spec.badge || `Quy trình ${primarySym}`;
    const rawFlowTitleEn =
      genUiNode?.title || spec.badge || `${primarySym} Execution Flow`;
    const flowTitleVi = localizeGenUiTitle(rawFlowTitleVi, "vi");
    const flowTitleEn = localizeGenUiTitle(rawFlowTitleEn, "en");
    return {
      titleVi: flowTitleVi,
      titleEn: flowTitleEn,
      ...(genUiNode?.id ? { sourceGenUiNodeId: genUiNode.id } : {}),
      ...(spec.specId ? { specId: spec.specId } : {}),
      baseSymbol: primarySym,
      baseMint: primaryMint,
      poolAddress: primaryPoolAddr,
      steps: ssotSteps,
      ...(spec.executionEdges && spec.executionEdges.length > 0
        ? { edges: spec.executionEdges }
        : {}),
    };
  }

  return {
    titleEn: "Analysis only",
    titleVi: "Chỉ phân tích",
    sourceGenUiNodeId: genUiNode?.id,
    specId: spec?.specId,
    baseSymbol: spec?.evaluatedSpotSymbol ?? "",
    baseMint: spec?.evaluatedSpotMint ?? "",
    poolAddress: spec?.swapTargetPoolAddress ?? "",
    steps: [],
    edges: [],
  };
}

export interface LpPairingBreakdown {
  usedBaseUsd: number;
  usedQuoteUsd: number;
  residualBaseUsd: number;
  residualQuoteUsd: number;
  idleSymbol: string | null;
  idleUsd: number;
}

/**
 * Computes exact Uniswap V3 / Orca CLMM LP pairing legs (base vs quote USD)
 * and identifies which asset sits idle when the prep swap split differs from
 * the V3 deposit ratio (wBase vs wQuote = 1 - wBase).
 *
 * Prefers evaluated GenUI scope fields (`lpBaseUsedUsd`, `lpQuoteUsedUsd`,
 * `residualSolUsd0`, `residualUsdcUsd0`) when present and consistent with
 * `lpPrincipalUsd`; otherwise computes exact V3 weights from `[lowerRangePct, upperRangePct]`.
 */
export function computeLpPairingBreakdown(params: {
  lpPrincipalUsd: number;
  swappedBaseUsd: number;
  totalBudgetUsd?: number;
  baseSymbol: string;
  quoteSymbol?: string;
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
  explicitBaseUsedUsd?: number;
  explicitQuoteUsedUsd?: number;
  explicitResidualBaseUsd?: number;
  explicitResidualQuoteUsd?: number;
}): LpPairingBreakdown {
  const lpPrincipalUsd =
    Number.isFinite(params.lpPrincipalUsd) && params.lpPrincipalUsd > 0
      ? params.lpPrincipalUsd
      : 0;
  const swappedBaseUsd =
    Number.isFinite(params.swappedBaseUsd) && params.swappedBaseUsd > 0
      ? params.swappedBaseUsd
      : 0;
  const totalBudgetUsd =
    typeof params.totalBudgetUsd === "number" &&
    Number.isFinite(params.totalBudgetUsd) &&
    params.totalBudgetUsd > 0
      ? params.totalBudgetUsd
      : undefined;
  const baseSym = (params.baseSymbol || "SOL").trim() || "SOL";
  const quoteSym = (params.quoteSymbol || "USDC").trim() || "USDC";

  const hasExplicitSplit =
    typeof params.explicitBaseUsedUsd === "number" &&
    Number.isFinite(params.explicitBaseUsedUsd) &&
    params.explicitBaseUsedUsd >= 0 &&
    typeof params.explicitQuoteUsedUsd === "number" &&
    Number.isFinite(params.explicitQuoteUsedUsd) &&
    params.explicitQuoteUsedUsd >= 0 &&
    Math.abs(
      params.explicitBaseUsedUsd + params.explicitQuoteUsedUsd - lpPrincipalUsd
    ) <= Math.max(2, lpPrincipalUsd * 0.02);

  let usedBaseUsd: number;
  let usedQuoteUsd: number;
  let residualBaseUsd: number;
  let residualQuoteUsd: number;

  if (hasExplicitSplit) {
    usedBaseUsd = Math.round(params.explicitBaseUsedUsd! * 100) / 100;
    usedQuoteUsd = Math.round(params.explicitQuoteUsedUsd! * 100) / 100;
    residualBaseUsd =
      typeof params.explicitResidualBaseUsd === "number" &&
      Number.isFinite(params.explicitResidualBaseUsd) &&
      params.explicitResidualBaseUsd >= 0
        ? Math.round(params.explicitResidualBaseUsd * 100) / 100
        : swappedBaseUsd > 0
          ? Math.round(Math.max(0, swappedBaseUsd - usedBaseUsd) * 100) / 100
          : 0;
    residualQuoteUsd =
      typeof params.explicitResidualQuoteUsd === "number" &&
      Number.isFinite(params.explicitResidualQuoteUsd) &&
      params.explicitResidualQuoteUsd >= 0
        ? Math.round(params.explicitResidualQuoteUsd * 100) / 100
        : totalBudgetUsd !== undefined
          ? Math.round(
              Math.max(
                0,
                Math.max(0, totalBudgetUsd - swappedBaseUsd) - usedQuoteUsd
              ) * 100
            ) / 100
          : 0;
  } else {
    const lowPct =
      typeof params.lowerRangePct === "number" &&
      Number.isFinite(params.lowerRangePct) &&
      params.lowerRangePct > 0
        ? params.lowerRangePct
        : typeof params.rangePct === "number" &&
            Number.isFinite(params.rangePct) &&
            params.rangePct > 0
          ? params.rangePct
          : undefined;
    const highPct =
      typeof params.upperRangePct === "number" &&
      Number.isFinite(params.upperRangePct) &&
      params.upperRangePct > 0
        ? params.upperRangePct
        : typeof params.rangePct === "number" &&
            Number.isFinite(params.rangePct) &&
            params.rangePct > 0
          ? params.rangePct
          : undefined;

    if (lowPct !== undefined && highPct !== undefined) {
      const wBase = Math.min(
        0.95,
        Math.max(0.05, computeClmmBaseWeight(lowPct, highPct))
      );
      const wQuote = Math.max(0.05, 1 - wBase);
      usedBaseUsd = Math.round(lpPrincipalUsd * wBase * 100) / 100;
      usedQuoteUsd = Math.round(lpPrincipalUsd * wQuote * 100) / 100;
    } else {
      usedBaseUsd =
        Math.round(Math.min(swappedBaseUsd, lpPrincipalUsd) * 100) / 100;
      usedQuoteUsd =
        Math.round(Math.max(0, lpPrincipalUsd - usedBaseUsd) * 100) / 100;
    }

    if (swappedBaseUsd > 0) {
      residualBaseUsd =
        Math.round(Math.max(0, swappedBaseUsd - usedBaseUsd) * 100) / 100;
      residualQuoteUsd =
        totalBudgetUsd !== undefined
          ? Math.round(
              Math.max(
                0,
                Math.max(0, totalBudgetUsd - swappedBaseUsd) - usedQuoteUsd
              ) * 100
            ) / 100
          : 0;
    } else {
      residualBaseUsd = 0;
      residualQuoteUsd =
        totalBudgetUsd !== undefined
          ? Math.round(Math.max(0, totalBudgetUsd - lpPrincipalUsd) * 100) / 100
          : 0;
    }
  }

  let idleSymbol: string | null = null;
  let idleUsd = 0;
  if (residualBaseUsd > 1 && residualBaseUsd >= residualQuoteUsd) {
    idleSymbol = baseSym;
    idleUsd = Math.round(residualBaseUsd);
  } else if (residualQuoteUsd > 1) {
    idleSymbol = quoteSym;
    idleUsd = Math.round(residualQuoteUsd);
  }

  return {
    usedBaseUsd,
    usedQuoteUsd,
    residualBaseUsd,
    residualQuoteUsd,
    idleSymbol,
    idleUsd,
  };
}

function interpolateTemplateWithScope(
  text: string | undefined,
  scope: Record<string, number>,
): string | undefined {
  if (!text) return undefined;
  if (!text.includes("{{")) return text;
  return text.replace(
    /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g,
    (full, key: string) => {
      const val = scope[key];
      if (typeof val !== "number" || !Number.isFinite(val)) return full;
      return Math.abs(val - Math.round(val)) < 0.005
        ? String(Math.round(val))
        : Number(val.toFixed(2)).toString();
    },
  );
}

export function resolveLiveStepMetrics(
  step: ExecutionStepSpec,
  linkedGenUiNode: WhiteboardNodeItem | null,
  pool: SolanaPool | null,
  preEvaluated?: EvaluatedGenUiApp,
): {
  amountUsd: number;
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
  tokenAmountUi?: number;
  tokenAmountUnit?: string;
  collateralAmountUsd?: number;
  collateralSymbol?: string;
  lpBaseUsedUsd?: number;
  lpQuoteUsedUsd?: number;
  residualBaseUsd?: number;
  residualQuoteUsd?: number;
  titleVi?: string;
  titleEn?: string;
  subtitleVi?: string;
  subtitleEn?: string;
  syncedFromGenUi: boolean;
  active: boolean;
} {
  const spec = linkedGenUiNode?.genUiApp;
  const inferredTokenUnit =
    step.tokenAmountUnit ||
    (step.tokenAmountUi !== undefined &&
    step.tokenAmountUi > 0 &&
    !isStableSymbol(step.inputSymbol)
      ? step.inputSymbol
      : undefined);
  if (!spec) {
    const active =
      step.actionKind === "audit" || step.protocol === "solana-audit"
        ? true
        : step.amountUsd >= 1 || (step.tokenAmountUi ?? 0) > 0;
    return {
      amountUsd: step.amountUsd,
      ...(step.rangePct !== undefined ? { rangePct: step.rangePct } : {}),
      ...(step.lowerRangePct !== undefined ? { lowerRangePct: step.lowerRangePct } : {}),
      ...(step.upperRangePct !== undefined ? { upperRangePct: step.upperRangePct } : {}),
      ...(step.tokenAmountUi !== undefined ? { tokenAmountUi: step.tokenAmountUi } : {}),
      ...(inferredTokenUnit ? { tokenAmountUnit: inferredTokenUnit } : {}),
      ...(step.collateralAmountUsd !== undefined
        ? { collateralAmountUsd: step.collateralAmountUsd }
        : {}),
      ...(step.collateralSymbol ? { collateralSymbol: step.collateralSymbol } : {}),
      syncedFromGenUi: false,
      active,
    };
  }

  const { scope } = preEvaluated ?? evaluateGenUiApp(
    spec, linkedGenUiNode.genUiValues, buildGenUiMarketContext(pool),
  );

  let amountUsd = step.amountUsd;
  let rangePct = step.rangePct;
  let lowerRangePct = step.lowerRangePct;
  let upperRangePct = step.upperRangePct;
  let tokenAmountUi = step.tokenAmountUi;
  let tokenAmountUnit = step.tokenAmountUnit;
  let collateralAmountUsd = step.collateralAmountUsd;
  let syncedFromGenUi = false;
  let conditionPassed = true;

  if (step.amountFormula) {
    const res = evaluateSafeFormula(step.amountFormula, scope);
    if (res.ok && Number.isFinite(res.value)) {
      amountUsd = res.value >= 0 ? res.value : 0;
      syncedFromGenUi = true;
    }
  }

  if (step.tokenAmountFormula) {
    const res = evaluateSafeFormula(step.tokenAmountFormula, scope);
    if (res.ok && Number.isFinite(res.value)) {
      tokenAmountUi = res.value >= 0 ? res.value : 0;
      syncedFromGenUi = true;
    }
  }

  // Safeguard: if an LLM passed a pure token-quantity formula in `amountFormula` on a non-stable
  // sell/stake/unstake step (or copied `tokenAmountFormula` verbatim into `amountFormula`),
  // preserve token quantity cleanly and derive USD notional from spotPrice instead of showing "$41 SOL".
  const isNonStableTokenLeg =
    !isStableSymbol(step.inputSymbol) &&
    (step.actionKind === "sell" ||
      step.actionKind === "stake" ||
      step.actionKind === "unstake");
  const spotForInput =
    pool &&
    pool.priceUsd > 0 &&
    (step.inputMint === pool.baseMint ||
      step.inputSymbol.trim().toUpperCase() === pool.baseSymbol.trim().toUpperCase())
      ? pool.priceUsd
      : typeof scope.spotPrice === "number" && scope.spotPrice > 0
        ? scope.spotPrice
        : 0;

  if (isNonStableTokenLeg) {
    if (
      tokenAmountUi !== undefined &&
      tokenAmountUi > 0 &&
      !tokenAmountUnit
    ) {
      tokenAmountUnit = step.inputSymbol;
    }
    if (
      tokenAmountUi !== undefined &&
      tokenAmountUi > 0 &&
      step.amountFormula &&
      step.tokenAmountFormula &&
      step.amountFormula.trim() === step.tokenAmountFormula.trim() &&
      spotForInput > 1.5
    ) {
      amountUsd = tokenAmountUi * spotForInput;
    } else if (
      (tokenAmountUi === undefined || tokenAmountUi <= 0) &&
      step.amountFormula &&
      amountUsd > 0 &&
      !/usd|usdc|dollar|notional|value|capital|budget|price|\*/i.test(
        step.amountFormula,
      ) &&
      /(?:qty|tokens?|units?|shares?|bought|accumulated|holdings?|\bsol\b|Sol$)/i.test(
        step.amountFormula,
      )
    ) {
      tokenAmountUi = amountUsd;
      tokenAmountUnit = tokenAmountUnit || step.inputSymbol;
      if (spotForInput > 0) {
        amountUsd = tokenAmountUi * spotForInput;
      }
    }
  }

  if (step.collateralAmountFormula) {
    const res = evaluateSafeFormula(step.collateralAmountFormula, scope);
    if (res.ok && Number.isFinite(res.value)) {
      collateralAmountUsd = res.value >= 0 ? res.value : 0;
      syncedFromGenUi = true;
    }
  }

  const isConditionalEdgeTarget = Boolean(
    spec.executionEdges?.some(
      (e) => e.to === step.id && e.kind === "conditional",
    ),
  );
  if (step.conditionFormula) {
    const isShockPriceTrigger =
      isConditionalEdgeTarget &&
      /\b(?:shockPct|simPrice|priceChange|dropPct|spotShock|priceShock|targetPrice|tpPrice|slPrice)\b/i.test(
        step.conditionFormula,
      );
    if (isShockPriceTrigger) {
      conditionPassed = true;
      syncedFromGenUi = true;
    } else {
      const res = evaluateSafeFormula(step.conditionFormula, scope);
      if (res.ok && Number.isFinite(res.value)) {
        conditionPassed = res.value > 0;
        syncedFromGenUi = true;
      }
    }
  }

  if (step.rangeFormula) {
    const res = evaluateSafeFormula(step.rangeFormula, scope);
    if (res.ok && Number.isFinite(res.value) && res.value > 0) {
      rangePct = Math.round(res.value * 100) / 100;
      lowerRangePct = rangePct;
      upperRangePct = rangePct;
      syncedFromGenUi = true;
    }
  }

  if (step.lowerRangeFormula) {
    const res = evaluateSafeFormula(step.lowerRangeFormula, scope);
    if (res.ok && Number.isFinite(res.value) && res.value > 0) {
      lowerRangePct = Math.round(res.value * 100) / 100;
      syncedFromGenUi = true;
    }
  }
  if (step.upperRangeFormula) {
    const res = evaluateSafeFormula(step.upperRangeFormula, scope);
    if (res.ok && Number.isFinite(res.value) && res.value > 0) {
      upperRangePct = Math.round(res.value * 100) / 100;
      syncedFromGenUi = true;
    }
  }
  if (lowerRangePct !== undefined && upperRangePct !== undefined && !step.rangeFormula) {
    rangePct = Math.round(((lowerRangePct + upperRangePct) / 2) * 100) / 100;
  }

  const active =
    step.actionKind === "audit" || step.protocol === "solana-audit"
      ? conditionPassed
      : conditionPassed && (amountUsd >= 1 || (tokenAmountUi ?? 0) > 0);

  const isLpStep =
    step.actionKind === "lp-deposit" ||
    step.protocol === "orca" ||
    step.protocol === "raydium" ||
    step.protocol === "meteora";
  const lpBaseUsedUsd =
    isLpStep &&
    typeof scope.lpBaseUsedUsd === "number" &&
    Number.isFinite(scope.lpBaseUsedUsd) &&
    scope.lpBaseUsedUsd >= 0
      ? Math.round(scope.lpBaseUsedUsd * 100) / 100
      : undefined;
  const lpQuoteUsedUsd =
    isLpStep &&
    typeof scope.lpQuoteUsedUsd === "number" &&
    Number.isFinite(scope.lpQuoteUsedUsd) &&
    scope.lpQuoteUsedUsd >= 0
      ? Math.round(scope.lpQuoteUsedUsd * 100) / 100
      : undefined;
  const rawResBase =
    typeof scope.residualSolUsd0 === "number" && Number.isFinite(scope.residualSolUsd0)
      ? scope.residualSolUsd0
      : typeof scope.residualBaseUsd0 === "number" &&
          Number.isFinite(scope.residualBaseUsd0)
        ? scope.residualBaseUsd0
        : undefined;
  const rawResQuote =
    typeof scope.residualUsdcUsd0 === "number" && Number.isFinite(scope.residualUsdcUsd0)
      ? scope.residualUsdcUsd0
      : typeof scope.residualQuoteUsd0 === "number" &&
          Number.isFinite(scope.residualQuoteUsd0)
        ? scope.residualQuoteUsd0
        : undefined;
  const residualBaseUsd =
    isLpStep && rawResBase !== undefined && rawResBase >= 0
      ? Math.round(rawResBase * 100) / 100
      : undefined;
  const residualQuoteUsd =
    isLpStep && rawResQuote !== undefined && rawResQuote >= 0
      ? Math.round(rawResQuote * 100) / 100
      : undefined;

  const matchingSpecStep = spec.executionSteps?.find((s) => s.id === step.id);
  const rawTitleTplVi =
    step.titleTemplateVi ??
    (step.titleVi.includes("{{")
      ? step.titleVi
      : matchingSpecStep?.title.includes("{{")
        ? matchingSpecStep.title
        : undefined);
  const rawTitleTplEn =
    step.titleTemplateEn ??
    (step.titleEn.includes("{{")
      ? step.titleEn
      : matchingSpecStep?.title.includes("{{")
        ? matchingSpecStep.title
        : undefined);
  const rawSubTplVi =
    step.subtitleTemplateVi ??
    (step.subtitleVi.includes("{{")
      ? step.subtitleVi
      : matchingSpecStep?.subtitle?.includes("{{")
        ? matchingSpecStep.subtitle
        : undefined);
  const rawSubTplEn =
    step.subtitleTemplateEn ??
    (step.subtitleEn.includes("{{")
      ? step.subtitleEn
      : matchingSpecStep?.subtitle?.includes("{{")
        ? matchingSpecStep.subtitle
        : undefined);

  const liveTitleVi = rawTitleTplVi
    ? interpolateTemplateWithScope(rawTitleTplVi, scope)
    : undefined;
  const liveTitleEn = rawTitleTplEn
    ? interpolateTemplateWithScope(rawTitleTplEn, scope)
    : undefined;
  const liveSubtitleVi = rawSubTplVi
    ? interpolateTemplateWithScope(rawSubTplVi, scope)
    : undefined;
  const liveSubtitleEn = rawSubTplEn
    ? interpolateTemplateWithScope(rawSubTplEn, scope)
    : undefined;

  if (
    liveTitleVi !== undefined ||
    liveTitleEn !== undefined ||
    liveSubtitleVi !== undefined ||
    liveSubtitleEn !== undefined
  ) {
    syncedFromGenUi = true;
  }

  return {
    amountUsd,
    ...(rangePct !== undefined ? { rangePct } : {}),
    ...(lowerRangePct !== undefined ? { lowerRangePct } : {}),
    ...(upperRangePct !== undefined ? { upperRangePct } : {}),
    ...(tokenAmountUi !== undefined ? { tokenAmountUi } : {}),
    ...(tokenAmountUnit ? { tokenAmountUnit } : {}),
    ...(collateralAmountUsd !== undefined ? { collateralAmountUsd } : {}),
    ...(step.collateralSymbol ? { collateralSymbol: step.collateralSymbol } : {}),
    ...(lpBaseUsedUsd !== undefined ? { lpBaseUsedUsd } : {}),
    ...(lpQuoteUsedUsd !== undefined ? { lpQuoteUsedUsd } : {}),
    ...(residualBaseUsd !== undefined ? { residualBaseUsd } : {}),
    ...(residualQuoteUsd !== undefined ? { residualQuoteUsd } : {}),
    ...(liveTitleVi !== undefined ? { titleVi: liveTitleVi } : {}),
    ...(liveTitleEn !== undefined ? { titleEn: liveTitleEn } : {}),
    ...(liveSubtitleVi !== undefined ? { subtitleVi: liveSubtitleVi } : {}),
    ...(liveSubtitleEn !== undefined ? { subtitleEn: liveSubtitleEn } : {}),
    syncedFromGenUi,
    active,
  };
}

/**
 * Evaluates explicit DAG execution edge formulas (`amountFormula`, `sharePctFormula`)
 * in 0ms against the linked GenUI micro-app scope (inputs + computed vars + live pool context).
 */
export function resolveLiveExecutionEdges(
  edges: GenUiExecutionEdgeSpec[] | undefined,
  linkedGenUiNode: WhiteboardNodeItem | null,
  pool: SolanaPool | null,
  preEvaluated?: EvaluatedGenUiApp,
): EvaluatedExecutionEdge[] {
  if (!edges || edges.length === 0) return [];
  const spec = linkedGenUiNode?.genUiApp;
  const scope = spec
    ? (preEvaluated ?? evaluateGenUiApp(spec, linkedGenUiNode.genUiValues, buildGenUiMarketContext(pool))).scope
    : buildGenUiMarketContext(pool);

  const interpolateOpt = (text: string | undefined): string | undefined =>
    interpolateTemplateWithScope(text, scope);

  return edges.map((edge, idx) => {
    const id = edge.id || `edge_${idx + 1}_${edge.from}_${edge.to}`.slice(0, 60);
    let amountUsd: number | undefined;
    if (edge.amountFormula) {
      const res = evaluateSafeFormula(edge.amountFormula, scope);
      if (res.ok && Number.isFinite(res.value)) {
        amountUsd = Math.max(0, Math.round(res.value * 100) / 100);
      }
    }
    let sharePct: number | undefined;
    if (edge.sharePctFormula) {
      const res = evaluateSafeFormula(edge.sharePctFormula, scope);
      if (res.ok && Number.isFinite(res.value)) {
        sharePct = Math.min(100, Math.max(0, Math.round(res.value * 10) / 10));
      }
    }
    const label = interpolateOpt(edge.label);
    const conditionLabel = interpolateOpt(edge.conditionLabel);
    return {
      id,
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
      ...(label ? { label } : {}),
      ...(amountUsd !== undefined ? { amountUsd } : {}),
      ...(sharePct !== undefined ? { sharePct } : {}),
      ...(conditionLabel ? { conditionLabel } : {}),
    };
  });
}

interface PipelineFundingStep {
  step: ExecutionStepSpec;
  live: {
    amountUsd: number;
    tokenAmountUi?: number;
    tokenAmountUnit?: string;
    collateralAmountUsd?: number;
    active?: boolean;
  };
  alreadyExecuted?: boolean;
}

/** Remaining USDC only. A wallet-funded token cannot be replaced by its dollar value. */
export function computePipelineTotalUsdcRequired(stepsWithLive: readonly PipelineFundingStep[]): number {
  return classifyPipelineFunding(stepsWithLive).requiredUsdc;
}

export interface PipelineDemoTokenShortfall {
  stepId: string;
  symbol: string;
  mint: string;
  requiredQty: number;
  heldQty: number;
  requiredUsd: number;
  heldUsd: number;
  shortfallUsd: number;
}

export interface PipelineDemoFundingCheck {
  hasShortfall: boolean;
  totalRequiredUsd: number;
  availableUsd: number;
  shortfallUsd: number;
  requiredUsdc: number;
  availableUsdc: number;
  usdcShortfall: number;
  tokenShortfalls: PipelineDemoTokenShortfall[];
}

function roundMicros(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, value) * 1e6) / 1e6;
}

function computeMicroShortfall(requiredUsd: number, availableUsd: number): number {
  const requiredMicros = Math.round(Math.max(0, requiredUsd) * 1e6);
  const availableMicros = Math.round(Math.max(0, availableUsd) * 1e6);
  return Math.max(0, requiredMicros - availableMicros) / 1e6;
}

function classifyPipelineFunding(steps: readonly PipelineFundingStep[]) {
  const executedPrepByLpId = new Map<string, Decimal>();
  for (const { step, live, alreadyExecuted } of steps) {
    if (live.active === false || !alreadyExecuted || !step.feedsLpStepId) continue;
    const prepUsdc =
      step.inputMint === USDC_MINT &&
      typeof live.tokenAmountUi === "number" &&
      Number.isFinite(live.tokenAmountUi) &&
      live.tokenAmountUi > 0
        ? live.tokenAmountUi
        : live.amountUsd;
    const prepped = executedPrepByLpId.get(step.feedsLpStepId) ?? new Decimal(0);
    executedPrepByLpId.set(step.feedsLpStepId, prepped.plus(Math.max(0, prepUsdc)));
  }

  const producedMints = new Set<string>();
  const producedSymbols = new Set<string>();
  const tokenSteps: PipelineFundingStep[] = [];
  let cash = new Decimal(0);
  for (const item of steps) {
    const { step, live, alreadyExecuted } = item;
    if (alreadyExecuted || live.active === false ||
        step.protocol === "solana-audit" || step.actionKind === "audit" ||
        step.protocol === "reserve" || step.actionKind === "hold") continue;

    const input = cleanAssetBase(step.inputSymbol);
    const producedEarlier = step.fundingSource !== "wallet" &&
      (step.inputMint ? producedMints.has(step.inputMint) : producedSymbols.has(input));
    if (step.actionKind === "buy" || step.actionKind === "stake" || step.actionKind === "unstake") {
      if (step.outputMint) producedMints.add(step.outputMint);
      const output = cleanAssetBase(step.outputSymbol);
      if (output) producedSymbols.add(output);
    }

    if (step.actionKind === "sell" || step.actionKind === "unstake" || step.actionKind === "lp-withdraw" ||
        step.fundedByPriorSell || step.feedsLpStepId ||
        step.fundingSource === "prior-step" || step.fundingSource === "borrowed" ||
        step.fundingSource === "lp-prep") continue;

    // An LP budget includes the prep swap until that leg has settled.
    const tokenInput = step.inputMint ? step.inputMint !== USDC_MINT : input && input !== "USDC" && input !== "USD";
    if (step.actionKind !== "lp-deposit" && tokenInput) {
      if (!producedEarlier) tokenSteps.push(item);
      continue;
    }
    if (isKaminoBorrowAction(step) && step.inputMint !== USDC_MINT) continue;
    const requiredCashForStep =
      step.inputMint === USDC_MINT &&
      step.actionKind !== "lp-deposit" &&
      typeof live.tokenAmountUi === "number" &&
      Number.isFinite(live.tokenAmountUi) &&
      live.tokenAmountUi > 0
        ? live.tokenAmountUi
        : live.amountUsd;
    if (requiredCashForStep >= 1 || live.amountUsd >= 1) {
      const remaining = new Decimal(requiredCashForStep).minus(executedPrepByLpId.get(step.id) ?? 0);
      cash = cash.plus(Decimal.max(0, remaining));
    }
  }
  return { requiredUsdc: cash.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber(), tokenSteps };
}

/** Check cash and exact-mint token requirements against the Demo wallet independently. */
export function computePipelineDemoFundingCheck(
  stepsWithLive: readonly PipelineFundingStep[],
  paperWallet: Pick<PaperWalletState, "usdcBalance" | "positions">,
  fallbackSpotPriceUsd?: number | null,
): PipelineDemoFundingCheck {
  const { requiredUsdc: cleanRequiredUsdc, tokenSteps } = classifyPipelineFunding(stepsWithLive);
  const remainingHeldQtyByKey = new Map<string, number>();
  let totalRequiredTokenUsd = 0;
  let usableHeldTokenUsd = 0;
  const tokenShortfalls: PipelineDemoTokenShortfall[] = [];

  for (const { step, live } of tokenSteps) {
    const inBaseUpper = cleanAssetBase(step.inputSymbol);
    const isKaminoBorrow = isKaminoBorrowAction(step);
    // Wallet-funded non-USDC token step (e.g. Stake 97 SOL -> jitoSOL, or root SOL collateral on Kamino)
    const rawReqUsd = isKaminoBorrow
      ? (live.collateralAmountUsd ?? step.collateralAmountUsd ?? live.amountUsd)
      : live.amountUsd;
    const rawQty = live.tokenAmountUi ?? step.tokenAmountUi;
    const hasPositiveQty =
      typeof rawQty === "number" && Number.isFinite(rawQty) && rawQty > 0;
    const hasPositiveUsd =
      typeof rawReqUsd === "number" && Number.isFinite(rawReqUsd) && rawReqUsd >= 1;

    if (hasPositiveQty || hasPositiveUsd) {
      const heldPos = paperWallet.positions[step.inputMint];
      const unitPriceUsd =
        hasPositiveQty && hasPositiveUsd
          ? rawReqUsd / (rawQty as number)
          : typeof fallbackSpotPriceUsd === "number" &&
              Number.isFinite(fallbackSpotPriceUsd) &&
              fallbackSpotPriceUsd > 0 &&
              (inBaseUpper === "SOL" ||
                inBaseUpper === "WSOL" ||
                step.inputMint === SOL_MINT ||
                !heldPos)
            ? fallbackSpotPriceUsd
            : heldPos && heldPos.lastPriceUsd > 0
              ? heldPos.lastPriceUsd
              : heldPos && heldPos.avgEntryPriceUsd > 0
                ? heldPos.avgEntryPriceUsd
                : typeof fallbackSpotPriceUsd === "number" &&
                    Number.isFinite(fallbackSpotPriceUsd) &&
                    fallbackSpotPriceUsd > 0
                  ? fallbackSpotPriceUsd
                  : 0;

      const requiredQty = hasPositiveQty
        ? (rawQty as number)
        : unitPriceUsd > 0
          ? rawReqUsd / unitPriceUsd
          : 0;
      const requiredUsd = hasPositiveUsd
        ? roundMicros(rawReqUsd)
        : unitPriceUsd > 0
          ? roundMicros(requiredQty * unitPriceUsd)
          : 0;

      const tokenKey = step.inputMint || heldPos?.mint || inBaseUpper;
      if (!remainingHeldQtyByKey.has(tokenKey)) {
        remainingHeldQtyByKey.set(tokenKey, Math.max(0, heldPos?.amount ?? 0));
      }
      const heldQtyForStep = remainingHeldQtyByKey.get(tokenKey) ?? 0;
      const usedHeldQty = Math.min(heldQtyForStep, requiredQty);
      remainingHeldQtyByKey.set(
        tokenKey,
        new Decimal(heldQtyForStep).minus(usedHeldQty).toNumber(),
      );

      const heldUsdForStep = roundMicros(heldQtyForStep * unitPriceUsd);
      const usableForStep = Math.min(requiredUsd, heldUsdForStep);
      const tokenShortfallUsd =
        requiredQty > 0 && heldQtyForStep >= requiredQty
          ? 0
          : computeMicroShortfall(requiredUsd, heldUsdForStep);

      totalRequiredTokenUsd += requiredUsd;
      usableHeldTokenUsd += usableForStep;

      if (requiredQty > heldQtyForStep || (requiredQty === 0 && tokenShortfallUsd > 0)) {
        tokenShortfalls.push({
          stepId: step.id,
          symbol: step.inputSymbol.trim() || inBaseUpper,
          mint: step.inputMint || heldPos?.mint || "",
          requiredQty,
          heldQty: heldQtyForStep,
          requiredUsd,
          heldUsd: heldUsdForStep,
          shortfallUsd: tokenShortfallUsd,
        });
      }
    }
  }

  const cleanAvailableUsdc = roundMicros(paperWallet.usdcBalance);
  const usdcShortfall = computeMicroShortfall(cleanRequiredUsdc, cleanAvailableUsdc);
  const totalRequiredUsd = roundMicros(cleanRequiredUsdc + totalRequiredTokenUsd);
  const availableUsd = roundMicros(cleanAvailableUsdc + usableHeldTokenUsd);
  // Cash cannot substitute for a required token without an explicit swap.
  const shortfallUsd = roundMicros(usdcShortfall + tokenShortfalls.reduce((n, item) => n + item.shortfallUsd, 0));

  return {
    hasShortfall: shortfallUsd > 0 || tokenShortfalls.length > 0,
    totalRequiredUsd,
    availableUsd,
    shortfallUsd,
    requiredUsdc: cleanRequiredUsdc,
    availableUsdc: cleanAvailableUsdc,
    usdcShortfall,
    tokenShortfalls,
  };
}

export interface ContextualDrillDownAction {
  id: string;
  label: string;
  prompt: string;
}

/**
 * Generates contextual follow-up chains that carry the trader's current tuned
 * parameters into a deeper connected GenUI strategy / workflow.
 */
export function buildContextualDrillDowns(params: {
  spec?: GenUiAppSpec;
  values?: Record<string, number>;
  pool: SolanaPool | null;
  flowConfig: ExecutionFlowConfig;
  isVi: boolean;
}): ContextualDrillDownAction[] {
  const { spec, values = {}, pool, flowConfig, isVi } = params;
  const sym = flowConfig.baseSymbol || pool?.baseSymbol || "SOL";

  let capitalUsd = flowConfig.steps[0]?.amountUsd ?? 5_000;
  let rangePct: number | null = null;
  let horizonDays: number | null = null;

  if (spec) {
    for (const inp of spec.inputs) {
      const val = values[inp.key] ?? inp.defaultValue;
      if (!Number.isFinite(val)) continue;
      if (
        /capital|budget|entry|equity|portfolio|amount/i.test(inp.key) ||
        inp.unit === "$" ||
        inp.unit?.toUpperCase() === "USD"
      ) {
        if (val >= 50) capitalUsd = Math.round(val);
      } else if (/range|band/i.test(inp.key)) {
        if (val >= 1 && val <= 95) rangePct = Math.round(val);
      } else if (/day|horizon/i.test(inp.key)) {
        if (val >= 1) horizonDays = Math.round(val);
      }
    }
  }

  const capText = `$${Math.round(capitalUsd).toLocaleString("en-US")}`;
  const rangeText = rangePct !== null ? ` ±${rangePct}%` : "";
  const daysText =
    horizonDays !== null
      ? isVi
        ? ` trong ${horizonDays} ngày`
        : ` over ${horizonDays}d`
      : "";
  const protocols = new Set(flowConfig.steps.map((s) => s.protocol));
  const hasLp =
    protocols.has("orca") || protocols.has("raydium") || protocols.has("meteora");
  const hasPaxg = flowConfig.steps.some(
    (s) => s.outputSymbol.toUpperCase() === "PAXG",
  );
  const hasKamino = protocols.has("kamino");
  const hasJito = protocols.has("jito");

  const actions: ContextualDrillDownAction[] = [];

  if (!hasPaxg) {
    actions.push({
      id: "drill-paxg-hedge",
      label: isVi ? "+ Phòng vệ Vàng PAXG" : "+ Add PAXG Gold Shield",
      prompt: isVi
        ? `Từ kế hoạch ${capText} ${sym}${rangeText}${daysText}, chia thêm 25% sang khiên phòng vệ vàng PAXG và xây chuỗi thực thi nhiều bước.`
        : `Extend this ${capText} ${sym}${rangeText}${daysText} plan by adding a 25% PAXG gold defensive shield with a multi-step execution pipeline.`,
    });
  }

  if (hasLp && flowConfig.steps.length <= 3) {
    actions.push({
      id: "drill-spot-lp",
      label: isVi ? "+ Chia Spot + LP" : "+ Split Spot + LP",
      prompt: isVi
        ? `Chia ${capText}: 60% giữ Spot ${sym} + 40% nạp CLMM LP${rangeText}${daysText} để giảm Impermanent Loss, kèm luồng thực thi từng bước.`
        : `Split ${capText} into 60% Spot ${sym} + 40% CLMM LP${rangeText}${daysText} to cap Impermanent Loss, with a step-by-step execution flow.`,
    });
  } else if (!hasLp) {
    actions.push({
      id: "drill-clmm-lp",
      label: isVi ? "+ Mô phỏng CLMM LP" : "+ Model CLMM LP",
      prompt: isVi
        ? `Mô phỏng nạp LP ${sym}/USDC vốn ${capText} biên ±15% so với giữ Spot và tạo chuỗi thực thi từng bước.`
        : `Model ${capText} ${sym}/USDC CLMM LP at ±15% range vs holding Spot with a connected execution pipeline.`,
    });
  }

  if (!hasKamino) {
    actions.push({
      id: "drill-kamino-stress",
      label: isVi ? "+ Kiểm tra vay Kamino" : "+ Kamino Leverage Check",
      prompt: isVi
        ? `Kiểm tra kịch bản dùng ${capText} ${sym} thế chấp vay trên Kamino Lend, tính giá thanh lý Health Factor và tạo luồng thực thi.`
        : `Model ${capText} ${sym} collateral borrowing on Kamino Lend with liquidation price, Health Factor, and execution flow.`,
    });
  } else if (!hasJito) {
    actions.push({
      id: "drill-jito-stake",
      label: isVi ? "+ Chuyển sang JitoSOL Stake" : "+ Switch to JitoSOL Stake",
      prompt: isVi
        ? `Mô phỏng dùng ${capText} liquid staking JitoSOL an toàn (0 rủi ro thanh lý) và dựng quy trình thực thi từng bước.`
        : `Model ${capText} JitoSOL liquid staking with zero liquidation risk and build a step-by-step execution flow.`,
    });
  } else {
    actions.push({
      id: "drill-liquidation-stress",
      label: isVi ? "+ Stress-test thanh lý -50%" : "+ -50% Liquidation Stress",
      prompt: isVi
        ? `Thêm kịch bản sốc mạnh -50% đến +60% và so sánh hạ LTV Kamino từ 40% xuống 25% để tăng vùng đệm an toàn cho chuỗi Jito → Kamino → Orca.`
        : `Add a deep -50% to +60% crash stress-test comparing Kamino 40% LTV vs 25% LTV safety buffers for this Jito → Kamino → Orca chain.`,
    });
  }

  return actions.slice(0, 3);
}
