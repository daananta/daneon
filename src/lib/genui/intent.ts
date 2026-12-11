import type {
  CustomCalcConfig,
  MultiCompareNodeConfig,
  WhaleCatalystNodeConfig,
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
} from "@/whiteboard/types";
import {
  extractPromptSymbols,
  extractVenueAwareTargetTokenSymbol,
  hasExplicitNoLeverageSignal,
  isCrossAssetSpotVsLpPrompt,
  isPureUnleveragedClmmLp,
  isUnleveragedStableSupplyPrompt,
  parsePromptParameters,
  projectLegacyOverrides,
  resolveIntentWithMarketPrices,
  resolvePromptParametersWithPrices,
  stripNegatedLeverageAndLiqCues,
  type AllocationLegSpec,
  type DenominationKind,
  type DetectedDeFiAction,
  type DetectedProtocol,
  type ExtractedProtocolStep,
  type ParsedPromptParameters,
  type PriceRangeSpec,
  type PromptIntentContext,
  type PromptIntentFlags,
  type RequestedOutputs,
  type ResolvedCapital,
  type ShockRangeSpec,
  type StrategyIntentKind,
  type TypedAmount,
} from "./prompt-parser";
import type {
  DeclarativeNodeSpec,
  ExtractedOverrides,
  GatheredEvidence,
} from "./types";

export type {
  AllocationLegSpec,
  DenominationKind,
  DetectedDeFiAction,
  DetectedProtocol,
  ExtractedProtocolStep,
  ParsedPromptParameters,
  PriceRangeSpec,
  PromptIntentContext,
  PromptIntentFlags,
  RequestedOutputs,
  ResolvedCapital,
  ShockRangeSpec,
  StrategyIntentKind,
  TypedAmount,
};
export {
  extractPromptSymbols,
  extractVenueAwareTargetTokenSymbol,
  isCrossAssetSpotVsLpPrompt,
  isPureUnleveragedClmmLp,
  parsePromptParameters,
  projectLegacyOverrides,
  resolveIntentWithMarketPrices,
  resolvePromptParametersWithPrices,
};

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function hasVietnameseDiacritics(prompt: string): boolean {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
    prompt
  );
}

export function isVietnamesePrompt(prompt: string): boolean {
  return (
    hasVietnameseDiacritics(prompt) ||
    /\b(thêm|so sánh|nhánh|vốn|sập|kiểm tra|trượt giá|rổ|vàng|phòng vệ|đổi|mua thẳng|đọ|phân tích|giúp|đồng|rải|lọt khung|nối thêm)\b/i.test(
      prompt
    )
  );
}

/**
 * Enforces strict UI locale resolution:
 * - When UI locale is `"en"` and the prompt contains NO Vietnamese diacritics, ALWAYS resolve `"en"`.
 * - If the user explicitly types Vietnamese with Vietnamese diacritics even in `"en"` UI, respond `"vi"`.
 * - When UI locale is `"vi"`, respond `"vi"`.
 * - When UI locale is omitted, infer from `isVietnamesePrompt(prompt)`.
 */
export function resolveResponseLocale(
  prompt: string,
  uiLocale?: "vi" | "en",
): "vi" | "en" {
  if (uiLocale === "en") {
    return hasVietnameseDiacritics(prompt) ? "vi" : "en";
  }
  if (uiLocale === "vi") {
    return "vi";
  }
  return isVietnamesePrompt(prompt) ? "vi" : "en";
}

export function extractParamOverrides(
  prompt: string,
  priceBySymbol?: Record<string, number>,
): ExtractedOverrides {
  const parsed = parsePromptParameters(prompt);
  const valued = priceBySymbol
    ? resolvePromptParametersWithPrices(parsed, priceBySymbol)
    : parsed;
  return projectLegacyOverrides(valued);
}

export const KNOWN_STOPWORDS = new Set([
  "USD",
  "USDC",
  "USDT",
  "LP",
  "CLMM",
  "RWA",
  "DEX",
  "TVL",
  "APR",
  "APY",
  "IL",
  "VAR",
  "CVAR",
  "RPC",
  "SPL",
  "AI",
  "UI",
  "DAG",
  "ETF",
  "TWAP",
  "A2UI",
  "GT",
]);

/**
 * Extracts an explicit Solana token symbol mentioned in the prompt (e.g. SOL, FIGHT, NVDAx, PAXG, JUP, WIF).
 * Ignores protocol names used purely as venue targets ("trên Orca", "via Jupiter") and always prioritizes
 * the primary non-hedge asset when both a primary asset and a hedge/stable appear.
 */
export function extractTargetTokenSymbol(prompt: string): string | null {
  return extractVenueAwareTargetTokenSymbol(prompt);
}

export function isRwaTokenSymbol(symbol: string, categories: string[] = []): boolean {
  const upper = symbol.toUpperCase();
  if (
    ["NVDAX", "PAXG", "AAPLX", "TSLAX", "SPYX", "XAUT", "USDY", "ONDO"].includes(upper) ||
    (upper.endsWith("X") &&
      ["NVDA", "AAPL", "TSLA", "SPY", "META", "MSFT", "GOOG", "COIN"].some(
        (p) => upper === `${p}X`
      ))
  ) {
    return true;
  }
  return categories.some((c) => /rwa|stock|tokenized|gold|equity/i.test(c));
}

export function extractCompareSymbolsFromPrompt(prompt: string): string[] {
  const matches = prompt.match(
    /(?:\$[A-Za-z][A-Za-z0-9]{1,10}\b|\b(?:SOL|ETH|WETH|BTC|cbBTC|WBTC|ZEC|JUP|WIF|BONK|RAY|RENDER|PYTH|TRUMP|PENGU|FARTCOIN|JTO|ORCA|POPCAT|MEW|BOME|PNUT|KMNO|DRIFT|NVDAx|AAPLx|TSLAx|SPYx|PAXG|mSOL|jitoSOL|JLP|AI16Z|GOAT|PIPPIN|ZEREBRO|GRIFFAIN|ALCH|ACT)\b)/gi
  );
  if (!matches) return [];
  const dedup = new Set<string>();
  for (const raw of matches) {
    const sym = raw.replace(/^\$+/, "").trim().toUpperCase();
    if (!sym || KNOWN_STOPWORDS.has(sym)) continue;
    dedup.add(sym);
    if (dedup.size >= 4) break;
  }
  return Array.from(dedup);
}

export function isMultiTokenComparePrompt(prompt: string): boolean {
  if (
    isGenUiModificationPrompt(prompt) ||
    isCrossAssetSpotVsLpPrompt(prompt) ||
    isMultiPoolStrategyPrompt(prompt) ||
    isWalletSurgeryPrompt(prompt) ||
    isMultiProtocolChainPrompt(prompt) ||
    isMultiBranchAllocationPrompt(prompt)
  ) {
    return false;
  }
  const compareSyms = extractCompareSymbolsFromPrompt(prompt).filter(
    (s) => !["USDC", "USDT", "PYUSD", "USDY"].includes(s.toUpperCase()),
  );
  if (compareSyms.length < 2) return false;
  const hasCompareCue =
    /(?:so\s*sánh|đọ|\bcompare\b|\bvs\.?\b|\bversus\b)/i.test(prompt);
  if (!hasCompareCue) return false;
  // Never hijack defensive/loss-budget/portfolio/strategy/simulation/multi-protocol prompts
  const hasStrategyOrAllocationCue =
    /\b(?:clmm|whirlpool|dlmm|borrow(?:ing|ed)?|leverage|ltv|lltv|kamino|marginfi|jito|marinade|stake|staking|backtest|dca|ladder|portfolio|allocate|rebalance|hedge|max\s*loss|loss\s*budget|crash|shock|stress|stop[\s-]*loss|take[\s-]*profit|execution\s*steps?|lp)\b|chia\s*vốn|phân\s*bổ|split\s*\$|\d+\s*\/\s*\d+|\$\s*\d|\b\d[\d.,]*\s*(?:k|m)?\s*\$|[-−–+]?\d+(?:\.\d+)?\s*%|\b\d{1,3}\s*(?:ngày|days?|tuần|weeks?|wks?|tháng|months?|năm|years?)(?!\p{L})|lỗ\s*tối\s*đa|không\s*(?:muốn\s*)?(?:lỗ\s*)?(?:quá|vượt\s*quá|hơn)\s*\$|phòng\s*vệ|phòng\s*thủ|bảo\s*vệ|tái\s*cân\s*bằng|kế\s*hoạch|chiến\s*lược|danh\s*mục|sập|gửi\s+(?:usdc|usdt|kamino|lấy\s*lãi)|lấy\s*lãi|cắt\s*lỗ|chốt\s*lời|(?:các\s*)?bước\s*thực\s*thi|giữ\s*nguyên/iu.test(
      prompt,
    );
  return !hasStrategyOrAllocationCue;
}

export function resolveNodeCompareConfig(
  spec: DeclarativeNodeSpec,
  prompt: string,
  isVi: boolean = isVietnamesePrompt(prompt),
): MultiCompareNodeConfig | undefined {
  if (spec.kind !== "multi-compare") return undefined;

  if (spec.compareConfig) {
    const cleanedSymbols = spec.compareConfig.symbols
      ?.map((s) => s.replace(/^\$+/, "").trim().toUpperCase())
      .filter((s) => s.length > 0)
      .slice(0, 4);

    if (cleanedSymbols && cleanedSymbols.length > 0) {
      return {
        symbols: cleanedSymbols,
        ...(spec.compareConfig.preset ? { preset: spec.compareConfig.preset } : {}),
        ...(spec.compareConfig.title ? { title: spec.compareConfig.title } : {}),
      };
    }
    if (spec.compareConfig.preset) {
      return {
        preset: spec.compareConfig.preset,
        ...(spec.compareConfig.title ? { title: spec.compareConfig.title } : {}),
      };
    }
  }

  const symbols = extractCompareSymbolsFromPrompt(prompt);
  if (symbols.length >= 2) {
    return {
      symbols,
      title:
        spec.title ||
        (isVi ? `So sánh ${symbols.join(" · ")}` : `Compare ${symbols.join(" · ")}`),
    };
  }

  const lower = prompt.toLowerCase();
  if (/ai[\s-]?meme|memecoin.*ai|hệ\s*ai|meme\s*hot|memecoin/i.test(lower)) {
    return {
      preset: "ai-meme",
      title: spec.title || (isVi ? "Top 3 Memecoin AI Solana" : "Top 3 Solana AI Memecoins"),
    };
  }
  if (/rwa|vàng|gold|paxg|nvdax|cổ\s*phiếu/i.test(lower)) {
    return {
      preset: "rwa",
      title: spec.title || (isVi ? "Top 3 RWA & Vàng Solana" : "Top 3 Solana RWA & Gold"),
    };
  }

  return {
    preset: "top",
    title: spec.title || (isVi ? "Top 3 Pool Solana Live" : "Top 3 Live Solana Pools"),
  };
}

export function resolveNodeWhaleConfig(
  spec: DeclarativeNodeSpec,
  evidence: GatheredEvidence,
  fallbackPoolAddress: string
): WhaleCatalystNodeConfig | undefined {
  if (spec.kind !== "whale-catalyst") return undefined;
  const pool = evidence.primaryPool;
  const symbol =
    spec.whaleConfig?.symbol?.replace(/^\$+/, "").trim().toUpperCase() ||
    pool?.baseSymbol ||
    undefined;
  const poolAddress =
    spec.whaleConfig?.poolAddress?.trim() ||
    spec.poolAddress ||
    pool?.address ||
    fallbackPoolAddress ||
    undefined;
  const mint = spec.whaleConfig?.mint?.trim() || pool?.baseMint || undefined;

  return {
    ...(symbol ? { symbol } : {}),
    ...(poolAddress ? { poolAddress } : {}),
    ...(mint ? { mint } : {}),
  };
}

export function getTailLeafNode(
  graph: WhiteboardGraphState,
  preferredPoolAddress?: string
): WhiteboardNodeItem | null {
  if (graph.nodes.length === 0) return null;
  const sources = new Set(graph.edges.map((e) => e.source));
  const leaves = graph.nodes.filter((n) => !sources.has(n.id));
  if (preferredPoolAddress) {
    const matchingLeaf = leaves
      .slice()
      .reverse()
      .find((n) => n.poolAddress === preferredPoolAddress);
    if (matchingLeaf) return matchingLeaf;
  }
  return leaves[leaves.length - 1] ?? graph.nodes[graph.nodes.length - 1];
}

export function isGenUiModificationPrompt(prompt: string): boolean {
  return (
    /(?:thêm\s+(?:thanh\s*trượt|biến|cột|chỉ\s*số|ô\s*kpi|kpi|cảnh\s*báo|biểu\s*đồ|kịch\s*bản|dòng|hàng|thẻ|slider|input|metric)|thêm\s+[^.!?;]{1,36}\b(?:vào\s+(?:bảng|hàng|dòng|kpi|thẻ|biểu\s*đồ|widget)|chỉ\s*số|kpi|cột|dòng|thanh\s*trượt)\b|cập\s*nhật\s*(?:công\s*thức|micro[\s-]?app|bảng\s*tính|thanh\s*trượt|chỉ\s*số|kpi|nhãn|tiêu\s*đề)|sửa\s*(?:công\s*thức|micro[\s-]?app|thanh\s*trượt|bảng\s*tính|chỉ\s*số|kpi|nhãn|tiêu\s*đề)|chỉnh\s*sửa\s*(?:micro[\s-]?app|công\s*thức|kpi|bảng|biểu\s*đồ)|nâng\s*cấp\s*micro[\s-]?app|(?:đổi\s*tên|xóa|bỏ|ẩn)\s+(?:cột|dòng|chỉ\s*số|kpi|nhãn|tiêu\s*đề|thanh\s*trượt|cảnh\s*báo|biểu\s*đồ|bảng|thẻ|widget)|đổi\s+(?:tỷ\s*lệ|hiển\s*thị|đơn\s*vị|sang\s*vnd)|(?:add|insert|append|include)\s+(?:a\s+|an\s+|the\s+)?(?:[^.!?;]{0,40}\s+)?(?:slider|input|variable|column|col\b|metric|kpi(?:\s+(?:card|tile|row|grid|item))?|alert|chart|series|scenario(?:\s+row)?|shock\s+row|gauge|breakdown|widget|fee\s+slider|slippage\s+slider)\b|(?:add|insert|append)\s+[^.!?;]{1,40}\b(?:to|into)\s+(?:this|the)\s+(?:kpi|row|table|chart|grid|card|widget|panel|dashboard|model)\b|(?:update|edit|modify|change|rename|relabel|remove|delete|hide|evolve)\s+(?:this\s+|the\s+)?(?:formula|micro[\s-]?app|calculator|slider|metric|kpi(?:\s+(?:card|tile|row|grid))?|column|row|label|title|subtitle|alert|chart|table|gauge|breakdown|widget|unit|app|model)\b)/i.test(
      prompt
    )
  );
}

export function isMultiPoolStrategyPrompt(prompt: string): boolean {
  if (isGenUiModificationPrompt(prompt)) return false;
  return /(?:3\s*(?:phương\s*án|chiến\s*lược|option|strateg)|bàn\s*so\s*sánh|tự\s*quét\s*(?:các\s*)?pool|quét\s*(?:các\s*)?pool\s*uy\s*tín|ngân\s*sách\s*chịu\s*lỗ|không\s*(?:muốn\s*)?lỗ\s*(?:quá|vượt\s*quá|hơn)\s*\$?\s*\d|lỗ\s*(?:tối\s*đa\s*(?:(?:không\s*(?:quá|vượt\s*quá|hơn)|dưới|chỉ|là|<=|<|:|=)\s*)?|không\s*(?:quá|vượt\s*quá|hơn)\s*)\$?\s*\d|max\s*loss\s*(?:(?:budget|under|below|not\s+exceeding|capped\s+at|of|<=|<|:|=)\s*)?\$?\s*\d|loss\s*budget|scan\s*(?:trusted\s*)?pools|propose\s*3\s*(?:strategies|options))/i.test(
    prompt,
  );
}

export function isWalletSurgeryPrompt(prompt: string): boolean {
  if (isGenUiModificationPrompt(prompt)) return false;
  return /(?:phẫu\s*thuật|tái\s*cân\s*bằng\s*(?:ví|danh\s*mục)|wallet\s*surgery|rebalance\s*(?:my\s*)?wallet|(?:audit|check|scan|inspect|analyze|review)\s+(?:my\s+|this\s+|connected\s+)?wallet|wallet\s+(?:audit|check|scan|health|risk|review|rebalance)|kiểm\s*(?:tra|toán)\s*ví|đánh\s*giá\s*ví|quét\s*toàn\s*bộ\s*(?:token|ví)|danh\s*mục\s*ví|ví\s*solana|ví\s*demo|toly\.sol|binance\s*solana\s*vault|wallet.*portfolio|wallet.*holdings|connected\s*wallet|stress[\s-]?test.*ví|mô\s*phỏng.*ví)/i.test(
    prompt,
  );
}

function hasLeverageOrBorrowCue(prompt: string, params: ParsedPromptParameters): boolean {
  // HARD SSOT OVERRIDE: explicit negation ("không đòn bẩy", "no leverage", "unleveraged",
  // "không vay") or pure stablecoin supply ("gửi/supply USDC trên Kamino" without borrow/LTV)
  // ALWAYS wins over protocol keywords like "Kamino".
  if (
    params.explicitNoLeverage === true ||
    hasExplicitNoLeverageSignal(prompt) ||
    isUnleveragedStableSupplyPrompt(prompt)
  ) {
    return false;
  }
  if (
    params.lending !== null ||
    params.protocolSteps.some((s) => s.action === "collateral_borrow")
  ) {
    return true;
  }
  const stripped = stripNegatedLeverageAndLiqCues(prompt);
  if (
    /(?<!\bcho\s+)\bvay\b|\bborrow(?:ing|ed)?\b|đòn\s*bẩy|\bleverage\b|thế\s*chấp|collateral(?:ize)?|thanh\s*lý|liquidation|chi\s*tiêu|sinh\s*hoạt|living\s*expense|\bltv\b|\blltv\b|health\s*factor/i.test(
      stripped,
    )
  ) {
    return true;
  }
  const hasSupplyOnlyStep = params.protocolSteps.some((s) => s.action === "supply");
  if (
    !hasSupplyOnlyStep &&
    /\b(?:kamino|marginfi|drift)\b/i.test(stripped) &&
    !/(?:gửi|nạp|supply|deposit|earn|lend|cho\s*vay|kiếm\s*lãi|vault|savings|tiết\s*kiệm)/i.test(
      stripped,
    )
  ) {
    return true;
  }
  return false;
}

function hasLiquidStakingCue(prompt: string, params: ParsedPromptParameters): boolean {
  return (
    params.staking !== null ||
    params.protocolSteps.some((s) => s.action === "stake") ||
    /\b(?:jitosol|msol|bsol)\b|liquid\s*stak|\bstak(?:e|ing)\b[^?.!]{0,30}(?:jito|marinade|sol)/i.test(
      prompt,
    )
  );
}

function hasClmmLpCue(prompt: string, params: ParsedPromptParameters): boolean {
  return (
    params.lp !== null ||
    params.lpRange !== null ||
    params.protocolSteps.some((s) => s.action === "lp_deposit") ||
    /\b(clmm|impermanent\s*loss|il)\b|phí\s*lp|cung\s+cấp\s+thanh\s+khoản|rải\s+lp|nạp\s+lp|gửi\s+lp|\blp\b[^?.!]{0,60}\bhodl\b|\bhodl\b[^?.!]{0,60}\blp\b/i.test(
      prompt,
    )
  );
}

export function isMultiProtocolChainPrompt(
  prompt: string,
  parsedParams?: ParsedPromptParameters,
): boolean {
  if (
    isGenUiModificationPrompt(prompt) ||
    isMultiPoolStrategyPrompt(prompt) ||
    isWalletSurgeryPrompt(prompt)
  ) {
    return false;
  }

  const params = parsedParams ?? parsePromptParameters(prompt);
  const hasStake = hasLiquidStakingCue(prompt, params);
  const hasBorrow = hasLeverageOrBorrowCue(prompt, params);
  const hasLp = hasClmmLpCue(prompt, params);

  const distinctNonReserveProtocols = new Set(
    params.protocolSteps
      .map((s) => s.protocol)
      .filter((p): p is DetectedProtocol => p !== null && p !== "reserve"),
  );
  const distinctActions = new Set(params.protocolSteps.map((s) => s.action));

  const hasExplicitStepChain =
    /(?:bước\s*1\b[\s\S]{0,400}bước\s*2\b|step\s*1\b[\s\S]{0,400}step\s*2\b|chuỗi\s*\d+\s*bước|nối\s*tiếp|\d+[\s-]*step\s*(?:chain|workflow|pipeline|strategy))/i.test(
      prompt,
    ) ||
    /\b(?:jito|marinade|kamino|marginfi|drift|jupiter|orca|raydium|meteora)\b\s*(?:->|→|=>)\s*(?:\d{1,2}\s*\/\s*\d{1,2}\s+)?(?:jito|marinade|kamino|marginfi|drift|jupiter|orca|raydium|meteora)\b/i.test(
      prompt,
    );

  // Parallel unleveraged multi-branch portfolio splits (e.g. "chia 40% stake SOL qua Jito,
  // 40% nạp LP SOL/USDC, 20% giữ USDC dự phòng") MUST route to multi-branch-allocation,
  // NEVER hijacked into a 100% sequential Jito -> Orca composable chain!
  if (params.allocationLegs.length >= 2 && !hasBorrow && !hasExplicitStepChain) {
    return false;
  }

  // Chained liquid staking + lending/LP, OR lending + explicit multi-protocol LP chain
  if (hasStake && (hasBorrow || hasLp)) return true;
  if (hasBorrow && hasLp && (distinctNonReserveProtocols.size >= 2 || hasExplicitStepChain)) {
    return true;
  }
  if (hasExplicitStepChain && distinctNonReserveProtocols.size >= 2) {
    return true;
  }
  if (
    params.protocolSteps.length >= 3 &&
    distinctNonReserveProtocols.size >= 3 &&
    distinctActions.size >= 3 &&
    params.allocationLegs.length < 2
  ) {
    return true;
  }

  return false;
}

export function isMultiBranchAllocationPrompt(
  prompt: string,
  parsedParams?: ParsedPromptParameters,
): boolean {
  if (
    isGenUiModificationPrompt(prompt) ||
    isMultiPoolStrategyPrompt(prompt) ||
    isWalletSurgeryPrompt(prompt)
  ) {
    return false;
  }

  const params = parsedParams ?? parsePromptParameters(prompt);
  if (
    isMultiProtocolChainPrompt(prompt, params) ||
    hasLeverageOrBorrowCue(prompt, params)
  ) {
    return false;
  }

  // Only count genuine unmasked portfolio-level allocation weights (never APRs, LTVs, LP/shock ranges, or step-swap ratios)
  if (params.allocationLegs.length >= 2) {
    return true;
  }

  const hasSplitVerb =
    /\b(?:chia|phân\s*bổ|tỷ\s*trọng|xây(?:\s*dựng)?\s*(?:danh\s*mục)?|lập\s*danh\s*mục|split|allocate|allocation)\b|\b(?:build|create)\b[^?.!]{0,40}\bportfolio\b/i.test(
      prompt,
    );
  if (!hasSplitVerb) return false;

  const hasSpotAndLp =
    /\bspot\b|\bstak(?:e|ing)\b|\bjito(?:sol)?\b|\bmarinade\b|\bmsol\b/i.test(prompt) &&
    /\blp\b|thanh\s*khoản|whirlpool|orca|raydium|meteora/i.test(prompt);
  const { primarySymbol, secondarySymbols } = extractPromptSymbols(prompt);
  const distinctSymbols = new Set<string>(
    [...(primarySymbol ? [primarySymbol] : []), ...secondarySymbols].map((s) => s.toUpperCase()),
  );
  // Exclude plain 2-token LP pair notation like "SOL/USDC" unless another asset or Spot+LP split is present
  const nonQuoteCount = Array.from(distinctSymbols).filter(
    (s) => s !== "USDC" && s !== "USDT" && s !== "PYUSD",
  ).length;
  const hasExplicitCashReserve =
    /(?:tiền\s*mặt|giữ\s*(?:lại\s*)?(?:\d+%\s*)?usdc|dự\s*phòng|cash\s*reserve|stable\s*buffer)/i.test(
      prompt,
    );

  return hasSpotAndLp || nonQuoteCount >= 2 || (nonQuoteCount >= 1 && hasExplicitCashReserve);
}

export function hasHistoricalBacktestRequest(prompt: string): boolean {
  if (isGenUiModificationPrompt(prompt)) return false;
  return /(?:backtest\s*(?:lịch\s*sử\s*)?90|lịch\s*sử\s*90\s*ngày|90[\s-]*(?:ngày|d|days?)\s*(?:thật|lịch\s*sử|historical|backtest)|90[\s-]*(?:ngày|days?|d)\b[^?.!]{0,40}\bbacktest\b|\bbacktest\b[^?.!]{0,40}90[\s-]*(?:ngày|d|days?)|nến\s*thật\s*90|historical[\s-]?backtest)/i.test(
    prompt,
  );
}

export function isHistoricalBacktestPrompt(
  prompt: string,
  parsedParams?: ParsedPromptParameters,
): boolean {
  const params = parsedParams ?? parsePromptParameters(prompt);
  if (
    isGenUiModificationPrompt(prompt) ||
    isMultiProtocolChainPrompt(prompt, params) ||
    isMultiBranchAllocationPrompt(prompt, params)
  ) {
    return false;
  }
  return hasHistoricalBacktestRequest(prompt);
}

export function isQuickVerdictPrompt(
  prompt: string,
  parsedParams?: ParsedPromptParameters,
): boolean {
  const params = parsedParams ?? parsePromptParameters(prompt);
  if (
    isGenUiModificationPrompt(prompt) ||
    isMultiPoolStrategyPrompt(prompt) ||
    isWalletSurgeryPrompt(prompt) ||
    isMultiProtocolChainPrompt(prompt, params) ||
    isMultiBranchAllocationPrompt(prompt, params) ||
    isCrossAssetSpotVsLpPrompt(prompt, params) ||
    isUnleveragedLpVsHodlPrompt(prompt, params)
  ) {
    return false;
  }
  const hasConditionalTpAndSl =
    !hasLeverageOrBorrowCue(prompt, params) &&
    !hasLiquidStakingCue(prompt, params) &&
    !isDcaLadderPrompt(prompt) &&
    !isPureUnleveragedClmmLp(prompt, params) &&
    /(?:chốt\s*lời|take[\s-]*profit|\btp\b)/i.test(prompt) &&
    /(?:cắt\s*lỗ|stop[\s-]*loss|\bsl\b)/i.test(prompt) &&
    /(?:\b(?:mua|buy|vào|enter|long|spot)\b|\$\s*[\d,]+)/i.test(prompt);

  if (hasConditionalTpAndSl) {
    return true;
  }

  return /(?:vào\s+\$?\s*[\d,]+|vào\s+(?:lệnh|con\s+này|kèo\s+này)|an\s+toàn\s*(?:không|ko|chưa|k\b|\?)|kiểm\s*tra\s+(?:độ\s+)?an\s+toàn|ổn\s*(?:không|ko|chưa|\?)|có\s+nên\s+(?:vào|mua|xuống\s+tiền)|rủi\s+ro\s*(?:không|ko|cao\s+không|\?)|lỗ\s+tối\s+đa|phán\s+quyết(?:\s+nhanh)?|\bis\s+(?:it|this|\$?\s*[\d,]+(?:\.\d+)?k?\b[^?.!]{0,24}|\$?[A-Za-z][A-Za-z0-9]{1,10}(?:\s+(?:token|coin))?)\s+safe\b|\bsafe\s+to\s+(?:buy|enter|ape)\b|\bshould\s+i\s+(?:buy|enter)\b|\bmax\s+loss\b|\bverdict\b|\b(?:check|verify|audit)\s+(?:[A-Za-z0-9$]{2,12}\s+)?(?:safety|risk)\b|\bsafety\s+(?:check|verdict|audit)\b|\b(?:token|coin)\s+safety\b)/i.test(
    prompt,
  );
}

export function isUnleveragedLpVsHodlPrompt(
  prompt: string,
  parsedParams?: ParsedPromptParameters,
): boolean {
  const params = parsedParams ?? parsePromptParameters(prompt);
  if (
    isGenUiModificationPrompt(prompt) ||
    isMultiPoolStrategyPrompt(prompt) ||
    isWalletSurgeryPrompt(prompt) ||
    isMultiProtocolChainPrompt(prompt, params) ||
    isMultiBranchAllocationPrompt(prompt, params) ||
    isCrossAssetSpotVsLpPrompt(prompt, params)
  ) {
    return false;
  }
  if (hasLeverageOrBorrowCue(prompt, params) || hasLiquidStakingCue(prompt, params)) {
    return false;
  }
  if (isPureUnleveragedClmmLp(prompt, params)) {
    return true;
  }
  return /\b(clmm|impermanent\s*loss|il)\b|phí\s*lp|cung\s+cấp\s+thanh\s+khoản|rải\s+lp|\blp\b[^?.!]{0,60}\bhodl\b|\bhodl\b[^?.!]{0,60}\blp\b/i.test(
    prompt,
  );
}

function isDcaLadderPrompt(prompt: string): boolean {
  return /\bdca\b|rải\s*lệnh|chia\s*lệnh|bắt\s*đáy|dip\s*ladder|\bladder\b|\btranche\b|nhiều\s*mức\s*giá|\btp\s*1\b|\btp1\b|chốt\s*lời\s*\d+\s*tầng|chốt\s*lời\s*từng\s*phần|scaled?\s*(?:exit|take[\s-]?profit)|tiered?\s*(?:tp|take[\s-]?profit)|moonbag|bình\s*quân\s*giá/i.test(
    prompt,
  );
}

function hasSafetyVerdictKeyword(prompt: string): boolean {
  return /(?:an\s+toàn\s*(?:không|ko|chưa|k\b|\?)|kiểm\s*tra\s+(?:độ\s+)?an\s+toàn|có\s+nên\s+(?:vào|mua|xuống\s+tiền)|rủi\s+ro\s*(?:không|ko|cao\s+không|\?)|phán\s+quyết(?:\s+nhanh)?|\bsafe\s+to\s+(?:buy|enter|ape)\b|\bis\s+(?:it|this|\$?\s*[\d.,]+k?\b[^?.!]{0,24}|\$?[A-Za-z][A-Za-z0-9]{1,10}(?:\s+(?:token|coin))?)\s+safe\b|\bshould\s+i\s+(?:buy|enter)\b|\bverdict\b|\b(?:check|verify|audit)\s+(?:[A-Za-z0-9$]{2,12}\s+)?(?:safety|risk)\b|\bsafety\s+(?:check|verdict|audit)\b|\b(?:token|coin)\s+safety\b)/i.test(
    prompt,
  );
}

function isLegacyCustomCalcPrompt(prompt: string): boolean {
  return /cần\s*(?:tối\s*thiểu\s*)?bao\s*nhiêu\s*vốn|kiếm\s*\$?\s*[\d,]+.*(?:tháng|month|mo)|target\s+monthly|goal[\s-]?seek|mục\s*tiêu.*(?:tháng|phí)|tiền\s*phí.*tháng|rủi\s*ro\s*văng\s*khung|đu\s*đỉnh|kẹp\s*hàng|gỡ\s*lỗ|về\s*bờ|bag\s*recovery|lệch\s*giá|depeg|chênh\s*lệch\s*(?:nasdaq|tradfi|giá)|tradfi|\barbitrage\b|\barb\b/i.test(
    prompt,
  );
}

/**
 * Canonical single-source-of-truth prompt intent classifier & parameter envelope.
 * Runs pure clause-scoped extraction once, optionally values token principals using live
 * `priceBySymbol`, and returns one unambiguous `StrategyIntentKind` plus structured params.
 */
export function classifyPromptIntent(
  prompt: string,
  currentGraph?: WhiteboardGraphState,
  opts?: {
    locale?: "vi" | "en";
    parsedParams?: ParsedPromptParameters;
    priceBySymbol?: Record<string, number>;
  },
): PromptIntentContext {
  const locale: "vi" | "en" = resolveResponseLocale(prompt, opts?.locale);
  const rawParams = opts?.parsedParams ?? parsePromptParameters(prompt);
  const params = opts?.priceBySymbol
    ? resolvePromptParametersWithPrices(rawParams, opts.priceBySymbol)
    : rawParams;
  const overrides = projectLegacyOverrides(params);
  const { primarySymbol, secondarySymbols } = extractPromptSymbols(prompt);

  const hasActiveGenUi = Boolean(
    currentGraph?.nodes.some((n) => n.kind === "genui-app"),
  );
  const isGenUiEdit = hasActiveGenUi && isGenUiModificationPrompt(prompt);
  const isMultiProtocolChain = isMultiProtocolChainPrompt(prompt, params);
  const hasLeverageOrBorrow = hasLeverageOrBorrowCue(prompt, params);
  const hasLiquidStaking = hasLiquidStakingCue(prompt, params);
  const hasClmmLp = hasClmmLpCue(prompt, params);
  const hasHistoricalBacktest = params.requestedOutputs.historicalBacktest;
  const isCrossAssetSpotVsLp = isCrossAssetSpotVsLpPrompt(prompt, params);
  const isPureClmmLp =
    !isGenUiEdit &&
    !isMultiProtocolChain &&
    !isMultiPoolStrategyPrompt(prompt) &&
    !isWalletSurgeryPrompt(prompt) &&
    !isMultiBranchAllocationPrompt(prompt, params) &&
    !isCrossAssetSpotVsLp &&
    !hasHistoricalBacktest &&
    isPureUnleveragedClmmLp(prompt, params);
  const hasMultiStepExecution =
    isMultiProtocolChain ||
    params.requestedOutputs.executionPipeline ||
    /(?:luồng|nhiều\s*tab|từng\s*bước|mô\s*phỏng\s*giao\s*dịch|thực\s*thi|execution\s*flow|step[\s-]*by[\s-]*step|multi[\s-]*tab|\bpipeline\b|kết\s*nối[^?.!]{0,36}(?:jupiter|orca|raydium|meteora|kamino|jito)|\bjito(?:sol)?\b)/i.test(
      prompt,
    ) ||
    (hasLeverageOrBorrow && /\bkamino\b/i.test(prompt));

  let primaryIntent: StrategyIntentKind = "general-analysis";
  if (isGenUiEdit) {
    primaryIntent = "genui-modification";
  } else if (classifyOutOfScopeOrInvalidPrompt(prompt, false) !== null) {
    primaryIntent = "out-of-scope";
  } else if (isMultiPoolStrategyPrompt(prompt)) {
    primaryIntent = "multi-pool-loss-budget";
  } else if (isWalletSurgeryPrompt(prompt)) {
    primaryIntent = "wallet-surgery";
  } else if (isMultiProtocolChain) {
    primaryIntent = "multi-protocol-chain";
  } else if (isMultiBranchAllocationPrompt(prompt, params)) {
    primaryIntent = "multi-branch-allocation";
  } else if (hasLeverageOrBorrow) {
    primaryIntent = "leveraged-borrow";
  } else if (isHistoricalBacktestPrompt(prompt, params)) {
    primaryIntent = "historical-backtest";
  } else if (isCrossAssetSpotVsLp) {
    primaryIntent = "cross-asset-spot-vs-lp";
  } else if (isUnleveragedLpVsHodlPrompt(prompt, params)) {
    primaryIntent = "unleveraged-clmm-lp";
  } else if (hasSafetyVerdictKeyword(prompt) && isQuickVerdictPrompt(prompt, params)) {
    primaryIntent = "quick-verdict";
  } else if (isDcaLadderPrompt(prompt)) {
    primaryIntent = "dca-ladder";
  } else if (isQuickVerdictPrompt(prompt, params)) {
    primaryIntent = "quick-verdict";
  } else if (isLegacyCustomCalcPrompt(prompt)) {
    primaryIntent = "custom-calc";
  }

  return {
    locale,
    primaryIntent,
    flags: {
      hasLeverageOrBorrow,
      hasLiquidStaking,
      hasClmmLp,
      isPureUnleveragedClmmLp: isPureClmmLp,
      hasMultiStepExecution,
      hasHistoricalBacktest,
      hasExplicitShockTable: params.requestedOutputs.shockTable,
      hasLiquidationRequest: params.requestedOutputs.liquidationPrice,
      isSequentialChain: isMultiProtocolChain,
    },
    primarySymbol,
    secondarySymbols,
    params,
    overrides,
  };
}

export function shouldRouteToGenUiUpdate(
  prompt: string,
  currentGraph: WhiteboardGraphState,
): boolean {
  return (
    currentGraph.nodes.some((n) => n.kind === "genui-app") &&
    isGenUiModificationPrompt(prompt)
  );
}

export type OutOfScopeOrInvalidReason = "evm-address" | "invalid-address" | "off-topic";

const SOLANA_DOMAIN_SIGNAL_RE =
  /(?:^|[\s,.;:!?()[\]{}"'\/\-])(?:solana|crypto|defi|token|coin|memecoin|meme|altcoin|stablecoin|pool|dex|amm|clmm|lp|swap|jupiter|raydium|orca|meteora|kamino|marginfi|drift|jito|phantom|solflare|coingecko|geckoterminal|birdeye|dexscreener|axiom|mint|burn|rug|honeypot|freeze|authority|token-?2022|slippage|liquidity|tvl|volume|vol|apr|apy|yield|fee|fees|ohlcv|candle|chart|backtest|monte\s*carlo|dca|hodl|spot|long|short|perp|leverage|borrow|ltv|liquidation|stop[\s-]?loss|take[\s-]?profit|pnl|roi|drawdown|volatility|sigma|beta|hedge|shield|rwa|gold|stock|stocks|equity|wallet|portfolio|balance|holdings|rebalance|whale|catalyst|spike|verdict|risk|safe|safety|audit|scan|strategy|strategies|option|options|micro[\s-]?app|slider|formula|calculator|vnd|usd|usdc|usdt|btc|eth|sol|market|price|buy|sell|trade|trading|order|capital|profit|loss|crash|shock|pump|dump|moonbag|dip|depeg|arb|arbitrage|compare|branch|fork|reset|workspace|tab|daneon|rsi|holders|tranche|ladder|twap|split|route|routing|x-?ray|nến|biểu\s*đồ|trượt\s*giá|thanh\s*khoản|phí|đòn\s*bẩy|vay|thanh\s*lý|cắt\s*lỗ|chốt\s*lời|phòng\s*vệ|phòng\s*thủ|khiên|vàng|cổ\s*phiếu|ví|danh\s*mục|số\s*dư|tái\s*cân\s*bằng|cá\s*voi|cá\s*mập|phán\s*quyết|rủi\s*ro|an\s*toàn|kiểm\s*tra|quét|chiến\s*lược|phương\s*án|thanh\s*trượt|công\s*thức|bảng\s*tính|thị\s*trường|giá|mua|bán|giao\s*dịch|lệnh|vốn|lỗ|lãi|sập|sốc|bắt\s*đáy|đu\s*đỉnh|về\s*bờ|kẹp\s*hàng|gỡ\s*lỗ|so\s*sánh|nhánh|rải|rổ|đồng|kèo|vào\s+tiền|xuống\s+tiền|dòng\s+tiền|lọt\s+khung|văng\s+khung|chi\s+tiêu|sinh\s+hoạt|tiền\s+mặt|biến\s+động|lệch\s+giá|chênh\s+lệch|lịch\s+sử|đột\s+biến|tích\s+lũy|gom|xả|phẫu\s+thuật|phân\s+tích)(?:$|[\s,.;:!?()[\]{}"'\/\-])/i;

/**
 * Guards the AI chat against EVM 0x addresses, malformed/garbage mint strings,
 * and completely off-topic non-financial chatter so the agent replies politely
 * without spawning unrelated quant tabs or fabricating math audits.
 */
export function classifyOutOfScopeOrInvalidPrompt(
  prompt: string,
  isGenUiEdit = false,
): OutOfScopeOrInvalidReason | null {
  if (isGenUiEdit) return null;
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.startsWith("/")) return null;

  // 1. EVM hex address (0x + 40 hex chars, or truncated 0x hex token) without a valid Solana pubkey/ticker
  const strippedEvm = trimmed.replace(/\b0x[a-fA-F0-9]{10,64}\b/g, " ");
  const hasValidSolanaPubkey = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/.test(strippedEvm);
  const hasValidSolDomain = /\b[a-z0-9-]{2,}\.sol\b/i.test(strippedEvm);
  if (
    /\b0x[a-fA-F0-9]{40}\b/.test(trimmed) &&
    !hasValidSolanaPubkey &&
    !hasValidSolDomain &&
    !extractTargetTokenSymbol(strippedEvm)
  ) {
    return "evm-address";
  }

  // 2. Malformed / invalid mint or wallet address pasted directly or with a short check prefix
  const singleToken = !/\s/.test(trimmed) ? trimmed : null;
  const prefixedCandidate = trimmed.match(
    /^(?:(?:kiểm\s*tra|check|inspect|audit|soi|tìm|phân\s*tích|xem|tra|scan)\s+)?(?:(?:mint|token|coin|pool|địa\s*chỉ|address|ví|wallet)\s*[:=]?\s*)?([^\s]{10,})$/i,
  )?.[1];
  const candidateToken = singleToken ?? prefixedCandidate ?? null;
  if (
    candidateToken &&
    !hasValidSolanaPubkey &&
    !hasValidSolDomain &&
    !/^https?:\/\//i.test(candidateToken) &&
    !extractTargetTokenSymbol(candidateToken)
  ) {
    if (/^0x[a-fA-F0-9]{6,}$/i.test(candidateToken)) {
      return "evm-address";
    }
    const explicitlyMalformed =
      /(?:not_?a_?valid|invalid|fake|bad).*(?:mint|addr|address|wallet|token|pool)/i.test(
        candidateToken,
      );
    const spacedCandidate = candidateToken.replace(/[_-]+/g, " ");
    const isReadableTokenSlug =
      !explicitlyMalformed &&
      /^[A-Za-z0-9_-]+$/.test(candidateToken) &&
      (extractTargetTokenSymbol(spacedCandidate) !== null ||
        extractCompareSymbolsFromPrompt(spacedCandidate).length > 0);
    if (isReadableTokenSlug) {
      return null;
    }
    const hasInvalidAddrChars = /[^1-9A-HJ-NP-Za-km-z]/.test(candidateToken);
    const looksLikeMalformedIdentifier =
      explicitlyMalformed ||
      (candidateToken.length >= 12 &&
        /[0-9_!@#$%^&*+=~`|\\<>?]/.test(candidateToken) &&
        hasInvalidAddrChars) ||
      (singleToken !== null &&
        candidateToken.length >= 16 &&
        /^[A-Za-z0-9_!@#$%^&*.-]+$/.test(candidateToken));
    if (looksLikeMalformedIdentifier) {
      return "invalid-address";
    }
  }

  // 3. Completely off-topic / non-financial chatter (no Solana/DeFi/trading/quant/numeric signals)
  const normalizedForDomain = trimmed.replace(/_/g, " ");
  if (
    isMultiPoolStrategyPrompt(trimmed) ||
    isWalletSurgeryPrompt(trimmed) ||
    isMultiProtocolChainPrompt(trimmed) ||
    isMultiBranchAllocationPrompt(trimmed) ||
    isHistoricalBacktestPrompt(trimmed) ||
    isQuickVerdictPrompt(trimmed) ||
    isCrossAssetSpotVsLpPrompt(trimmed) ||
    isUnleveragedLpVsHodlPrompt(trimmed) ||
    isGenUiModificationPrompt(trimmed) ||
    hasValidSolanaPubkey ||
    hasValidSolDomain ||
    extractTargetTokenSymbol(trimmed) !== null ||
    extractTargetTokenSymbol(normalizedForDomain) !== null ||
    extractCompareSymbolsFromPrompt(trimmed).length > 0 ||
    /\$\s*\d/.test(trimmed) ||
    /\d\s*%/.test(trimmed) ||
    /\b\d+k\b/i.test(trimmed) ||
    SOLANA_DOMAIN_SIGNAL_RE.test(trimmed) ||
    SOLANA_DOMAIN_SIGNAL_RE.test(normalizedForDomain)
  ) {
    return null;
  }

  return "off-topic";
}

export function customCalcTitleForMode(mode: CustomCalcConfig["mode"]): string {
  if (mode === "bag-recovery") return "Bag Recovery vs DCA Solver";
  if (mode === "rwa-weekend-arb") return "RWA TradFi Spread Solver";
  return "LP Goal-Seek Capital Solver";
}

export function inferFollowUpNodeKind(
  lower: string,
  hasActiveGenUi = false,
): Exclude<WhiteboardNodeKind, "new-tab" | "portfolio"> {
  if (
    isGenUiModificationPrompt(lower) ||
    isQuickVerdictPrompt(lower) ||
    isCrossAssetSpotVsLpPrompt(lower)
  ) {
    return "genui-app";
  }
  if (
    hasActiveGenUi &&
    /(?:thanh\s*trượt|công\s*thức|micro[\s-]?app|\bslider\b|\bformula\b)/i.test(lower)
  ) {
    return "genui-app";
  }
  if (
    /danh mục ví|ví solana|wallet.*portfolio|wallet.*holdings|kamino|marginfi|\bdrift\b|\bjito(?:sol)?\b|\bmarinade\b|\bmsol\b|liquid\s*stak|vay\s|borrow|đòn bẩy|leverage|thanh lý|liquidation|chi tiêu|sinh hoạt|living\s*expense|rút.*tháng|cashflow|dòng tiền|health\s*factor|\bltv\b|\bvnd\b|\bdca\b|rải lệnh|chia lệnh|bắt đáy|ladder|tranche|take[\s-]?profit|chốt lời|\btp1\b|moonbag|micro[\s-]?app/i.test(
      lower
    )
  ) {
    return "genui-app";
  }
  if (
    /ví\s*cá\s*voi|cá\s*voi\s*(?:gom|mua|xả|tích\s*lũy)|whale\s*(?:buy|accum|catalyst|flow|tracker|spike)|nến\s*(?:tăng\s*mạnh|vọt|đột\s*biến|spike)|candle\s*spike|catalyst|tin\s*tức.*nến/i.test(
      lower
    )
  ) {
    return "whale-catalyst";
  }
  if (
    isMultiTokenComparePrompt(lower) ||
    /(?:so\s*sánh|compare)\s+.*(?:volume|vol|holders|memecoin|hệ\s*ai|ai[\s-]?meme|biểu\s*đồ|chart|3\s*con|top\s*3|rsi)|(?:3\s*(?:con\s*)?memecoin|ai[\s-]?meme)/i.test(
      lower
    )
  ) {
    return "multi-compare";
  }
  if (
    /cần\s*(?:tối thiểu\s*)?bao nhiêu vốn|kiếm\s*\$?\s*[\d,]+.*(?:tháng|month)|goal[\s-]?seek|rủi ro văng khung|đu đỉnh|kẹp hàng|gỡ lỗ|về bờ|bag recovery|lệch giá|depeg|chênh lệch\s*(?:nasdaq|tradfi)/i.test(
      lower
    )
  ) {
    return "custom-calc";
  }
  if (/sập|crash|shock|stress|drops?|falls?|plunge|tanks?|dumps?|phòng vệ|hedge|shield|domino|lỗ bao nhiêu/i.test(lower)) {
    return "stress-hedge";
  }
  if (/jupiter|trượt giá|slippage|đường đi|route|routing|mua thẳng|split/i.test(lower)) {
    return "jupiter-routing";
  }
  if (/rug|safety|x-ray|xray|token-2022|delegate|cá mập|whale|honeypot|an toàn/i.test(lower)) {
    return "safety-xray";
  }
  if (/rwa|rổ|vàng|paxg|basket|danh mục|portfolio|backtest/i.test(lower)) {
    return "rwa-basket";
  }
  return "clmm-monte-carlo";
}
