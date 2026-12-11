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

/**
 * Lean offline / no-API-key fallback ONLY for the 4 Starter Cards (plus `.sol` wallet audit).
 * Emits typed `StrategyIR` directly so it compiles through the exact same `StrategyCompiler`.
 * ZERO Regex!
 */
export function buildStarterFallbackIR(
  prompt: string,
  uiLocale?: "vi" | "en",
  activeSymbol = "SOL",
): StrategyIR {
  const locale = detectLocaleSimple(prompt, uiLocale);
  const lower = prompt.toLowerCase();
  const words = splitWords(prompt);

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
      targetWallet: wantsDemo ? "demo" : solDomain ?? base58Wallet ?? "toly.sol",
      legs: [],
    };
  }

  // Starter Card 1: 100 SOL Jito -> Kamino 40% -> Orca +-15% Diamond Chain
  if (lower.includes("jito") && lower.includes("kamino") && (lower.includes("orca") || lower.includes("lp"))) {
    const ir: StrategyIR = {
      mode: "strategy",
      locale,
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8, liquidationThresholdPct: 80, loopIterations: 1 },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow_kamino", sharePct: 100 } },
      ],
    };
    return validateStrategyIR(ir).ir ?? ir;
  }

  // Starter Card 2: $3,000 Crypto + RWA Loss Budget 3-Option Desk
  if (
    lower.includes("3 phương án") ||
    lower.includes("3 strategy") ||
    lower.includes("3 options") ||
    lower.includes("lỗ tối đa") ||
    lower.includes("lỗ quá") ||
    lower.includes("max loss")
  ) {
    return {
      mode: "strategy",
      locale,
      capital: { amount: 3_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 30 },
      maxLossUsd: 300,
      crashShockPct: -30,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [],
    };
  }

  // Starter Card 3: 90d Real CoinGecko Backtest CLMM LP +-15%
  if (lower.includes("backtest") || lower.includes("clmm") || lower.includes(" lp ")) {
    const matchedTicker =
      words
        .map((w) => w.replace("$", "").split("/")[0].toUpperCase())
        .find((w) => KNOWN_TICKERS.includes(w)) ?? activeSymbol;
    return {
      mode: "strategy",
      locale,
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      shockRange: { minPct: -40, maxPct: 50 },
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [
        { id: "lp_main", kind: "clmm-lp", dex: "orca", baseAsset: matchedTicker, quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
      ],
    };
  }

  // Generic offline fallback: token-audit spot check for mentioned or active asset
  const targetSym =
    words
      .map((w) => w.replace("$", "").toUpperCase())
      .find((w) => KNOWN_TICKERS.includes(w)) ?? activeSymbol;
  return {
    mode: "token-audit",
    locale,
    capital: { amount: 2_000, denomination: "usd", symbol: "USDC" },
    horizonDays: 30,
    shockRange: { minPct: -30, maxPct: 50 },
    wantsBacktest90d: false,
    leverageAllowed: false,
    legs: [
      { id: "spot_main", kind: "spot", asset: targetSym, funding: { source: "wallet", weightPct: 100 }, stopLossPct: 15, takeProfitPct: 35 },
    ],
  };
}
