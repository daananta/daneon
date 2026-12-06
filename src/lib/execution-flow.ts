import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  evaluateSafeFormula,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import type { ExecutionProtocol } from "@/lib/protocol-simulate";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

export const PAXG_SOLANA_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
export const JITOSOL_SOLANA_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
export const NVDAX_SOLANA_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";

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

export interface ExecutionStepSpec {
  id: string;
  stepNumber: number;
  protocol: ExecutionProtocol;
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
  poolAddress?: string;
  rangePct?: number;
  rangeFormula?: string;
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
  }
}

function buildStepDeepLink(
  protocol: ExecutionProtocol,
  outputMint: string,
  poolAddress?: string,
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
        deepLinkUrl: `https://jup.ag/swap/USDC-${encodeURIComponent(outputMint)}`,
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

function parsePromptRangePct(prompt?: string): number | null {
  if (!prompt) return null;
  const symMatch = prompt.match(/(?:±|\+\/-)\s*(\d{1,2})\s*%/);
  if (symMatch) {
    const v = Number(symMatch[1]);
    if (Number.isFinite(v) && v >= 1 && v <= 95) return v;
  }
  const pairMatch = prompt.match(/(-\d{1,2})\s*%?\s*(?:đến|to|\/|~|-|–)\s*\+?(\d{1,2})\s*%/i);
  if (pairMatch) {
    const v = Math.round((Math.abs(Number(pairMatch[1])) + Math.abs(Number(pairMatch[2]))) / 2);
    if (Number.isFinite(v) && v >= 1 && v <= 95) return v;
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

export function buildExecutionFlowFromGenUi(params: {
  genUiNode?: WhiteboardNodeItem | null;
  pool: SolanaPool | null;
  prompt?: string;
  isVi?: boolean;
}): ExecutionFlowConfig {
  const { genUiNode = null, pool, prompt = "" } = params;
  const spec: GenUiAppSpec | undefined = genUiNode?.genUiApp;
  const signalText =
    `${prompt} ${genUiNode?.title ?? ""} ${spec?.badge ?? ""} ${spec?.subtitle ?? ""}`.toLowerCase();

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

  const rangeVar = pickVar([
    "rangePct",
    "bandPct",
    "clmmRangePct",
    "halfRangePct",
    "lpRangePct",
  ]);
  const defaultRangePct = Math.max(
    1,
    Math.min(
      95,
      Math.round(
        evalInScope(rangeVar, scope, parsePromptRangePct(prompt) ?? 15),
      ),
    ),
  );

  const steps: ExecutionStepSpec[] = [];

  // Step 1: Always On-Chain Pre-Trade 5-Criteria Audit via Solana RPC
  const auditLink = buildStepDeepLink("solana-audit", baseMint, poolAddress);
  steps.push({
    id: "step_1_audit",
    stepNumber: 1,
    protocol: "solana-audit",
    titleVi: `Kiểm toán an toàn on-chain ${baseSymbol}`,
    titleEn: `On-Chain Safety Audit (${baseSymbol})`,
    subtitleVi:
      "Xác minh 6 tiêu chí Solana RPC: Mint/Freeze, Token-2022, Top-10, thanh khoản & trượt giá thực Jupiter",
    subtitleEn:
      "6-criteria Solana RPC check: Mint/Freeze, Token-2022, Top-10 concentration, liquidity & live Jupiter impact",
    inputMint: USDC_MINT,
    inputSymbol: "USDC",
    outputMint: baseMint,
    outputSymbol: baseSymbol,
    amountUsd: defaultCapitalUsd,
    ...(capitalVar ? { amountFormula: capitalVar } : {}),
    ...(poolAddress ? { poolAddress } : {}),
    slippageBps: 50,
    ...auditLink,
  });

  const isKaminoStrategy =
    /\bkamino\b|\bmarginfi\b|\bdrift\b|\bborrow\b|vay\s|đòn\s*bẩy|\bleverage\b|health\s*factor|\bltv\b/i.test(
      signalText,
    ) ||
    hasVar("equityUsd") ||
    hasVar("borrowUsd") ||
    hasVar("leverage");

  const isJitoStrategy =
    /\bjito\b|jitosol|liquid\s*stak/i.test(signalText) ||
    baseSymbol.toUpperCase() === "JITOSOL";

  const isRwaGoldStrategy =
    /\bpaxg\b|vàng|\bgold\b|khiên|\brwa\b|\bbasket\b|rổ\s*phòng\s*thủ/i.test(
      signalText,
    ) ||
    hasVar("goldWeightPct") ||
    hasVar("hedgeAllocPct") ||
    (!rangeVar &&
      (baseSymbol.toUpperCase() === "NVDAX" || baseSymbol.toUpperCase() === "PAXG"));

  const spotWeightVar = pickVar(["spotWeightPct", "spotPct", "spotAllocPct"]);
  const lpWeightVar = pickVar(["lpWeightPct", "lpPct", "lpAllocPct"]);
  const isSpotLpSplit =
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
    !isKaminoStrategy &&
    !isJitoStrategy &&
    !isRwaGoldStrategy &&
    !isSpotLpSplit &&
    (Boolean(rangeVar) ||
      /\bclmm\b|impermanent\s*loss|cung\s+cấp\s+thanh\s+khoản|rải\s+lp|phí\s+lp|\blp\b[^?.!]{0,20}hodl/i.test(
        signalText,
      ));

  let titleVi = `Luồng thực thi ${baseSymbol} · Jupiter v6`;
  let titleEn = `${baseSymbol} Execution Flow · Jupiter v6`;

  if (isKaminoStrategy) {
    const collateralVar =
      pickVar(["collateralUsd", "equityUsd", "capitalUsd", "totalCapital"]) ?? capitalVar;
    const collateralUsd = evalInScope(collateralVar, scope, defaultCapitalUsd);
    const jupLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
    const kaminoLink = buildStepDeepLink("kamino", baseMint, poolAddress);

    titleVi = `Luồng vay & thế chấp ${baseSymbol} · Kamino Lend`;
    titleEn = `${baseSymbol} Collateral & Borrow Flow · Kamino Lend`;

    steps.push(
      {
        id: "step_2_jupiter_collateral",
        stepNumber: 2,
        protocol: "jupiter",
        titleVi: `Mua tài sản thế chấp ${baseSymbol} qua Jupiter v6`,
        titleEn: `Acquire ${baseSymbol} Collateral via Jupiter v6`,
        subtitleVi: `Mô phỏng swap USDC → ${baseSymbol} trên Solana Mainnet cho phần vốn thế chấp`,
        subtitleEn: `Simulate Mainnet USDC → ${baseSymbol} swap for lending collateral`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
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
        titleVi: `Nạp thế chấp & kiểm tra Health Factor trên Kamino`,
        titleEn: `Kamino Lend Collateral & Health Factor Pre-Flight`,
        subtitleVi: `Xác minh program KLend trên Mainnet và kiểm tra rủi ro thanh lý cho vị thế ${baseSymbol}`,
        subtitleEn: `Verify Kamino KLend Mainnet program and pre-flight ${baseSymbol} collateral leg`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: collateralUsd,
        ...(collateralVar ? { amountFormula: collateralVar } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        slippageBps: 50,
        ...kaminoLink,
      },
    );
  } else if (isJitoStrategy) {
    const jitoLink = buildStepDeepLink("jito", JITOSOL_SOLANA_MINT, poolAddress);
    titleVi = `Luồng Liquid Staking · JitoSOL`;
    titleEn = `Jito Liquid Staking Flow · JitoSOL`;

    steps.push({
      id: "step_2_jito_stake",
      stepNumber: 2,
      protocol: "jito",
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
  } else if (isRwaGoldStrategy) {
    const hasBalancedMultiPoolVars =
      hasVar("balLpCapitalUsd") && hasVar("balGoldCapitalUsd");
    const goldWeightVar = pickVar([
      "balGoldWeightPct",
      "goldWeightPct",
      "hedgeAllocPct",
      "paxgWeightPct",
    ]);
    const mainWeightVar = pickVar([
      "balLpWeightPct",
      "nvdaxWeightPct",
      "rwaWeightPct",
      "mainWeightPct",
      "equityWeightPct",
    ]);
    const paxgPctMatch = prompt.match(/(\d{1,2})\s*%\s*(?:vàng\s*)?(?:paxg|gold|vàng)/i);
    const parsedPaxgFrac = paxgPctMatch
      ? Math.max(0.05, Math.min(0.95, Number(paxgPctMatch[1]) / 100))
      : 0.3;
    const parsedMainFrac = Number((1 - parsedPaxgFrac).toFixed(4));

    const mainFormula = hasBalancedMultiPoolVars
      ? "balLpCapitalUsd"
      : capitalVar && mainWeightVar
        ? `${capitalVar} * (${mainWeightVar} / 100)`
        : capitalVar && goldWeightVar
          ? `${capitalVar} * (max(100 - ${goldWeightVar}, 0) / 100)`
          : capitalVar
            ? `${capitalVar} * ${parsedMainFrac}`
            : undefined;
    const paxgFormula = hasBalancedMultiPoolVars
      ? "balGoldCapitalUsd"
      : capitalVar && goldWeightVar
        ? `${capitalVar} * (${goldWeightVar} / 100)`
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

    const isPurePaxgOnly =
      baseMint === PAXG_SOLANA_MINT || baseSymbol.toUpperCase() === "PAXG";

    if (isPurePaxgOnly) {
      // Never create duplicate PAXG + PAXG steps: pair PAXG with SOL growth leg when no other asset is named
      const paxgLink = buildStepDeepLink("jupiter", PAXG_SOLANA_MINT, poolAddress);
      const solLink = buildStepDeepLink("jupiter", SOL_MINT);

      titleVi = "Luồng Vàng PAXG & SOL · Jupiter v6";
      titleEn = "PAXG Gold & SOL Flow · Jupiter v6";

      steps.push(
        {
          id: "step_2_jupiter_paxg_core",
          stepNumber: 2,
          protocol: "jupiter",
          titleVi: "Mua Vàng PAXG qua Jupiter v6",
          titleEn: "Swap USDC → PAXG Gold via Jupiter v6",
          subtitleVi: "Mô phỏng nhánh tài sản vàng tokenized PAXG trên Solana Mainnet",
          subtitleEn: "Simulate tokenized PAXG Gold allocation swap on Solana Mainnet",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: PAXG_SOLANA_MINT,
          outputSymbol: "PAXG",
          amountUsd: mainUsd,
          ...(mainFormula ? { amountFormula: mainFormula } : {}),
          ...(poolAddress ? { poolAddress } : {}),
          slippageBps: 50,
          ...paxgLink,
        },
        {
          id: "step_3_jupiter_sol_complement",
          stepNumber: 3,
          protocol: "jupiter",
          titleVi: "Phân bổ nhánh tăng trưởng SOL qua Jupiter v6",
          titleEn: "Swap USDC → SOL Growth Leg via Jupiter v6",
          subtitleVi: "Kết hợp SOL bổ trợ thanh khoản cạnh tài sản phòng thủ PAXG",
          subtitleEn: "Pair liquid SOL allocation alongside defensive PAXG Gold",
          inputMint: USDC_MINT,
          inputSymbol: "USDC",
          outputMint: SOL_MINT,
          outputSymbol: "SOL",
          amountUsd: paxgUsd,
          ...(paxgFormula ? { amountFormula: paxgFormula } : {}),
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
          titleVi: `Mua ${baseSymbol} qua Jupiter v6`,
          titleEn: `Swap USDC → ${baseSymbol} via Jupiter v6`,
          subtitleVi: `Mô phỏng nhánh tài sản chính ${baseSymbol} trên Solana Mainnet`,
          subtitleEn: `Simulate core ${baseSymbol} allocation swap on Solana Mainnet`,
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
        ? `${capitalVar} * (${spotWeightVar} / 100)`
        : capitalVar && lpWeightVar
          ? `${capitalVar} * (max(100 - ${lpWeightVar}, 0) / 100)`
          : capitalVar
            ? `${capitalVar} * 0.6`
            : undefined;

    const lpFormula = hasVar("lpCapitalUsd")
      ? "lpCapitalUsd"
      : capitalVar && lpWeightVar
        ? `${capitalVar} * (${lpWeightVar} / 100)`
        : capitalVar && spotWeightVar
          ? `${capitalVar} * (max(100 - ${spotWeightVar}, 0) / 100)`
          : capitalVar
            ? `${capitalVar} * 0.4`
            : undefined;

    const spotUsd = evalInScope(spotFormula, scope, roundUsd(defaultCapitalUsd * 0.6, 3_000));
    const lpUsd = evalInScope(lpFormula, scope, roundUsd(defaultCapitalUsd * 0.4, 2_000));
    const jupLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
    const lpLink = buildStepDeepLink(lpProtocol, baseMint, poolAddress);

    titleVi = `Luồng Spot + CLMM LP · ${baseSymbol} (${lpProtoDisplay.label})`;
    titleEn = `Spot + CLMM LP Flow · ${baseSymbol} (${lpProtoDisplay.label})`;

    steps.push(
      {
        id: "step_2_jupiter_spot",
        stepNumber: 2,
        protocol: "jupiter",
        titleVi: `Mua Spot ${baseSymbol} qua Jupiter v6`,
        titleEn: `Swap Spot ${baseSymbol} via Jupiter v6`,
        subtitleVi: `Mô phỏng nhánh giữ Spot USDC → ${baseSymbol} đồng bộ theo thanh trượt tỷ trọng`,
        subtitleEn: `Simulate live Mainnet USDC → ${baseSymbol} Spot leg synced to Micro-App sliders`,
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
        id: "step_3_clmm_lp",
        stepNumber: 3,
        protocol: lpProtocol,
        titleVi: `Mở vị thế CLMM LP ${baseSymbol}/USDC trên ${lpProtoDisplay.label}`,
        titleEn: `Open ${baseSymbol}/USDC CLMM LP on ${lpProtoDisplay.label}`,
        subtitleVi: `Xác minh pool on-chain và tính tỷ lệ nạp cặp V3 trong biên độ ±${defaultRangePct}%`,
        subtitleEn: `Verify pool on-chain and compute exact V3 token deposit split for ±${defaultRangePct}% range`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: lpUsd,
        ...(lpFormula ? { amountFormula: lpFormula } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        rangePct: defaultRangePct,
        ...(rangeVar ? { rangeFormula: rangeVar } : {}),
        slippageBps: 50,
        ...lpLink,
      },
    );
  } else if (isPureClmmLp) {
    const lpProtocol = inferLpProtocol(signalText, pool);
    const lpProtoDisplay = getProtocolDisplay(lpProtocol);
    const explicitBasePrepVar = pickVar([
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
    const prepFormula = useExplicitBase
      ? explicitBasePrepVar
      : capitalVar
        ? `${capitalVar} * 0.5`
        : undefined;
    const prepUsd = useExplicitBase
      ? explicitBaseUsd
      : evalInScope(prepFormula, scope, roundUsd(defaultCapitalUsd * 0.5, 2_500));
    const prepPct =
      defaultCapitalUsd > 0
        ? Math.round((prepUsd / defaultCapitalUsd) * 100)
        : 50;
    const jupLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
    const lpLink = buildStepDeepLink(lpProtocol, baseMint, poolAddress);

    titleVi = `Luồng CLMM LP ${baseSymbol}/USDC · ${lpProtoDisplay.label}`;
    titleEn = `${baseSymbol}/USDC CLMM LP Flow · ${lpProtoDisplay.label}`;

    steps.push(
      {
        id: "step_2_jupiter_prep",
        stepNumber: 2,
        protocol: "jupiter",
        titleVi: `Đổi ${prepPct}% USDC → ${baseSymbol} chuẩn bị nạp LP`,
        titleEn: `Swap ${prepPct}% USDC → ${baseSymbol} for LP Base Leg`,
        subtitleVi: `Đổi đúng phần tài sản cơ sở trên Jupiter v6 (giữ lại phần USDC còn lại để ghép cặp LP)`,
        subtitleEn: `Acquire exact base-asset leg on Jupiter v6 (keep remaining USDC to pair in LP)`,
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
        titleVi: `Nạp thanh khoản tập trung trên ${lpProtoDisplay.label}`,
        titleEn: `Deposit Concentrated Liquidity on ${lpProtoDisplay.label}`,
        subtitleVi: `Xác minh pool on-chain và tính lượng ${baseSymbol} + USDC nạp trong vùng ±${defaultRangePct}%`,
        subtitleEn: `Verify pool on-chain and compute exact ${baseSymbol} + USDC V3 deposit split for ±${defaultRangePct}%`,
        inputMint: USDC_MINT,
        inputSymbol: "USDC",
        outputMint: baseMint,
        outputSymbol: baseSymbol,
        amountUsd: defaultCapitalUsd,
        ...(capitalVar ? { amountFormula: capitalVar } : {}),
        ...(poolAddress ? { poolAddress } : {}),
        rangePct: defaultRangePct,
        ...(rangeVar ? { rangeFormula: rangeVar } : {}),
        slippageBps: 50,
        ...lpLink,
      },
    );
  } else {
    const jupLink = buildStepDeepLink("jupiter", baseMint, poolAddress);
    titleVi = `Luồng mô phỏng giao dịch ${baseSymbol} · Jupiter v6`;
    titleEn = `${baseSymbol} Swap Simulation Flow · Jupiter v6`;

    steps.push({
      id: "step_2_jupiter_swap",
      stepNumber: 2,
      protocol: "jupiter",
      titleVi: `Mô phỏng lệnh Swap USDC → ${baseSymbol} trên Jupiter v6`,
      titleEn: `Simulate USDC → ${baseSymbol} Swap on Jupiter v6`,
      subtitleVi:
        "Chạy simulateTransaction thực trên Solana Mainnet (Slot, CU, CPI, nhật ký BPF — 0 phí gas)",
      subtitleEn:
        "Run real Solana Mainnet simulateTransaction dry-run (Slot, CU, CPI programs & BPF logs — 0 gas)",
      inputMint: USDC_MINT,
      inputSymbol: "USDC",
      outputMint: baseMint,
      outputSymbol: baseSymbol,
      amountUsd: defaultCapitalUsd,
      ...(capitalVar ? { amountFormula: capitalVar } : {}),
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
): { amountUsd: number; rangePct?: number; syncedFromGenUi: boolean } {
  const spec = linkedGenUiNode?.genUiApp;
  if (!spec) {
    return {
      amountUsd: step.amountUsd,
      ...(step.rangePct !== undefined ? { rangePct: step.rangePct } : {}),
      syncedFromGenUi: false,
    };
  }

  const marketCtx = buildGenUiMarketContext(pool);
  const evaluated = evaluateGenUiApp(spec, linkedGenUiNode.genUiValues, marketCtx);
  const scope = evaluated.scope;

  let amountUsd = step.amountUsd;
  let rangePct = step.rangePct;
  let syncedFromGenUi = false;

  if (step.amountFormula) {
    const res = evaluateSafeFormula(step.amountFormula, scope);
    if (res.ok && Number.isFinite(res.value) && res.value >= 0) {
      amountUsd = Math.round(res.value * 100) / 100;
      syncedFromGenUi = true;
    }
  }

  if (step.rangeFormula) {
    const res = evaluateSafeFormula(step.rangeFormula, scope);
    if (res.ok && Number.isFinite(res.value) && res.value > 0) {
      rangePct = Math.round(res.value * 100) / 100;
      syncedFromGenUi = true;
    }
  }

  return {
    amountUsd,
    ...(rangePct !== undefined ? { rangePct } : {}),
    syncedFromGenUi,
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
  const daysText = horizonDays !== null ? (isVi ? ` trong ${horizonDays} ngày` : ` over ${horizonDays}d`) : "";
  const protocols = new Set(flowConfig.steps.map((s) => s.protocol));
  const hasLp =
    protocols.has("orca") || protocols.has("raydium") || protocols.has("meteora");
  const hasPaxg = flowConfig.steps.some((s) => s.outputSymbol.toUpperCase() === "PAXG");
  const hasKamino = protocols.has("kamino");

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
  } else {
    actions.push({
      id: "drill-jito-stake",
      label: isVi ? "+ So sánh JitoSOL Stake" : "+ Compare JitoSOL Stake",
      prompt: isVi
        ? `So sánh dùng ${capText} staking JitoSOL an toàn với chiến lược đòn bẩy hiện tại và dựng quy trình thực thi.`
        : `Compare ${capText} JitoSOL liquid staking against this leveraged setup with a step-by-step execution flow.`,
    });
  }

  return actions.slice(0, 3);
}
