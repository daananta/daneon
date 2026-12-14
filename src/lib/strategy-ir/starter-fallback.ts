import { denied, readIntent } from "@/lib/harness/intent";
import { explicitReplayPair } from "./lp-replay";
import type { StrategyIR } from "./schema";
import { normalizeAssetSymbol, validateStrategyIR } from "./validator";

const COMPARE_CONNECTOR_WORDS = new Set([
  "VS", "AND", "VA", "VÀ", "WITH", "CÙNG", "VỚI", "OR", "HOẶC", "COMPARE",
]);

const BASE58_CHARS = new Set(
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".split(""),
);

const KNOWN_TICKERS = [
  "SOL", "WIF", "JUP", "BONK", "PAXG", "NVDAX", "RAY", "ORCA", "JTO",
  "PYTH", "WETH", "CBBTC", "WBTC", "POPCAT", "PENGU", "TRUMP", "ZEC",
];

function isBase58String(token: string): boolean {
  if (token.length < 32 || token.length > 44) return false;
  for (let i = 0; i < token.length; i += 1) {
    if (!BASE58_CHARS.has(token[i])) return false;
  }
  return true;
}

function isHexString(token: string): boolean {
  for (let i = 0; i < token.length; i += 1) {
    const c = token.charCodeAt(i);
    const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
    if (!ok) return false;
  }
  return true;
}

function splitWords(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch <= " " || ch === "," || ch === ";" || ch === "(" || ch === ")" || ch === ":" || ch === "!" || ch === "?") {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Match only an explicitly scoped USDC conversion. A collateral LTV or
// a staking rate elsewhere in the prompt cannot set the LP allocation.
function readBorrowedSwapPct(text: string): number | undefined {
  const explicit = /(?:swap|đổi|dùng|convert)\s+(\d{1,3})\s*%\s*(?:of\s+(?:the\s+)?)?(?:borrowed\s+|số\s+)?usdc\b/i.exec(text);
  if (explicit && Number(explicit[1]) <= 100) return Number(explicit[1]);
  return /\b50\s*\/\s*50\b/.test(text) ? 50 : undefined;
}

function starterTerms(text: string) {
  const days = Number(/\b(\d{1,3})\s*(?:days?|ngày|d)\b/i.exec(text)?.[1]);
  const range = Number(/(?:±|\+\/-)\s*(\d{1,2})\s*%/.exec(text)?.[1]);
  const ltv = Number(/(?:\bltv\b\s*(?:of\s+)?|kamino\s+)(\d{1,2})\s*%/i.exec(text)?.[1] ??
    /\b(\d{1,2})\s*%\s*ltv\b/i.exec(text)?.[1]);
  return {
    days: days >= 1 && days <= 730 ? days : 30,
    range: range >= 2 && range <= 85 ? range : 15,
    ltv: ltv > 0 && ltv <= 95 ? ltv : 40,
  };
}

export function detectLocaleSimple(prompt: string, uiLocale?: "vi" | "en"): "vi" | "en" {
  const viChars = "ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ";
  const lower = prompt.toLowerCase();
  for (let i = 0; i < lower.length; i += 1) {
    if (viChars.includes(lower[i])) return "vi";
  }
  const enHints = ["run a ", "i have ", "check ", "audit ", "rebalance ", "compare ", "backtest ", "write a "];
  for (const h of enHints) {
    if (lower.includes(h)) return "en";
  }
  return uiLocale ?? "en";
}

/**
 * Pure structural guard (0 Regex!) for EVM `0x...` addresses and malformed Base58 addresses
 * before any LLM or RPC calls are made.
 */
export function detectStructuralInvalidAddress(
  prompt: string,
): "evm-address" | "invalid-address" | null {
  const words = splitWords(prompt);
  for (const w of words) {
    if ((w.startsWith("0x") || w.startsWith("0X")) && w.length >= 16 && isHexString(w.slice(2))) {
      return "evm-address";
    }
  }
  // Standalone single-token malformed Solana address (no spaces, 20-55 chars, not a ticker/URL/.sol)
  const trimmed = prompt.trim();
  if (
    trimmed.length >= 20 &&
    trimmed.length <= 55 &&
    !trimmed.includes(" ") &&
    !trimmed.includes("/") &&
    !trimmed.includes(".") &&
    !isBase58String(trimmed)
  ) {
    return "invalid-address";
  }
  return null;
}

/**
 * Deterministic direct routing for explicit slash commands (`/compare`, `/whale`) — 0 Regex, 0 LLM calls.
 */
export function tryParseExplicitCommandToIR(
  prompt: string,
  uiLocale?: "vi" | "en",
): StrategyIR | null {
  const trimmed = prompt.trim();
  const locale = detectLocaleSimple(trimmed, uiLocale);
  const lower = trimmed.toLowerCase();

  if (lower.startsWith("/compare")) {
    const raw = splitWords(trimmed.slice(8).replaceAll("/", " ").replaceAll("&", " ").replaceAll("+", " "))
      .map((w) => {
        let s = w.startsWith("$") ? w.slice(1) : w;
        while (s.endsWith(".")) s = s.slice(0, -1);
        return s.toUpperCase();
      })
      .filter((w) => w.length >= 2 && w.length <= 12 && !COMPARE_CONNECTOR_WORDS.has(w));
    const deduped = Array.from(new Map(raw.map((w) => [w, normalizeAssetSymbol(w)] as const)).values());
    const symbols = deduped.length >= 2 ? deduped.slice(0, 4) : ["SOL", "PAXG", "JUP"];
    return {
      mode: "compare",
      locale,
      capital: { amount: 0, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      compareSymbols: symbols,
      legs: [],
    };
  }

  if (lower.startsWith("/whale")) {
    const words = splitWords(trimmed.slice(6));
    const sym = words[0] ? words[0].replace("$", "").toUpperCase() : "SOL";
    return {
      mode: "whale",
      locale,
      capital: { amount: 0, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      whaleSymbol: sym,
      legs: [],
    };
  }

  return null;
}

// Read explicit amounts before splitWords removes separators in $3,000 or 0.05 SOL.
function tokenizeAmounts(text: string) {
  let normalized = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i].toUpperCase();
    if (ch !== "," || !"0123456789".includes(text[i-1]) || !"0123456789".includes(text[i+1])) {
      normalized += ch;
      continue;
    }
    const group = text.slice(i+1, i+4);
    const thousands = group.length === 3 && group.split("").every(c => "0123456789".includes(c)) &&
      !"0123456789".includes(text[i+4]) && !(text[i-1] === "0" && !"0123456789".includes(text[i-2]));
    if (!thousands) normalized += ".";
  }
  return splitWords(normalized);
}

/** An explicit quantity of either LP token is valued at the entry close. */
function replayPrincipal(parts: string[], base: string, quote: string): StrategyIR["capital"] | undefined {
  const symbols = new Set([base.toUpperCase(), quote.toUpperCase(), "SOL"]);
  for (const [i, part] of parts.entries()) {
    const token = /^(\d+(?:\.\d+)?)(K)?([\p{L}_][\p{L}\p{N}_-]*)?$/u.exec(part);
    if (!token) continue;
    const symbol = token[3] ?? parts[i + 1]?.split("/")[0];
    if (!symbol || !symbols.has(symbol) || ["D", "DAY", "DAYS", "NGÀY"].includes(symbol)) continue;
    const amount = Number(token[1]) * (token[2] ? 1000 : 1);
    return { denomination: "token", amount, symbol };
  }
}

/**
 * Deterministic templates for starter cards and recognized VI/EN requests.
 * Emits typed `StrategyIR` directly so it compiles through the exact same `StrategyCompiler`.
 */
export function buildStarterFallbackIR(
  prompt: string,
  uiLocale?: "vi" | "en",
  activeSymbol = "SOL",
  activeQuote = "USDC",
): StrategyIR {
  const locale = detectLocaleSimple(prompt, uiLocale);
  const lower = prompt.toLowerCase();
  const words = splitWords(prompt);

  const t = readIntent(prompt, locale);
  const none: StrategyIR = {
    mode: "out-of-scope", locale, capital: { amount: 0, denomination: "usd", symbol: "USDC" },
    horizonDays: 30, shockRange: { minPct: -40, maxPct: 40 }, wantsBacktest90d: false,
    leverageAllowed: false, legs: [],
  };

  // Starter Card 4: Wallet audit / rebalance (.sol or Base58 wallet)
  const solDomain = words.find((w) => w.toLowerCase().endsWith(".sol") && w.length > 4);
  const base58Wallet = words.find((w) => isBase58String(w));
  if (
    solDomain ||
    lower.includes("toly.sol") ||
    lower.includes("rebalance") ||
    lower.includes("tái cân bằng") ||
    lower.includes("kiểm toán ví") ||
    lower.includes("audit wallet")
  ) {
    const wantsDemo = lower.includes("demo") || lower.includes("ví giả lập");
    return {
      mode: "wallet-audit",
      locale,
      capital: { amount: 0, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      targetWallet: wantsDemo ? "demo" : solDomain ?? base58Wallet,
      legs: [],
    };
  }

  const parts = tokenizeAmounts(prompt);
  if (t.invalid || t.blockedBuy || denied(t.text, "trade|stake|staking|giao dich")) return none;
  const capital = t.capital;
  const common = { ...none, mode: "strategy" as const, horizonDays: t.days ?? 30 };
  if (capital && t.split && !t.borrow && !t.stake && t.reserve === undefined && !t.loss &&
      t.split[0] !== t.split[1] && !/\b(?:dca|stake|lp|supply|borrow|stop|cat lo)\b/.test(t.text)) {
    return { ...common, capital, legs: t.split.map((asset, i) => ({
      id: "spot_" + i, kind: "spot", asset, funding: { source: "wallet", weightPct: 50 },
    })) };
  }
  if (capital && t.weights && !t.borrow && !t.stake && !t.loss && !t.reserve && !t.equal &&
      t.weights.length <= 4 && t.weights.reduce((total, w) => total + w.pct, 0) === 100 &&
      t.weights.every(w => w.pct > 0 && Number.isInteger(w.pct)) &&
      new Set(t.weights.map(w => w.asset)).size === t.weights.length && !/\b(?:lp|dca|supply|trigger|backtest)\b/.test(t.text)) {
    return { ...common, capital, legs: t.weights.map(({ asset, pct }, i) => ({
      id: "spot_" + i, kind: "spot", asset, funding: { source: "wallet", weightPct: pct },
    })) };
  }
  const terms = starterTerms(lower);
  if (capital && t.stake && /\bjito\b/.test(t.text) && !t.banned.includes("jito") && !t.borrow &&
      (t.noLp || !/\b(?:lp|clmm)\b/.test(t.text)) && !t.equal && !t.loss && !t.reserve &&
      !/\b(?:dca|supply|mua|buy|marinade|blazestake|backtest)\b/.test(t.text)) {
    return { ...common, capital, legs: [
      { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL",
        apyPct: t.stakeApy ?? 7, funding: { source: "wallet", weightPct: 100 } },
    ] };
  }
  // Starter Card 1: 100 SOL Jito -> Kamino 40% -> Orca +-15% Diamond Chain
  if (capital && !t.noBorrow && !t.noLp && !t.onlyStake && !t.banned.length && !t.loss &&
      t.reserve === undefined && lower.includes("jito") && lower.includes("kamino") && lower.includes("orca") &&
      !/\b(?:loop|vong|dca|backtest|raydium|meteora|supply)\b/.test(t.text)) {
    const pct = readBorrowedSwapPct(lower);
    const ir: StrategyIR = {
      mode: "strategy",
      locale,
      capital,
      horizonDays: t.days ?? terms.days,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: t.stakeApy ?? 7, funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: terms.ltv, borrowAprPct: t.borrowApr ?? 8, liquidationThresholdPct: 80, loopIterations: 1 },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: terms.range, upperPct: terms.range, ...(pct !== undefined ? { swapRatioToBasePct: pct } : {}), funding: { source: "leg", legId: "borrow_kamino", sharePct: 100 } },
      ],
    };
    return validateStrategyIR(ir).ir ?? none;
  }

  // Starter Card 2: $3,000 Crypto + RWA Loss Budget 3-Option Desk
  if (capital && t.loss && !t.borrow && !t.stake && !t.noLp && !t.buy && !t.reserve) {
    return {
      mode: "strategy",
      locale,
      capital,
      horizonDays: t.days ?? terms.days,
      shockRange: { minPct: -30, maxPct: 30 },
      maxLossUsd: t.loss,
      crashShockPct: t.crashShockPct ?? -30,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [],
    };
  }

  // Starter Card 3 defaults to 90d. A shorter requested replay keeps its own horizon.
  if (t.replay && !t.noLp && !t.borrow && !t.stake) {
    const pair = explicitReplayPair(prompt);
    const matchedTicker = pair?.baseAsset ??
      words
        .map((w) => w.replace("$", "").split("/")[0].toUpperCase())
        .find((w) => KNOWN_TICKERS.includes(w)) ?? activeSymbol;
    const quote = pair?.quoteAsset ?? (matchedTicker.toUpperCase() === activeSymbol.toUpperCase() ? activeQuote : "USDC");
    const quantity = replayPrincipal(parts, matchedTicker, quote);
    return {
      mode: "strategy",
      locale,
      capital: quantity ?? capital ?? { amount: 5000, denomination: "usd", symbol: "USDC" },
      horizonDays: t.days ?? 90,
      shockRange: { minPct: -40, maxPct: 50 },
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [
        {
          id: "lp_main", kind: "clmm-lp", dex: "model", baseAsset: matchedTicker,
          quoteAsset: quote,
          lowerPct: terms.range, upperPct: terms.range,
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    };
  }

  // A non-starter is never an implicit $2,000 trade in the open chart.
  if (capital && t.buy && t.target && !t.stake && !t.borrow && !t.loss && t.reserve === undefined &&
      !t.equal && !/\b(?:dca|lp|clmm|supply|and|va)\b/.test(t.text)) {
    return { ...common, mode: "token-audit", capital, legs: [
      { id: "spot_main", kind: "spot", asset: t.target, funding: { source: "wallet", weightPct: 100 },
        ...(t.stop !== undefined ? { stopLossPct: t.stop } : {}), ...(t.take !== undefined ? { takeProfitPct: t.take } : {}) },
    ] };
  }
  return none;
}
