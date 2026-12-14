import { executionIssue } from "./strategy-ir/execution-availability";
import Decimal from "decimal.js";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  evaluateSafeFormula,
  replayBindingIssue,
  type EvaluatedExecutionEdge,
  type GenUiAppSpec,
  type GenUiExecutionEdgeSpec,
  type GenUiExecutionStepFundingSource,
} from "@/lib/genui-engine";
import { localizeGenUiTitle } from "@/lib/genui/localize-spec";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import type { PaperWalletState } from "@/lib/paper-wallet";
import type { ExecutionProtocol } from "@/lib/protocol-simulate";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-assets";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

export const PAXG_SOLANA_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
export const JITOSOL_SOLANA_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
export const NVDAX_SOLANA_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";

export const KNOWN_SYMBOL_MINTS: Readonly<Record<string, string>> = {
  SOL: SOL_MINT,
  WSOL: SOL_MINT,
  USDC: USDC_MINT,
  USDS: "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
  USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  PYUSD: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  PAXG: PAXG_SOLANA_MINT,
  JITOSOL: JITOSOL_SOLANA_MINT,
  BSOL: "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1",
  MSOL: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  NVDAX: NVDAX_SOLANA_MINT,
  AAPLX: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp",
  TSLAX: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
  SPYX: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
  GOOGLX: "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN",
  JUP: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  WIF: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  WETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  CBBTC: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
  WBTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  RAY: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
  ORCA: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
  JTO: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
  PYTH: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3",
  RENDER: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof",
  KMNO: "KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS",
  DRIFT: "DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7",
  ZEC: "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
  JLP: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4",
  USDY: "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6",
  TRUMP: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
  PENGU: "2zMMhcVQEXDtdEjfvsFS7oBbD79t5uE83X9F9P3y9999",
  POPCAT: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
};

const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDY", "USDS"]);
const STABLE_MINTS = new Set([
  USDC_MINT,
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6",
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
]);

export function isStableMint(mint: string): boolean {
  return STABLE_MINTS.has(mint);
}

export function isStableSymbol(symbol: string | null | undefined): boolean {
  const upper = (symbol ?? "").trim().toUpperCase();
  return upper.length > 0 && STABLE_SYMBOLS.has(upper);
}

function isKaminoReceiptSymbol(symbol: string | null | undefined): boolean {
  const upper = (symbol ?? "").trim().toUpperCase();
  return /^K(?:USDC|USDT|SOL|PYUSD|JITOSOL|MSOL|USDS)$/.test(upper);
}

function resolveMintForSymbol(
  symbol: string,
  explicitMint?: string,
  pool?: SolanaPool | null,
  allPools?: SolanaPool[],
): string {
  const cleanExplicit = explicitMint?.trim();
  if (cleanExplicit && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanExplicit)) {
    return cleanExplicit;
  }
  const upper = symbol.trim().toUpperCase();
  if (!upper) return "";
  if (isKaminoReceiptSymbol(upper) || upper === "LP") return "";
  if (pool?.baseSymbol.toUpperCase() === upper && pool.baseMint) {
    return pool.baseMint;
  }
  if (allPools?.length) {
    const matched = allPools.find(
      (p) => p.baseSymbol.toUpperCase() === upper && p.baseMint,
    );
    if (matched) return matched.baseMint;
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

const KNOWN_PRIMARY_ASSETS: ReadonlyArray<{
  re: RegExp;
  symbol: string;
  mint: string;
}> = [
  { re: /\bnvdax\b/i, symbol: "NVDAx", mint: NVDAX_SOLANA_MINT },
  { re: /\bsol\b/i, symbol: "SOL", mint: SOL_MINT },
  { re: /\bjup\b/i, symbol: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { re: /\bwif\b/i, symbol: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { re: /\bweth\b/i, symbol: "WETH", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" },
  { re: /\bcbbtc\b/i, symbol: "cbBTC", mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij" },
  { re: /\bbonk\b/i, symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { re: /\bray\b/i, symbol: "RAY", mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R" },
  { re: /\borca\b/i, symbol: "ORCA", mint: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE" },
  { re: /\bjto\b/i, symbol: "JTO", mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL" },
  { re: /\bpyth\b/i, symbol: "PYTH", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3" },
];

function resolveExplicitNonPaxgPrimary(
  signalText: string,
): { symbol: string; mint: string } | null {
  for (const item of KNOWN_PRIMARY_ASSETS) {
    if (item.re.test(signalText)) {
      return { symbol: item.symbol, mint: item.mint };
    }
  }
  return null;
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
    if (!upper || upper === "LP" || STABLE_SYMBOLS.has(upper) || isKaminoReceiptSymbol(upper)) {
      return;
    }
    const mint = resolveMintForSymbol(sym, explicitMint, pool, allPools);
    if (!mint || STABLE_MINTS.has(mint) || seenMints.has(mint)) return;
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
  if (pool && pool.baseMint && !STABLE_MINTS.has(pool.baseMint) && !isStableSymbol(pool.baseSymbol)) {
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

function inferLpProtocol(
  signalText: string,
  pool: SolanaPool | null,
): "orca" | "raydium" | "meteora" {
  if (/\bmeteora\b|\bdlmm\b/i.test(signalText)) return "meteora";
  if (/\braydium\b/i.test(signalText)) return "raydium";
  if (/\borca\b|\bwhirlpools?\b/i.test(signalText)) return "orca";

  const dexText = `${pool?.dexId ?? ""} ${pool?.dexName ?? ""}`.toLowerCase();
  if (dexText.includes("meteora")) return "meteora";
  if (dexText.includes("raydium")) return "raydium";
  if (dexText.includes("orca") || dexText.includes("whirlpool")) return "orca";
  return "orca";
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

function parsePromptCapitalUsd(prompt?: string): number | null {
  if (!prompt) return null;
  const m = prompt.match(
    /\$\s*([\d,]+(?:\.\d+)?)\s*(k)?\b|\b([\d,]+(?:\.\d+)?)\s*(k)?\s*(?:usd|usdc)\b/i,
  );
  if (!m) return null;
  const raw = (m[1] || m[3] || "").replace(/,/g, "");
  const isK = Boolean(m[2] || m[4]);
  const val = Number(raw) * (isK ? 1_000 : 1);
  return Number.isFinite(val) && val >= 50 ? Math.round(val) : null;
}

function parsePromptBoundsPct(
  prompt?: string,
): { lowerPct: number; upperPct: number } | null {
  if (!prompt) return null;
  const pairMatch = prompt.match(
    /(-\d{1,2})\s*%?\s*(?:đến|to|\/|~|-|–)\s*\+?(\d{1,3})\s*%/i,
  );
  if (pairMatch) {
    const low = Math.abs(Number(pairMatch[1]));
    const up = Math.abs(Number(pairMatch[2]));
    if (
      Number.isFinite(low) &&
      Number.isFinite(up) &&
      low >= 1 &&
      low <= 95 &&
      up >= 1 &&
      up <= 200
    ) {
      return { lowerPct: low, upperPct: up };
    }
  }
  const symMatch = prompt.match(/(?:±|\+\/-)\s*(\d{1,2})\s*%/);
  if (symMatch) {
    const v = Number(symMatch[1]);
    if (Number.isFinite(v) && v >= 1 && v <= 95) {
      return { lowerPct: v, upperPct: v };
    }
  }
  return null;
}

function roundUsd(val: number, fallback: number): number {
  if (!Number.isFinite(val) || val < 0) return fallback;
  return Math.round(val * 100) / 100;
}

function evalInScope(
  formula: string | undefined,
  scope: Record<string, number> | null,
  fallback: number,
): number {
  if (!formula || !scope) return fallback;
  const res = evaluateSafeFormula(formula, scope);
  if (res.ok && Number.isFinite(res.value) && res.value >= 0) {
    return roundUsd(res.value, fallback);
  }
  return fallback;
}

/**
 * Builds an exact, live-slider-synced Uniswap V3 / Orca CLMM initial base-asset
 * swap formula: `lpCapital * w_base(lowerPct, upperPct)`.
 */
function buildExactClmmBaseLegFormula(params: {
  lpCapitalFormula?: string;
  explicitBaseVar?: string;
  lowerRangeVar?: string;
  upperRangeVar?: string;
  symRangeVar?: string;
  fallbackLowerPct: number;
  fallbackUpperPct: number;
}): string | undefined {
  const {
    lpCapitalFormula,
    explicitBaseVar,
    lowerRangeVar,
    upperRangeVar,
    symRangeVar,
    fallbackLowerPct,
    fallbackUpperPct,
  } = params;

  if (explicitBaseVar) return explicitBaseVar;
  if (!lpCapitalFormula) return undefined;

  if (lowerRangeVar && upperRangeVar) {
    return `(${lpCapitalFormula}) * safeDiv(1 - safeDiv(1, sqrt(1 + abs(${upperRangeVar}) / 100)), max((1 - safeDiv(1, sqrt(1 + abs(${upperRangeVar}) / 100))) + (1 - sqrt(max(1 - abs(${lowerRangeVar}) / 100, 0.05))), 0.0001))`;
  }
  if (symRangeVar) {
    return `(${lpCapitalFormula}) * safeDiv(1 - safeDiv(1, sqrt(1 + abs(${symRangeVar}) / 100)), max((1 - safeDiv(1, sqrt(1 + abs(${symRangeVar}) / 100))) + (1 - sqrt(max(1 - abs(${symRangeVar}) / 100, 0.05))), 0.0001))`;
  }
  const w = computeClmmBaseWeight(fallbackLowerPct, fallbackUpperPct);
  return `(${lpCapitalFormula}) * ${w.toFixed(6)}`;
}

export function buildExecutionFlowFromGenUi(params: {
  genUiNode?: WhiteboardNodeItem | null;
  pool: SolanaPool | null;
  allPools?: SolanaPool[];
  prompt?: string;
  isVi?: boolean;
}): ExecutionFlowConfig {
  const { genUiNode = null, pool, allPools = [], prompt = "" } = params;
  const spec: GenUiAppSpec | undefined = genUiNode?.genUiApp;
  const signalText =
    `${prompt} ${genUiNode?.title ?? ""} ${spec?.badge ?? ""} ${spec?.subtitle ?? ""}`.toLowerCase();

  // A replay without a typed deposit route is analysis only. Never synthesize
  // Jupiter/Orca steps from its title, sliders or a different open pool.
  const replay = spec?.widgets.find(w => w.type === "historical-backtest" && w.strategy === "clmm-lp");
  if (spec && (executionIssue(spec, pool) ||
      (!spec.executionSteps?.length && (spec.strategySource || replay)) || replayBindingIssue(spec))) {
    return {
      titleEn: "Analysis only", titleVi: "Chỉ phân tích",
      sourceGenUiNodeId: genUiNode?.id, specId: spec.specId,
      baseSymbol: spec.evaluatedSpotSymbol ?? "",
      baseMint: spec.evaluatedSpotMint ?? "",
      poolAddress: spec.swapTargetPoolAddress ?? "",
      steps: [], edges: [],
    };
  }

  // SINGLE SOURCE OF TRUTH: When GenUiAppSpec declares `executionSteps`, compile the
  // pipeline directly from those AST formulas — NEVER override with legacy keyword if/else!
  if (spec?.executionSteps && spec.executionSteps.length > 0) {
    const evaluated = evaluateGenUiApp(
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
        if (inClean && !STABLE_SYMBOLS.has(inClean)) {
          lpStepByOutput.set(inClean, s.id);
        }
      }
    }

    const firstVolatileStep = spec.executionSteps.find(
      (s) =>
        s.action !== "hold" &&
        s.protocol !== "reserve" &&
        ((!STABLE_SYMBOLS.has(s.outputSymbol.trim().toUpperCase()) &&
          !isKaminoReceiptSymbol(s.outputSymbol)) ||
          (!STABLE_SYMBOLS.has(s.inputSymbol.trim().toUpperCase()) &&
            !isKaminoReceiptSymbol(s.inputSymbol))),
    );
    const primarySymRaw = firstVolatileStep
      ? !STABLE_SYMBOLS.has(firstVolatileStep.outputSymbol.trim().toUpperCase()) &&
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
        firstVolatileStep?.poolAddress ?? genUiNode?.poolAddress,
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
          !STABLE_SYMBOLS.has(upstreamLstSym.toUpperCase()) &&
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
            : /\blp\b/i.test(rawOutSym) && !STABLE_SYMBOLS.has(baseInSym.toUpperCase())
              ? baseInSym
              : rawOutSymClean
          : baseOutSym;
      // Guard against degenerate identical LP pairs (e.g. `USDC/USDC` or `USDC + USDC`)
      const hasDegenerateLpPair =
        rawAction === "lp" &&
        (!rawLpBaseCandidate ||
          rawLpBaseCandidate.toUpperCase() === rawQuoteSym.toUpperCase() ||
          (STABLE_SYMBOLS.has(rawLpBaseCandidate.toUpperCase()) &&
            STABLE_SYMBOLS.has(rawQuoteSym.toUpperCase())));
      const lpBaseSym = hasDegenerateLpPair
        ? pool?.baseSymbol && !STABLE_SYMBOLS.has(pool.baseSymbol.toUpperCase())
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
      const inMint = resolveMintForSymbol(
        inSym,
        reconcileLpToLst ? upstreamJitoForLp?.outputMint : rawStep.inputMint,
        pool,
        allPools,
      );
      const outMint = resolveMintForSymbol(
        lpBaseSym,
        reconcileLpToLst ? upstreamJitoForLp?.outputMint : rawStep.outputMint,
        pool,
        allPools,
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
      const isInStable = STABLE_SYMBOLS.has(inSymUpper);
      const isOutStable = STABLE_SYMBOLS.has(outSymUpper);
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

      ssotSteps.push({
        id: rawStep.id,
        stepNumber: nextNum++,
        protocol: rawStep.protocol,
        actionKind,
        ...(isExternalManualReserve ? { isExternalManualStep: true } : {}),
        ...(feedsLpStepId ? { feedsLpStepId } : {}),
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

  let baseSymbol = spec?.swapTargetSymbol?.trim() || pool?.baseSymbol || "SOL";
  let baseMint =
    spec?.swapTargetSymbol &&
    spec.swapTargetSymbol.trim().toUpperCase() !== (pool?.baseSymbol ?? "").toUpperCase()
      ? resolveMintForSymbol(spec.swapTargetSymbol.trim(), undefined, pool, allPools) ||
        pool?.baseMint ||
        SOL_MINT
      : pool?.baseMint ?? SOL_MINT;
  let poolAddress =
    spec?.swapTargetPoolAddress?.trim() ||
    (spec?.swapTargetSymbol &&
    spec.swapTargetSymbol.trim().toUpperCase() !== (pool?.baseSymbol ?? "").toUpperCase()
      ? resolvePoolAddressForSymbol(
          spec.swapTargetSymbol.trim(),
          genUiNode?.poolAddress,
          pool,
          allPools,
          baseMint,
        ) ?? ""
      : pool?.address ?? genUiNode?.poolAddress ?? "");

  // Never let a PAXG hedge pool hijack an explicit primary asset (e.g. "70% NVDAx + 30% PAXG")
  const poolIsPaxg =
    baseMint === PAXG_SOLANA_MINT || baseSymbol.toUpperCase() === "PAXG";
  if (poolIsPaxg) {
    const explicitPrimary = resolveExplicitNonPaxgPrimary(signalText);
    if (explicitPrimary) {
      baseSymbol = explicitPrimary.symbol;
      baseMint = explicitPrimary.mint;
      poolAddress = "";
    }
  }

  const inputKeys = new Set((spec?.inputs ?? []).map((i) => i.key));
  const computedKeys = new Set((spec?.computed ?? []).map((c) => c.key));
  const hasVar = (key: string) => inputKeys.has(key) || computedKeys.has(key);
  const pickVar = (candidates: string[]): string | undefined =>
    candidates.find((k) => hasVar(k));

  let scope: Record<string, number> | null = null;
  if (spec) {
    const evaluated = evaluateGenUiApp(
      spec,
      genUiNode?.genUiValues,
      buildGenUiMarketContext(pool),
    );
    scope = evaluated.scope;
  }

  const capitalVar = pickVar([
    "capitalUsd",
    "totalCapital",
    "totalCapitalUsd",
    "totalBudgetUsd",
    "collateralUsd",
    "entryUsd",
    "portfolioUsd",
    "equityUsd",
    "capital",
    "amountUsd",
    "budgetUsd",
  ]);
  const defaultCapitalUsd = evalInScope(
    capitalVar,
    scope,
    parsePromptCapitalUsd(prompt) ?? genUiNode?.params?.capitalUsd ?? 2_000,
  );

  const lowerRangeVar = pickVar(["lowerRangePct", "rangeMinPct"]);
  const upperRangeVar = pickVar(["upperRangePct", "rangeMaxPct"]);
  const rangeVar = pickVar([
    "rangePct",
    "bandPct",
    "clmmRangePct",
    "halfRangePct",
    "lpRangePct",
  ]);
  const parsedBounds = parsePromptBoundsPct(prompt);
  const defaultLowerPct = Math.max(
    1,
    Math.min(
      95,
      Math.round(
        evalInScope(
          lowerRangeVar ?? rangeVar,
          scope,
          parsedBounds?.lowerPct ?? 15,
        ),
      ),
    ),
  );
  const defaultUpperPct = Math.max(
    1,
    Math.min(
      200,
      Math.round(
        evalInScope(
          upperRangeVar ?? rangeVar,
          scope,
          parsedBounds?.upperPct ?? defaultLowerPct,
        ),
      ),
    ),
  );
  const defaultRangePct = Math.round((defaultLowerPct + defaultUpperPct) / 2);

  const steps: ExecutionStepSpec[] = [];

  // Detect strategy archetype cleanly in strict semantic priority order
  const isWalletSurgery =
    hasVar("rebalanceShiftPct") &&
    hasVar("shiftUsd") &&
    hasVar("riskyAfterUsd") &&
    hasVar("goldAfterUsd") &&
    hasVar("stableAfterUsd");

  const hasBalancedMultiPoolVars =
    hasVar("balLpCapitalUsd") && hasVar("balGoldCapitalUsd");

  const explicitExternalLendPrompt =
    /\bmarginfi\b|\bmrgn\b|\bdrift\b/i.test(signalText) &&
    !/\bkamino\b/i.test(signalText);

  const explicitKaminoPrompt =
    !explicitExternalLendPrompt &&
    (/\bkamino\b|\bborrow\b|vay\s|health\s*factor|\bltv\b/i.test(
      signalText,
    ) ||
      hasVar("equityUsd") ||
      hasVar("borrowUsd") ||
      hasVar("leverage"));

  // Prioritize Jito when user explicitly asks for JitoSOL liquid staking (even when comparing against leverage!)
  const wantsJitoOverBorrow =
    /(?:thay\s*vì|instead\s*of|không\s*vay|no\s*borrow|0\s*rủi\s*ro\s*thanh\s*lý|zero\s*liquidation)/i.test(
      signalText,
    );
  const isJitoStrategy =
    !isWalletSurgery &&
    !hasBalancedMultiPoolVars &&
    (/\bjito(?:sol)?\b|liquid\s*stak/i.test(signalText) ||
      baseSymbol.toUpperCase() === "JITOSOL") &&
    (wantsJitoOverBorrow ||
      (!hasVar("debtUsd") &&
        !hasVar("borrowUsd") &&
        !hasVar("leverage") &&
        !/\bkamino\b|\bmarginfi\b|\bdrift\b|\bborrow\b|vay\s/i.test(signalText)));

  const isExternalLendStrategy =
    !isWalletSurgery &&
    !hasBalancedMultiPoolVars &&
    !isJitoStrategy &&
    explicitExternalLendPrompt;

  const isKaminoStrategy =
    !isWalletSurgery &&
    !hasBalancedMultiPoolVars &&
    !isJitoStrategy &&
    !explicitExternalLendPrompt &&
    (explicitKaminoPrompt || /đòn\s*bẩy|\bleverage\b/i.test(signalText));

  const isRwaGoldStrategy =
    !isWalletSurgery &&
    !hasBalancedMultiPoolVars &&
    !isExternalLendStrategy &&
    !isKaminoStrategy &&
    !isJitoStrategy &&
    (/\bpaxg\b|vàng|\bgold\b|khiên|\brwa\b|\bbasket\b|rổ\s*phòng\s*thủ/i.test(
      signalText,
    ) ||
      hasVar("goldWeightPct") ||
      hasVar("hedgeAllocPct") ||
      (!rangeVar &&
        !lowerRangeVar &&
        (baseSymbol.toUpperCase() === "NVDAX" ||
          baseSymbol.toUpperCase() === "PAXG")));

  const spotWeightVar = pickVar(["spotWeightPct", "spotPct", "spotAllocPct"]);
  const lpWeightVar = pickVar(["lpWeightPct", "lpPct", "lpAllocPct"]);
  const isSpotLpSplit =
    !isWalletSurgery &&
    !hasBalancedMultiPoolVars &&
    !isExternalLendStrategy &&
    !isKaminoStrategy &&
    !isJitoStrategy &&
    !isRwaGoldStrategy &&
    (Boolean(spotWeightVar) ||
      Boolean(lpWeightVar) ||
      hasVar("spotCapitalUsd") ||
      hasVar("lpCapitalUsd") ||
      /chia\b[^?.!]{0,40}(?:spot|mua)[^?.!]{0,40}(?:lp|thanh\s*khoản)|split\b[^?.!]{0,40}spot[^?.!]{0,40}\blp\b|spot\s*\+\s*lp|\d+\s*%\s*spot[^?.!]{0,20}\d+\s*%\s*lp/i.test(
        signalText,
      ));

  const isPureClmmLp =
    !isWalletSurgery &&
    !hasBalancedMultiPoolVars &&
    !isExternalLendStrategy &&
    !isKaminoStrategy &&
    !isJitoStrategy &&
    !isRwaGoldStrategy &&
    !isSpotLpSplit &&
    (Boolean(rangeVar) ||
      Boolean(lowerRangeVar) ||
      /\bclmm\b|impermanent\s*loss|cung\s+cấp\s+thanh\s+khoản|rải\s+lp|phí\s+lp|\blp\b[^?.!]{0,20}hodl/i.test(
        signalText,
      ));

  // Step 1: Always On-Chain Pre-Trade 6-Criteria Audit via Solana RPC
  const auditMint = isWalletSurgery
    ? PAXG_SOLANA_MINT
    : isJitoStrategy
      ? JITOSOL_SOLANA_MINT
      : baseMint;
  const auditSymbol = isWalletSurgery
    ? "PAXG"
    : isJitoStrategy
      ? "JitoSOL"
      : baseSymbol;
  const auditPoolAddr = resolvePoolAddressForSymbol(
    auditSymbol,
    auditMint === baseMint ? poolAddress : undefined,
    pool,
    allPools,
    auditMint,
  );
  const auditCapitalUsd = isWalletSurgery
    ? evalInScope("shiftUsd", scope, defaultCapitalUsd)
    : defaultCapitalUsd;
  const auditLink = buildStepDeepLink("solana-audit", auditMint, auditPoolAddr);
  steps.push({
    id: "step_1_audit",
    stepNumber: 1,
    protocol: "solana-audit",
    actionKind: "audit",
    titleVi: `Kiểm tra ${auditSymbol}`,
    titleEn: `Verify ${auditSymbol}`,
    subtitleVi: "Mint/Freeze · Top-10 · Thanh khoản",
    subtitleEn: "Mint/Freeze · Top-10 · Liquidity",
    inputMint: USDC_MINT,
    inputSymbol: "USDC",
    outputMint: auditMint,
    outputSymbol: auditSymbol,
    amountUsd: auditCapitalUsd,
    ...(isWalletSurgery
      ? { amountFormula: "shiftUsd" }
      : capitalVar
        ? { amountFormula: capitalVar }
        : {}),
    ...(auditPoolAddr ? { poolAddress: auditPoolAddr } : {}),
    slippageBps: 50,
    ...auditLink,
  });

  let titleVi = `Luồng thực thi ${baseSymbol} · Jupiter v6`;
  let titleEn = `${baseSymbol} Execution Flow · Jupiter v6`;

  if (isWalletSurgery) {
    // Dedicated Wallet Surgery Rebalance Pipeline: respects exact treasury direction & live sliders!
    const shiftUsd = evalInScope("shiftUsd", scope, 350);
    const goldShare = evalInScope("goldSharePct", scope, 40);
    const rAfter = evalInScope("riskyAfterUsd", scope, 0);
    const sAfter = evalInScope("stableAfterUsd", scope, 0);
    const gAfter = evalInScope("goldAfterUsd", scope, 0);

    // Infer direction from widget or spec formulas
    const backtestWidget = spec?.widgets.find(
      (w) => w.type === "historical-backtest",
    );
    const btDir =
      backtestWidget && "rebalanceDirection" in backtestWidget
        ? backtestWidget.rebalanceDirection
        : undefined;
    const isStableDeploy =
      btDir === "deploy-from-stable" ||
      (btDir === undefined && rAfter > 0 && sAfter < shiftUsd + sAfter && evalInScope("beforeCrash30LossUsd", scope, -1) === 0);
    const isGoldDiversify = btDir === "deploy-from-gold";

    const goldLegFormula = "shiftUsd * (goldSharePct / 100)";
    const complementLegFormula = "shiftUsd * (1 - goldSharePct / 100)";
    const goldLegUsd = roundUsd(shiftUsd * (goldShare / 100), 0);
    const complementLegUsd = roundUsd(shiftUsd * (1 - goldShare / 100), 0);

    if (isStableDeploy) {
      titleVi = "Luồng phân bổ Ví Tiền mặt · SOL + PAXG";
      titleEn = "Stable Treasury Deploy Flow · SOL + PAXG";
      const solLink = buildStepDeepLink("jupiter", SOL_MINT, undefined, USDC_MINT);
      const paxgLink = buildStepDeepLink("jupiter", PAXG_SOLANA_MINT, undefined, USDC_MINT);

      steps.push(
        {
          id: "step_2_surgery_buy_sol",
          stepNumber: 2,
          protocol: "jupiter",
          actionKind: "buy",
          titleVi: "Phân bổ USDC → SOL qua Jupiter v6",
          titleEn: "Deploy USDC → SOL via Jupiter v6",
          subtitleVi: "Mua nhánh tăng trưởng SOL theo tỷ trọng tái cân bằng đã chỉnh",
          subtitleEn: "Acquire SOL growth sleeve synced to your rebalance sliders",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: SOL_MINT,
          outputSymbol: "SOL",
          amountUsd: complementLegUsd,
          amountFormula: complementLegFormula,
          slippageBps: 50,
          ...solLink,
        },
        {
          id: "step_3_surgery_buy_paxg",
          stepNumber: 3,
          protocol: "jupiter",
          actionKind: "buy",
          titleVi: "Phân bổ USDC → Vàng PAXG qua Jupiter v6",
          titleEn: "Deploy USDC → PAXG Gold via Jupiter v6",
          subtitleVi: "Mua khiên vàng tokenized PAXG (giữ lại phần USDC còn lại làm đệm)",
          subtitleEn: "Acquire tokenized PAXG Gold shield (remaining USDC stays as cash buffer)",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: PAXG_SOLANA_MINT,
          outputSymbol: "PAXG",
          amountUsd: goldLegUsd,
          amountFormula: goldLegFormula,
          slippageBps: 50,
          ...paxgLink,
        },
      );
    } else if (isGoldDiversify) {
      titleVi = "Luồng đa dạng hóa Vàng PAXG · SOL + USDC";
      titleEn = "Gold Treasury Diversification · SOL + USDC";
      const toUsdcLink = buildStepDeepLink("jupiter", USDC_MINT, undefined, PAXG_SOLANA_MINT);
      const toSolLink = buildStepDeepLink("jupiter", SOL_MINT, undefined, USDC_MINT);

      steps.push(
        {
          id: "step_2_surgery_sell_paxg",
          stepNumber: 2,
          protocol: "jupiter",
          actionKind: "sell",
          titleVi: "Bán phần PAXG tái cân bằng → USDC",
          titleEn: "Sell Rebalanced PAXG → USDC",
          subtitleVi: `Chốt một phần PAXG về USDC (giữ lại $${Math.round(gAfter).toLocaleString("en-US")} PAXG)`,
          subtitleEn: `Convert rebalanced PAXG slice to USDC (keeping $${Math.round(gAfter).toLocaleString("en-US")} PAXG)`,
          inputMint: PAXG_SOLANA_MINT,
          inputSymbol: "PAXG",
          outputMint: USDC_MINT,
          outputSymbol: "USDC",
          amountUsd: shiftUsd,
          amountFormula: "shiftUsd",
          slippageBps: 50,
          ...toUsdcLink,
        },
        {
          id: "step_3_surgery_buy_sol",
          stepNumber: 3,
          protocol: "jupiter",
          actionKind: "buy",
          fundedByPriorSell: true,
          titleVi: "Mua nhánh tăng trưởng SOL từ tiền bán PAXG",
          titleEn: "Buy SOL Growth Sleeve from PAXG Proceeds",
          subtitleVi: "Phần USDC còn lại giữ làm đệm thanh khoản",
          subtitleEn: "Remaining USDC stays as liquid stablecoin buffer",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: SOL_MINT,
          outputSymbol: "SOL",
          amountUsd: complementLegUsd,
          amountFormula: complementLegFormula,
          slippageBps: 50,
          ...toSolLink,
        },
      );
    } else {
      // De-risk volatile holdings: SELL risky asset -> USDC, then allocate gold slice -> PAXG
      const sellMint =
        baseMint === PAXG_SOLANA_MINT || baseMint === USDC_MINT
          ? SOL_MINT
          : baseMint;
      const sellSym =
        baseMint === PAXG_SOLANA_MINT || baseMint === USDC_MINT
          ? "SOL"
          : baseSymbol;
      const sellLink = buildStepDeepLink("jupiter", USDC_MINT, undefined, sellMint);
      const paxgLink = buildStepDeepLink("jupiter", PAXG_SOLANA_MINT, undefined, USDC_MINT);

      titleVi = `Luồng tái cân bằng giảm rủi ro · ${sellSym} → PAXG + USDC`;
      titleEn = `De-Risk Rebalance Flow · ${sellSym} → PAXG + USDC`;

      steps.push(
        {
          id: "step_2_surgery_sell_risky",
          stepNumber: 2,
          protocol: "jupiter",
          actionKind: "sell",
          titleVi: `Bán phần tài sản biến động (${sellSym} → USDC)`,
          titleEn: `Trim Volatile Exposure (${sellSym} → USDC)`,
          subtitleVi: "Hạ tỷ trọng tài sản rủi ro đúng theo thanh trượt tái cân bằng (không mua thêm tài sản rủi ro)",
          subtitleEn: "Reduce volatile exposure strictly synced to rebalance slider (never adds more volatile risk)",
          inputMint: sellMint,
          inputSymbol: sellSym,
          outputMint: USDC_MINT,
          outputSymbol: "USDC",
          amountUsd: shiftUsd,
          amountFormula: "shiftUsd",
          slippageBps: 50,
          ...sellLink,
        },
        {
          id: "step_3_surgery_buy_paxg",
          stepNumber: 3,
          protocol: "jupiter",
          actionKind: "buy",
          fundedByPriorSell: true,
          titleVi: "Chuyển nhánh vàng sang khiên PAXG qua Jupiter v6",
          titleEn: "Allocate Defensive Gold Shield (USDC → PAXG)",
          subtitleVi: "Dùng phần tỷ trọng Vàng từ tiền vừa bán để mua PAXG; phần còn lại giữ nguyên USDC phòng thủ",
          subtitleEn: "Route gold share of sale proceeds into PAXG; keep the remainder in defensive USDC",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: PAXG_SOLANA_MINT,
          outputSymbol: "PAXG",
          amountUsd: goldLegUsd,
          amountFormula: goldLegFormula,
          slippageBps: 50,
          ...paxgLink,
        },
      );
    }
  } else if (hasBalancedMultiPoolVars) {
    // Dedicated Balanced Multi-Pool Loss-Budget Desk: exact V3 LP base leg + CLMM LP (±22%) + PAXG Shield + USDC Reserve
    const lpProtocol = inferLpProtocol(signalText, pool);
    const lpProtoDisplay = getProtocolDisplay(lpProtocol);
    const w22 = computeClmmBaseWeight(22, 22);
    const lpUsd = evalInScope("balLpCapitalUsd", scope, 0);
    const lpBaseFormula = `balLpCapitalUsd * ${w22.toFixed(6)}`;
    const lpBaseUsd = roundUsd(lpUsd * w22, 0);
    const goldUsd = evalInScope("balGoldCapitalUsd", scope, 0);
    const jupBaseLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
    const lpLink = buildStepDeepLink(lpProtocol, baseMint, poolAddress);
    const paxgLink = buildStepDeepLink("jupiter", PAXG_SOLANA_MINT);

    titleVi = `Luồng Cân bằng · CLMM LP ±22% + Vàng PAXG + USDC`;
    titleEn = `Balanced Desk Flow · ±22% CLMM LP + PAXG + USDC`;

    steps.push(
      {
        id: "step_2_bal_lp_base_swap",
        stepNumber: 2,
        protocol: "jupiter",
        actionKind: "buy",
        feedsLpStepId: "step_3_bal_clmm_lp",
        titleVi: `Đổi phần ${baseSymbol} chuẩn bị nạp LP ±22% (~${Math.round(w22 * 100)}%)`,
        titleEn: `Swap ${baseSymbol} Base Leg for ±22% LP (~${Math.round(w22 * 100)}%)`,
        subtitleVi: `Chỉ đổi đúng phần ${baseSymbol} theo toán V3; giữ phần USDC còn lại ghép cặp LP`,
        subtitleEn: `Swap exact V3 ${baseSymbol} inventory leg only; keep paired USDC for LP deposit`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: lpBaseUsd,
        amountFormula: lpBaseFormula,
        ...(poolAddress ? { poolAddress } : {}),
        slippageBps: 50,
        ...jupBaseLink,
      },
      {
        id: "step_3_bal_clmm_lp",
        stepNumber: 3,
        protocol: lpProtocol,
        actionKind: "lp-deposit",
        titleVi: `Mở vị thế CLMM LP ${baseSymbol}/USDC (±22%) trên ${lpProtoDisplay.label}`,
        titleEn: `Open ${baseSymbol}/USDC (±22%) CLMM LP on ${lpProtoDisplay.label}`,
        subtitleVi: "Ghép cặp SOL + USDC theo tỷ lệ V3 trong khung ±22%",
        subtitleEn: "Pair SOL + USDC at exact V3 ratio inside ±22% range",
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: lpUsd,
        amountFormula: "balLpCapitalUsd",
        ...(poolAddress ? { poolAddress } : {}),
        rangePct: 22,
        lowerRangePct: 22,
        upperRangePct: 22,
        slippageBps: 50,
        ...lpLink,
      },
      {
        id: "step_4_bal_paxg_shield",
        stepNumber: 4,
        protocol: "jupiter",
        actionKind: "buy",
        titleVi: "Mua khiên phòng vệ Vàng PAXG qua Jupiter v6",
        titleEn: "Acquire PAXG Gold Shield via Jupiter v6",
        subtitleVi: "Phần vốn còn lại tự động giữ nguyên bằng USDC đệm thanh khoản",
        subtitleEn: "Remaining capital stays untouched as defensive USDC buffer",
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: PAXG_SOLANA_MINT,
        outputSymbol: "PAXG",
        amountUsd: goldUsd,
        amountFormula: "balGoldCapitalUsd",
        slippageBps: 50,
        ...paxgLink,
      },
    );
  } else if (isJitoStrategy) {
    const jitoLink = buildStepDeepLink("jito", JITOSOL_SOLANA_MINT, poolAddress, SOL_MINT);
    titleVi = "Luồng Liquid Staking · JitoSOL";
    titleEn = "Jito Liquid Staking Flow · JitoSOL";

    steps.push({
      id: "step_2_jito_stake",
      stepNumber: 2,
      protocol: "jito",
      actionKind: "stake",
      titleVi: "Stake SOL → JitoSOL",
      titleEn: "Stake SOL → JitoSOL",
      subtitleVi: "Stake SOL → jitoSOL trên Jito",
      subtitleEn: "Stake SOL → jitoSOL on Jito",
      inputMint: SOL_MINT,
      inputSymbol: "SOL",
      outputMint: JITOSOL_SOLANA_MINT,
      outputSymbol: "JitoSOL",
      amountUsd: defaultCapitalUsd,
      ...(capitalVar ? { amountFormula: capitalVar } : {}),
      ...(poolAddress ? { poolAddress } : {}),
      slippageBps: 50,
      ...jitoLink,
    });
  } else if (isExternalLendStrategy) {
    const isDriftLend =
      /\bdrift\b/i.test(signalText) && !/\bmarginfi\b|\bmrgn\b/i.test(signalText);
    const extName = isDriftLend ? "Drift" : "Marginfi";
    const extUrl = isDriftLend
      ? "https://app.drift.trade"
      : "https://app.marginfi.com";
    const collateralVar =
      pickVar([
        "initialCollateralUsd",
        "collateralUsd",
        "equityUsd",
        "capitalUsd",
        "totalCapital",
      ]) ?? capitalVar;
    const collateralUsd = evalInScope(collateralVar, scope, defaultCapitalUsd);
    const borrowVar = pickVar(["debtUsd", "borrowUsd", "borrowedUsd"]);
    const borrowUsd = evalInScope(
      borrowVar,
      scope,
      roundUsd(collateralUsd * 0.4, 0),
    );
    const usesJitoCollateral = /\bjito(?:sol)?\b/i.test(signalText);
    const collateralSym = usesJitoCollateral
      ? "jitoSOL"
      : baseSymbol.toUpperCase() === "USDC"
        ? "SOL"
        : baseSymbol;
    const collateralMint = usesJitoCollateral
      ? JITOSOL_SOLANA_MINT
      : baseMint === USDC_MINT
        ? SOL_MINT
        : baseMint;

    titleVi = `Luồng vay & thế chấp ${collateralSym} · ${extName}`;
    titleEn = `${collateralSym} Collateral & Borrow Flow · ${extName}`;

    steps.push({
      id: "step_2_external_lend",
      stepNumber: 2,
      protocol: "reserve",
      actionKind: "external-manual",
      isExternalManualStep: true,
      fundingSource: "wallet",
      titleVi: `Thế chấp ${collateralSym} trên ${extName} vay USDC`,
      titleEn: `Collateralize ${collateralSym} on ${extName} & Borrow USDC`,
      subtitleVi: `Mở trực tiếp trên ${extName} (${extUrl}) để thực thi; DaNeon hiện ký trực tiếp on-chain với Kamino Lend`,
      subtitleEn: `Execute directly on ${extName} (${extUrl}); DaNeon currently signs Kamino Lend directly on-chain`,
      inputMint: collateralMint,
      inputSymbol: collateralSym,
      outputMint: USDC_MINT,
      outputSymbol: "USDC",
      amountUsd: borrowUsd,
      ...(borrowVar ? { amountFormula: borrowVar } : {}),
      collateralAmountUsd: collateralUsd,
      ...(collateralVar ? { collateralAmountFormula: collateralVar } : {}),
      collateralSymbol: collateralSym,
      ...(poolAddress ? { poolAddress } : {}),
      slippageBps: 50,
      deepLinkUrl: extUrl,
      deepLinkLabel: extName,
    });
  } else if (isKaminoStrategy) {
    const collateralVar =
      pickVar([
        "initialCollateralUsd",
        "collateralUsd",
        "equityUsd",
        "capitalUsd",
        "totalCapital",
      ]) ?? capitalVar;
    const collateralUsd = evalInScope(collateralVar, scope, defaultCapitalUsd);
    const borrowVar = pickVar(["debtUsd", "borrowUsd", "borrowedUsd"]);
    const borrowUsd = evalInScope(
      borrowVar,
      scope,
      roundUsd(collateralUsd * 0.4, 0),
    );
    const usesJitoCollateral = /\bjito(?:sol)?\b/i.test(signalText);
    const collateralSym = usesJitoCollateral
      ? "jitoSOL"
      : baseSymbol.toUpperCase() === "USDC"
        ? "SOL"
        : baseSymbol;
    const collateralMint = usesJitoCollateral
      ? JITOSOL_SOLANA_MINT
      : baseMint === USDC_MINT
        ? SOL_MINT
        : baseMint;
    const jupLink = buildStepDeepLink("jupiter", collateralMint, poolAddress);
    const kaminoLink = buildStepDeepLink("kamino", USDC_MINT, poolAddress, collateralMint);

    titleVi = `Luồng vay & thế chấp ${collateralSym} · Kamino Lend`;
    titleEn = `${collateralSym} Collateral & Borrow Flow · Kamino Lend`;

    steps.push(
      {
        id: "step_2_jupiter_collateral",
        stepNumber: 2,
        protocol: "jupiter",
        actionKind: "buy",
        fundingSource: "wallet",
        titleVi: `Mua ${collateralSym} qua Jupiter`,
        titleEn: `Swap USDC → ${collateralSym}`,
        subtitleVi: `Đổi USDC → ${collateralSym} qua Jupiter`,
        subtitleEn: `Swap USDC → ${collateralSym} via Jupiter`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: collateralMint,
        outputSymbol: collateralSym,
        amountUsd: collateralUsd,
        ...(collateralVar ? { amountFormula: collateralVar } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        slippageBps: 50,
        ...jupLink,
      },
      {
        id: "step_3_kamino_lend",
        stepNumber: 3,
        protocol: "kamino",
        actionKind: "kamino-collateral",
        fundingSource: "prior-step",
        dependsOnStepId: "step_2_jupiter_collateral",
        titleVi: `Thế chấp ${collateralSym} · Vay USDC`,
        titleEn: `Supply ${collateralSym} · Borrow USDC`,
        subtitleVi: `Thế chấp ${collateralSym} · Vay USDC trên Kamino`,
        subtitleEn: `Supply ${collateralSym} · Borrow USDC on Kamino`,
        inputMint: collateralMint,
        inputSymbol: collateralSym,
        outputMint: USDC_MINT,
        outputSymbol: "USDC",
        amountUsd: borrowUsd,
        ...(borrowVar ? { amountFormula: borrowVar } : {}),
        collateralAmountUsd: collateralUsd,
        ...(collateralVar ? { collateralAmountFormula: collateralVar } : {}),
        collateralSymbol: collateralSym,
        ...(poolAddress ? { poolAddress } : {}),
        slippageBps: 50,
        ...kaminoLink,
      },
    );
  } else if (isRwaGoldStrategy) {
    const goldWeightVar = pickVar([
      "balGoldWeightPct",
      "goldWeightPct",
      "effHedgeAllocPct",
      "hedgeAllocPct",
      "paxgWeightPct",
    ]);
    const usdcWeightVar = pickVar([
      "usdcWeightPct",
      "cashWeightPct",
      "stableWeightPct",
    ]);
    const mainWeightVar = pickVar([
      "balLpWeightPct",
      "nvdaxWeightPct",
      "rwaWeightPct",
      "mainWeightPct",
      "equityWeightPct",
      "solWeightPct",
      "cryptoWeightPct",
      "activeWeightPct",
    ]);
    const isPurePaxgOnly =
      baseMint === PAXG_SOLANA_MINT || baseSymbol.toUpperCase() === "PAXG";
    const paxgPctMatch = prompt.match(
      /\b(100|\d{1,2}(?:\.\d+)?)\s*%\s*(?:vàng\s*)?(?:paxg|gold|vàng)/i,
    );
    // When user explicitly specifies X% PAXG -> honor X%; when pure PAXG prompt omits %, default 70% PAXG / 30% SOL
    const parsedPaxgFrac = paxgPctMatch
      ? Math.max(0.05, Math.min(0.95, Number(paxgPctMatch[1]) / 100))
      : isPurePaxgOnly
        ? 0.7
        : 0.3;
    const parsedMainFrac = Number((1 - parsedPaxgFrac).toFixed(4));

    const mainFormula =
      capitalVar && mainWeightVar
        ? `${capitalVar} * (clamp(${mainWeightVar}, 0, 100) / 100)`
        : capitalVar && goldWeightVar && usdcWeightVar
          ? `${capitalVar} * (max(100 - ${goldWeightVar} - ${usdcWeightVar}, 0) / 100)`
          : capitalVar && goldWeightVar
            ? `${capitalVar} * (max(100 - ${goldWeightVar}, 0) / 100)`
            : capitalVar
              ? `${capitalVar} * ${parsedMainFrac}`
              : undefined;
    const paxgFormula =
      capitalVar && goldWeightVar
        ? mainWeightVar
          ? `${capitalVar} * (min(clamp(${goldWeightVar}, 0, 100), max(100 - clamp(${mainWeightVar}, 0, 100), 0)) / 100)`
          : `${capitalVar} * (clamp(${goldWeightVar}, 0, 100) / 100)`
        : capitalVar && mainWeightVar && usdcWeightVar
          ? `${capitalVar} * (max(100 - ${mainWeightVar} - ${usdcWeightVar}, 0) / 100)`
          : capitalVar && mainWeightVar
            ? `${capitalVar} * (max(100 - ${mainWeightVar}, 0) / 100)`
            : capitalVar
              ? `${capitalVar} * ${parsedPaxgFrac}`
              : undefined;

    const mainUsd = evalInScope(
      mainFormula,
      scope,
      roundUsd(defaultCapitalUsd * parsedMainFrac, 1_400),
    );
    const paxgUsd = evalInScope(
      paxgFormula,
      scope,
      roundUsd(defaultCapitalUsd * parsedPaxgFrac, 600),
    );

    if (isPurePaxgOnly) {
      // Strictly wire paxgUsd/paxgFormula -> PAXG step, mainUsd/mainFormula -> SOL complement step!
      const paxgLink = buildStepDeepLink("jupiter", PAXG_SOLANA_MINT, poolAddress);
      const solLink = buildStepDeepLink("jupiter", SOL_MINT);

      titleVi = "Luồng Vàng PAXG & SOL · Jupiter v6";
      titleEn = "PAXG Gold & SOL Flow · Jupiter v6";

      steps.push(
        {
          id: "step_2_jupiter_paxg_core",
          stepNumber: 2,
          protocol: "jupiter",
          actionKind: "buy",
          titleVi: "Mua Vàng PAXG qua Jupiter v6",
          titleEn: "Swap USDC → PAXG Gold via Jupiter v6",
          subtitleVi: "Nhánh tài sản vàng tokenized PAXG trên Solana Mainnet",
          subtitleEn: "Tokenized PAXG Gold allocation swap on Solana Mainnet",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: PAXG_SOLANA_MINT,
          outputSymbol: "PAXG",
          amountUsd: paxgUsd,
          ...(paxgFormula ? { amountFormula: paxgFormula } : {}),
          ...(poolAddress ? { poolAddress } : {}),
          slippageBps: 50,
          ...paxgLink,
        },
        {
          id: "step_3_jupiter_sol_complement",
          stepNumber: 3,
          protocol: "jupiter",
          actionKind: "buy",
          titleVi: "Phân bổ nhánh tăng trưởng SOL qua Jupiter v6",
          titleEn: "Swap USDC → SOL Growth Leg via Jupiter v6",
          subtitleVi: "Kết hợp SOL bổ trợ thanh khoản cạnh tài sản phòng thủ PAXG",
          subtitleEn: "Pair liquid SOL allocation alongside defensive PAXG Gold",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: SOL_MINT,
          outputSymbol: "SOL",
          amountUsd: mainUsd,
          ...(mainFormula ? { amountFormula: mainFormula } : {}),
          slippageBps: 50,
          ...solLink,
        },
      );
    } else {
      const mainLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
      const paxgLink = buildStepDeepLink("jupiter", PAXG_SOLANA_MINT);

      titleVi = `Luồng RWA & Phòng vệ Vàng · ${baseSymbol} + PAXG`;
      titleEn = `RWA & Gold Hedge Flow · ${baseSymbol} + PAXG`;

      steps.push(
        {
          id: "step_2_jupiter_rwa",
          stepNumber: 2,
          protocol: "jupiter",
          actionKind: "buy",
          titleVi: `Mua ${baseSymbol} qua Jupiter v6`,
          titleEn: `Swap USDC → ${baseSymbol} via Jupiter v6`,
          subtitleVi: `Nhánh tài sản chính ${baseSymbol} trên Solana Mainnet`,
          subtitleEn: `Core ${baseSymbol} allocation swap on Solana Mainnet`,
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: baseMint,
          outputSymbol: baseSymbol,
          amountUsd: mainUsd,
          ...(mainFormula ? { amountFormula: mainFormula } : {}),
          ...(poolAddress ? { poolAddress } : {}),
          slippageBps: 50,
          ...mainLink,
        },
        {
          id: "step_3_jupiter_paxg",
          stepNumber: 3,
          protocol: "jupiter",
          actionKind: "buy",
          titleVi: "Mua khiên phòng vệ Vàng PAXG qua Jupiter v6",
          titleEn: "Swap USDC → PAXG Gold Shield via Jupiter v6",
          subtitleVi: "Phân bổ nhánh vàng tokenized PAXG phòng vệ biến động thị trường",
          subtitleEn: "Execute tokenized PAXG Gold defensive hedge allocation on Mainnet",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: PAXG_SOLANA_MINT,
          outputSymbol: "PAXG",
          amountUsd: paxgUsd,
          ...(paxgFormula ? { amountFormula: paxgFormula } : {}),
          slippageBps: 50,
          ...paxgLink,
        },
      );
    }
  } else if (isSpotLpSplit) {
    const lpProtocol = inferLpProtocol(signalText, pool);
    const lpProtoDisplay = getProtocolDisplay(lpProtocol);
    const spotFormula = hasVar("spotCapitalUsd")
      ? "spotCapitalUsd"
      : capitalVar && spotWeightVar
        ? `${capitalVar} * (clamp(${spotWeightVar}, 0, 100) / 100)`
        : capitalVar && lpWeightVar
          ? `${capitalVar} * (max(100 - clamp(${lpWeightVar}, 0, 100), 0) / 100)`
          : capitalVar
            ? `${capitalVar} * 0.6`
            : undefined;

    const lpFormula = hasVar("lpCapitalUsd")
      ? "lpCapitalUsd"
      : capitalVar && lpWeightVar
        ? `${capitalVar} * (clamp(${lpWeightVar}, 0, 100) / 100)`
        : capitalVar && spotWeightVar
          ? `${capitalVar} * (max(100 - clamp(${spotWeightVar}, 0, 100), 0) / 100)`
          : capitalVar
            ? `${capitalVar} * 0.4`
            : undefined;

    const spotUsd = evalInScope(spotFormula, scope, roundUsd(defaultCapitalUsd * 0.6, 3_000));
    const lpUsd = evalInScope(lpFormula, scope, roundUsd(defaultCapitalUsd * 0.4, 2_000));
    const lpBaseFormula = buildExactClmmBaseLegFormula({
      lpCapitalFormula: lpFormula,
      lowerRangeVar,
      upperRangeVar,
      symRangeVar: rangeVar,
      fallbackLowerPct: defaultLowerPct,
      fallbackUpperPct: defaultUpperPct,
    });
    const lpBaseWeight = computeClmmBaseWeight(defaultLowerPct, defaultUpperPct);
    const lpBaseUsd = evalInScope(
      lpBaseFormula,
      scope,
      roundUsd(lpUsd * lpBaseWeight, roundUsd(lpUsd * 0.5, 1_000)),
    );

    const jupLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
    const lpLink = buildStepDeepLink(lpProtocol, baseMint, poolAddress);

    titleVi = `Luồng Spot + CLMM LP · ${baseSymbol} (${lpProtoDisplay.label})`;
    titleEn = `Spot + CLMM LP Flow · ${baseSymbol} (${lpProtoDisplay.label})`;

    steps.push(
      {
        id: "step_2_jupiter_spot",
        stepNumber: 2,
        protocol: "jupiter",
        actionKind: "buy",
        titleVi: `Mua Spot ${baseSymbol}`,
        titleEn: `Buy Spot ${baseSymbol}`,
        subtitleVi: `Đổi USDC → ${baseSymbol} qua Jupiter`,
        subtitleEn: `Swap USDC → ${baseSymbol} via Jupiter`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: spotUsd,
        ...(spotFormula ? { amountFormula: spotFormula } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        slippageBps: 50,
        ...jupLink,
      },
      {
        id: "step_3_jupiter_lp_base",
        stepNumber: 3,
        protocol: "jupiter",
        actionKind: "buy",
        feedsLpStepId: "step_4_clmm_lp",
        titleVi: `Đổi USDC → ${baseSymbol} (LP V3)`,
        titleEn: `Swap USDC → ${baseSymbol} (V3 LP)`,
        subtitleVi: `Đổi USDC → ${baseSymbol} qua Jupiter`,
        subtitleEn: `Swap USDC → ${baseSymbol} via Jupiter`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: lpBaseUsd,
        ...(lpBaseFormula ? { amountFormula: lpBaseFormula } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        slippageBps: 50,
        ...jupLink,
      },
      {
        id: "step_4_clmm_lp",
        stepNumber: 4,
        protocol: lpProtocol,
        actionKind: "lp-deposit",
        titleVi: `Nạp LP ${baseSymbol}/USDC`,
        titleEn: `Deposit ${baseSymbol}/USDC LP`,
        subtitleVi: `Nạp cặp ${baseSymbol}/USDC trên ${lpProtoDisplay.label}`,
        subtitleEn: `Add ${baseSymbol}/USDC LP on ${lpProtoDisplay.label}`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: lpUsd,
        ...(lpFormula ? { amountFormula: lpFormula } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        rangePct: defaultRangePct,
        ...(rangeVar ? { rangeFormula: rangeVar } : {}),
        lowerRangePct: defaultLowerPct,
        upperRangePct: defaultUpperPct,
        ...(lowerRangeVar ? { lowerRangeFormula: lowerRangeVar } : {}),
        ...(upperRangeVar ? { upperRangeFormula: upperRangeVar } : {}),
        slippageBps: 50,
        ...lpLink,
      },
    );
  } else if (isPureClmmLp) {
    const lpProtocol = inferLpProtocol(signalText, pool);
    const lpProtoDisplay = getProtocolDisplay(lpProtocol);
    const explicitBasePrepVar = pickVar([
      "baseEntryUsd",
      "solInventoryUsd",
      "baseInventoryUsd",
      "baseAllocUsd",
      "tokenInventoryUsd",
      "solLegUsd",
      "baseLegUsd",
    ]);
    const explicitBaseUsd = explicitBasePrepVar
      ? evalInScope(explicitBasePrepVar, scope, 0)
      : 0;
    const useExplicitBase =
      Boolean(explicitBasePrepVar) &&
      explicitBaseUsd > 0 &&
      explicitBaseUsd <= defaultCapitalUsd * 1.001;

    const prepFormula = buildExactClmmBaseLegFormula({
      lpCapitalFormula: capitalVar,
      explicitBaseVar: useExplicitBase ? explicitBasePrepVar : undefined,
      lowerRangeVar,
      upperRangeVar,
      symRangeVar: rangeVar,
      fallbackLowerPct: defaultLowerPct,
      fallbackUpperPct: defaultUpperPct,
    });
    const exactBaseWeight = computeClmmBaseWeight(defaultLowerPct, defaultUpperPct);
    const prepUsd = useExplicitBase
      ? explicitBaseUsd
      : evalInScope(
          prepFormula,
          scope,
          roundUsd(defaultCapitalUsd * exactBaseWeight, 2_319),
        );

    const jupLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
    const lpLink = buildStepDeepLink(lpProtocol, baseMint, poolAddress);

    titleVi = `Luồng CLMM LP ${baseSymbol}/USDC · ${lpProtoDisplay.label}`;
    titleEn = `${baseSymbol}/USDC CLMM LP Flow · ${lpProtoDisplay.label}`;

    steps.push(
      {
        id: "step_2_jupiter_prep",
        stepNumber: 2,
        protocol: "jupiter",
        actionKind: "buy",
        feedsLpStepId: "step_3_clmm_deposit",
        titleVi: `Đổi USDC → ${baseSymbol} (LP V3)`,
        titleEn: `Swap USDC → ${baseSymbol} (V3 LP)`,
        subtitleVi: `Đổi USDC → ${baseSymbol} qua Jupiter`,
        subtitleEn: `Swap USDC → ${baseSymbol} via Jupiter`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: prepUsd,
        ...(prepFormula ? { amountFormula: prepFormula } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        slippageBps: 50,
        ...jupLink,
      },
      {
        id: "step_3_clmm_deposit",
        stepNumber: 3,
        protocol: lpProtocol,
        actionKind: "lp-deposit",
        titleVi: `Nạp LP ${baseSymbol}/USDC`,
        titleEn: `Deposit ${baseSymbol}/USDC LP`,
        subtitleVi: `Nạp cặp ${baseSymbol}/USDC trên ${lpProtoDisplay.label}`,
        subtitleEn: `Add ${baseSymbol}/USDC LP on ${lpProtoDisplay.label}`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: defaultCapitalUsd,
        ...(capitalVar ? { amountFormula: capitalVar } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        rangePct: defaultRangePct,
        ...(rangeVar ? { rangeFormula: rangeVar } : {}),
        lowerRangePct: defaultLowerPct,
        upperRangePct: defaultUpperPct,
        ...(lowerRangeVar ? { lowerRangeFormula: lowerRangeVar } : {}),
        ...(upperRangeVar ? { upperRangeFormula: upperRangeVar } : {}),
        slippageBps: 50,
        ...lpLink,
      },
    );
  } else {
    // Default Swap or DCA Ladder (respect deployedUsd so dry-powder USDC reserve isn't spent!)
    const effectiveSwapVar = hasVar("deployedUsd") ? "deployedUsd" : capitalVar;
    const effectiveSwapUsd = evalInScope(
      effectiveSwapVar,
      scope,
      defaultCapitalUsd,
    );
    const jupLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
    titleVi = `Luồng thực thi giao dịch ${baseSymbol} · Jupiter v6`;
    titleEn = `${baseSymbol} Swap Execution Flow · Jupiter v6`;

    steps.push({
      id: "step_2_jupiter_swap",
      stepNumber: 2,
      protocol: "jupiter",
      actionKind: "buy",
      titleVi: `Đổi USDC → ${baseSymbol}`,
      titleEn: `Swap USDC → ${baseSymbol}`,
      subtitleVi: hasVar("deployedUsd")
        ? "Giải ngân phần vốn theo bậc DCA"
        : "Đổi qua Jupiter",
      subtitleEn: hasVar("deployedUsd")
        ? "Deploy filled DCA tranche"
        : "Execute swap via Jupiter",
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: baseMint,
      outputSymbol: baseSymbol,
      amountUsd: effectiveSwapUsd,
      ...(effectiveSwapVar ? { amountFormula: effectiveSwapVar } : {}),
      ...(poolAddress ? { poolAddress } : {}),
      slippageBps: 50,
      ...jupLink,
    });
  }

  return {
    titleVi,
    titleEn,
    ...(genUiNode?.id ? { sourceGenUiNodeId: genUiNode.id } : {}),
    ...(spec?.specId ? { specId: spec.specId } : {}),
    baseSymbol,
    baseMint,
    poolAddress,
    steps,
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

  const marketCtx = buildGenUiMarketContext(pool);
  const evaluated = evaluateGenUiApp(spec, linkedGenUiNode.genUiValues, marketCtx);
  const scope = evaluated.scope;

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
      amountUsd = res.value >= 0 ? Math.round(res.value * 100) / 100 : 0;
      syncedFromGenUi = true;
    }
  }

  if (step.tokenAmountFormula) {
    const res = evaluateSafeFormula(step.tokenAmountFormula, scope);
    if (res.ok && Number.isFinite(res.value)) {
      tokenAmountUi = res.value >= 0 ? Math.round(res.value * 10_000) / 10_000 : 0;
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
      amountUsd = Math.round(tokenAmountUi * spotForInput * 100) / 100;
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
      tokenAmountUi = Math.round(amountUsd * 10_000) / 10_000;
      tokenAmountUnit = tokenAmountUnit || step.inputSymbol;
      if (spotForInput > 0) {
        amountUsd = Math.round(tokenAmountUi * spotForInput * 100) / 100;
      }
    }
  }

  if (step.collateralAmountFormula) {
    const res = evaluateSafeFormula(step.collateralAmountFormula, scope);
    if (res.ok && Number.isFinite(res.value)) {
      collateralAmountUsd = res.value >= 0 ? Math.round(res.value * 100) / 100 : 0;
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
): EvaluatedExecutionEdge[] {
  if (!edges || edges.length === 0) return [];
  const marketCtx = buildGenUiMarketContext(pool);
  const spec = linkedGenUiNode?.genUiApp;
  const scope = spec
    ? evaluateGenUiApp(spec, linkedGenUiNode.genUiValues, marketCtx).scope
    : marketCtx;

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

/**
 * Computes exact total remaining USDC required to fund a pipeline without
 * double-counting LP base-prep swaps (`feedsLpStepId`), swaps funded by
 * prior sells (`fundedByPriorSell`), or chained/borrowed legs
 * (`fundingSource: "prior-step" | "borrowed" | "lp-prep"`).
 * When a `feedsLpStepId` prep swap has already been executed, its USDC cost
 * has already been converted to the base token, so only the remaining quote
 * USDC leg of the paired LP step is still required.
 */
export function computePipelineTotalUsdcRequired(
  stepsWithLive: Array<{
    step: ExecutionStepSpec;
    live: { amountUsd: number; active?: boolean };
    alreadyExecuted?: boolean;
  }>,
): number {
  const executedPrepByLpId = new Map<string, number>();
  for (const { step, live, alreadyExecuted } of stepsWithLive) {
    if (live.active === false) continue;
    if (alreadyExecuted && step.feedsLpStepId) {
      executedPrepByLpId.set(
        step.feedsLpStepId,
        (executedPrepByLpId.get(step.feedsLpStepId) ?? 0) + Math.max(0, live.amountUsd),
      );
    }
  }

  let total = 0;
  for (const { step, live, alreadyExecuted } of stepsWithLive) {
    if (alreadyExecuted || live.active === false) continue;
    const amt = Math.max(0, live.amountUsd);
    if (amt < 1) continue;
    if (step.protocol === "solana-audit" || step.actionKind === "audit") continue;
    if (step.protocol === "reserve" || step.actionKind === "hold") continue;
    if (
      step.actionKind === "sell" ||
      step.actionKind === "unstake" ||
      step.actionKind === "lp-withdraw"
    ) {
      continue;
    }
    if (step.fundedByPriorSell) continue;
    if (step.feedsLpStepId) continue; // Already counted in full inside the paired LP step
    if (
      step.fundingSource === "prior-step" ||
      step.fundingSource === "borrowed" ||
      step.fundingSource === "lp-prep"
    ) {
      continue; // Funded from an earlier step's output or borrowed Kamino debt
    }
    if (isKaminoBorrowAction(step) && step.inputMint !== USDC_MINT) continue; // Collateral already acquired in prior step
    const alreadyPrepped = executedPrepByLpId.get(step.id) ?? 0;
    total += Math.max(0, amt - alreadyPrepped);
  }
  return Math.round(total * 100) / 100;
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

/**
 * Unified honest Demo wallet funding guard checking BOTH wallet-funded USDC steps
 * AND wallet-funded non-USDC token steps (e.g. `Stake 97 SOL (~$6,013)` or direct
 * `SOL` collateral on Kamino) against `paperWallet.usdcBalance` and `paperWallet.positions`.
 */
export function computePipelineDemoFundingCheck(
  stepsWithLive: ReadonlyArray<{
    step: ExecutionStepSpec;
    live: {
      amountUsd: number;
      tokenAmountUi?: number;
      tokenAmountUnit?: string;
      collateralAmountUsd?: number;
      active?: boolean;
    };
    alreadyExecuted?: boolean;
  }>,
  paperWallet: Pick<PaperWalletState, "usdcBalance" | "positions">,
  fallbackSpotPriceUsd?: number | null,
): PipelineDemoFundingCheck {
  const executedPrepByLpId = new Map<string, number>();
  for (const { step, live, alreadyExecuted } of stepsWithLive) {
    if (live.active === false) continue;
    if (alreadyExecuted && step.feedsLpStepId) {
      executedPrepByLpId.set(
        step.feedsLpStepId,
        (executedPrepByLpId.get(step.feedsLpStepId) ?? 0) + Math.max(0, live.amountUsd),
      );
    }
  }

  // Track non-USDC outputs produced by earlier active steps in this pipeline so chained
  // steps (e.g. Step 2 Buy SOL -> Step 3 Stake SOL) are never double-counted.
  const producedMints = new Set<string>();
  const producedSymbols = new Set<string>();
  const remainingHeldQtyByKey = new Map<string, number>();

  let requiredUsdc = 0;
  let totalRequiredTokenUsd = 0;
  let usableHeldTokenUsd = 0;
  const tokenShortfalls: PipelineDemoTokenShortfall[] = [];

  for (const { step, live, alreadyExecuted } of stepsWithLive) {
    if (live.active === false) continue;

    const recordProducedOutput = () => {
      if (
        step.actionKind === "buy" ||
        step.actionKind === "stake" ||
        step.actionKind === "unstake"
      ) {
        if (step.outputMint) producedMints.add(step.outputMint);
        const outBase = cleanAssetBase(step.outputSymbol);
        if (outBase) producedSymbols.add(outBase);
      }
    };

    if (alreadyExecuted) {
      continue;
    }
    if (step.protocol === "solana-audit" || step.actionKind === "audit") {
      continue;
    }
    if (step.protocol === "reserve" || step.actionKind === "hold") {
      continue;
    }
    if (
      step.actionKind === "sell" ||
      step.actionKind === "unstake" ||
      step.actionKind === "lp-withdraw"
    ) {
      recordProducedOutput();
      continue;
    }
    if (
      step.fundedByPriorSell ||
      step.feedsLpStepId ||
      step.fundingSource === "prior-step" ||
      step.fundingSource === "borrowed" ||
      step.fundingSource === "lp-prep"
    ) {
      recordProducedOutput();
      continue;
    }

    const isLpDeposit = step.actionKind === "lp-deposit";
    const isKaminoBorrow = isKaminoBorrowAction(step);
    const inBaseUpper = cleanAssetBase(step.inputSymbol);
    const isNonStableInput =
      Boolean(inBaseUpper) &&
      !isStableSymbol(inBaseUpper) &&
      step.inputMint !== USDC_MINT;

    const producedEarlier =
      step.fundingSource !== "wallet" &&
      (step.inputMint ? producedMints.has(step.inputMint) : Boolean(inBaseUpper) && producedSymbols.has(inBaseUpper));

    if (!isLpDeposit && isNonStableInput && !producedEarlier) {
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
        const tokenShortfallUsd = computeMicroShortfall(requiredUsd, heldUsdForStep);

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

      recordProducedOutput();
      continue;
    }

    if (isKaminoBorrow && step.inputMint !== USDC_MINT) {
      recordProducedOutput();
      continue;
    }

    const amt = Math.max(0, live.amountUsd);
    if (amt >= 1) {
      const alreadyPrepped = executedPrepByLpId.get(step.id) ?? 0;
      requiredUsdc += Math.max(0, amt - alreadyPrepped);
    }
    recordProducedOutput();
  }

  const cleanRequiredUsdc = roundMicros(requiredUsdc);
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
