import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  evaluateSafeFormula,
  type GenUiAppSpec,
  type GenUiExecutionStepFundingSource,
} from "@/lib/genui-engine";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import type { ExecutionProtocol } from "@/lib/protocol-simulate";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

export const PAXG_SOLANA_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
export const JITOSOL_SOLANA_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
export const NVDAX_SOLANA_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";

export const KNOWN_SYMBOL_MINTS: Readonly<Record<string, string>> = {
  SOL: SOL_MINT,
  WSOL: SOL_MINT,
  USDC: USDC_MINT,
  USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  PYUSD: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  PAXG: PAXG_SOLANA_MINT,
  JITOSOL: JITOSOL_SOLANA_MINT,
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
  if (!upper) return USDC_MINT;
  if (pool?.baseSymbol.toUpperCase() === upper && pool.baseMint) {
    return pool.baseMint;
  }
  if (allPools?.length) {
    const matched = allPools.find(
      (p) => p.baseSymbol.toUpperCase() === upper && p.baseMint,
    );
    if (matched) return matched.baseMint;
  }
  return KNOWN_SYMBOL_MINTS[upper] ?? SOL_MINT;
}

function resolvePoolAddressForSymbol(
  symbol: string,
  explicitPoolAddress?: string,
  pool?: SolanaPool | null,
  allPools?: SolanaPool[],
): string | undefined {
  const cleanExplicit = explicitPoolAddress?.trim();
  if (cleanExplicit) return cleanExplicit;
  const upper = symbol.trim().toUpperCase();
  if (pool?.baseSymbol.toUpperCase() === upper && pool.address) {
    return pool.address;
  }
  const matched = allPools?.find(
    (p) => p.baseSymbol.toUpperCase() === upper && p.address,
  );
  return matched?.address;
}

const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDY"]);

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
  | "kamino-collateral"
  | "stake"
  | "hold";

export interface ExecutionStepSpec {
  id: string;
  stepNumber: number;
  protocol: ExecutionProtocol;
  actionKind?: ExecutionStepActionKind;
  /** When set, this swap step prepares the base-token leg of a subsequent CLMM LP step (prevents capital double-counting). */
  feedsLpStepId?: string;
  /** When true, this swap is funded from proceeds of an earlier sell step in the same pipeline. */
  fundedByPriorSell?: boolean;
  /** Explicit capital provenance for chained/leveraged multi-protocol steps. */
  fundingSource?: GenUiExecutionStepFundingSource;
  /** Explicit upstream step ID whose output feeds this step. */
  dependsOnStepId?: string;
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
  baseSymbol: string;
  baseMint: string;
  poolAddress: string;
  steps: ExecutionStepSpec[];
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
  if (/\borca\b|\bwhirlpool\b/i.test(signalText)) return "orca";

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

function buildStepDeepLink(
  protocol: ExecutionProtocol,
  outputMint: string,
  poolAddress?: string,
  inputMint = USDC_MINT,
): { deepLinkUrl: string; deepLinkLabel: string } {
  const { deepLinkLabel } = getProtocolDisplay(protocol);
  switch (protocol) {
    case "solana-audit":
      return {
        deepLinkUrl: `https://solscan.io/token/${encodeURIComponent(outputMint)}`,
        deepLinkLabel,
      };
    case "jupiter":
      return {
        deepLinkUrl: `https://jup.ag/swap/${encodeURIComponent(inputMint)}-${encodeURIComponent(outputMint)}`,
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
    case "reserve":
      return {
        deepLinkUrl: `https://solscan.io/token/${encodeURIComponent(USDC_MINT)}`,
        deepLinkLabel,
      };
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
        (!STABLE_SYMBOLS.has(s.outputSymbol.trim().toUpperCase()) ||
          !STABLE_SYMBOLS.has(s.inputSymbol.trim().toUpperCase())),
    );
    const primarySymRaw = firstVolatileStep
      ? !STABLE_SYMBOLS.has(firstVolatileStep.outputSymbol.trim().toUpperCase())
        ? firstVolatileStep.outputSymbol
        : firstVolatileStep.inputSymbol
      : pool?.baseSymbol ?? "SOL";
    const primarySym = primarySymRaw.includes("/")
      ? primarySymRaw.split("/")[0].trim()
      : primarySymRaw;
    const primaryMint = resolveMintForSymbol(
      primarySym,
      firstVolatileStep &&
        primarySym.toUpperCase() === firstVolatileStep.outputSymbol.trim().toUpperCase()
        ? firstVolatileStep.outputMint
        : firstVolatileStep?.inputMint,
      pool,
      allPools,
    );
    const primaryPoolAddr =
      resolvePoolAddressForSymbol(
        primarySym,
        firstVolatileStep?.poolAddress ?? genUiNode?.poolAddress,
        pool,
        allPools,
      ) ??
      pool?.address ??
      "";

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

    // Prepend Step 1 Solana RPC Safety Gate for primary volatile asset
    if (firstVolatileStep) {
      const auditLink = buildStepDeepLink(
        "solana-audit",
        primaryMint,
        primaryPoolAddr,
      );
      ssotSteps.push({
        id: "step_1_audit",
        stepNumber: nextNum++,
        protocol: "solana-audit",
        actionKind: "audit",
        titleVi: `Kiểm toán an toàn on-chain ${primarySym}`,
        titleEn: `On-Chain Safety Audit (${primarySym})`,
        subtitleVi:
          "Xác minh 6 tiêu chí Solana RPC: Mint/Freeze, Token-2022, Top-10, thanh khoản & trượt giá thực Jupiter",
        subtitleEn:
          "6-criteria Solana RPC check: Mint/Freeze, Token-2022, Top-10 concentration, liquidity & live Jupiter impact",
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: primaryMint,
        outputSymbol: primarySym,
        amountUsd: totalCapUsd,
        ...(capKey ? { amountFormula: capKey } : {}),
        ...(primaryPoolAddr ? { poolAddress: primaryPoolAddr } : {}),
        slippageBps: 50,
        ...auditLink,
      });
    }

    for (const rawStep of spec.executionSteps) {
      const evStep = evalById.get(rawStep.id);
      const inSym = rawStep.inputSymbol.trim() || "USDC";
      const outSym =
        rawStep.outputSymbol.trim() ||
        (rawStep.action === "hold" ? inSym : primarySym);
      const lpBaseSym =
        rawStep.action === "lp"
          ? outSym.includes("/")
            ? outSym.split("/")[0].trim()
            : /\blp\b/i.test(outSym) && !STABLE_SYMBOLS.has(inSym.toUpperCase())
              ? inSym
              : outSym
          : outSym;
      const inMint = resolveMintForSymbol(inSym, rawStep.inputMint, pool, allPools);
      const outMint = resolveMintForSymbol(lpBaseSym, rawStep.outputMint, pool, allPools);
      const secondaryInputSymbol =
        rawStep.secondaryInputSymbol?.trim() ||
        (rawStep.action === "lp" && !STABLE_SYMBOLS.has(inSym.toUpperCase())
          ? outSym.includes("/")
            ? outSym.split("/")[1]?.trim() || "USDC"
            : "USDC"
          : undefined);
      const secondaryInputMint = secondaryInputSymbol
        ? resolveMintForSymbol(
            secondaryInputSymbol,
            rawStep.secondaryInputMint,
            pool,
            allPools,
          )
        : undefined;
      const stepPoolAddr = resolvePoolAddressForSymbol(
        lpBaseSym,
        rawStep.poolAddress,
        pool,
        allPools,
      );

      const actionKind: ExecutionStepActionKind =
        rawStep.protocol === "reserve" || rawStep.action === "hold"
          ? "hold"
          : rawStep.action === "lp"
            ? "lp-deposit"
            : rawStep.action === "borrow"
              ? "kamino-collateral"
              : rawStep.action === "stake"
                ? "stake"
                : outMint === USDC_MINT && inMint !== USDC_MINT
                  ? "sell"
                  : "buy";

      let feedsLpStepId = rawStep.feedsLpStepId;
      if (
        !feedsLpStepId &&
        rawStep.action === "swap" &&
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
      );
      const fallbackSubtitleVi =
        actionKind === "hold"
          ? `Giữ nguyên ${outSym} làm đệm thanh khoản phòng thủ (không hoán đổi)`
          : actionKind === "lp-deposit"
            ? `Nạp thanh khoản 2 tài sản ${lpBaseSym} + ${secondaryInputSymbol ?? "USDC"} theo đúng khung giá V3`
            : `Đồng bộ trực tiếp theo thanh trượt Micro-App`;
      const fallbackSubtitleEn =
        actionKind === "hold"
          ? `Hold ${outSym} as defensive cash buffer (no swap required)`
          : actionKind === "lp-deposit"
            ? `Deposit 2-asset ${lpBaseSym} + ${secondaryInputSymbol ?? "USDC"} liquidity at exact V3 bounds`
            : `Live-synced directly from Micro-App sliders`;

      ssotSteps.push({
        id: rawStep.id,
        stepNumber: nextNum++,
        protocol: rawStep.protocol,
        actionKind,
        ...(feedsLpStepId ? { feedsLpStepId } : {}),
        ...(rawStep.fundedByPriorSell ? { fundedByPriorSell: true } : {}),
        ...(rawStep.fundingSource ? { fundingSource: rawStep.fundingSource } : {}),
        ...(rawStep.dependsOnStepId ? { dependsOnStepId: rawStep.dependsOnStepId } : {}),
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
        titleVi: rawStep.title,
        titleEn: rawStep.title,
        subtitleVi: rawStep.subtitle || fallbackSubtitleVi,
        subtitleEn: rawStep.subtitle || fallbackSubtitleEn,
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

    const flowTitle = genUiNode?.title || spec.badge || `Quy trình ${primarySym}`;
    return {
      titleVi: flowTitle,
      titleEn: flowTitle,
      ...(genUiNode?.id ? { sourceGenUiNodeId: genUiNode.id } : {}),
      baseSymbol: primarySym,
      baseMint: primaryMint,
      poolAddress: primaryPoolAddr,
      steps: ssotSteps,
    };
  }

  let baseSymbol = pool?.baseSymbol ?? "SOL";
  let baseMint = pool?.baseMint ?? SOL_MINT;
  let poolAddress = pool?.address ?? genUiNode?.poolAddress ?? "";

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

  const explicitKaminoPrompt =
    /\bkamino\b|\bmarginfi\b|\bdrift\b|\bborrow\b|vay\s|health\s*factor|\bltv\b/i.test(
      signalText,
    ) ||
    hasVar("equityUsd") ||
    hasVar("borrowUsd") ||
    hasVar("leverage");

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

  const isKaminoStrategy =
    !isWalletSurgery &&
    !hasBalancedMultiPoolVars &&
    !isJitoStrategy &&
    (explicitKaminoPrompt || /đòn\s*bẩy|\bleverage\b/i.test(signalText));

  const isRwaGoldStrategy =
    !isWalletSurgery &&
    !hasBalancedMultiPoolVars &&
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
  const auditMint = isWalletSurgery ? PAXG_SOLANA_MINT : baseMint;
  const auditSymbol = isWalletSurgery ? "PAXG" : baseSymbol;
  const auditCapitalUsd = isWalletSurgery
    ? evalInScope("shiftUsd", scope, defaultCapitalUsd)
    : defaultCapitalUsd;
  const auditLink = buildStepDeepLink("solana-audit", auditMint, poolAddress);
  steps.push({
    id: "step_1_audit",
    stepNumber: 1,
    protocol: "solana-audit",
    actionKind: "audit",
    titleVi: `Kiểm toán an toàn on-chain ${auditSymbol}`,
    titleEn: `On-Chain Safety Audit (${auditSymbol})`,
    subtitleVi:
      "Xác minh 6 tiêu chí Solana RPC: Mint/Freeze, Token-2022, Top-10, thanh khoản & trượt giá thực Jupiter",
    subtitleEn:
      "6-criteria Solana RPC check: Mint/Freeze, Token-2022, Top-10 concentration, liquidity & live Jupiter impact",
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
    ...(poolAddress && auditMint === baseMint ? { poolAddress } : {}),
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
    const jitoLink = buildStepDeepLink("jito", JITOSOL_SOLANA_MINT, poolAddress);
    titleVi = "Luồng Liquid Staking · JitoSOL";
    titleEn = "Jito Liquid Staking Flow · JitoSOL";

    steps.push({
      id: "step_2_jito_stake",
      stepNumber: 2,
      protocol: "jito",
      actionKind: "stake",
      titleVi: "Swap / Stake USDC → JitoSOL qua Jito Stake Pool",
      titleEn: "Swap / Stake USDC → JitoSOL via Jito Stake Pool",
      subtitleVi:
        "Xác minh Jito Stake Pool trên Solana Mainnet và mô phỏng tuyến đổi USDC → JitoSOL",
      subtitleEn:
        "Verify Jito Stake Pool Mainnet program and simulate live USDC → JitoSOL conversion",
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: JITOSOL_SOLANA_MINT,
      outputSymbol: "JitoSOL",
      amountUsd: defaultCapitalUsd,
      ...(capitalVar ? { amountFormula: capitalVar } : {}),
      ...(poolAddress ? { poolAddress } : {}),
      slippageBps: 50,
      ...jitoLink,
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
        titleVi: `Mua tài sản thế chấp ${collateralSym} qua Jupiter v6`,
        titleEn: `Acquire ${collateralSym} Collateral via Jupiter v6`,
        subtitleVi: `Mô phỏng swap USDC → ${collateralSym} trên Solana Mainnet cho phần vốn thế chấp`,
        subtitleEn: `Simulate Mainnet USDC → ${collateralSym} swap for lending collateral`,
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
        titleVi: `Thế chấp ${collateralSym} & vay USDC trên Kamino Lend`,
        titleEn: `Collateralize ${collateralSym} & Borrow USDC on Kamino Lend`,
        subtitleVi: `Xác minh program KLend trên Mainnet cho lệnh thế chấp ${collateralSym} → vay USDC (ngưỡng thanh lý 80%)`,
        subtitleEn: `Verify Kamino KLend Mainnet program for ${collateralSym} collateral → USDC borrow (80% liq. threshold)`,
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
      /(\d{1,2})\s*%\s*(?:vàng\s*)?(?:paxg|gold|vàng)/i,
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
        titleVi: `Mua Spot ${baseSymbol} qua Jupiter v6`,
        titleEn: `Swap Spot ${baseSymbol} via Jupiter v6`,
        subtitleVi: `Nhánh giữ Spot USDC → ${baseSymbol} đồng bộ theo thanh trượt tỷ trọng`,
        subtitleEn: `Spot USDC → ${baseSymbol} leg synced to Micro-App weight sliders`,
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
        titleVi: `Đổi phần ${baseSymbol} chuẩn bị nạp LP V3`,
        titleEn: `Swap ${baseSymbol} Base Leg for V3 LP`,
        subtitleVi: `Đổi đúng lượng ${baseSymbol} theo tỷ lệ V3 [Pa, Pb]; phần USDC còn lại ghép cặp vào LP`,
        subtitleEn: `Acquire exact V3 ${baseSymbol} leg for [Pa, Pb]; keep paired USDC for LP deposit`,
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
        titleVi: `Mở vị thế CLMM LP ${baseSymbol}/USDC trên ${lpProtoDisplay.label}`,
        titleEn: `Open ${baseSymbol}/USDC CLMM LP on ${lpProtoDisplay.label}`,
        subtitleVi: `Xác minh pool on-chain và nạp cặp ${baseSymbol} + USDC theo tỷ lệ V3`,
        subtitleEn: `Verify pool on-chain and deposit paired ${baseSymbol} + USDC at exact V3 ratio`,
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
        titleVi: `Đổi phần ${baseSymbol} chuẩn bị nạp LP (tỷ lệ V3)`,
        titleEn: `Swap ${baseSymbol} Base Leg for LP (Exact V3 Split)`,
        subtitleVi: `Đổi đúng tỷ lệ ${baseSymbol} theo biên độ [Pa, Pb] trên Jupiter v6 (giữ lại phần USDC ghép cặp)`,
        subtitleEn: `Acquire exact V3 ${baseSymbol} share for [Pa, Pb] on Jupiter v6 (keep paired USDC)`,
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
        titleVi: `Nạp thanh khoản tập trung trên ${lpProtoDisplay.label}`,
        titleEn: `Deposit Concentrated Liquidity on ${lpProtoDisplay.label}`,
        subtitleVi: `Xác minh pool on-chain và nạp cặp ${baseSymbol} + USDC theo đúng khung giá V3`,
        subtitleEn: `Verify pool on-chain and deposit ${baseSymbol} + USDC at exact V3 price bounds`,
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
      titleVi: `Lệnh Swap USDC → ${baseSymbol} trên Jupiter v6`,
      titleEn: `Swap USDC → ${baseSymbol} on Jupiter v6`,
      subtitleVi: hasVar("deployedUsd")
        ? "Chỉ khớp đúng phần vốn đã giải ngân theo bậc DCA (giữ nguyên phần USDC dự phòng)"
        : "Chạy xác minh Solana Mainnet (Slot, CU, CPI, nhật ký BPF) và khớp lệnh",
      subtitleEn: hasVar("deployedUsd")
        ? "Deploy strictly the filled DCA tranche (preserving dry-powder USDC reserve)"
        : "Verify on Solana Mainnet (Slot, CU, CPI & BPF logs) and execute",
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
    baseSymbol,
    baseMint,
    poolAddress,
    steps,
  };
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
  syncedFromGenUi: boolean;
  active: boolean;
} {
  const spec = linkedGenUiNode?.genUiApp;
  if (!spec) {
    const active = step.actionKind === "audit" ? true : step.amountUsd >= 1;
    return {
      amountUsd: step.amountUsd,
      ...(step.rangePct !== undefined ? { rangePct: step.rangePct } : {}),
      ...(step.lowerRangePct !== undefined ? { lowerRangePct: step.lowerRangePct } : {}),
      ...(step.upperRangePct !== undefined ? { upperRangePct: step.upperRangePct } : {}),
      ...(step.tokenAmountUi !== undefined ? { tokenAmountUi: step.tokenAmountUi } : {}),
      ...(step.tokenAmountUnit ? { tokenAmountUnit: step.tokenAmountUnit } : {}),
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

  if (step.collateralAmountFormula) {
    const res = evaluateSafeFormula(step.collateralAmountFormula, scope);
    if (res.ok && Number.isFinite(res.value)) {
      collateralAmountUsd = res.value >= 0 ? Math.round(res.value * 100) / 100 : 0;
      syncedFromGenUi = true;
    }
  }

  if (step.conditionFormula) {
    const res = evaluateSafeFormula(step.conditionFormula, scope);
    if (res.ok && Number.isFinite(res.value)) {
      conditionPassed = res.value > 0;
      syncedFromGenUi = true;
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
      : conditionPassed && amountUsd >= 1;

  return {
    amountUsd,
    ...(rangePct !== undefined ? { rangePct } : {}),
    ...(lowerRangePct !== undefined ? { lowerRangePct } : {}),
    ...(upperRangePct !== undefined ? { upperRangePct } : {}),
    ...(tokenAmountUi !== undefined ? { tokenAmountUi } : {}),
    ...(step.tokenAmountUnit ? { tokenAmountUnit: step.tokenAmountUnit } : {}),
    ...(collateralAmountUsd !== undefined ? { collateralAmountUsd } : {}),
    ...(step.collateralSymbol ? { collateralSymbol: step.collateralSymbol } : {}),
    syncedFromGenUi,
    active,
  };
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
    if (step.actionKind === "sell") continue;
    if (step.fundedByPriorSell) continue;
    if (step.feedsLpStepId) continue; // Already counted in full inside the paired LP step
    if (
      step.fundingSource === "prior-step" ||
      step.fundingSource === "borrowed" ||
      step.fundingSource === "lp-prep"
    ) {
      continue; // Funded from an earlier step's output or borrowed Kamino debt
    }
    if (step.protocol === "kamino" && step.inputMint !== USDC_MINT) continue; // Collateral already acquired in Step 2
    const alreadyPrepped = executedPrepByLpId.get(step.id) ?? 0;
    total += Math.max(0, amt - alreadyPrepped);
  }
  return Math.round(total * 100) / 100;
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
