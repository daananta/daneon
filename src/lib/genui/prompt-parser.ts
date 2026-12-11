import type { ExtractedOverrides } from "./types";

export type DenominationKind = "usd" | "token" | "vnd";

export type DetectedProtocol =
  | "jito"
  | "marinade"
  | "kamino"
  | "marginfi"
  | "drift"
  | "jupiter"
  | "orca"
  | "raydium"
  | "meteora"
  | "reserve";

export type DetectedDeFiAction =
  | "stake"
  | "collateral_borrow"
  | "repay"
  | "supply"
  | "swap"
  | "lp_deposit"
  | "hold"
  | "audit";

export interface TypedAmount {
  amount: number;
  unit: string;
  denomination: DenominationKind;
  role:
    | "principal"
    | "borrow"
    | "max_loss"
    | "target_income"
    | "monthly_expense"
    | "step_input";
  clauseIndex: number;
}

export interface ResolvedCapital {
  principal: TypedAmount | null;
  resolvedUsd: number | null;
  valuationPriceUsd: number | null;
  explicitBorrowUsd: number | null;
  maxLossUsd: number | null;
}

export interface PriceRangeSpec {
  lowerPct: number;
  upperPct: number;
  symmetric: boolean;
}

export interface ShockRangeSpec {
  minPct: number;
  maxPct: number;
}

export interface ExtractedProtocolStep {
  order: number;
  protocol: DetectedProtocol | null;
  action: DetectedDeFiAction;
  inputSymbol?: string;
  outputSymbol?: string;
  fractionPct?: number;
  aprPct?: number;
  ltvPct?: number;
  range?: PriceRangeSpec;
  clauseText: string;
}

export interface AllocationLegSpec {
  kind: "spot" | "stake" | "lp" | "hedge" | "reserve";
  symbol?: string;
  weightPct: number;
}

export interface RequestedOutputs {
  liquidationPrice: boolean;
  netPnl: boolean;
  shockTable: boolean;
  executionPipeline: boolean;
  expectedStepCount: number | null;
  historicalBacktest: boolean;
}

export interface ParsedPromptParameters {
  capital: ResolvedCapital;
  lpRange: PriceRangeSpec | null;
  lpRangeLowerPct: number | null;
  lpRangeUpperPct: number | null;
  shockRange: ShockRangeSpec | null;
  pointShockPct: number | null;
  stopLossPct: number | null;
  takeProfitPct: number | null;
  horizonDays: number | null;
  staking: {
    protocol: DetectedProtocol | null;
    inputSymbol?: string;
    outputSymbol?: string;
    aprPct?: number;
    fractionPct?: number;
  } | null;
  lending: {
    protocol: DetectedProtocol | null;
    collateralSymbol?: string;
    borrowSymbol?: string;
    ltvPct?: number;
    liquidationLtvPct?: number;
    leverageX?: number;
    borrowAprPct?: number;
    explicitBorrowUsd?: number;
  } | null;
  lp: {
    protocol: "orca" | "raydium" | "meteora" | null;
    pairSymbols?: [string, string];
    borrowSwapToBasePct?: number;
    directFractionPct?: number;
    lpAprPct?: number;
  } | null;
  allocationLegs: AllocationLegSpec[];
  protocolSteps: ExtractedProtocolStep[];
  requestedOutputs: RequestedOutputs;
  explicitNoLeverage?: boolean;
  walletAddress?: string;
  hedgeShiftPct?: number;
  goldWeightPct?: number;
  usdcWeightPct?: number;
}

export type StrategyIntentKind =
  | "out-of-scope"
  | "genui-modification"
  | "multi-pool-loss-budget"
  | "wallet-surgery"
  | "multi-protocol-chain"
  | "multi-branch-allocation"
  | "leveraged-borrow"
  | "historical-backtest"
  | "cross-asset-spot-vs-lp"
  | "unleveraged-clmm-lp"
  | "dca-ladder"
  | "quick-verdict"
  | "custom-calc"
  | "general-analysis";

export interface PromptIntentFlags {
  hasLeverageOrBorrow: boolean;
  hasLiquidStaking: boolean;
  hasClmmLp: boolean;
  isPureUnleveragedClmmLp: boolean;
  hasMultiStepExecution: boolean;
  hasHistoricalBacktest: boolean;
  hasExplicitShockTable: boolean;
  hasLiquidationRequest: boolean;
  isSequentialChain: boolean;
}

export interface PromptIntentContext {
  locale: "vi" | "en";
  primaryIntent: StrategyIntentKind;
  flags: PromptIntentFlags;
  primarySymbol: string | null;
  secondarySymbols: string[];
  params: ParsedPromptParameters;
  overrides: ExtractedOverrides;
}

interface TextClause {
  index: number;
  start: number;
  end: number;
  text: string;
}

const KNOWN_NON_USD_TOKENS_PATTERN =
  "NVDAx|AAPLx|TSLAx|SPYx|GOOGLx|PAXG|FIGHT|SOL|WSOL|jitoSOL|mSOL|bSOL|JUP|WIF|BONK|RAY|RENDER|PYTH|TRUMP|PENGU|FARTCOIN|JTO|ORCA|POPCAT|MEW|BOME|PNUT|KMNO|DRIFT|WETH|ETH|cbBTC|WBTC|BTC|ZEC|JLP|AI16Z|GOAT|PIPPIN|ZEREBRO|GRIFFAIN|ALCH|ACT|ONDO|XAUT";

const HEDGE_OR_STABLE_SYMBOLS = new Set(["PAXG", "PYUSD", "USDC", "USDT", "USDY"]);
const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDY", "USD"]);

export const PARSER_KNOWN_STOPWORDS = new Set([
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
  "LTV",
  "HF",
  "PNL",
  "ROI",
  "VND",
  "SOLANA",
]);

function clampNum(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function normalizeCanonicalSymbol(sym: string): string {
  const clean = sym.replace(/^\$+/, "").trim();
  if (/^nvdax$/i.test(clean)) return "NVDAx";
  if (/^aaplx$/i.test(clean)) return "AAPLx";
  if (/^tslax$/i.test(clean)) return "TSLAx";
  if (/^spyx$/i.test(clean)) return "SPYx";
  if (/^googlx$/i.test(clean)) return "GOOGLx";
  if (/^cbbtc$/i.test(clean)) return "cbBTC";
  if (/^jitosol$/i.test(clean)) return "jitoSOL";
  if (/^msol$/i.test(clean)) return "mSOL";
  if (/^bsol$/i.test(clean)) return "bSOL";
  return clean.toUpperCase();
}

function maskSpan(buf: string[], start: number, end: number): void {
  const s = Math.max(0, start);
  const e = Math.min(buf.length, end);
  for (let i = s; i < e; i += 1) {
    buf[i] = " ";
  }
}

const CHAIN_PROTOCOL_VENUE_TOKEN =
  "(?:jito(?:\\s+stake(?:\\s+pool)?)?|marinade|kamino(?:\\s+lend)?|marginfi|drift|jupiter(?:\\s+v6)?|orca(?:\\s+whirlpool)?|raydium(?:\\s+clmm)?|meteora(?:\\s+dlmm)?)";

const PROTOCOL_CHAIN_SEQUENCE_RE = new RegExp(
  `\\b${CHAIN_PROTOCOL_VENUE_TOKEN}(?:\\s*(?:->|→|=>|\\+|&)\\s*(?:\\d{1,2}\\s*\\/\\s*\\d{1,2}\\s+)?${CHAIN_PROTOCOL_VENUE_TOKEN})+`,
  "gi",
);

const PROTOCOL_ARROW_CHAIN_TEST_RE = new RegExp(
  `\\b${CHAIN_PROTOCOL_VENUE_TOKEN}\\s*(?:->|→|=>)\\s*(?:\\d{1,2}\\s*\\/\\s*\\d{1,2}\\s+)?${CHAIN_PROTOCOL_VENUE_TOKEN}\\b`,
  "i",
);

/**
 * Strips protocol names when used purely as venue prepositional targets
 * (e.g. "trên Orca", "via Jupiter", "on Raydium") or inside shorthand DeFi protocol chains
 * (e.g. "Jito -> Kamino -> 50/50 Jupiter+Orca") so venue names never hijack primary token
 * extraction (e.g. matching "Orca" as the ORCA governance token).
 */
function stripProtocolVenuePhrases(text: string): string {
  return text
    .replace(PROTOCOL_CHAIN_SEQUENCE_RE, " ")
    .replace(
      /^\s*(?:->|→|=>|\+|&)\s*(?:\d{1,2}\s*\/\s*\d{1,2}\s+)?(?:orca(?:\s+whirlpool)?|raydium(?:\s+clmm)?|meteora(?:\s+dlmm)?|kamino(?:\s+lend)?|marginfi|drift|jito(?:\s+stake(?:\s+pool)?)?|jupiter(?:\s+v6)?|marinade)\b/gi,
      " ",
    )
    .replace(
      /\b(?:trên|qua|tại|từ|bằng|on|via|using|through|from)\s+(?:pool\s+)?(?:orca(?:\s+whirlpool)?|raydium(?:\s+clmm)?|meteora(?:\s+dlmm)?|kamino(?:\s+lend)?|marginfi|drift|jito(?:\s+stake(?:\s+pool)?)?|jupiter(?:\s+v6)?|marinade)\b/gi,
      " ",
    )
    .replace(
      /\b(?:orca\s+(?:whirlpool|clmm|lp|pool)|raydium\s+(?:clmm|lp|pool)|meteora\s+(?:dlmm|lp|pool))\b/gi,
      " ",
    );
}

export function extractVenueAwareTargetTokenSymbol(prompt: string): string | null {
  const stripped = stripProtocolVenuePhrases(prompt);
  const tokenRe = new RegExp(
    `\\b(${KNOWN_NON_USD_TOKENS_PATTERN}|PYUSD)\\b`,
    "gi",
  );

  const knownMatches = Array.from(stripped.matchAll(tokenRe)).map((m) =>
    normalizeCanonicalSymbol(m[1]),
  );

  if (knownMatches.length > 0) {
    const primaryNonHedge = knownMatches.find(
      (sym) => !HEDGE_OR_STABLE_SYMBOLS.has(sym.toUpperCase()),
    );
    return primaryNonHedge ?? knownMatches[0];
  }

  const phraseMatch = stripped.match(
    /(?:đồng|token|coin|mã|cặp)\s+\$?([A-Za-z][A-Za-z0-9]{1,10})\b/i,
  );
  if (phraseMatch) {
    const candidate = phraseMatch[1];
    if (!PARSER_KNOWN_STOPWORDS.has(candidate.toUpperCase())) {
      return candidate;
    }
  }

  const dollarTicker = stripped.match(/\$([A-Za-z][A-Za-z0-9]{1,10})\b/);
  if (dollarTicker && !PARSER_KNOWN_STOPWORDS.has(dollarTicker[1].toUpperCase())) {
    return dollarTicker[1];
  }

  return null;
}

export function extractPromptSymbols(prompt: string): {
  primarySymbol: string | null;
  secondarySymbols: string[];
} {
  const primary = extractVenueAwareTargetTokenSymbol(prompt);
  const stripped = stripProtocolVenuePhrases(prompt);
  const allMatches = Array.from(
    stripped.matchAll(new RegExp(`\\b(${KNOWN_NON_USD_TOKENS_PATTERN}|USDC|USDT|PYUSD)\\b`, "gi")),
  ).map((m) => normalizeCanonicalSymbol(m[1]));

  const dedup: string[] = [];
  const seen = new Set<string>();
  if (primary) {
    seen.add(primary.toUpperCase());
  }
  for (const sym of allMatches) {
    const upper = sym.toUpperCase();
    if (seen.has(upper)) continue;
    seen.add(upper);
    dedup.push(sym);
  }
  return {
    primarySymbol: primary,
    secondarySymbols: dedup,
  };
}

/**
 * Pass 1: Segments a prompt into ordered clauses preserving exact character offsets
 * relative to the original prompt string.
 */
function segmentPromptClauses(prompt: string): TextClause[] {
  const splitOffsets = new Set<number>([0, prompt.length]);

  const addMatches = (re: RegExp, useEnd = false) => {
    for (const m of prompt.matchAll(re)) {
      if (m.index === undefined) continue;
      const pos = useEnd ? m.index + m[0].length : m.index;
      if (pos > 0 && pos < prompt.length) {
        splitOffsets.add(pos);
      }
    }
  };

  // Sentence & semicolon/newline delimiters (avoiding decimal numbers like 7.5% or toly.sol)
  addMatches(/(?:[;\n!?]+|\.(?=\s|$))/g, true);

  // Explicit step markers: "Bước 1 ...", "Step 2: ...", ": Bước 1"
  addMatches(/(?:^|[\s,:;\-])(?=(?:bước|step)\s*\d+\b)/gi, true);

  // Sequential transition phrases after comma or inline conjunction
  addMatches(
    /(?:,\s*|\s+)(?=(?:rồi|sau\s*đó|tiếp\s*theo|then|next|after\s*that)\b)/gi,
    true,
  );

  // Arrow-chained DeFi protocol shorthand (e.g. "50% Jito -> Kamino -> 50/50 Jupiter+Orca")
  addMatches(
    /\s*(?=(?:->|→|=>)\s*(?:\d{1,2}\s*\/\s*\d{1,2}\s+)?(?:jito\b(?!sol)|marinade\b|kamino\b|marginfi\b|drift\b|jupiter\b|orca\b|whirlpools?\b|raydium\b|meteora\b|dlmm\b))/gi,
    false,
  );

  // Swap-aggregator + LP-DEX shorthand (e.g. "Jupiter+Orca", "Jupiter + Raydium")
  addMatches(
    /\bjupiter(?:\s+v6)?\b\s*(?=[+&]\s*(?:orca|whirlpool|raydium|meteora|dlmm)\b)/gi,
    true,
  );

  // Comma before sequential DeFi action verbs (for unnumbered comma-chained steps)
  addMatches(
    /,\s*(?=(?:(?:và|and)\s+)?(?:stake|staking|thế\s*chấp|collateral(?:ize)?|deposit\s+collateral|vay\b|borrow\b|dùng\s+\d|use\s+\d|đổi\b|swap\b|convert\b|ghép\s*cặp|nạp\s+lp|rải\s+lp|gửi\s+lp|deposit\s+[^,]{0,24}\blp\b|add\s+lp|open\s+[^,]{0,24}\blp\b|provide\s+liquidity|giữ\s+tiền\s*mặt|hold\s+(?:usdc|cash|stable)))/gi,
    true,
  );

  // Inline "và/and" directly before a new distinct DeFi action verb
  addMatches(
    /\s+(?=(?:và|and)\s+(?:thế\s*chấp|collateral(?:ize)?|vay\b|borrow\b|stake\b|staking\b|nạp\s+lp|rải\s+lp|deposit\s+[^,]{0,24}\blp\b|swap\b|đổi\s+sang))/gi,
    true,
  );

  // Comma before percentage-led parallel allocation leg (e.g. ", 30% gửi LP..., và 20% mua PAXG")
  addMatches(/,\s*(?=(?:(?:và|and)\s+)?\d{1,2}(?:\.\d+)?\s*%)/gi, true);

  // Comma before split-principal / remaining-allocation leg (e.g. ", and keep the other 40% SOL in a ±12% Raydium SOL/USDC LP")
  addMatches(
    /,\s*(?=(?:(?:và|and)\s+)?(?:keep|put|deploy|place|leave|allocate|split|move|transfer|giữ|để|đưa|bỏ|chuyển|còn\s*lại|phần\s*còn\s*lại)\b[^,.;\n]{0,44}(?:\d{1,2}(?:\.\d+)?\s*%|\blp\b|\bclmm\b|\braydium\b|\borca\b|\bmeteora\b|\bspot\b|\bpaxg\b|\busdc\b))/gi,
    true,
  );

  // Output / deliverable clauses starting after punctuation or conjunction
  addMatches(
    /(?:^|[\s,;])(?=(?:(?:và|and)\s+)?(?:tính\s+(?:giá|lợi|rõ|bảng|pnl|lãi)|dựng\s+(?:chuỗi|quy\s*trình|bảng)|calculate\s+|compute\s+|show\s+(?:me\s+)?(?:the\s+)?(?:kamino|liquidation|shock|stress|net\s*pnl)|build\s+(?:a\s+|the\s+)?(?:\d+[\s-]*step|multi[\s-]*step|execution|pipeline)))/gi,
    true,
  );

  const sorted = Array.from(splitOffsets).sort((a, b) => a - b);
  const clauses: TextClause[] = [];

  for (let i = 0; i < sorted.length - 1; i += 1) {
    let start = sorted[i];
    let end = sorted[i + 1];
    while (start < end && /\s/.test(prompt[start])) start += 1;
    while (end > start && /\s/.test(prompt[end - 1])) end -= 1;
    if (end <= start) continue;
    clauses.push({
      index: clauses.length,
      start,
      end,
      text: prompt.slice(start, end),
    });
  }

  if (clauses.length === 0 && prompt.trim().length > 0) {
    return [{ index: 0, start: 0, end: prompt.length, text: prompt }];
  }
  return clauses;
}

function findOwningClause(clauses: TextClause[], offset: number): TextClause {
  for (const c of clauses) {
    if (offset >= c.start && offset < c.end) return c;
  }
  return clauses[clauses.length - 1] ?? { index: 0, start: 0, end: 0, text: "" };
}

function isOutputSummaryClause(text: string): boolean {
  const trimmed = text.trim();
  return /^(?:(?:và|and)\s+)?(?:tính\b|dựng\s+(?:chuỗi|quy\s*trình|bảng)|lập\s+bảng|hiển\s*thị|xuất|xem\s+bảng|calculate\b|compute\b|show\b|display\b|build\s+(?:a\s+|the\s+)?(?:\d+[\s-]*step|multi[\s-]*step|execution|pipeline)|estimate\b)/i.test(
    trimmed,
  );
}

function detectProtocolInText(text: string): DetectedProtocol | null {
  if (/\bjito(?:sol)?\b/i.test(text)) return "jito";
  if (/\bmarinade\b|\bmsol\b/i.test(text)) return "marinade";
  if (/\bkamino\b/i.test(text)) return "kamino";
  if (/\bmarginfi\b/i.test(text)) return "marginfi";
  if (/\bdrift\b/i.test(text)) return "drift";
  if (/\borca\b|\bwhirlpools?\b/i.test(text)) return "orca";
  if (/\braydium\b/i.test(text)) return "raydium";
  if (/\bmeteora\b|\bdlmm\b/i.test(text)) return "meteora";
  if (/\bjupiter\b/i.test(text)) return "jupiter";
  return null;
}

function detectLpProtocolInText(text: string): "orca" | "raydium" | "meteora" | null {
  if (/\bmeteora\b|\bdlmm\b/i.test(text)) return "meteora";
  if (/\braydium\b/i.test(text)) return "raydium";
  if (/\borca\b|\bwhirlpools?\b/i.test(text)) return "orca";
  return null;
}

function detectLendingProtocolInText(text: string): "kamino" | "marginfi" | "drift" | null {
  if (/\bkamino\b/i.test(text)) return "kamino";
  if (/\bmarginfi\b/i.test(text)) return "marginfi";
  if (/\bdrift\b/i.test(text)) return "drift";
  return null;
}

function detectStakingProtocolInText(text: string): "jito" | "marinade" | null {
  if (/\bjito(?:sol)?\b/i.test(text)) return "jito";
  if (/\bmarinade\b|\bmsol\b/i.test(text)) return "marinade";
  return null;
}

function extractExplicitPairSymbols(text: string): [string, string] | null {
  const stripped = stripProtocolVenuePhrases(text);
  const pairRe = /\b([A-Za-z][A-Za-z0-9]{1,10})\s*\/\s*(USDC|USDT|PYUSD|SOL|WSOL|USDY)\b/i;
  const m = stripped.match(pairRe);
  if (!m) return null;
  const base = normalizeCanonicalSymbol(m[1]);
  const quote = normalizeCanonicalSymbol(m[2]);
  if (
    PARSER_KNOWN_STOPWORDS.has(base.toUpperCase()) ||
    base.toUpperCase() === quote.toUpperCase()
  ) {
    return null;
  }
  return [base, quote];
}

function parseNumericAmount(rawStr: string, hasK: boolean): number {
  const trimmed = rawStr.trim();
  let cleaned: string;
  if (!trimmed.includes(",") && /^[1-9]\d{0,2}(?:\.\d{3})+$/.test(trimmed)) {
    cleaned = trimmed.replace(/\./g, "");
  } else {
    cleaned = trimmed.replace(/,/g, "");
  }
  const val = Number(cleaned) * (hasK ? 1_000 : 1);
  return Number.isFinite(val) ? val : NaN;
}

const NEGATED_LIQUIDATION_PHRASE_RE =
  /(?:không\s*(?:bị\s*|có\s*(?:rủi\s*ro\s*)?|lo\s*)?thanh\s*lý|0\s*(?:rủi\s*ro\s*)?thanh\s*lý|\b(?:no|zero|without)\s+liquidation(?:\s+risk)?\b)/gi;

const NEGATED_LEVERAGE_OR_BORROW_PHRASE_RE =
  /(?:\b(?:unleveraged|non[\s-]?leveraged|no\s+(?:leverage|borrow(?:ing)?|debt|margin)|zero\s+(?:leverage|borrow(?:ing)?|debt|margin)|without\s+(?:leverage|borrow(?:ing)?|debt|margin))\b|không\s+(?:dùng\s+|có\s+|sử\s*dụng\s*)?(?:đòn\s*bẩy|vay(?:\s*mượn)?|nợ|margin)|(?<![\d.,])0\s*(?:x\s*)?(?:đòn\s*bẩy|leverage)\b)/gi;

const POSITIVE_BORROW_OR_LTV_CUE_RE =
  /thế\s*chấp|collateral(?:ize)?|(?<!\bcho\s+)\bvay\b|\bborrow(?:ing|ed)?\b|\bltv\b|\blltv\b|đòn\s*bẩy|\bleverage\b|\bmultiply\b|lặp\s*vòng|\bloop(?:ing)?\b|(?:kamino|marginfi|drift)\s+[2-9](?:\.\d+)?x\b|\b[2-9](?:\.\d+)?x\s*(?:multiply|loop|long|short|kamino|marginfi|drift)\b/i;

/**
 * Single Source of Truth (SSOT) helper: detects explicit negation of leverage/borrowing
 * (e.g. "không đòn bẩy", "no leverage", "unleveraged", "không vay") which MUST always
 * override lending protocol name mentions like "Kamino".
 */
export function hasExplicitNoLeverageSignal(prompt: string): boolean {
  NEGATED_LEVERAGE_OR_BORROW_PHRASE_RE.lastIndex = 0;
  return NEGATED_LEVERAGE_OR_BORROW_PHRASE_RE.test(prompt);
}

/**
 * Strips both negated leverage/borrow phrases and negated liquidation phrases
 * before scanning for positive borrow/leverage cues.
 */
export function stripNegatedLeverageAndLiqCues(text: string): string {
  return text
    .replace(NEGATED_LEVERAGE_OR_BORROW_PHRASE_RE, " ")
    .replace(NEGATED_LIQUIDATION_PHRASE_RE, " ");
}

/**
 * Detects pure stablecoin supply/deposit intent (e.g. "gửi USDC trên Kamino",
 * "supply USDC on Kamino") without any positive borrow/LTV/leverage cue.
 */
export function isUnleveragedStableSupplyPrompt(prompt: string): boolean {
  const stripped = stripNegatedLeverageAndLiqCues(prompt);
  if (POSITIVE_BORROW_OR_LTV_CUE_RE.test(stripped)) {
    return false;
  }
  const hasSupplyVerb =
    /(?:gửi|nạp|supply|deposit|earn|lend|cho\s*vay|kiếm\s*lãi|vault|savings|tiết\s*kiệm)/i.test(
      stripped,
    );
  const hasStableCoin = /\b(?:usdc|usdt|pyusd|usdy|usds)\b|stable(?:coin)?/i.test(
    stripped,
  );
  return hasSupplyVerb && hasStableCoin;
}

/**
 * Pure two-pass clause-scoped semantic parser with non-overlapping span masking.
 * Never fabricates USD values for token-denominated principals (e.g. "100 SOL" stays
 * `denomination: "token"` with `resolvedUsd: null` until valued with live market prices).
 */
export function parsePromptParameters(prompt: string): ParsedPromptParameters {
  const clauses = segmentPromptClauses(prompt);
  const maskedBuf = prompt.split("");

  // ── Wallet Address Extraction ─────────────────────────────────────────
  let walletAddress: string | undefined;
  const pubkeyMatch = prompt.match(/\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/);
  if (pubkeyMatch) {
    walletAddress = pubkeyMatch[1];
  } else if (/\btoly\.sol\b/i.test(prompt)) {
    walletAddress = "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY";
  } else if (/binance\s*(?:solana\s*)?vault/i.test(prompt)) {
    walletAddress = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  }

  // ── Pass 0: Stop-Loss / Take-Profit % Extraction (mask BEFORE Pass 1/3h/4!) ─
  let stopLossPct: number | null = null;
  const stopLossRe =
    /(?:(?:cắt\s*lỗ|dừng\s*lỗ|stop[\s-]*loss|\bsl\b)\s*(?:ở|tại|mức|là|=|:|at|of)?\s*-?\s*(\d{1,2}(?:\.\d+)?)\s*%|(?<!\d)-?\s*(\d{1,2}(?:\.\d+)?)\s*%\s*(?:cắt\s*lỗ|dừng\s*lỗ|stop[\s-]*loss|\bsl\b))/gi;
  for (const m of maskedBuf.join("").matchAll(stopLossRe)) {
    if (m.index === undefined) continue;
    const rawVal = Number(m[1] ?? m[2]);
    if (!Number.isFinite(rawVal)) continue;
    const absVal = Math.abs(rawVal);
    if (absVal >= 1 && absVal <= 95) {
      if (stopLossPct === null) stopLossPct = clampNum(absVal, 1, 95);
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  let takeProfitPct: number | null = null;
  const takeProfitRe =
    /(?:(?:chốt\s*lời|chốt\s*lãi|take[\s-]*profit|\btp\b)\s*(?:ở|tại|mức|là|=|:|at|of)?\s*\+?\s*(\d{1,3}(?:\.\d+)?)\s*%|(?<!\d)\+?\s*(\d{1,3}(?:\.\d+)?)\s*%\s*(?:chốt\s*lời|chốt\s*lãi|take[\s-]*profit|\btp\b))/gi;
  for (const m of maskedBuf.join("").matchAll(takeProfitRe)) {
    if (m.index === undefined) continue;
    const rawVal = Number(m[1] ?? m[2]);
    if (!Number.isFinite(rawVal)) continue;
    if (rawVal >= 1 && rawVal <= 200) {
      if (takeProfitPct === null) takeProfitPct = clampNum(rawVal, 1, 200);
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  // ── Pass 1: Range Spans (CLMM LP Range vs Shock-Table Sweep Bounds) ───
  interface RangeCandidate {
    start: number;
    end: number;
    minVal: number;
    maxVal: number;
    symmetric: boolean;
    clauseIndex: number;
    shockScore: number;
    lpScore: number;
  }

  const rangeCandidates: RangeCandidate[] = [];

  const scoreRangeSpan = (
    start: number,
    end: number,
    symmetric: boolean,
  ): { clauseIndex: number; shockScore: number; lpScore: number } => {
    const clause = findOwningClause(clauses, start);
    const prefixStart = Math.max(clause.start, start - 60);
    const suffixEnd = Math.min(clause.end, end + 36);
    const rawLocalPrefix = prompt.slice(prefixStart, start);
    // Scope prefix to the segment after any prior '%' range so an earlier LP clause cannot bleed into a following shock range
    const lastPctIdx = rawLocalPrefix.lastIndexOf("%");
    const localPrefix =
      lastPctIdx >= 0 ? rawLocalPrefix.slice(lastPctIdx + 1) : rawLocalPrefix;
    const rawLocalSuffix = prompt.slice(end, suffixEnd);
    // Stop suffix scan before a new conjunction introducing a subsequent range (e.g. "with shock table -50% to +180%")
    const localSuffix = rawLocalSuffix.split(
      /\b(?:with|and|plus|kèm|cùng|và)\b|(?=-\d{1,2}\s*%)/i,
    )[0] ?? "";
    const localWindow = `${localPrefix} ${localSuffix}`;

    let shockScore = 0;
    let lpScore = 0;

    if (
      /bảng\s*sốc|ma\s*trận\s*sốc|sốc\s*giá|biến\s*động\s*giá|kịch\s*bản\s*(?:sốc|giá)|shock\s*(?:table|matrix|range|sweep|scenarios?|grid)|price\s*shock|stress\s*(?:table|matrix|test|range|scenarios?)|sensitivity\s*(?:table|matrix)|\bsweep\b/i.test(
        localPrefix,
      )
    ) {
      shockScore += 5;
    } else if (
      /bảng\s*sốc|ma\s*trận\s*sốc|sốc\s*giá|shock\s*(?:table|matrix|range|sweep)|stress\s*(?:table|matrix|test)/i.test(
        localWindow,
      )
    ) {
      shockScore += 4;
    } else if (/\bsốc\b|\bshock\b|\bstress\b/i.test(localWindow)) {
      shockScore += 2;
    }

    if (
      /khung(?:\s*giá)?|bất\s*đối\s*xứng|asymmetric|biên(?:\s*giá|\s*độ)?|khoảng(?:\s*giá)?|price\s*range|lp\s*range|clmm\s*range|\brange\b|\bband\b|\bbounds?\b/i.test(
        localPrefix,
      )
    ) {
      lpScore += 5;
    } else if (
      /\blp\b|\bclmm\b|whirlpool|\borca\b|\braydium\b|\bmeteora\b|\bdlmm\b|thanh\s*khoản|liquidity/i.test(
        localPrefix,
      )
    ) {
      lpScore += 3;
    } else if (
      /khung|bất\s*đối\s*xứng|asymmetric|biên|khoảng|\brange\b|\bband\b|\bbounds?\b/i.test(
        localWindow,
      )
    ) {
      lpScore += 3;
    }

    if (
      /\blp\b|\bclmm\b|whirlpool|\borca\b|\braydium\b|\bmeteora\b|thanh\s*khoản|liquidity|impermanent\s*loss/i.test(
        clause.text,
      )
    ) {
      lpScore += 2;
    }

    if (symmetric) {
      // ±X% notation in DeFi prompts overwhelmingly specifies symmetric CLMM LP range
      lpScore += 3;
    }

    return { clauseIndex: clause.index, shockScore, lpScore };
  };

  // 1a. Asymmetric ranges: "-30% đến +40%", "-12% to +24%", "-15%/+25%", "-12%, +24%"
  // Run on SL/TP-masked buffer so "-18% ... +40%" from SL/TP is NEVER misread as a range!
  const maskedAfterSlTp = maskedBuf.join("");
  const asymRangeRe =
    /(-\d{1,2}(?:\.\d+)?)\s*%?\s*(?:(?:đến|tới|to|\/|~|-|–|→|->)\s*\+?(\d{1,3}(?:\.\d+)?)|,\s*\+(\d{1,3}(?:\.\d+)?))\s*%/gi;
  for (const m of maskedAfterSlTp.matchAll(asymRangeRe)) {
    if (m.index === undefined) continue;
    const minVal = Number(m[1]);
    const maxVal = Number(m[2] ?? m[3]);
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) continue;
    const start = m.index;
    const end = start + m[0].length;
    const scores = scoreRangeSpan(start, end, false);
    rangeCandidates.push({
      start,
      end,
      minVal,
      maxVal,
      symmetric: false,
      ...scores,
    });
  }

  // 1b. Symmetric ranges: "±15%", "+/-15%"
  const symRangeRe = /(?:±|\+\/-)\s*(\d{1,2}(?:\.\d+)?)\s*%/gi;
  for (const m of maskedAfterSlTp.matchAll(symRangeRe)) {
    if (m.index === undefined) continue;
    const pct = Number(m[1]);
    if (!Number.isFinite(pct) || pct < 1) continue;
    const start = m.index;
    const end = start + m[0].length;
    const scores = scoreRangeSpan(start, end, true);
    rangeCandidates.push({
      start,
      end,
      minVal: -pct,
      maxVal: pct,
      symmetric: true,
      ...scores,
    });
  }

  let lpRange: PriceRangeSpec | null = null;
  let bestLpScore = -1;
  let shockRange: ShockRangeSpec | null = null;
  let bestShockScore = -1;
  const lpRangeByClause = new Map<number, PriceRangeSpec>();
  const promptHasExplicitLpCue =
    /\b(?:clmm|whirlpool|dlmm|impermanent\s*loss)\b|pool\s*lp|lp\s*pool|cung\s*cấp\s*thanh\s*khoản|provide\s+liquidity|(?:nạp|rải|gửi|add|open|deposit)\s+[^.!?;]{0,24}\blp\b/i.test(
      prompt,
    );

  for (const cand of rangeCandidates) {
    if (cand.shockScore > cand.lpScore && cand.shockScore >= 2) {
      maskSpan(maskedBuf, cand.start, cand.end);
      if (cand.shockScore > bestShockScore) {
        bestShockScore = cand.shockScore;
        shockRange = {
          minPct: clampNum(cand.minVal, -90, -1),
          maxPct: clampNum(cand.maxVal, 1, 300),
        };
      }
    } else if (cand.lpScore > 0 || promptHasExplicitLpCue) {
      maskSpan(maskedBuf, cand.start, cand.end);
      const spec: PriceRangeSpec = {
        lowerPct: clampNum(Math.abs(cand.minVal), 1, 75),
        upperPct: clampNum(Math.abs(cand.maxVal), 1, 150),
        symmetric: cand.symmetric,
      };
      lpRangeByClause.set(cand.clauseIndex, spec);
      if (cand.lpScore > bestLpScore) {
        bestLpScore = cand.lpScore;
        lpRange = spec;
      }
    }
  }

  // 1c. Explicit separate lower/upper bound phrasing ("biên dưới 12%, biên trên 20%", "lower bound -12% upper bound +20%")
  if (lpRange === null) {
    const afterRangeMask = maskedBuf.join("");
    const explicitLowMatch = afterRangeMask.match(
      /(?:biên(?:\s*độ)?\s*dưới|cận\s*dưới|ngưỡng\s*dưới|lower(?:\s*bound|\s*range)?|min\s*range)\s*(?:là|ở|=|:)?\s*-?(\d{1,2}(?:\.\d+)?)\s*%/i,
    );
    const explicitHighMatch = afterRangeMask.match(
      /(?:biên(?:\s*độ)?\s*trên|cận\s*trên|ngưỡng\s*trên|upper(?:\s*bound|\s*range)?|max\s*range)\s*(?:là|ở|=|:)?\s*\+?(\d{1,3}(?:\.\d+)?)\s*%/i,
    );
    if (
      explicitLowMatch &&
      explicitHighMatch &&
      explicitLowMatch.index !== undefined &&
      explicitHighMatch.index !== undefined
    ) {
      const lowVal = Number(explicitLowMatch[1]);
      const highVal = Number(explicitHighMatch[1]);
      if (Number.isFinite(lowVal) && Number.isFinite(highVal) && lowVal >= 1 && highVal >= 1) {
        const lowerPct = clampNum(lowVal, 1, 75);
        const upperPct = clampNum(highVal, 1, 150);
        lpRange = {
          lowerPct,
          upperPct,
          symmetric: Math.abs(lowerPct - upperPct) < 0.01,
        };
        const lowClause = findOwningClause(clauses, explicitLowMatch.index);
        lpRangeByClause.set(lowClause.index, lpRange);
        maskSpan(
          maskedBuf,
          explicitLowMatch.index,
          explicitLowMatch.index + explicitLowMatch[0].length,
        );
        maskSpan(
          maskedBuf,
          explicitHighMatch.index,
          explicitHighMatch.index + explicitHighMatch[0].length,
        );
      }
    }
  }

  // 1d. Dual-endpoint explicit shock scenarios ("sập -35% hoặc tăng +50%", "drops -35% or rallies +50%", "giảm -30% hoặc đi ngang 0%")
  if (shockRange === null) {
    const afterLpMask = maskedBuf.join("");
    const crashVsRallyRe =
      /(?:sập|giảm|rớt|drops?|falls?|crashes?|down)\s*(?:mạnh\s*|xuống\s*|by\s*)?(-?\d{1,2}(?:\.\d+)?)\s*%[^.;!?\n]{0,36}?(?:hoặc|hay|or|và|and|đến|tới|to)\s*(?:tăng|bật|pump|rall(?:y|ies)|rises?|up)\s*(?:mạnh\s*|lên\s*|by\s*)?\+?(\d{1,3}(?:\.\d+)?)\s*%/gi;
    for (const m of afterLpMask.matchAll(crashVsRallyRe)) {
      if (m.index === undefined) continue;
      const minAbs = Math.abs(Number(m[1]));
      const maxAbs = Math.abs(Number(m[2]));
      if (Number.isFinite(minAbs) && Number.isFinite(maxAbs) && minAbs >= 1 && maxAbs >= 1) {
        shockRange = {
          minPct: clampNum(-minAbs, -90, -1),
          maxPct: clampNum(maxAbs, 1, 300),
        };
        maskSpan(maskedBuf, m.index, m.index + m[0].length);
        break;
      }
    }
  }
  if (shockRange === null) {
    const afterLpMask = maskedBuf.join("");
    const crashVsFlatRe =
      /(?:sập|giảm|rớt|drops?|falls?|crashes?|down)\s*(?:mạnh\s*|xuống\s*|by\s*)?(-?\d{1,2}(?:\.\d+)?)\s*%[^.;!?\n]{0,36}?(?:hoặc|hay|or)\s*(?:đi\s*ngang|sideways|flat|không\s*đổi)\s*(?:ở\s*)?0(?:\.0+)?\s*%/gi;
    for (const m of afterLpMask.matchAll(crashVsFlatRe)) {
      if (m.index === undefined) continue;
      const minAbs = Math.abs(Number(m[1]));
      if (Number.isFinite(minAbs) && minAbs >= 1) {
        shockRange = {
          minPct: clampNum(-minAbs, -90, -1),
          maxPct: 0,
        };
        maskSpan(maskedBuf, m.index, m.index + m[0].length);
        break;
      }
    }
  }

  // ── Pass 2: Typed Quantities (USD vs Token vs VND, Principal vs Borrow vs MaxLoss) ─
  const qtyBuf = maskedBuf.slice();
  const typedAmounts: Array<TypedAmount & { offset: number }> = [];

  // 2a. Max-loss budget
  const maxLossRe =
    /(?:không\s*(?:muốn\s*)?lỗ\s*(?:quá|vượt\s*quá|hơn)|lỗ\s*(?:tối\s*đa\s*(?:không\s*(?:quá|vượt\s*quá|hơn)|dưới|chỉ)?|không\s*(?:quá|vượt\s*quá|hơn))|ngưỡng\s*lỗ(?:\s*tối\s*đa)?|chịu\s*lỗ\s*(?:tối\s*đa|quá|không\s*quá)?|rủi\s*ro\s*tối\s*đa|max\s*(?:loss|drawdown)(?:\s*budget)?|loss\s*budget|lose\s*(?:no\s*)?more\s*than)\s*(?:là|<=|<|:|=|of|at|under|below|not\s+exceeding|capped\s+at)?\s*\$?\s*(\d+(?:[.,]\d+)*)\s*(k)?(?:\s*(?:\$|(?:usd|usdc|dollars?|đô)(?!\p{L})))?/giu;
  let maxLossUsd: number | null = null;
  for (const m of qtyBuf.join("").matchAll(maxLossRe)) {
    if (m.index === undefined) continue;
    const parsed = parseNumericAmount(m[1] || "", Boolean(m[2]));
    if (Number.isFinite(parsed) && parsed >= 20) {
      const clamped = Math.round(Math.min(parsed, 500_000));
      if (maxLossUsd === null) maxLossUsd = clamped;
      const clause = findOwningClause(clauses, m.index);
      typedAmounts.push({
        amount: clamped,
        unit: "USD",
        denomination: "usd",
        role: "max_loss",
        clauseIndex: clause.index,
        offset: m.index,
      });
      maskSpan(qtyBuf, m.index, m.index + m[0].length);
    }
  }

  // 2b. Monthly income target / VND monthly expenses (mask so they don't hijack principal)
  const targetIncomeRe =
    /(?:kiếm|earn|target|mục\s*tiêu)\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?\s*(?:usd|usdc)?\s*(?:\/tháng|\/mo|mỗi\s*tháng|per\s*month|monthly)/gi;
  for (const m of qtyBuf.join("").matchAll(targetIncomeRe)) {
    if (m.index === undefined) continue;
    const parsed = parseNumericAmount(m[1] || "", Boolean(m[2]));
    if (Number.isFinite(parsed) && parsed > 0) {
      const clause = findOwningClause(clauses, m.index);
      typedAmounts.push({
        amount: Math.round(parsed),
        unit: "USD",
        denomination: "usd",
        role: "target_income",
        clauseIndex: clause.index,
        offset: m.index,
      });
      maskSpan(qtyBuf, m.index, m.index + m[0].length);
    }
  }

  const vndRe = /\b([\d,]+(?:\.\d+)?)\s*(triệu|tr|m)?\s*(?:đồng|vnd)\b/gi;
  for (const m of qtyBuf.join("").matchAll(vndRe)) {
    if (m.index === undefined) continue;
    const raw = parseNumericAmount(m[1] || "", false);
    if (Number.isFinite(raw) && raw > 0) {
      const multiplier = m[2] ? 1_000_000 : 1;
      const clause = findOwningClause(clauses, m.index);
      typedAmounts.push({
        amount: Math.round(raw * multiplier),
        unit: "VND",
        denomination: "vnd",
        role: /chi\s*tiêu|sinh\s*hoạt|rút|tháng|month|expense/i.test(clause.text)
          ? "monthly_expense"
          : "principal",
        clauseIndex: clause.index,
        offset: m.index,
      });
      maskSpan(qtyBuf, m.index, m.index + m[0].length);
    }
  }

  // 2c. Explicit USD / stablecoin quantities FIRST ("$6,193", "$1.500", "1500$", "5k$", "500 đô", "$25 BONK", "$4,000 USDC")
  // Mask ALL currency-prefixed/suffixed amounts BEFORE scanning for token-denominated quantities so "$6,193 jitoSOL"
  // can NEVER have its post-comma "193 jitoSOL" misparsed as 193 tokens!
  const explicitUsdRe =
    /(?:\$\s*(\d+(?:[.,]\d+)*)\s*(k|m)?(?!\p{L})(?:\s*(usd|usdc|usdt|pyusd|dollars?|đô)(?!\p{L}))?|(?<![\d.,$])(\d+(?:[.,]\d+)*)\s*(k|m)?\s*\$(?!\p{L})|(?<![\d.,$])(\d+(?:[.,]\d+)*)\s*(k|m)?\s*(usd|usdc|usdt|pyusd|dollars?|đô)(?!\p{L}))/giu;
  for (const m of qtyBuf.join("").matchAll(explicitUsdRe)) {
    if (m.index === undefined) continue;
    const rawStr = m[1] || m[4] || m[6] || "";
    const suffix = (m[2] || m[5] || m[7] || "").toLowerCase();
    const unitRaw = (m[3] || m[8] || "USD").toUpperCase();
    const baseNum = parseNumericAmount(rawStr, false);
    const parsed =
      baseNum * (suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1);
    if (!Number.isFinite(parsed) || parsed < 1) continue;

    const matchStart = m.index;
    const matchEnd = m.index + m[0].length;
    const clause = findOwningClause(clauses, matchStart);
    const prefix = prompt.slice(Math.max(clause.start, matchStart - 40), matchStart);

    // Skip reference spot/entry/TP/SL target prices (e.g. "đu đỉnh giá $220", "TP ở $250", "SL ở $120", "close at $130")
    if (
      /(?:giá(?:\s*(?:mục\s*tiêu|chốt\s*lời|chốt\s*lãi|cắt\s*lỗ|dừng\s*lỗ|thanh\s*lý|vào|mua|bán|hiện\s*tại))?|entry(?:\s*price)?|mua\s*ở|bán\s*ở|đóng\s*cửa|close|ref|price|target(?:\s*price)?|mục\s*tiêu|\btp\d*\b|\bsl\b|take[\s-]*profit|stop[\s-]*loss|chốt\s*lời|chốt\s*lãi|cắt\s*lỗ|dừng\s*lỗ|liq(?:uidation)?\s*price|giá\s*thanh\s*lý|chạm|hits?|reaches?)\s*(?:ở|tại|mức|at|to|=|:|là)?\s*$/i.test(
        prefix,
      )
    ) {
      maskSpan(qtyBuf, matchStart, matchEnd);
      continue;
    }

    const isBorrowRole =
      /(?:(?<!\bcho\s+)vay(?:\s*thêm)?|borrow(?:\s*extra|\s*additional)?|mượn|nợ|debt|loan)\s*(?:khoảng|tầm|thêm|lên|là|=|:)?\s*$/i.test(
        prefix,
      );
    const clamped = Math.round(Math.min(parsed, 1_000_000));
    typedAmounts.push({
      amount: clamped,
      unit: unitRaw.startsWith("DOLLAR") || unitRaw === "ĐÔ" ? "USD" : unitRaw,
      denomination: "usd",
      role: isBorrowRole ? "borrow" : "principal",
      clauseIndex: clause.index,
      offset: matchStart,
    });
    maskSpan(qtyBuf, matchStart, matchEnd);
  }

  // 2d. Explicit token-denominated quantities AFTER currency masking ("100 SOL", "80 SOL", "0.5 cbBTC")
  // Strict lookbehind (?<![\d.,$]) prevents matching partial digits after commas, decimals, or "$".
  const tokenQtyRe = new RegExp(
    `(?<![\\d.,$])([\\d,]+(?:\\.\\d+)?)\\s*(k)?\\s+(${KNOWN_NON_USD_TOKENS_PATTERN})\\b`,
    "gi",
  );
  for (const m of qtyBuf.join("").matchAll(tokenQtyRe)) {
    if (m.index === undefined) continue;
    const parsed = parseNumericAmount(m[1] || "", Boolean(m[2]));
    if (!Number.isFinite(parsed) || parsed <= 0) continue;
    const matchStart = m.index;
    const matchEnd = m.index + m[0].length;
    const clause = findOwningClause(clauses, matchStart);
    const prefix = prompt.slice(Math.max(clause.start, matchStart - 40), matchStart);
    // Ignore reference ratios/counts like "top 3 SOL", "3 con SOL", or "-30 SOL"
    if (/(?:top\s*|số\s*|bước\s*|step\s*|[-+])$/i.test(prefix.trimEnd())) {
      continue;
    }

    const unit = normalizeCanonicalSymbol(m[3]);
    let role: TypedAmount["role"] = "step_input";
    if (
      /(?:^|\b)(?:có|giữ|đang\s*giữ|nắm\s*giữ|sở\s*hữu|vốn|đem|have|hold|holding|own|with|capital|starting\s*with)\s*(?:khoảng|tầm|là|=|:)?\s*$/i.test(
        prefix,
      )
    ) {
      role = "principal";
    } else if (/(?:vay(?:\s*thêm)?|borrow(?:\s*extra)?|mượn)\s*$/i.test(prefix)) {
      role = "borrow";
    }

    typedAmounts.push({
      amount: parsed,
      unit,
      denomination: "token",
      role,
      clauseIndex: clause.index,
      offset: matchStart,
    });
    maskSpan(qtyBuf, matchStart, matchEnd);
  }

  // 2e. Bare capital-verb USD numbers (ONLY when NOT followed by a token ticker or non-USD unit)
  const bareCapRe =
    /(?:vốn|capital|size|lệnh|order|đem|có)\s*(?:lên|thành|là|=|:)?\s*([\d,]+(?:\.\d+)?)\s*(k)?\b(?![ \t]*(?:%|x\b|ngày|days?|tháng|months?|năm|years?|bước|steps?|nhánh|branches?|phương\s*án|options?|pools?|tokens?|coins?|con\b|lần|times?|triệu|tr\b|vnd\b|[A-Z][A-Z0-9]{1,9}\b))/gi;
  for (const m of qtyBuf.join("").matchAll(bareCapRe)) {
    if (m.index === undefined) continue;
    const parsed = parseNumericAmount(m[1] || "", Boolean(m[2]));
    if (!Number.isFinite(parsed) || parsed < 50) continue;
    const clause = findOwningClause(clauses, m.index);
    typedAmounts.push({
      amount: Math.round(Math.min(parsed, 1_000_000)),
      unit: "USD",
      denomination: "usd",
      role: "principal",
      clauseIndex: clause.index,
      offset: m.index,
    });
    maskSpan(qtyBuf, m.index, m.index + m[0].length);
  }

  // Sort by prompt offset so earliest-mentioned principal always wins regardless of scan pass order
  typedAmounts.sort((a, b) => a.offset - b.offset);

  // Resolve primary principal & explicit borrow amount
  const explicitPrincipals = typedAmounts.filter(
    (a) => a.role === "principal" && a.denomination !== "vnd",
  );
  const stepInputs = typedAmounts.filter(
    (a) => a.role === "step_input" && a.denomination !== "vnd",
  );
  const borrowAmounts = typedAmounts.filter((a) => a.role === "borrow");

  const toPublicAmount = (
    item: (TypedAmount & { offset: number }) | undefined,
  ): TypedAmount | null => {
    if (!item) return null;
    const { amount, unit, denomination, role, clauseIndex } = item;
    return { amount, unit, denomination, role, clauseIndex };
  };

  const primaryPrincipal: TypedAmount | null =
    toPublicAmount(explicitPrincipals[0]) ?? toPublicAmount(stepInputs[0]);
  const explicitBorrowUsd: number | null =
    borrowAmounts.find((a) => a.denomination === "usd")?.amount ?? null;

  const capital: ResolvedCapital = {
    principal: primaryPrincipal,
    resolvedUsd:
      primaryPrincipal?.denomination === "usd"
        ? Math.round(Math.min(primaryPrincipal.amount, 1_000_000))
        : null,
    valuationPriceUsd: null,
    explicitBorrowUsd,
    maxLossUsd,
  };

  // ── Pass 3: Protocol Rates, LTV, Liquidation Threshold, Leverage, Point Shock, Horizon ─
  let ltvPct: number | undefined;
  let liquidationLtvPct: number | undefined;
  let leverageX: number | undefined;
  let stakingAprPct: number | undefined;
  let borrowAprPct: number | undefined;
  let lpAprPct: number | undefined;
  const ltvByClause = new Map<number, number>();
  const stakingAprByClause = new Map<number, number>();
  const borrowAprByClause = new Map<number, number>();
  const supplyAprByClause = new Map<number, number>();

  // 3a. Liquidation Threshold % (check BEFORE general LTV so "liquidation LTV 80%" doesn't overwrite borrow LTV!)
  const liqThreshRe =
    /(?:(?:ngưỡng\s*thanh\s*lý(?:\s+[^.,;%\n\d]{0,24})?|(?:liquidation|liq\.?)\s*(?:threshold|ltv)|\blltv\b|max\s*ltv)\s*(?:là|ở|mức|tại|=|:|at|of)?\s*(\d{1,2}(?:\.\d+)?)\s*%|(\d{1,2}(?:\.\d+)?)\s*%\s*(?:lltv|liq\.?\s*(?:threshold|ltv)|liquidation\s*(?:threshold|ltv)))/gi;
  for (const m of maskedBuf.join("").matchAll(liqThreshRe)) {
    if (m.index === undefined) continue;
    const val = Number(m[1] ?? m[2]);
    if (Number.isFinite(val)) {
      if (liquidationLtvPct === undefined) {
        liquidationLtvPct = clampNum(val, 50, 95);
      }
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  // 3b. Borrow LTV %
  const ltvRe =
    /(?:(?:ltv|loan[\s-]*to[\s-]*value|tỷ\s*lệ\s*vay)\s*(?:là|ở|mức|=|:|tại|khoảng|tầm|of|at)?\s*(\d{1,2}(?:\.\d+)?)\s*%|(\d{1,2}(?:\.\d+)?)\s*%\s*ltv\b|(?<!\bcho\s+)\bvay\s+(?:tối\s*đa\s*|khoảng\s*|tầm\s*|mức\s*)?(\d{1,2}(?:\.\d+)?)\s*%(?!\s*(?:\/\s*năm|\/\s*yr|\/\s*year|apr\b|apy\b|lãi)))/gi;
  for (const m of maskedBuf.join("").matchAll(ltvRe)) {
    if (m.index === undefined) continue;
    const val = Number(m[1] ?? m[2] ?? m[3]);
    if (Number.isFinite(val)) {
      const clamped = clampNum(val, 5, 90);
      const clause = findOwningClause(clauses, m.index);
      ltvByClause.set(clause.index, clamped);
      if (ltvPct === undefined) ltvPct = clamped;
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  // 3c. Leverage multiplier (strictly separate from LTV)
  const levRe =
    /(?:(?:đòn\s*bẩy|leverage)\s*(?:là|ở|mức|=|:)?\s*(\d+(?:\.\d+)?)\s*x\b|\b(\d+(?:\.\d+)?)\s*x\s*(?:đòn\s*bẩy|leverage|lp|long|borrow)\b)/gi;
  for (const m of maskedBuf.join("").matchAll(levRe)) {
    if (m.index === undefined) continue;
    const val = Number(m[1] ?? m[2]);
    if (Number.isFinite(val)) {
      if (leverageX === undefined) leverageX = clampNum(val, 1.1, 10);
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  // 3d. Explicit Borrow APR (supports both "borrow APR 8%" / "lãi vay 8%/năm" and "6.5% borrow APR", up to 3-digit APRs)
  const explicitBorrowAprRe =
    /(?:(?:lãi\s*(?:suất\s*)?vay|borrow(?:ing)?\s*(?:apr|apy|rate|interest)|phí\s*vay|lending\s*rate)\s*(?:là|ở|mức|=|:|khoảng|at|of)?\s*(\d{1,3}(?:\.\d+)?)\s*%(?:\s*(?:\/\s*năm|\/\s*yr|\/\s*year|per\s*year|apr|apy))?|(\d{1,3}(?:\.\d+)?)\s*%\s*(?:borrow(?:ing)?\s*(?:apr|apy|rate|interest)|lãi\s*vay))/gi;
  for (const m of maskedBuf.join("").matchAll(explicitBorrowAprRe)) {
    if (m.index === undefined) continue;
    const val = Number(m[1] ?? m[2]);
    if (Number.isFinite(val)) {
      const clamped = clampNum(val, 0.1, 200);
      const clause = findOwningClause(clauses, m.index);
      borrowAprByClause.set(clause.index, clamped);
      if (borrowAprPct === undefined) borrowAprPct = clamped;
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  // 3e. Explicit Staking APR (supports both "staking APY 7%" and "7.5% staking APY")
  const explicitStakeAprRe =
    /(?:(?:staking\s*(?:apr|apy|yield|rate)|stake\s*(?:apr|apy|yield)|lãi\s*(?:suất\s*)?stake)\s*(?:là|ở|mức|=|:|khoảng|at|of)?\s*(\d{1,3}(?:\.\d+)?)\s*%(?:\s*(?:\/\s*năm|\/\s*yr|\/\s*year|per\s*year))?|(\d{1,3}(?:\.\d+)?)\s*%\s*(?:staking\s*(?:apr|apy|yield|rate)|stake\s*(?:apr|apy|yield)))/gi;
  for (const m of maskedBuf.join("").matchAll(explicitStakeAprRe)) {
    if (m.index === undefined) continue;
    const val = Number(m[1] ?? m[2]);
    if (Number.isFinite(val)) {
      const clamped = clampNum(val, 0.1, 100);
      const clause = findOwningClause(clauses, m.index);
      stakingAprByClause.set(clause.index, clamped);
      if (stakingAprPct === undefined) stakingAprPct = clamped;
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  // 3f. Explicit LP Fee APR (supports "LP APR 45%", "45% LP APR", and "120% APR LP")
  const explicitLpAprRe =
    /(?:(?:lp\s*(?:fee\s*)?(?:apr|apy)|phí\s*lp\s*(?:apr|apy)?)\s*(?:là|ở|mức|=|:|at|of)?\s*(\d{1,3}(?:\.\d+)?)\s*%(?:\s*(?:\/\s*năm|\/\s*yr))?|(\d{1,3}(?:\.\d+)?)\s*%\s*(?:lp\s*(?:fee\s*)?(?:apr|apy)|(?:apr|apy)\s*lp\b|phí\s*lp))/gi;
  for (const m of maskedBuf.join("").matchAll(explicitLpAprRe)) {
    if (m.index === undefined) continue;
    const val = Number(m[1] ?? m[2]);
    if (Number.isFinite(val)) {
      if (lpAprPct === undefined) lpAprPct = clampNum(val, 1, 500);
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  // 3g. Clause-contextual generic APR/APY/lãi (supports 3-digit APRs; cleanly separates Kamino supply from borrow!)
  const genericRateRe =
    /(?:(?:lãi(?:\s*suất)?|yield|apr|apy|rate)\s*(?:là|ở|mức|=|:|khoảng|at|of)?\s*(\d{1,3}(?:\.\d+)?)\s*%(?:\s*(?:\/\s*năm|\/\s*yr|\/\s*year))?|(\d{1,3}(?:\.\d+)?)\s*%\s*(?:\/\s*năm|\/\s*yr|\/\s*year|\s*apr\b|\s*apy\b|\s*yield\b))/gi;
  for (const m of maskedBuf.join("").matchAll(genericRateRe)) {
    if (m.index === undefined) continue;
    const val = Number(m[1] ?? m[2]);
    if (!Number.isFinite(val)) continue;
    const clause = findOwningClause(clauses, m.index);
    const hasExplicitBorrowInClause =
      /(?<!\bcho\s+)\bvay\b|\bborrow(?:ing|ed)?\b|thế\s*chấp|collateral(?:ize)?|đòn\s*bẩy|\bleverage\b|\bltv\b|\blltv\b|\bdebt\b|\bloan\b/i.test(
        clause.text,
      );
    const hasLendingProtoInClause = detectLendingProtocolInText(clause.text) !== null;
    const hasSupplyCueInClause =
      !hasExplicitBorrowInClause &&
      hasLendingProtoInClause &&
      /(?:gửi|nạp|supply|deposit|earn|lend|cho\s*vay|kiếm\s*lãi|vault|savings|tiết\s*kiệm|usdc|usdt|pyusd|stable)/i.test(
        clause.text,
      );
    const localBeforeRate = prompt.slice(Math.max(clause.start, m.index - 28), m.index);
    const localNearStake =
      /\b(?:jito(?:sol)?|marinade|msol|bsol|stak(?:e|ing))\b/i.test(localBeforeRate) &&
      !/(?:vay|borrow|kamino|marginfi|drift|ltv)/i.test(localBeforeRate);
    const hasStakeCue =
      localNearStake ||
      (/\bstak(?:e|ing)\b|\bjito(?:sol)?\b|\bmarinade\b|\bmsol\b|liquid\s*stak/i.test(
        clause.text,
      ) &&
        !hasExplicitBorrowInClause &&
        !hasLendingProtoInClause);
    const hasBorrowCue =
      !localNearStake &&
      (hasExplicitBorrowInClause || (hasLendingProtoInClause && !hasSupplyCueInClause));
    const hasLpCue = /\blp\b|\bclmm\b|\borca\b|\braydium\b|\bmeteora\b|whirlpool/i.test(
      clause.text,
    );

    if (hasStakeCue) {
      const clamped = clampNum(val, 0.1, 100);
      stakingAprByClause.set(clause.index, clamped);
      if (stakingAprPct === undefined) stakingAprPct = clamped;
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    } else if (hasSupplyCueInClause) {
      const clamped = clampNum(val, 0.1, 200);
      supplyAprByClause.set(clause.index, clamped);
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    } else if (hasBorrowCue) {
      const clamped = clampNum(val, 0.1, 200);
      borrowAprByClause.set(clause.index, clamped);
      if (borrowAprPct === undefined) borrowAprPct = clamped;
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    } else if (hasLpCue) {
      if (lpAprPct === undefined) lpAprPct = clampNum(val, 1, 500);
      maskSpan(maskedBuf, m.index, m.index + m[0].length);
    }
  }

  // 3h. Single-point shock (on maskedBuf so shockRange "-30%..+40%" is already masked!)
  let pointShockPct: number | null = null;
  const maskedAfterRates = maskedBuf.join("");
  const shockMatch = maskedAfterRates.match(
    /(?:shock|crash|drop|drops|sập|giảm|cú\s*sập|stress)\s*(?:by\s*|lên\s*|xuống\s*|mạnh\s*)?(-?\d{1,2}(?:\.\d+)?)\s*%/i,
  );
  if (shockMatch && shockMatch.index !== undefined) {
    const raw = Number(shockMatch[1]);
    if (Number.isFinite(raw)) {
      const signed = raw > 0 ? -raw : raw;
      pointShockPct = clampNum(signed, -80, 60);
      maskSpan(maskedBuf, shockMatch.index, shockMatch.index + shockMatch[0].length);
    }
  } else if (!lpRange && !shockRange) {
    const standaloneNeg = maskedAfterRates.match(/(-\d{1,2}(?:\.\d+)?)\s*%/);
    if (
      standaloneNeg &&
      standaloneNeg.index !== undefined &&
      /sập|crash|shock|drop|stress|giảm|drawdown/i.test(prompt)
    ) {
      const val = Number(standaloneNeg[1]);
      if (Number.isFinite(val)) {
        pointShockPct = clampNum(val, -80, 60);
        maskSpan(maskedBuf, standaloneNeg.index, standaloneNeg.index + standaloneNeg[0].length);
      }
    }
  }

  // 3i. Legacy weight/hedge overrides (evaluated on range+rate-masked buffer)
  let hedgeShiftPct: number | undefined;
  let goldWeightPct: number | undefined;
  let usdcWeightPct: number | undefined;

  const maskedForWeights = maskedBuf.join("");
  const hedgeMatch = maskedForWeights.match(
    /(?:hedge|shield|phòng\s*vệ|khiên)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%/i,
  );
  if (hedgeMatch) {
    const val = Number(hedgeMatch[1]);
    if (Number.isFinite(val)) hedgeShiftPct = Math.round(clampNum(val, 0, 80));
  }

  const goldMatch = maskedForWeights.match(
    /(?:gold|paxg|vàng)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%|(\d{1,2})\s*%\s*(?:sang\s+|vào\s+|cho\s+|mua\s+|into\s+|to\s+)?(?:(?:khiên|shield|phòng\s*vệ|phòng\s*thủ|hedge|rwa)\s*){0,3}(?:vàng\s*)?(?:paxg|gold|vàng)\b/i,
  );
  if (goldMatch) {
    const val = Number(goldMatch[1] ?? goldMatch[2]);
    if (Number.isFinite(val)) goldWeightPct = Math.round(clampNum(val, 0, 70));
  }

  const usdcMatch = maskedForWeights.match(
    /(?<!\d\s+)(?<!\d[kKmM]\s+)(?:usdc|stable|tiền\s*mặt)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%(?!\s*(?:jito|marinade|kamino|marginfi|drift|jupiter|orca|raydium|meteora|sol\b|jitosol|msol|bsol|paxg|gold|vàng|spot|lp|clmm|stake|thế\s*chấp))|(?<!(?:đổi|swap|convert|hoán\s*đổi)\s+)(\d{1,2})\s*%\s*(?:sang\s+|vào\s+|cho\s+|giữ\s+(?:lại\s+)?|mua\s+|into\s+|to\s+|in\s+)?(?:usdc|usdt|stable(?:coin)?|tiền\s*mặt|cash(?:\s*reserve)?)(?!\s*(?:sang|to|into|→|->)\s*(?:sol|jitosol|msol|eth|btc|jup|wif|bonk|paxg))\b/i,
  );
  if (usdcMatch) {
    const val = Number(usdcMatch[1] ?? usdcMatch[2]);
    if (Number.isFinite(val)) usdcWeightPct = Math.round(clampNum(val, 0, 70));
  }

  // 3j. Horizon Days: 1–365 days, weeks ("2 tuần", "4 weeks"), bare months ("3 tháng", "6 months"), and years ("1 năm", "1 year")
  let horizonDays: number | null = null;
  for (const m of prompt.matchAll(/\b(\d{1,3})\s*(?:ngày|days?|d)(?!\p{L})/giu)) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val >= 1 && val <= 365) {
      horizonDays = Math.round(val);
      break;
    }
  }
  if (horizonDays === null) {
    const weekMatch =
      prompt.match(/\b(\d{1,2})\s*(?:tuần|weeks?|wks?)(?!\p{L})/iu) ??
      prompt.match(/(?:trong|for|over|kỳ\s*hạn|horizon)\s+(\d{1,2})\s*w(?!\p{L})/iu);
    if (weekMatch) {
      const val = Number(weekMatch[1]) * 7;
      if (Number.isFinite(val) && val >= 1 && val <= 365) {
        horizonDays = Math.round(val);
      }
    }
  }
  if (horizonDays === null) {
    const horizonMonthMatch = prompt.match(
      /(?<!\/|\bmỗi\s+|\bper\s+|\bevery\s+|\bhàng\s+)\b(\d{1,2})\s*(?:tháng|months?|mos?)(?!\p{L})/iu,
    );
    if (horizonMonthMatch) {
      const val = Number(horizonMonthMatch[1]) * 30;
      if (Number.isFinite(val) && val >= 1 && val <= 365) {
        horizonDays = Math.round(val);
      }
    }
  }
  if (horizonDays === null) {
    const horizonYearMatch = prompt.match(
      /(?<!\/|\bmỗi\s+|\bper\s+|\bevery\s+|\bhàng\s+)\b(\d{1,2})\s*(?:năm|years?|yrs?)(?!\p{L})/iu,
    );
    if (horizonYearMatch) {
      const rawYears = Number(horizonYearMatch[1]);
      if (Number.isFinite(rawYears) && rawYears >= 1 && rawYears <= 5) {
        horizonDays = Math.min(365, Math.round(rawYears * 365));
      }
    }
  }

  // ── Pass 4: Step-Internal Conversion Ratios vs Portfolio-Level Allocation Legs ──
  const stepFractionByClause = new Map<number, number>();
  const stakeFractionByClause = new Map<number, number>();
  const lpFractionByClause = new Map<number, number>();
  let borrowSwapToBasePct: number | undefined;
  const allocationLegs: AllocationLegSpec[] = [];

  for (const clause of clauses) {
    if (isOutputSummaryClause(clause.text)) continue;
    const unmaskedClause = maskedBuf.slice(clause.start, clause.end).join("");
    const pctMatches = Array.from(
      unmaskedClause.matchAll(/\b(100|\d{1,2}(?:\.\d+)?)\s*%/g),
    );
    const isSequentialStepClause =
      /^(?:bước|step)\s*\d+\b/i.test(clause.text) ||
      /số\s*(?:usdc|usdt|sol|jitosol|tiền)?\s*vay\s*được|borrowed\s*(?:usdc|usdt|funds|amount|proceeds)|proceeds|nhận\s*được|received|từ\s*bước|from\s*step|phần\s*(?:usdc|sol)?\s*còn\s*lại/i.test(
        clause.text,
      );
    const isConversionAction =
      /\bđổi(?:\s*sang)?\b|\bswap\b|\bconvert\b|\bhoán\s*đổi\b|\bjupiter\b/i.test(clause.text);
    const isRiskOrOrderThreshold =
      /stop[\s-]*loss|take[\s-]*profit|cắt\s*lỗ|chốt\s*lời|trượt\s*giá|slippage|văng\s*khung|rủi\s*ro\s*(?:dưới|under|<|<=)|tăng\s*(?:từ\s*|hơn\s*|>=?\s*)?\+?\d+(?:\.\d+)?%|giảm\s*(?:từ\s*|hơn\s*|trên\s*|>=?\s*)?-?\d+(?:\.\d+)?%|(?:drops?|falls?|crashes?|plunges?)\s*(?:by\s*|over\s*|more\s*than\s*|>=?\s*)?-?\d+(?:\.\d+)?%|trả\s*(?:bớt\s*)?nợ|\brepay(?:ing|ment)?\b/i.test(
        unmaskedClause,
      );

    if (pctMatches.length === 0) {
      const isArrowStepClause = /^\s*(?:->|→|=>)/.test(clause.text);
      const slashSwapMatch = unmaskedClause.match(/\b(\d{1,2})\s*\/\s*(\d{1,2})\b/);
      if (
        slashSwapMatch &&
        (isConversionAction || isSequentialStepClause || isArrowStepClause)
      ) {
        const w1 = Number(slashSwapMatch[1]);
        const w2 = Number(slashSwapMatch[2]);
        if (
          Number.isFinite(w1) &&
          Number.isFinite(w2) &&
          w1 > 0 &&
          w2 > 0 &&
          Math.abs(w1 + w2 - 100) < 0.01
        ) {
          stepFractionByClause.set(clause.index, w1);
          if (isConversionAction && borrowSwapToBasePct === undefined) {
            borrowSwapToBasePct = w1;
          }
          continue;
        }
      }
      if (!isSequentialStepClause && !isRiskOrOrderThreshold) {
        const slashMatch = unmaskedClause.match(
          /\b(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{1,2}))?\b/,
        );
        if (slashMatch) {
          const weights = [
            Number(slashMatch[1]),
            Number(slashMatch[2]),
            ...(slashMatch[3] ? [Number(slashMatch[3])] : []),
          ];
          const weightSum = weights.reduce((acc, w) => acc + w, 0);
          if (
            weights.every((w) => Number.isFinite(w) && w > 0 && w < 100) &&
            Math.abs(weightSum - 100) < 0.01
          ) {
            const strippedClause = stripProtocolVenuePhrases(unmaskedClause);
            const legCandidates: Array<{
              index: number;
              kind: AllocationLegSpec["kind"];
              symbol?: string;
            }> = [];
            const seenKeys = new Set<string>();
            const addCandidate = (
              index: number,
              kind: AllocationLegSpec["kind"],
              symbol?: string,
            ) => {
              const dedupKey = `${kind}:${(symbol ?? "").toUpperCase()}`;
              if (seenKeys.has(dedupKey)) return;
              seenKeys.add(dedupKey);
              legCandidates.push({ index, kind, ...(symbol ? { symbol } : {}) });
            };

            for (const m of strippedClause.matchAll(
              new RegExp(`\\b(${KNOWN_NON_USD_TOKENS_PATTERN}|USDC|USDT|PYUSD)\\b`, "gi"),
            )) {
              if (m.index === undefined) continue;
              const sym = normalizeCanonicalSymbol(m[1]);
              const upper = sym.toUpperCase();
              const around = strippedClause.slice(
                Math.max(0, m.index - 12),
                m.index + m[0].length + 18,
              );
              if (/\blp\b|\bclmm\b|whirlpool|thanh\s*khoản/i.test(around)) {
                addCandidate(m.index, "lp", sym);
              } else if (
                upper === "JITOSOL" ||
                upper === "MSOL" ||
                upper === "BSOL" ||
                /\bstak(?:e|ing)\b|\bjito\b|\bmarinade\b/i.test(around)
              ) {
                const stakeSym =
                  upper === "MSOL" || /\bmarinade\b/i.test(around)
                    ? "mSOL"
                    : upper === "BSOL"
                      ? "bSOL"
                      : upper === "JITOSOL" || /\bjito\b/i.test(around)
                        ? "jitoSOL"
                        : sym;
                addCandidate(m.index, "stake", stakeSym);
              } else if (upper === "PAXG" || upper === "XAUT") {
                addCandidate(m.index, "hedge", sym);
              } else if (STABLE_SYMBOLS.has(upper)) {
                addCandidate(m.index, "reserve", sym);
              } else {
                addCandidate(m.index, "spot", sym);
              }
            }
            for (const m of strippedClause.matchAll(
              /\b(?:lp|clmm|whirlpool)\b|thanh\s*khoản/gi,
            )) {
              if (m.index === undefined) continue;
              if (!legCandidates.some((c) => c.kind === "lp")) {
                addCandidate(m.index, "lp");
              }
            }
            for (const m of unmaskedClause.matchAll(
              /\bstak(?:e|ing)\b|\bjito(?:sol)?\b|\bmarinade\b|\bmsol\b|\bbsol\b/gi,
            )) {
              if (m.index === undefined) continue;
              if (!legCandidates.some((c) => c.kind === "stake")) {
                const tok = m[0];
                const stakeSym = /\bmarinade\b|\bmsol\b/i.test(tok)
                  ? "mSOL"
                  : /\bbsol\b/i.test(tok)
                    ? "bSOL"
                    : "jitoSOL";
                addCandidate(m.index, "stake", stakeSym);
              }
            }
            for (const m of strippedClause.matchAll(/\b(?:gold|vàng)\b/gi)) {
              if (m.index === undefined) continue;
              if (!legCandidates.some((c) => c.kind === "hedge")) {
                addCandidate(m.index, "hedge", "PAXG");
              }
            }
            for (const m of strippedClause.matchAll(
              /\b(?:spot)\b|giữ\s*thẳng/gi,
            )) {
              if (m.index === undefined) continue;
              if (!legCandidates.some((c) => c.kind === "spot")) {
                addCandidate(m.index, "spot");
              }
            }
            for (const m of strippedClause.matchAll(
              /\b(?:cash|stable|reserve)\b|tiền\s*mặt|dự\s*phòng/gi,
            )) {
              if (m.index === undefined) continue;
              if (!legCandidates.some((c) => c.kind === "reserve")) {
                addCandidate(m.index, "reserve", "USDC");
              }
            }

            legCandidates.sort((a, b) => a.index - b.index);
            if (legCandidates.length >= 2) {
              for (let i = 0; i < Math.min(weights.length, legCandidates.length); i += 1) {
                allocationLegs.push({
                  kind: legCandidates[i].kind,
                  ...(legCandidates[i].symbol ? { symbol: legCandidates[i].symbol } : {}),
                  weightPct: weights[i],
                });
              }
            }
          }
        }
      }
      continue;
    }

    if (isSequentialStepClause) {
      const firstPct = Number(pctMatches[0][1]);
      if (Number.isFinite(firstPct) && firstPct > 0 && firstPct <= 100) {
        stepFractionByClause.set(clause.index, firstPct);
        if (isConversionAction && borrowSwapToBasePct === undefined) {
          borrowSwapToBasePct = firstPct;
        }
      }
      // Mask step-internal ratios so they are never counted as portfolio-level allocation splits
      for (const pm of pctMatches) {
        if (pm.index !== undefined) {
          maskSpan(maskedBuf, clause.start + pm.index, clause.start + pm.index + pm[0].length);
        }
      }
      continue;
    }

    // Inspect remaining unmasked % tokens as parallel portfolio allocation weights.
    // Even if a clause also states a conditional repay/drop trigger (e.g. "20% giữ USDC dự phòng trả nợ Kamino khi SOL sập 25%"),
    // extract valid allocation legs while filtering price-move/risk thresholds locally per match.
    for (let pmIdx = 0; pmIdx < pctMatches.length; pmIdx += 1) {
      const pm = pctMatches[pmIdx];
      if (pm.index === undefined) continue;
      const weightPct = Number(pm[1]);
      if (!Number.isFinite(weightPct) || weightPct <= 0 || weightPct > 100) continue;
      // Negative percentages (e.g. "-25%") are price shocks/triggers, never portfolio allocation weights
      if (pm.index > 0 && unmaskedClause[pm.index - 1] === "-") continue;

      const prevEnd =
        pmIdx > 0 && pctMatches[pmIdx - 1].index !== undefined
          ? pctMatches[pmIdx - 1].index! + pctMatches[pmIdx - 1][0].length
          : 0;
      const nextStart =
        pmIdx + 1 < pctMatches.length && pctMatches[pmIdx + 1].index !== undefined
          ? pctMatches[pmIdx + 1].index!
          : unmaskedClause.length;

      const after = unmaskedClause.slice(
        pm.index + pm[0].length,
        Math.min(nextStart, pm.index + pm[0].length + 48),
      );
      const rawBefore = unmaskedClause.slice(Math.max(prevEnd, pm.index - 28), pm.index);
      const lastColonIdx = rawBefore.lastIndexOf(":");
      const before = lastColonIdx >= 0 ? rawBefore.slice(lastColonIdx + 1) : rawBefore;
      const local = `${before} ${after}`;

      // Skip stop-loss / take-profit / slippage / risk thresholds, price-drop triggers, bare protocol APY (e.g. "via Jito 7%"),
      // swap-to-base conversions, and benchmark comparisons locally too
      const wideBefore = unmaskedClause.slice(Math.max(0, pm.index - 44), pm.index);
      if (
        /\b(?:jito|jitosol|marinade|msol)\s*(?:at|@|=|:|ở|mức)?\s*$/i.test(before) &&
        weightPct > 0 &&
        weightPct <= 25
      ) {
        stakingAprByClause.set(clause.index, weightPct);
        if (stakingAprPct === undefined) stakingAprPct = weightPct;
        continue;
      }
      if (
        /(?:^|[\s,;:(\-–—])(?:swap|convert|đổi|hoán\s*đổi)\s*$/iu.test(before) &&
        !/(?:sang|to|into|→|->)\s*(?:paxg|gold|vàng|usdc|usdt|pyusd|stable)/iu.test(after) &&
        !/^\s*(?:paxg|gold|vàng)\b/iu.test(after)
      ) {
        if (borrowSwapToBasePct === undefined) {
          borrowSwapToBasePct = weightPct;
        }
        continue;
      }
      if (
        /(?:stop[\s-]*loss|take[\s-]*profit|cắt\s*lỗ|chốt\s*lời|slippage|trượt\s*giá|văng\s*khung|dưới\s*$|under\s*$|tăng\s*(?:từ\s*|hơn\s*|>=?\s*)?\+?\s*$|giảm\s*(?:từ\s*|hơn\s*|trên\s*|>=?\s*)?-?\s*$|sập\s*(?:từ\s*|hơn\s*|trên\s*|>=?\s*)?-?\s*$|rớt\s*(?:từ\s*|hơn\s*|trên\s*|>=?\s*)?-?\s*$|(?:drops?|falls?|crashes?|plunges?)\s*(?:by\s*|over\s*|more\s*than\s*|>=?\s*)?-?\s*$|trả\s*(?:bớt\s*)?nợ[^%]{0,20}$|\brepay(?:ing|ment)?\b[^%]{0,20}$)/i.test(
          before,
        ) ||
        /(?:so\s*sánh|so\s*với|đối\s*chiếu|compare|vs\.?|versus|benchmark)\b/i.test(wideBefore)
      ) {
        continue;
      }

      let kind: AllocationLegSpec["kind"] | null = null;
      let symbol: string | undefined;

      if (
        /\blp\b|\bclmm\b|whirlpool|\borca\b|\braydium\b|\bmeteora\b|thanh\s*khoản|rải\s*lp|gửi\s*lp|nạp\s*lp/i.test(
          after,
        ) ||
        /\blp\b|\bclmm\b/i.test(before)
      ) {
        kind = "lp";
        symbol = extractVenueAwareTargetTokenSymbol(local) ?? undefined;
      } else if (
        /\bstak(?:e|ing)\b|liquid\s*stak|\bjito(?:sol)?\b|\bmarinade\b|\bmsol\b|\bbsol\b/i.test(
          local,
        )
      ) {
        kind = "stake";
        symbol = /\bmarinade\b|\bmsol\b/i.test(local)
          ? "mSOL"
          : /\bbsol\b/i.test(local)
            ? "bSOL"
            : /\bjito(?:sol)?\b/i.test(local)
              ? "jitoSOL"
              : (extractVenueAwareTargetTokenSymbol(local) ?? "SOL");
      } else if (/\bpaxg\b|\bgold\b|vàng|phòng\s*vệ|khiên|\bhedge\b/i.test(local)) {
        kind = "hedge";
        symbol = "PAXG";
      } else if (
        /^\s*(?:thế\s*chấp|collateral(?:ize)?)\b/i.test(after) &&
        extractVenueAwareTargetTokenSymbol(after) !== null
      ) {
        kind = "spot";
        symbol = extractVenueAwareTargetTokenSymbol(after) ?? undefined;
      } else if (
        /\busdc\b|\busdt\b|tiền\s*mặt|dự\s*phòng|stable|cash\s*reserve|giữ\s*(?:lại\s*)?usdc/i.test(
          local,
        )
      ) {
        kind = "reserve";
        symbol = "USDC";
      } else if (
        /\bspot\b|\bmua\b|\bbuy\b|giữ\s*thẳng|\bhold\b/i.test(local) ||
        extractVenueAwareTargetTokenSymbol(after) !== null
      ) {
        kind = "spot";
        symbol = extractVenueAwareTargetTokenSymbol(local) ?? undefined;
      }

      if (kind) {
        allocationLegs.push({
          kind,
          ...(symbol ? { symbol } : {}),
          weightPct,
        });
        if (kind === "stake" && !stakeFractionByClause.has(clause.index)) {
          stakeFractionByClause.set(clause.index, weightPct);
        } else if (kind === "lp" && !lpFractionByClause.has(clause.index)) {
          lpFractionByClause.set(clause.index, weightPct);
        }
      }
    }
  }

  // ── Pass 5: Ordered Protocol Steps & Domain Sub-Objects ───────────────
  const hasArrowProtocolChain = PROTOCOL_ARROW_CHAIN_TEST_RE.test(prompt);
  const { primarySymbol } = extractPromptSymbols(prompt);
  const fallbackBaseSym =
    capital.principal?.denomination === "token"
      ? capital.principal.unit
      : primarySymbol && !STABLE_SYMBOLS.has(primarySymbol.toUpperCase())
        ? primarySymbol
        : "SOL";

  const protocolSteps: ExtractedProtocolStep[] = [];
  let stakingInfo: ParsedPromptParameters["staking"] = null;
  let lendingInfo: ParsedPromptParameters["lending"] = null;
  let lpInfo: ParsedPromptParameters["lp"] = null;
  let lastLendingProtocol: DetectedProtocol | null = null;
  let lastStakingOutputSymbol: string | undefined;

  for (const clause of clauses) {
    const text = clause.text;
    if (isOutputSummaryClause(text)) continue;

    // Strip anaphoric references to proceeds of a prior borrow step ("số USDC vay được", "borrowed USDC")
    // AND strip explicit negated leverage/liquidation phrases ("không đòn bẩy", "no leverage", "không vay")
    // before testing whether THIS clause performs an active collateral/borrow action.
    const textWithoutPriorBorrowRef = stripNegatedLeverageAndLiqCues(
      text.replace(
        /(?:số\s*)?(?:usdc|usdt|pyusd|tiền|vốn|phần)?\s*vay\s*được|borrowed\s*(?:usdc|usdt|pyusd|funds|amount|proceeds|capital)/gi,
        " ",
      ),
    );
    const promptLocksUnleveraged =
      hasExplicitNoLeverageSignal(prompt) || isUnleveragedStableSupplyPrompt(prompt);

    // 5a. Conditional / Explicit Debt Repay vs Collateral + Borrow vs Lending Supply
    const hasExplicitRepayAction =
      /(?:trả\s*(?:bớt\s*)?nợ|trả\s*(?:bớt\s*)?vay|tất\s*toán\s*nợ|\brepay(?:ing|ment)?\b|\bpay\s*(?:down|off|back)\b[^.!?;]{0,30}\b(?:debt|loan|kamino|marginfi|ltv)\b)/i.test(
        textWithoutPriorBorrowRef,
      );
    const hasExplicitBorrowAction =
      !hasExplicitRepayAction &&
      !promptLocksUnleveraged &&
      POSITIVE_BORROW_OR_LTV_CUE_RE.test(textWithoutPriorBorrowRef);
    const lendingProtoInClause = detectLendingProtocolInText(textWithoutPriorBorrowRef);
    const hasExplicitSupplyVerb =
      /(?:gửi|nạp|supply|deposit|earn|lend|cho\s*vay|kiếm\s*lãi|vault|savings|tiết\s*kiệm)/i.test(
        textWithoutPriorBorrowRef,
      );
    const hasExplicitSupplyAction =
      !hasExplicitRepayAction &&
      !hasExplicitBorrowAction &&
      lendingProtoInClause !== null &&
      (promptLocksUnleveraged ||
        hasExplicitSupplyVerb ||
        (!hasArrowProtocolChain &&
          /(?:usdc|usdt|pyusd|stable)/i.test(textWithoutPriorBorrowRef)));
    const stakingProtoInClause = detectStakingProtocolInText(text);
    const hasExplicitStakeAction =
      /\bstak(?:e|ing)\b|liquid\s*stak|gửi\s*stake/i.test(text) ||
      (/\b(?:qua|on|via)\s*(?:jito|marinade)\b/i.test(text) && !hasExplicitBorrowAction) ||
      (stakingProtoInClause !== null &&
        !hasExplicitBorrowAction &&
        !hasExplicitRepayAction &&
        (hasArrowProtocolChain ||
          stakeFractionByClause.has(clause.index) ||
          /^\s*(?:->|→|=>)/.test(text)));
    const lpProtoInClause = detectLpProtocolInText(text);
    const hasExplicitLpAction =
      /\b(?:nạp|rải|gửi|đưa|bỏ|add|open|deposit|deploy|enter)\s+(?:thanh\s*khoản|liquidity|lp)\b|\b(?:nạp|rải|gửi|đưa|bỏ|add|open|deposit|deploy|enter)\b[^.!?;]{0,36}\b(?:pool\s*lp|lp\s*pool|clmm\s*lp|whirlpool|dlmm|\blp\b\s+[A-Za-z0-9]{2,10}\s*\/\s*[A-Za-z0-9]{2,10})|\bpool\s*lp\b|\blp\s*pool\b|ghép\s*cặp[^.!?;]{0,40}\blp\b|cung\s*cấp\s*thanh\s*khoản|provide\s+liquidity|\blp\b[^.!?;]{0,40}(?:orca|raydium|meteora|whirlpool|clmm|dlmm|khung|range|±|bất\s*đối\s*xứng|asymmetric)|(?:orca|raydium|meteora|whirlpool)\b[^.!?;]{0,40}(?:\blp\b|khung|range|±|thanh\s*khoản)/i.test(
        text,
      ) ||
      (lpProtoInClause !== null &&
        !hasExplicitBorrowAction &&
        !hasExplicitStakeAction &&
        !hasExplicitRepayAction &&
        (hasArrowProtocolChain || /^\s*(?:->|→|=>|\+|&)/.test(text)));
    const hasExplicitSwapAction =
      /\bđổi(?:\s*sang)?\b|\bswap\b|\bconvert\b|\bhoán\s*đổi\b|\bjupiter\b/i.test(text);
    const hasExplicitHoldAction =
      /giữ\s*(?:tiền\s*mặt|(?:lại\s*)?(?:\d+(?:\.\d+)?%\s*)?(?:usdc|usdt|pyusd|stable(?:coin)?)|đệm|dự\s*phòng)|(?:usdc|usdt|tiền\s*mặt)\s*dự\s*phòng|\b(?:hold|keep|park|reserve)\s+(?:(?:\d+(?:\.\d+)?%\s*)?(?:in\s+)?)?(?:usdc|usdt|pyusd|cash|stable(?:coin)?)|\b(?:usdc|usdt|cash|stable)\s+(?:reserve|buffer)\b/i.test(
        text,
      );

    if (hasExplicitRepayAction) {
      // If a single clause states both holding a USDC reserve and conditionally repaying debt,
      // emit the reserve hold step first so neither branch step is dropped.
      if (
        hasExplicitHoldAction &&
        !protocolSteps.some((s) => s.protocol === "reserve" && s.action === "hold")
      ) {
        protocolSteps.push({
          order: protocolSteps.length + 1,
          protocol: "reserve",
          action: "hold",
          inputSymbol: "USDC",
          outputSymbol: "USDC",
          clauseText: text,
        });
      }
      const protocol: DetectedProtocol =
        detectLendingProtocolInText(text) ?? lastLendingProtocol ?? "kamino";
      const repaySym = /\busdt\b/i.test(text)
        ? "USDT"
        : /\bpyusd\b/i.test(text)
          ? "PYUSD"
          : "USDC";
      protocolSteps.push({
        order: protocolSteps.length + 1,
        protocol,
        action: "repay",
        inputSymbol: repaySym,
        outputSymbol: repaySym,
        clauseText: text,
      });
      continue;
    }

    if (hasExplicitStakeAction && !hasExplicitBorrowAction) {
      const protocol = detectStakingProtocolInText(text) ?? detectProtocolInText(text);
      const outSym = /\bjitosol\b|\bjito\b/i.test(text)
        ? "jitoSOL"
        : /\bmsol\b|\bmarinade\b/i.test(text)
          ? "mSOL"
          : "jitoSOL";
      const inSym =
        /\bsol\b/i.test(text) || fallbackBaseSym.toUpperCase() === "SOL"
          ? "SOL"
          : fallbackBaseSym;
      const apr = stakingAprByClause.get(clause.index) ?? stakingAprPct;
      const stakeFrac =
        stakeFractionByClause.get(clause.index) ?? stepFractionByClause.get(clause.index);
      protocolSteps.push({
        order: protocolSteps.length + 1,
        protocol: protocol ?? "jito",
        action: "stake",
        inputSymbol: inSym,
        outputSymbol: outSym,
        ...(stakeFrac !== undefined ? { fractionPct: stakeFrac } : {}),
        ...(apr !== undefined ? { aprPct: apr } : {}),
        clauseText: text,
      });
      stakingInfo = {
        protocol: protocol ?? "jito",
        inputSymbol: inSym,
        outputSymbol: outSym,
        ...(apr !== undefined ? { aprPct: apr } : {}),
        ...(stakeFrac !== undefined ? { fractionPct: stakeFrac } : {}),
      };
      lastStakingOutputSymbol = outSym;
      continue;
    }

    if (hasExplicitSupplyAction && lendingProtoInClause !== null) {
      const supplySym = /\busdt\b/i.test(text)
        ? "USDT"
        : /\bpyusd\b/i.test(text)
          ? "PYUSD"
          : /\busdc\b|stable/i.test(text)
            ? "USDC"
            : fallbackBaseSym;
      const supplyOutSym =
        lendingProtoInClause === "kamino" ? `k${supplySym}` : supplySym;
      const supplyApr = supplyAprByClause.get(clause.index);
      protocolSteps.push({
        order: protocolSteps.length + 1,
        protocol: lendingProtoInClause,
        action: "supply",
        inputSymbol: supplySym,
        outputSymbol: supplyOutSym,
        ...(supplyApr !== undefined ? { aprPct: supplyApr } : {}),
        clauseText: text,
      });
      continue;
    }

    if (hasExplicitBorrowAction || (lendingProtoInClause !== null && !hasExplicitSupplyAction)) {
      const protocol: DetectedProtocol | null =
        detectLendingProtocolInText(text) ?? lastLendingProtocol;
      lastLendingProtocol = protocol;
      const collateralSym = /\bjitosol\b/i.test(text)
        ? "jitoSOL"
        : /\bmsol\b/i.test(text)
          ? "mSOL"
          : lastStakingOutputSymbol ?? fallbackBaseSym;
      const borrowSym = /\busdt\b/i.test(text)
        ? "USDT"
        : /\bpyusd\b/i.test(text)
          ? "PYUSD"
          : "USDC";
      const stepLtv = ltvByClause.get(clause.index) ?? ltvPct;
      const stepApr = borrowAprByClause.get(clause.index) ?? borrowAprPct;

      protocolSteps.push({
        order: protocolSteps.length + 1,
        protocol,
        action: "collateral_borrow",
        inputSymbol: collateralSym,
        outputSymbol: borrowSym,
        ...(stepLtv !== undefined ? { ltvPct: stepLtv } : {}),
        ...(stepApr !== undefined ? { aprPct: stepApr } : {}),
        clauseText: text,
      });
      lendingInfo = {
        protocol,
        collateralSymbol: collateralSym,
        borrowSymbol: borrowSym,
        ...(stepLtv !== undefined ? { ltvPct: stepLtv } : ltvPct !== undefined ? { ltvPct } : {}),
        ...(liquidationLtvPct !== undefined ? { liquidationLtvPct } : {}),
        ...(leverageX !== undefined ? { leverageX } : {}),
        ...(stepApr !== undefined
          ? { borrowAprPct: stepApr }
          : borrowAprPct !== undefined
            ? { borrowAprPct }
            : {}),
        ...(explicitBorrowUsd !== null ? { explicitBorrowUsd } : {}),
      };
      continue;
    }

    if (hasExplicitLpAction) {
      const protocol = detectLpProtocolInText(text);
      const explicitPair = extractExplicitPairSymbols(text);
      const strippedForPair = stripProtocolVenuePhrases(text);
      const baseSym =
        explicitPair?.[0] ??
        extractVenueAwareTargetTokenSymbol(strippedForPair) ??
        fallbackBaseSym;
      const quoteSym =
        explicitPair?.[1] ?? (/\busdt\b/i.test(text) ? "USDT" : "USDC");
      const stepRange = lpRangeByClause.get(clause.index) ?? lpRange ?? undefined;
      const lpFrac = lpFractionByClause.get(clause.index);
      protocolSteps.push({
        order: protocolSteps.length + 1,
        protocol,
        action: "lp_deposit",
        inputSymbol: `${baseSym}+${quoteSym}`,
        outputSymbol: `${baseSym}/${quoteSym}`,
        ...(lpFrac !== undefined ? { fractionPct: lpFrac } : {}),
        ...(stepRange ? { range: stepRange } : {}),
        clauseText: text,
      });
      lpInfo = {
        protocol,
        pairSymbols: [baseSym, quoteSym],
        ...(borrowSwapToBasePct !== undefined ? { borrowSwapToBasePct } : {}),
        ...(lpFrac !== undefined ? { directFractionPct: lpFrac } : {}),
        ...(lpAprPct !== undefined ? { lpAprPct } : {}),
      };
      continue;
    }

    if (hasExplicitSwapAction) {
      const protocol: DetectedProtocol = /\bjupiter\b/i.test(text)
        ? "jupiter"
        : (detectProtocolInText(text) ?? "jupiter");
      const stripped = stripProtocolVenuePhrases(text);
      const frac = stepFractionByClause.get(clause.index);

      // Determine swap direction: e.g. "USDC ... đổi sang SOL", "swap USDC to SOL", or "mua PAXG qua Jupiter"
      let inSym = "USDC";
      let outSym = fallbackBaseSym;
      const toTargetMatch =
        stripped.match(
          /(?:đổi\s*sang|chuyển\s*sang|sang|to|into|->|→)\s*\$?([A-Za-z][A-Za-z0-9]{1,10})\b/i,
        ) ??
        stripped.match(
          /(?:mua|buy|purchase)\s+\$?([A-Za-z][A-Za-z0-9]{1,10})\b/i,
        );
      if (toTargetMatch && !PARSER_KNOWN_STOPWORDS.has(toTargetMatch[1].toUpperCase())) {
        outSym = normalizeCanonicalSymbol(toTargetMatch[1]);
      } else if (/\b(?:usdc|usdt)\b/i.test(stripped) && toTargetMatch) {
        outSym = normalizeCanonicalSymbol(toTargetMatch[1]);
      }
      if (/\busdt\b/i.test(stripped) && outSym.toUpperCase() !== "USDT") {
        inSym = "USDT";
      } else if (/\busdc\b/i.test(stripped) && outSym.toUpperCase() !== "USDC") {
        inSym = "USDC";
      } else if (outSym.toUpperCase() === "USDC") {
        inSym = fallbackBaseSym;
      }

      protocolSteps.push({
        order: protocolSteps.length + 1,
        protocol,
        action: "swap",
        inputSymbol: inSym,
        outputSymbol: outSym,
        ...(frac !== undefined ? { fractionPct: frac } : {}),
        clauseText: text,
      });
      continue;
    }

    if (hasExplicitHoldAction) {
      protocolSteps.push({
        order: protocolSteps.length + 1,
        protocol: "reserve",
        action: "hold",
        inputSymbol: "USDC",
        outputSymbol: "USDC",
        clauseText: text,
      });
    }
  }

  const stakeLegWeight = allocationLegs.find((l) => l.kind === "stake")?.weightPct;
  const lpLegWeight = allocationLegs.find((l) => l.kind === "lp")?.weightPct;

  // Ensure lending/staking/lp sub-objects capture global overrides even if spread across clauses
  if (!stakingInfo && (stakingAprPct !== undefined || /\bjito(?:sol)?\b|\bmarinade\b|\bmsol\b/i.test(prompt))) {
    const p = detectStakingProtocolInText(prompt);
    if (p && /\bstak(?:e|ing)\b|liquid\s*stak|\bjitosol\b|\bmsol\b/i.test(prompt)) {
      stakingInfo = {
        protocol: p,
        inputSymbol: "SOL",
        outputSymbol: p === "marinade" ? "mSOL" : "jitoSOL",
        ...(stakingAprPct !== undefined ? { aprPct: stakingAprPct } : {}),
        ...(stakeLegWeight !== undefined ? { fractionPct: stakeLegWeight } : {}),
      };
    }
  } else if (stakingInfo && stakingInfo.fractionPct === undefined && stakeLegWeight !== undefined) {
    stakingInfo.fractionPct = stakeLegWeight;
  }

  const explicitNoLeverage =
    hasExplicitNoLeverageSignal(prompt) || isUnleveragedStableSupplyPrompt(prompt);

  if (
    !explicitNoLeverage &&
    !lendingInfo &&
    (ltvPct !== undefined ||
      leverageX !== undefined ||
      borrowAprPct !== undefined ||
      explicitBorrowUsd !== null)
  ) {
    lendingInfo = {
      protocol: detectLendingProtocolInText(prompt),
      collateralSymbol: stakingInfo?.outputSymbol ?? fallbackBaseSym,
      borrowSymbol: "USDC",
      ...(ltvPct !== undefined ? { ltvPct } : {}),
      ...(liquidationLtvPct !== undefined ? { liquidationLtvPct } : {}),
      ...(leverageX !== undefined ? { leverageX } : {}),
      ...(borrowAprPct !== undefined ? { borrowAprPct } : {}),
      ...(explicitBorrowUsd !== null ? { explicitBorrowUsd } : {}),
    };
  } else if (lendingInfo) {
    if (lendingInfo.ltvPct === undefined && ltvPct !== undefined) lendingInfo.ltvPct = ltvPct;
    if (lendingInfo.liquidationLtvPct === undefined && liquidationLtvPct !== undefined) {
      lendingInfo.liquidationLtvPct = liquidationLtvPct;
    }
    if (lendingInfo.leverageX === undefined && leverageX !== undefined) {
      lendingInfo.leverageX = leverageX;
    }
    if (lendingInfo.borrowAprPct === undefined && borrowAprPct !== undefined) {
      lendingInfo.borrowAprPct = borrowAprPct;
    }
    if (lendingInfo.explicitBorrowUsd === undefined && explicitBorrowUsd !== null) {
      lendingInfo.explicitBorrowUsd = explicitBorrowUsd;
    }
  }

  if (lpInfo && !lpInfo.protocol) {
    lpInfo.protocol = detectLpProtocolInText(prompt);
  }
  if (lpInfo && borrowSwapToBasePct !== undefined && lpInfo.borrowSwapToBasePct === undefined) {
    lpInfo.borrowSwapToBasePct = borrowSwapToBasePct;
  }
  if (lpInfo && lpInfo.directFractionPct === undefined && lpLegWeight !== undefined) {
    lpInfo.directFractionPct = lpLegWeight;
  }
  if (
    !lpInfo &&
    (lpRange !== null || lpAprPct !== undefined || detectLpProtocolInText(prompt) !== null)
  ) {
    const lpProto = detectLpProtocolInText(prompt);
    if (
      lpRange !== null ||
      lpAprPct !== undefined ||
      /\blp\b|\bclmm\b|whirlpools?|\bdlmm\b|thanh\s*khoản|liquidity/i.test(prompt)
    ) {
      const explicitPair = extractExplicitPairSymbols(prompt);
      lpInfo = {
        protocol: lpProto,
        pairSymbols: explicitPair ?? [fallbackBaseSym, /\busdt\b/i.test(prompt) ? "USDT" : "USDC"],
        ...(borrowSwapToBasePct !== undefined ? { borrowSwapToBasePct } : {}),
        ...(lpLegWeight !== undefined ? { directFractionPct: lpLegWeight } : {}),
        ...(lpAprPct !== undefined ? { lpAprPct } : {}),
      };
    }
  }

  // ── Requested Outputs & Expected Step Count ───────────────────────────
  const stepCountMatch = prompt.match(
    /(?:chuỗi|quy\s*trình(?:\s*thực\s*thi)?|luồng)\s*(\d+)\s*bước|(\d+)[\s-]*step\s*(?:chain|workflow|pipeline|execution|strategy)/i,
  );
  const explicitStepCount = stepCountMatch
    ? Number(stepCountMatch[1] ?? stepCountMatch[2])
    : null;

  const promptWithoutNegatedLiq = prompt.replace(NEGATED_LIQUIDATION_PHRASE_RE, " ");
  const requestedOutputs: RequestedOutputs = {
    liquidationPrice:
      /giá\s*thanh\s*lý|liquidation\s*price|liq\.?\s*price|ngưỡng\s*thanh\s*lý|thanh\s*lý/i.test(
        promptWithoutNegatedLiq,
      ),
    netPnl:
      /lợi\s*nhuận\s*ròng|(?:lãi\s*(?:\/|\s*)?lỗ|lỗ\s*(?:\/|\s*)?lãi)\s*ròng|\bnet\s*pnl\b|\bnet\s*profit\b|\bpnl\b|dòng\s*tiền\s*ròng/i.test(
        prompt,
      ),
    shockTable:
      shockRange !== null ||
      /bảng\s*sốc|ma\s*trận\s*sốc|shock\s*(?:table|matrix)|stress\s*(?:table|matrix)/i.test(
        prompt,
      ),
    executionPipeline:
      /chuỗi\s*(?:quy\s*trình|thực\s*thi|\d+\s*bước)|quy\s*trình\s*thực\s*thi|(?:dựng\s+)?(?:các\s+)?bước\s*thực\s*thi|luồng(?:\s*thực\s*thi)?|từng\s*bước|mô\s*phỏng\s*giao\s*dịch|execution\s*(?:flow|pipeline|steps?)|step[\s-]*by[\s-]*step|multi[\s-]*tab|\bpipeline\b/i.test(
        prompt,
      ) || protocolSteps.length >= 2,
    expectedStepCount:
      explicitStepCount && Number.isFinite(explicitStepCount) && explicitStepCount >= 2
        ? explicitStepCount
        : protocolSteps.length >= 2
          ? protocolSteps.length
          : null,
    historicalBacktest:
      /(?:backtest\s*(?:lịch\s*sử\s*)?90|lịch\s*sử\s*90\s*ngày|90[\s-]*(?:ngày|d|days?)\s*(?:thật|lịch\s*sử|historical|backtest)|90[\s-]*(?:ngày|days?|d)\b[^?.!]{0,40}\bbacktest\b|\bbacktest\b[^?.!]{0,40}90[\s-]*(?:ngày|d|days?)|nến\s*thật\s*90|historical[\s-]?backtest)/i.test(
        prompt,
      ),
  };

  return {
    capital,
    lpRange,
    lpRangeLowerPct: lpRange?.lowerPct ?? null,
    lpRangeUpperPct: lpRange?.upperPct ?? null,
    shockRange,
    pointShockPct,
    stopLossPct,
    takeProfitPct,
    horizonDays,
    staking: stakingInfo,
    lending: lendingInfo,
    lp: lpInfo,
    allocationLegs,
    protocolSteps,
    requestedOutputs,
    ...(explicitNoLeverage ? { explicitNoLeverage: true } : {}),
    ...(walletAddress ? { walletAddress } : {}),
    ...(hedgeShiftPct !== undefined ? { hedgeShiftPct } : {}),
    ...(goldWeightPct !== undefined ? { goldWeightPct } : {}),
    ...(usdcWeightPct !== undefined ? { usdcWeightPct } : {}),
  };
}

/**
 * Pure intent helper detecting cross-asset Spot vs CLMM LP comparisons where the user compares
 * entering a distinct non-quote asset (e.g. memecoin WIF, BONK, JUP) against deploying into a
 * CLMM LP pool on another base asset (e.g. LP SOL/USDC ±8% for 14 days).
 * Prevents pure same-asset CLMM LP fast-paths and single-token Quick Verdict from dropping the altcoin.
 */
export function isCrossAssetSpotVsLpPrompt(
  prompt: string,
  parsedParams?: ParsedPromptParameters,
): boolean {
  const params = parsedParams ?? parsePromptParameters(prompt);

  // Exclude edits, multi-pool loss-budget scans, wallet surgery, goal-seek, backtest, leverage/borrow, staking, and multi-branch splits
  if (
    /(?:thêm\s+(?:thanh\s*trượt|biến|cột|cảnh\s*báo|biểu\s*đồ|kịch\s*bản|dòng|slider|input)|cập\s*nhật\s*(?:công\s*thức|micro[\s-]?app|bảng\s*tính|thanh\s*trượt)|sửa\s*(?:công\s*thức|micro[\s-]?app|thanh\s*trượt|bảng\s*tính)|chỉnh\s*sửa\s*(?:micro[\s-]?app|công\s*thức)|nâng\s*cấp\s*micro[\s-]?app|add\s+(?:a\s+|an\s+)?(?:slider|input|variable|column|alert|chart|scenario|fee\s+slider|slippage\s+slider)|(?:update|edit|modify|evolve)\s+(?:the\s+)?(?:formula|micro[\s-]?app|calculator|slider|app|model))/i.test(
      prompt,
    ) ||
    /(?:3\s*(?:phương\s*án|chiến\s*lược|option|strateg)|bàn\s*so\s*sánh|tự\s*quét\s*(?:các\s*)?pool|quét\s*(?:các\s*)?pool\s*uy\s*tín|ngân\s*sách\s*chịu\s*lỗ|không\s*(?:muốn\s*)?lỗ\s*(?:quá|hơn)\s*\$?\s*\d|lỗ\s*tối\s*đa\s*\$?\s*\d|max\s*loss\s*(?:budget\s*)?\$?\s*\d|loss\s*budget|scan\s*(?:trusted\s*)?pools|propose\s*3\s*(?:strategies|options))/i.test(
      prompt,
    ) ||
    /(?:phẫu\s*thuật|tái\s*cân\s*bằng\s*(?:ví|danh\s*mục)|wallet\s*surgery|rebalance\s*(?:my\s*)?wallet|(?:audit|check|scan|inspect|analyze|review)\s+(?:my\s+|this\s+|connected\s+)?wallet|wallet\s+(?:audit|check|scan|health|risk|review|rebalance)|kiểm\s*(?:tra|toán)\s*ví|đánh\s*giá\s*ví|quét\s*toàn\s*bộ\s*(?:token|ví)|danh\s*mục\s*ví|ví\s*solana|ví\s*demo|toly\.sol|binance\s*solana\s*vault|wallet.*portfolio|wallet.*holdings|connected\s*wallet|stress[\s-]?test.*ví|mô\s*phỏng.*ví)/i.test(
      prompt,
    ) ||
    params.requestedOutputs.historicalBacktest ||
    params.lending !== null ||
    params.staking !== null ||
    params.allocationLegs.length >= 2 ||
    params.protocolSteps.some(
      (s) => s.action === "collateral_borrow" || s.action === "stake",
    ) ||
    /(?<!\bcho\s+)\bvay\b|\bborrow(?:ing|ed)?\b|đòn\s*bẩy|\bleverage\b|kamino|marginfi|\bdrift\b|thế\s*chấp|collateral(?:ize)?|thanh\s*lý|liquidation|\bltv\b|health\s*factor/i.test(
      stripNegatedLeverageAndLiqCues(prompt),
    )
  ) {
    return false;
  }

  // Must explicitly reference a CLMM LP option
  const hasLpSignal =
    params.lp !== null ||
    params.lpRange !== null ||
    params.protocolSteps.some((s) => s.action === "lp_deposit") ||
    /\b(?:clmm|whirlpool|dlmm)\b|\blp\b\s+[A-Za-z0-9]{2,10}\s*\/\s*[A-Za-z0-9]{2,10}|(?:bỏ|nạp|rải|gửi|vào|put|deposit)\s+(?:[^?.!]{0,24}\s+)?\blp\b/i.test(
      prompt,
    );
  if (!hasLpSignal) return false;

  // Must explicitly express a choice or comparison between two options
  const hasComparisonCue =
    /(?:\bhay\b|\bhoặc\b|\bvs\.?\b|\bversus\b|so\s*sánh|\bcompare\b|\bor\b)/i.test(
      prompt,
    );
  if (!hasComparisonCue) return false;

  // Extract all distinct non-quote asset symbols mentioned in the prompt
  const { primarySymbol, secondarySymbols } = extractPromptSymbols(prompt);
  const distinctNonQuote = Array.from(
    new Set(
      [...(primarySymbol ? [primarySymbol] : []), ...secondarySymbols]
        .map((s) => s.toUpperCase())
        .filter((s) => !STABLE_SYMBOLS.has(s)),
    ),
  );
  if (distinctNonQuote.length < 2) return false;

  // Exclude single non-stable LP pairs like "WIF/SOL" when no third external asset is being compared
  const pairUpper = new Set(
    (params.lp?.pairSymbols ?? []).map((s) => s.toUpperCase()),
  );
  if (pairUpper.size >= 2) {
    const externalNonQuote = distinctNonQuote.filter((s) => !pairUpper.has(s));
    return externalNonQuote.length >= 1;
  }

  return true;
}

/**
 * Pure intent helper identifying unleveraged single-pool CLMM LP vs Spot/HODL simulation prompts
 * (symmetric or asymmetric range, e.g. "Mô phỏng nạp $5,000 vào pool LP SOL/USDC khung bất đối xứng
 * -12% đến +20% trong 30 ngày, so sánh với giữ Spot").
 * Strictly returns `false` when leverage/borrow/Kamino, liquid staking/Jito, multi-branch allocations,
 * cross-asset Spot vs LP comparisons, multi-protocol chains, 90d historical backtest, wallet surgery,
 * loss-budget scans, goal-seek solvers, GenUI edits, or verdict-only checks are requested.
 */
export function isPureUnleveragedClmmLp(
  prompt: string,
  parsedParams?: ParsedPromptParameters,
): boolean {
  const params = parsedParams ?? parsePromptParameters(prompt);

  // Never hijack cross-asset Spot vs LP comparisons (e.g. "WIF hay LP SOL/USDC ±8%")
  if (isCrossAssetSpotVsLpPrompt(prompt, params)) {
    return false;
  }

  // Exclude GenUI in-place edit, multi-pool loss budget, wallet surgery, and goal-seek custom calculators
  if (
    /(?:thêm\s+(?:thanh\s*trượt|biến|cột|cảnh\s*báo|biểu\s*đồ|kịch\s*bản|dòng|slider|input)|cập\s*nhật\s*(?:công\s*thức|micro[\s-]?app|bảng\s*tính|thanh\s*trượt)|sửa\s*(?:công\s*thức|micro[\s-]?app|thanh\s*trượt|bảng\s*tính)|chỉnh\s*sửa\s*(?:micro[\s-]?app|công\s*thức)|nâng\s*cấp\s*micro[\s-]?app|add\s+(?:a\s+|an\s+)?(?:slider|input|variable|column|alert|chart|scenario|fee\s+slider|slippage\s+slider)|(?:update|edit|modify|evolve)\s+(?:the\s+)?(?:formula|micro[\s-]?app|calculator|slider|app|model))/i.test(
      prompt,
    ) ||
    /(?:3\s*(?:phương\s*án|chiến\s*lược|option|strateg)|bàn\s*so\s*sánh|tự\s*quét\s*(?:các\s*)?pool|quét\s*(?:các\s*)?pool\s*uy\s*tín|ngân\s*sách\s*chịu\s*lỗ|không\s*(?:muốn\s*)?lỗ\s*(?:quá|hơn)\s*\$?\s*\d|lỗ\s*tối\s*đa\s*\$?\s*\d|max\s*loss\s*(?:budget\s*)?\$?\s*\d|loss\s*budget|scan\s*(?:trusted\s*)?pools|propose\s*3\s*(?:strategies|options))/i.test(
      prompt,
    ) ||
    /(?:phẫu\s*thuật|tái\s*cân\s*bằng\s*(?:ví|danh\s*mục)|wallet\s*surgery|rebalance\s*(?:my\s*)?wallet|(?:audit|check|scan|inspect|analyze|review)\s+(?:my\s+|this\s+|connected\s+)?wallet|wallet\s+(?:audit|check|scan|health|risk|review|rebalance)|kiểm\s*(?:tra|toán)\s*ví|đánh\s*giá\s*ví|quét\s*toàn\s*bộ\s*(?:token|ví)|danh\s*mục\s*ví|ví\s*solana|ví\s*demo|toly\.sol|binance\s*solana\s*vault|wallet.*portfolio|wallet.*holdings|connected\s*wallet|stress[\s-]?test.*ví|mô\s*phỏng.*ví)/i.test(
      prompt,
    ) ||
    /cần\s*(?:tối\s*thiểu\s*)?bao\s*nhiêu\s*vốn|kiếm\s*\$?\s*[\d,]+.*(?:tháng|month|mo)|target\s+monthly|goal[\s-]?seek|mục\s*tiêu.*(?:tháng|phí)|tiền\s*phí.*tháng|rủi\s*ro\s*văng\s*khung|đu\s*đỉnh|kẹp\s*hàng|gỡ\s*lỗ|về\s*bờ|bag\s*recovery|lệch\s*giá|depeg|chênh\s*lệch\s*(?:nasdaq|tradfi|giá)|tradfi|\barbitrage\b|\barb\b/i.test(
      prompt,
    )
  ) {
    return false;
  }

  // Exclude 90d historical backtest (handled by dedicated historical-backtest route with real OHLCV candles)
  if (params.requestedOutputs.historicalBacktest) {
    return false;
  }

  // Exclude ANY leverage, borrow, Kamino/Marginfi/Drift, or liquid staking (Jito/Marinade)
  if (
    params.lending !== null ||
    params.staking !== null ||
    params.protocolSteps.some(
      (s) => s.action === "collateral_borrow" || s.action === "stake",
    ) ||
    /vay\s|borrow|đòn\s*bẩy|leverage|kamino|marginfi|\bdrift\b|thế\s*chấp|collateral(?:ize)?|thanh\s*lý|liquidation|chi\s*tiêu|sinh\s*hoạt|living\s*expense|\bltv\b|health\s*factor|\b(?:jitosol|msol|bsol)\b|liquid\s*stak|\bstak(?:e|ing)\b[^?.!]{0,30}(?:jito|marinade|sol)/i.test(
      stripNegatedLeverageAndLiqCues(prompt),
    )
  ) {
    return false;
  }

  // Exclude explicit multi-protocol chains and parallel multi-branch allocations (e.g. 60% Spot + 40% LP)
  if (params.allocationLegs.length >= 2) {
    return false;
  }
  const hasSplitVerb =
    /\b(?:chia|phân\s*bổ|tỷ\s*trọng|split|allocate|allocation)\b/i.test(prompt);
  if (hasSplitVerb) {
    const hasSpotAndLpSplit =
      /\bspot\b/i.test(prompt) &&
      /\blp\b|thanh\s*khoản|whirlpool|orca|raydium|meteora/i.test(prompt);
    const hasHedgeOrReserveLeg =
      /\bpaxg\b|\bgold\b|vàng|tiền\s*mặt|giữ\s*(?:lại\s*)?(?:\d+%\s*)?usdc|dự\s*phòng|cash\s*reserve|stable\s*buffer/i.test(
        prompt,
      );
    if (hasSpotAndLpSplit || hasHedgeOrReserveLeg) {
      return false;
    }
  }
  const distinctNonReserveProtocols = new Set(
    params.protocolSteps
      .map((s) => s.protocol)
      .filter((p): p is DetectedProtocol => p !== null && p !== "reserve"),
  );
  const hasExplicitStepChain =
    /(?:bước\s*1\b[\s\S]{0,400}bước\s*2\b|step\s*1\b[\s\S]{0,400}step\s*2\b|chuỗi\s*\d+\s*bước|nối\s*tiếp|\d+[\s-]*step\s*(?:chain|workflow|pipeline|strategy))/i.test(
      prompt,
    );
  if (hasExplicitStepChain && distinctNonReserveProtocols.size >= 2) {
    return false;
  }

  // Exclude quick-verdict-only prompts when no LP range was specified
  const hasVerdictOnlyCue =
    /(?:phán\s*quyết(?:\s+nhanh)?|\bverdict\b|\bcheck\s+risk\b|\bsafe\s+to\s+(?:buy|enter|ape)\b|an\s+toàn\s*(?:không|ko|chưa|\?)|có\s+nên\s+(?:vào|mua|xuống\s+tiền))/i.test(
      prompt,
    );
  if (hasVerdictOnlyCue && params.lpRange === null) {
    return false;
  }

  // Require positive pure CLMM LP signal: explicit LP step, LP range + pool/LP context, or LP vs Spot/HODL phrasing
  const hasLpSignal =
    params.protocolSteps.some((s) => s.action === "lp_deposit") ||
    (params.lpRange !== null &&
      /\b(?:lp|pool|clmm|whirlpool|orca|raydium|meteora|dlmm)\b|thanh\s*khoản|liquidity/i.test(
        prompt,
      )) ||
    /\b(?:clmm|whirlpool|dlmm|impermanent\s*loss|\bil\b)\b|phí\s*lp|cung\s+cấp\s+thanh\s+khoản|provide\s+liquidity|\bpool\s*lp\b|\blp\s*pool\b|(?:nạp|rải|gửi|đưa|vào|add|open|deposit|deploy)\s+(?:[^?.!]{0,32}\s+)?\blp\b|\blp\b[^?.!]{0,60}(?:\bhodl\b|\bspot\b|giữ\s+spot|khung|range|±|bất\s*đối\s*xứng|asymmetric)|(?:\bhodl\b|\bspot\b|giữ\s+spot)[^?.!]{0,60}\blp\b/i.test(
      prompt,
    );

  return hasLpSignal;
}

/**
 * Pure valuation step: resolves token-denominated principal (e.g. 100 SOL) into USD
 * using live market prices without mutating the original ParsedPromptParameters object.
 */
export function resolvePromptParametersWithPrices(
  params: ParsedPromptParameters,
  priceBySymbol: Record<string, number>,
): ParsedPromptParameters {
  const principal = params.capital.principal;
  if (!principal || principal.denomination !== "token") {
    return params;
  }

  const targetUpper = principal.unit.toUpperCase();
  let matchedPrice: number | null = null;
  for (const [sym, price] of Object.entries(priceBySymbol)) {
    if (!Number.isFinite(price) || price <= 0) continue;
    if (sym.toUpperCase() === targetUpper) {
      matchedPrice = price;
      break;
    }
  }
  // Fallback for LSTs like jitoSOL/mSOL using SOL price if exact LST price isn't in price map
  if (matchedPrice === null && (targetUpper === "JITOSOL" || targetUpper === "MSOL" || targetUpper === "WSOL")) {
    for (const [sym, price] of Object.entries(priceBySymbol)) {
      if (sym.toUpperCase() === "SOL" && Number.isFinite(price) && price > 0) {
        matchedPrice = price;
        break;
      }
    }
  }

  if (matchedPrice === null) return params;

  const valuedUsd = Math.round(clampNum(principal.amount * matchedPrice, 1, 10_000_000));
  return {
    ...params,
    capital: {
      ...params.capital,
      resolvedUsd: valuedUsd,
      valuationPriceUsd: matchedPrice,
    },
  };
}

/**
 * Projects structured ParsedPromptParameters (or PromptIntentContext) into the legacy
 * ExtractedOverrides shape expected by WhiteboardNodeParams & existing callers/tests.
 */
export function projectLegacyOverrides(
  input: ParsedPromptParameters | PromptIntentContext,
): ExtractedOverrides {
  const params = "params" in input ? input.params : input;
  const overrides: ExtractedOverrides = {};

  // Use resolved USD principal if available; ONLY fall back to explicitBorrowUsd
  // when no principal exists (e.g. "Vay $3,000 trên Kamino"). NEVER emit raw token count as USD!
  const effectiveCapitalUsd =
    params.capital.resolvedUsd ??
    (params.capital.principal === null ? params.capital.explicitBorrowUsd : null);

  if (effectiveCapitalUsd !== null && Number.isFinite(effectiveCapitalUsd) && effectiveCapitalUsd >= 1) {
    overrides.capitalUsd = Math.round(Math.min(effectiveCapitalUsd, 1_000_000));
  }

  if (params.capital.maxLossUsd !== null && params.capital.maxLossUsd >= 20) {
    overrides.maxLossUsd = params.capital.maxLossUsd;
  }

  if (params.walletAddress) {
    overrides.walletAddress = params.walletAddress;
  }

  if (params.lpRange) {
    overrides.rangeMinPct = -clampNum(params.lpRange.lowerPct, 1, 75);
    overrides.rangeMaxPct = clampNum(params.lpRange.upperPct, 1, 150);
  }

  if (params.pointShockPct !== null) {
    overrides.shockPct = params.pointShockPct;
  }

  if (params.hedgeShiftPct !== undefined) {
    overrides.hedgeShiftPct = params.hedgeShiftPct;
  }

  if (params.goldWeightPct !== undefined) {
    overrides.goldWeightPct = params.goldWeightPct;
  }

  if (params.usdcWeightPct !== undefined) {
    overrides.usdcWeightPct = params.usdcWeightPct;
  }

  if (params.horizonDays !== null) {
    overrides.horizonDays = params.horizonDays;
  }

  if (params.stopLossPct !== null) {
    overrides.stopLossPct = params.stopLossPct;
  }

  if (params.takeProfitPct !== null) {
    overrides.takeProfitPct = params.takeProfitPct;
  }

  return overrides;
}

export function resolveIntentWithMarketPrices(
  ctx: PromptIntentContext,
  priceBySymbol: Record<string, number>,
): PromptIntentContext {
  const nextParams = resolvePromptParametersWithPrices(ctx.params, priceBySymbol);
  if (nextParams === ctx.params) return ctx;
  return {
    ...ctx,
    params: nextParams,
    overrides: projectLegacyOverrides(nextParams),
  };
}
