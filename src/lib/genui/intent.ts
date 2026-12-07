import type {
  CustomCalcConfig,
  MultiCompareNodeConfig,
  WhaleCatalystNodeConfig,
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
} from "@/whiteboard/types";
import type {
  DeclarativeNodeSpec,
  ExtractedOverrides,
  GatheredEvidence,
} from "./types";

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function isVietnamesePrompt(prompt: string): boolean {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]|\b(thêm|so sánh|nhánh|vốn|sập|kiểm tra|trượt giá|rổ|vàng|phòng vệ|đổi|mua thẳng|đọ|phân tích|giúp|đồng|rải|lọt khung|nối thêm)\b/i.test(
    prompt
  );
}

export function extractParamOverrides(prompt: string): ExtractedOverrides {
  const overrides: ExtractedOverrides = {};

  const capMatch = prompt.match(
    /\$\s*([\d,]+(?:\.\d+)?)\s*(k)?\b|(?:vốn|capital|size|lệnh|order|đem|có)\s*(?:lên|thành|là|=|:)?\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?\b|\b([\d,]+(?:\.\d+)?)\s*(k)?\s*(?:usd|usdc|dollars?)\b/i
  );
  if (capMatch) {
    const rawStr = (capMatch[1] || capMatch[3] || capMatch[5] || "").replace(/,/g, "");
    const hasK = Boolean(capMatch[2] || capMatch[4] || capMatch[6]);
    const parsed = Number(rawStr) * (hasK ? 1000 : 1);
    if (Number.isFinite(parsed) && parsed >= 50) {
      overrides.capitalUsd = Math.round(Math.min(parsed, 1_000_000));
    }
  }

  const maxLossMatch = prompt.match(
    /(?:không\s*(?:muốn\s*)?lỗ\s*(?:quá|hơn)|lỗ\s*tối\s*đa|ngưỡng\s*lỗ(?:\s*tối\s*đa)?|chịu\s*lỗ\s*(?:tối\s*đa|quá)?|max\s*(?:loss|drawdown)(?:\s*budget)?|loss\s*budget|lose\s*(?:no\s*)?more\s*than)\s*(?:là|<=|<|:|=)?\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?\b/i
  );
  if (maxLossMatch) {
    const rawStr = (maxLossMatch[1] || "").replace(/,/g, "");
    const parsed = Number(rawStr) * (maxLossMatch[2] ? 1000 : 1);
    if (Number.isFinite(parsed) && parsed >= 20) {
      overrides.maxLossUsd = Math.round(Math.min(parsed, 500_000));
    }
  }

  const pubkeyMatch = prompt.match(/\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/);
  if (pubkeyMatch) {
    overrides.walletAddress = pubkeyMatch[1];
  } else if (/\btoly\.sol\b/i.test(prompt)) {
    overrides.walletAddress = "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY";
  } else if (/binance\s*(?:solana\s*)?vault/i.test(prompt)) {
    overrides.walletAddress = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  }

  const rangeMatch = prompt.match(
    /(-\d{1,2})\s*%?\s*(?:đến|to|\/|~|-|–|,)\s*\+?(\d{1,3})\s*%/i
  );
  if (rangeMatch) {
    const minVal = Number(rangeMatch[1]);
    const maxVal = Number(rangeMatch[2]);
    if (Number.isFinite(minVal) && Number.isFinite(maxVal)) {
      overrides.rangeMinPct = clamp(minVal, -75, -1);
      overrides.rangeMaxPct = clamp(maxVal, 1, 150);
    }
  } else {
    const symRangeMatch = prompt.match(/(?:±|\+\/-)\s*(\d{1,2})\s*%/);
    if (symRangeMatch) {
      const pct = Number(symRangeMatch[1]);
      if (Number.isFinite(pct) && pct >= 1) {
        overrides.rangeMinPct = -clamp(pct, 1, 75);
        overrides.rangeMaxPct = clamp(pct, 1, 150);
      }
    }
  }

  const shockMatch = prompt.match(
    /(?:shock|crash|drop|drops|sập|giảm|cú sập|stress)\s*(?:by\s*|lên\s*|xuống\s*|mạnh\s*)?(-?\d{1,2})\s*%/i
  );
  if (shockMatch) {
    const raw = Number(shockMatch[1]);
    if (Number.isFinite(raw)) {
      const signed = raw > 0 ? -raw : raw;
      overrides.shockPct = clamp(signed, -60, 60);
    }
  } else if (!rangeMatch) {
    const standaloneNeg = prompt.match(/(-\d{1,2})\s*%/);
    if (standaloneNeg && /sập|crash|shock|drop|stress|giảm|drawdown/i.test(prompt)) {
      const val = Number(standaloneNeg[1]);
      if (Number.isFinite(val)) {
        overrides.shockPct = clamp(val, -60, 60);
      }
    }
  }

  const hedgeMatch = prompt.match(
    /(?:hedge|shield|phòng vệ|khiên)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%/i
  );
  if (hedgeMatch) {
    const val = Number(hedgeMatch[1]);
    if (Number.isFinite(val)) {
      overrides.hedgeShiftPct = Math.round(clamp(val, 0, 80));
    }
  }

  const goldMatch = prompt.match(
    /(?:gold|paxg|vàng)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%/i
  );
  if (goldMatch) {
    const val = Number(goldMatch[1]);
    if (Number.isFinite(val)) {
      overrides.goldWeightPct = Math.round(clamp(val, 0, 70));
    }
  }

  const usdcMatch = prompt.match(
    /(?:usdc|stable|tiền mặt)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%/i
  );
  if (usdcMatch) {
    const val = Number(usdcMatch[1]);
    if (Number.isFinite(val)) {
      overrides.usdcWeightPct = Math.round(clamp(val, 0, 70));
    }
  }

  const horizonMatch = prompt.match(/\b(\d{1,3})\s*(?:ngày|days?|d)\b/i);
  if (horizonMatch) {
    const val = Number(horizonMatch[1]);
    if (Number.isFinite(val) && val >= 7 && val <= 180) {
      overrides.horizonDays = Math.round(val);
    }
  }

  return overrides;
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

const HEDGE_OR_STABLE_SYMBOLS = new Set(["PAXG", "PYUSD", "USDC", "USDT"]);

function normalizeKnownSymbol(sym: string): string {
  if (/^nvdax$/i.test(sym)) return "NVDAx";
  if (/^aaplx$/i.test(sym)) return "AAPLx";
  if (/^tslax$/i.test(sym)) return "TSLAx";
  if (/^spyx$/i.test(sym)) return "SPYx";
  if (/^cbbtc$/i.test(sym)) return "cbBTC";
  return sym.toUpperCase();
}

/**
 * Extracts an explicit Solana token symbol mentioned in the prompt (e.g. SOL, FIGHT, NVDAx, PAXG, JUP, WIF).
 * When both a primary asset (e.g. NVDAx, SOL) and a hedge/stable (e.g. PAXG, PYUSD) appear,
 * always prioritizes the primary non-hedge asset.
 */
export function extractTargetTokenSymbol(prompt: string): string | null {
  const knownMatches = Array.from(
    prompt.matchAll(
      /\b(NVDAx|AAPLx|TSLAx|SPYx|PAXG|FIGHT|SOL|JUP|WIF|BONK|RAY|RENDER|PYTH|TRUMP|PENGU|FARTCOIN|JTO|ORCA|POPCAT|MEW|BOME|PNUT|KMNO|DRIFT|PYUSD|WETH|cbBTC|WBTC|ZEC|mSOL|jitoSOL|JLP)\b/gi,
    ),
  ).map((m) => normalizeKnownSymbol(m[1]));

  if (knownMatches.length > 0) {
    const primaryNonHedge = knownMatches.find(
      (sym) => !HEDGE_OR_STABLE_SYMBOLS.has(sym.toUpperCase()),
    );
    return primaryNonHedge ?? knownMatches[0];
  }

  const phraseMatch = prompt.match(
    /(?:đồng|token|coin|mã|cặp)\s+\$?([A-Za-z][A-Za-z0-9]{1,10})\b/i
  );
  if (phraseMatch) {
    const candidate = phraseMatch[1];
    if (!KNOWN_STOPWORDS.has(candidate.toUpperCase())) {
      return candidate;
    }
  }

  const dollarTicker = prompt.match(/\$([A-Za-z][A-Za-z0-9]{1,10})\b/);
  if (dollarTicker && !KNOWN_STOPWORDS.has(dollarTicker[1].toUpperCase())) {
    return dollarTicker[1];
  }

  return null;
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

export function resolveNodeCompareConfig(
  spec: DeclarativeNodeSpec,
  prompt: string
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

  const lower = prompt.toLowerCase();
  if (/ai[\s-]?meme|memecoin.*ai|hệ\s*ai|meme\s*hot|memecoin/i.test(lower)) {
    return { preset: "ai-meme", title: spec.title || "Top 3 Memecoin AI Solana" };
  }
  if (/rwa|vàng|gold|paxg|nvdax|cổ\s*phiếu/i.test(lower)) {
    return { preset: "rwa", title: spec.title || "Top 3 RWA & Vàng Solana" };
  }

  const symbols = extractCompareSymbolsFromPrompt(prompt);
  if (symbols.length >= 2) {
    return { symbols, title: spec.title || `So sánh ${symbols.join(" · ")}` };
  }

  return { preset: "top", title: spec.title || "Top 3 Pool Solana Live" };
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
  return /(?:thêm\s+(?:thanh\s*trượt|biến|cột|cảnh\s*báo|biểu\s*đồ|kịch\s*bản|dòng|slider|input)|cập\s*nhật\s*(?:công\s*thức|micro[\s-]?app|bảng\s*tính|thanh\s*trượt)|sửa\s*(?:công\s*thức|micro[\s-]?app|thanh\s*trượt|bảng\s*tính)|chỉnh\s*sửa\s*(?:micro[\s-]?app|công\s*thức)|nâng\s*cấp\s*micro[\s-]?app|đổi\s+(?:tỷ\s*lệ|hiển\s*thị|đơn\s*vị|sang\s*vnd)|add\s+(?:a\s+|an\s+)?(?:slider|input|variable|column|alert|chart|scenario|fee\s+slider|slippage\s+slider)|update\s+(?:the\s+)?(?:formula|micro[\s-]?app|calculator|slider)|edit\s+(?:the\s+)?(?:formula|micro[\s-]?app|calculator)|modify\s+(?:the\s+)?(?:formula|micro[\s-]?app|calculator)|evolve\s+(?:the\s+)?(?:micro[\s-]?app|app|model))/i.test(
    prompt
  );
}

export function isMultiPoolStrategyPrompt(prompt: string): boolean {
  if (isGenUiModificationPrompt(prompt)) return false;
  return /(?:3\s*(?:phương\s*án|chiến\s*lược|option|strateg)|bàn\s*so\s*sánh|tự\s*quét\s*(?:các\s*)?pool|quét\s*(?:các\s*)?pool\s*uy\s*tín|ngân\s*sách\s*chịu\s*lỗ|không\s*(?:muốn\s*)?lỗ\s*(?:quá|hơn)\s*\$?\s*\d|lỗ\s*tối\s*đa\s*\$?\s*\d|max\s*loss\s*(?:budget\s*)?\$?\s*\d|loss\s*budget|scan\s*(?:trusted\s*)?pools|propose\s*3\s*(?:strategies|options))/i.test(
    prompt,
  );
}

export function isWalletSurgeryPrompt(prompt: string): boolean {
  if (isGenUiModificationPrompt(prompt)) return false;
  return /(?:phẫu\s*thuật|tái\s*cân\s*bằng\s*(?:ví|danh\s*mục)|wallet\s*surgery|rebalance\s*(?:my\s*)?wallet|quét\s*toàn\s*bộ\s*(?:token|ví)|danh\s*mục\s*ví|ví\s*solana|ví\s*demo|toly\.sol|binance\s*solana\s*vault|wallet.*portfolio|wallet.*holdings|connected\s*wallet|stress[\s-]?test.*ví|mô\s*phỏng.*ví)/i.test(
    prompt,
  );
}

export function isMultiBranchAllocationPrompt(prompt: string): boolean {
  if (
    isGenUiModificationPrompt(prompt) ||
    isMultiPoolStrategyPrompt(prompt) ||
    isWalletSurgeryPrompt(prompt)
  ) {
    return false;
  }

  // Strip CLMM price-range bounds (e.g. "±15%", "-15% đến +25%", "-12%/+18%") before counting allocation weights
  const withoutRanges = prompt
    .replace(/(?:±|\+\/-)\s*\d+(?:\.\d+)?\s*%?/gi, " ")
    .replace(
      /(?:khung|range|biên|band)?\s*-\s*\d+(?:\.\d+)?\s*%?\s*(?:đến|tới|to|\/|~|-|–)\s*\+?\s*\d+(?:\.\d+)?\s*%/gi,
      " ",
    );

  const allocPcts = withoutRanges.match(/\b\d{1,2}(?:\.\d+)?\s*%/g) ?? [];
  if (allocPcts.length >= 2) {
    return true;
  }

  const hasSplitVerb =
    /\b(?:chia|phân\s*bổ|tỷ\s*trọng|split|allocate|allocation)\b/i.test(prompt);
  if (!hasSplitVerb) return false;

  const hasSpotAndLp =
    /\bspot\b/i.test(prompt) && /\blp\b|thanh\s*khoản|whirlpool|orca|raydium|meteora/i.test(prompt);
  const distinctSymbols = new Set(
    Array.from(
      prompt.matchAll(
        /\b(SOL|USDC|USDT|PAXG|NVDAx|AAPLx|TSLAx|SPYx|JUP|WIF|BONK|RAY|ORCA|JTO|PYTH|WETH|cbBTC|WBTC|jitoSOL|mSOL|RENDER|KMNO|DRIFT|ZEC)\b/gi,
      ),
    ).map((m) => m[1].toUpperCase()),
  );
  // Exclude plain 2-token LP pair notation like "SOL/USDC" unless another asset or Spot+LP split is present
  const nonQuoteCount = Array.from(distinctSymbols).filter((s) => s !== "USDC" && s !== "USDT").length;
  const hasExplicitCashReserve =
    /(?:tiền\s*mặt|giữ\s*(?:lại\s*)?(?:\d+%\s*)?usdc|dự\s*phòng|cash\s*reserve|stable\s*buffer)/i.test(
      prompt,
    );

  return hasSpotAndLp || nonQuoteCount >= 2 || (nonQuoteCount >= 1 && hasExplicitCashReserve);
}

export function hasHistoricalBacktestRequest(prompt: string): boolean {
  if (isGenUiModificationPrompt(prompt)) return false;
  return /(?:backtest\s*(?:lịch\s*sử\s*)?90|lịch\s*sử\s*90\s*ngày|90[\s-]*(?:ngày|d|days?)\s*(?:thật|lịch\s*sử|historical|backtest)|90[\s-]*day[^?.!]{0,40}\bbacktest\b|\bbacktest\b[^?.!]{0,40}90[\s-]*(?:ngày|d|days?)|nến\s*thật\s*90|historical[\s-]?backtest)/i.test(
    prompt,
  );
}

export function isHistoricalBacktestPrompt(prompt: string): boolean {
  if (isGenUiModificationPrompt(prompt) || isMultiBranchAllocationPrompt(prompt)) {
    return false;
  }
  return hasHistoricalBacktestRequest(prompt);
}

export function isQuickVerdictPrompt(prompt: string): boolean {
  if (
    isGenUiModificationPrompt(prompt) ||
    isMultiPoolStrategyPrompt(prompt) ||
    isWalletSurgeryPrompt(prompt) ||
    isMultiBranchAllocationPrompt(prompt) ||
    isUnleveragedLpVsHodlPrompt(prompt)
  ) {
    return false;
  }
  return /(?:vào\s+\$?\s*[\d,]+|vào\s+(?:lệnh|con\s+này|kèo\s+này)|an\s+toàn\s*(?:không|ko|chưa|k\b|\?)|ổn\s*(?:không|ko|chưa|\?)|có\s+nên\s+(?:vào|mua|xuống\s+tiền)|rủi\s+ro\s*(?:không|ko|cao\s+không|\?)|lỗ\s+tối\s+đa|phán\s+quyết(?:\s+nhanh)?|\bis\s+(?:it|this|\$?\s*[\d,]+(?:\.\d+)?k?\b[^?.!]{0,24})\s+safe\b|\bsafe\s+to\s+(?:buy|enter|ape)\b|\bshould\s+i\s+(?:buy|enter)\b|\bmax\s+loss\b|\bverdict\b|\bcheck\s+risk\b)/i.test(
    prompt,
  );
}

export function isUnleveragedLpVsHodlPrompt(prompt: string): boolean {
  if (isGenUiModificationPrompt(prompt) || isMultiBranchAllocationPrompt(prompt)) {
    return false;
  }
  const hasLeverageOrBorrow =
    /vay\s|borrow|đòn\s*bẩy|leverage|kamino|marginfi|\bdrift\b|thanh\s*lý|liquidation|chi\s*tiêu|sinh\s*hoạt|living\s*expense|\bltv\b|health\s*factor/i.test(
      prompt,
    );
  if (hasLeverageOrBorrow) return false;
  return /\b(clmm|impermanent\s*loss|il)\b|phí\s*lp|cung\s+cấp\s+thanh\s+khoản|rải\s+lp|\blp\b[^?.!]{0,60}\bhodl\b|\bhodl\b[^?.!]{0,60}\blp\b/i.test(
    prompt,
  );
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
    const hasInvalidAddrChars = /[^1-9A-HJ-NP-Za-km-z]/.test(candidateToken);
    const looksLikeMalformedIdentifier =
      /(?:not_?a_?valid|invalid|fake|bad).*(?:mint|addr|address|wallet|token|pool)/i.test(
        candidateToken,
      ) ||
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
  if (
    isMultiPoolStrategyPrompt(trimmed) ||
    isWalletSurgeryPrompt(trimmed) ||
    isMultiBranchAllocationPrompt(trimmed) ||
    isHistoricalBacktestPrompt(trimmed) ||
    isQuickVerdictPrompt(trimmed) ||
    isUnleveragedLpVsHodlPrompt(trimmed) ||
    isGenUiModificationPrompt(trimmed) ||
    hasValidSolanaPubkey ||
    hasValidSolDomain ||
    extractTargetTokenSymbol(trimmed) !== null ||
    extractCompareSymbolsFromPrompt(trimmed).length > 0 ||
    /\$\s*\d/.test(trimmed) ||
    /\d\s*%/.test(trimmed) ||
    /\b\d+k\b/i.test(trimmed) ||
    SOLANA_DOMAIN_SIGNAL_RE.test(trimmed)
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
  if (isGenUiModificationPrompt(lower) || isQuickVerdictPrompt(lower)) {
    return "genui-app";
  }
  if (
    hasActiveGenUi &&
    /(?:thanh\s*trượt|công\s*thức|micro[\s-]?app|\bslider\b|\bformula\b)/i.test(lower)
  ) {
    return "genui-app";
  }
  if (
    /danh mục ví|ví solana|wallet.*portfolio|wallet.*holdings|kamino|marginfi|\bdrift\b|vay\s|borrow|đòn bẩy|leverage|thanh lý|liquidation|chi tiêu|sinh hoạt|living\s*expense|rút.*tháng|cashflow|dòng tiền|health\s*factor|\bltv\b|\bvnd\b|\bdca\b|rải lệnh|chia lệnh|bắt đáy|ladder|tranche|take[\s-]?profit|chốt lời|\btp1\b|moonbag|micro[\s-]?app/i.test(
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
  if (/sập|crash|shock|stress|phòng vệ|hedge|shield|domino|lỗ bao nhiêu/i.test(lower)) {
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
