import type { LegFunding, StrategyIR, StrategyLeg } from "./schema";

export const STABLE_ASSET_SYMBOLS = new Set([
  "USDC",
  "USDT",
  "PYUSD",
  "USDY",
  "USDS",
  "USD",
]);

export const GOLD_RWA_SYMBOLS = new Set(["PAXG", "XAUT", "XAUT0"]);

export const LST_TO_UNDERLYING_MAP: Readonly<Record<string, string>> = {
  JITOSOL: "SOL",
  MSOL: "SOL",
  BSOL: "SOL",
  WSOL: "SOL",
};

export function normalizeAssetSymbol(raw: string): string {
  const trimmed = raw.trim();
  const withoutDollar = trimmed.startsWith("$") ? trimmed.slice(1) : trimmed;
  const upper = withoutDollar.toUpperCase();
  if (upper === "JITOSOL") return "jitoSOL";
  if (upper === "MSOL") return "mSOL";
  if (upper === "BSOL") return "bSOL";
  if (upper === "NVDAX") return "NVDAx";
  if (upper === "AAPLX") return "AAPLx";
  if (upper === "TSLAX") return "TSLAx";
  if (upper === "SPYX") return "SPYx";
  if (upper === "GOOGLX") return "GOOGLx";
  if (upper === "CBBTC") return "cbBTC";
  return upper || "SOL";
}

export function isStableAsset(symbol: string): boolean {
  return STABLE_ASSET_SYMBOLS.has(symbol.trim().toUpperCase());
}

export function isGoldRwaAsset(symbol: string): boolean {
  return GOLD_RWA_SYMBOLS.has(symbol.trim().toUpperCase());
}

/**
 * Canonical on-chain SPL asset symbol preserving distinct liquid staking tokens
 * (`jitoSOL`, `mSOL`, `bSOL` stay distinct from native `SOL`), while unifying
 * `USD` -> `USDC` and `WSOL` -> `SOL` (0 Regex).
 */
export function canonicalOnChainAsset(symbol: string): string {
  const norm = normalizeAssetSymbol(symbol);
  const upper = norm.toUpperCase();
  if (upper === "USD") return "USDC";
  if (upper === "WSOL") return "SOL";
  return norm;
}

export function sameOnChainAsset(a: string, b: string): boolean {
  return canonicalOnChainAsset(a).toUpperCase() === canonicalOnChainAsset(b).toUpperCase();
}

export function resolveWalletAsset(ir: StrategyIR): string {
  const norm = canonicalOnChainAsset(ir.capital.symbol);
  if (ir.capital.denomination === "usd") {
    return isStableAsset(norm) ? norm : "USDC";
  }
  return norm;
}

export function isValidIdentifierChar(code: number, isFirst: boolean): boolean {
  const isLower = code >= 97 && code <= 122;
  const isUpper = code >= 65 && code <= 90;
  const isDigit = code >= 48 && code <= 57;
  const isUnderscore = code === 95;
  if (isFirst) return isLower || isUpper || isUnderscore;
  return isLower || isUpper || isDigit || isUnderscore;
}

export function sanitizeLegId(raw: string): string {
  const trimmed = raw.trim();
  let out = "";
  for (let i = 0; i < trimmed.length && out.length < 64; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (isValidIdentifierChar(code, out.length === 0)) {
      out += trimmed[i];
    } else if (out.length > 0 && out[out.length - 1] !== "_") {
      out += "_";
    }
  }
  if (!out || !isValidIdentifierChar(out.charCodeAt(0), true)) {
    return "leg_1";
  }
  if (out.length <= 18) return out;
  let h = 2166136261;
  for (let i = 0; i < out.length; i += 1) {
    h = Math.imul(h ^ out.charCodeAt(i), 16777619);
  }
  const tag = (h >>> 0).toString(36).padStart(6, "0").slice(-6);
  return `${out.slice(0, 11)}_${tag}`;
}

export function getLegPrimaryAsset(leg: StrategyLeg): string {
  switch (leg.kind) {
    case "spot":
    case "supply":
    case "dca":
    case "reserve":
      return leg.asset;
    case "stake":
      return leg.outputAsset;
    case "borrow":
      return leg.borrowAsset;
    case "clmm-lp":
      return leg.baseAsset;
    case "conditional-trigger":
      return leg.watchAsset;
  }
}

export interface RequiredAssetsSummary {
  poolSymbols: string[];
  primaryAsset: string;
  needsJupiterQuote: boolean;
  needsRiskAudit: boolean;
  needsOhlcv90d: boolean;
  needsMultiPoolScan: boolean;
}

export function isLossBudgetMode(ir: StrategyIR): boolean {
  return (
    ir.mode === "strategy" &&
    ir.maxLossUsd !== undefined &&
    ir.maxLossUsd > 0 &&
    !ir.legs.some((l) => l.kind === "borrow" || l.kind === "dca")
  );
}

/**
 * Pure TypeScript extraction of all assets & live data feeds required by a StrategyIR (0 Regex).
 */
export function extractRequiredAssets(ir: StrategyIR): RequiredAssetsSummary {
  const orderedVolatile: string[] = [];
  const seen = new Set<string>();

  const addSymbol = (raw: string | undefined) => {
    if (!raw) return;
    const norm = normalizeAssetSymbol(raw);
    const upper = norm.toUpperCase();
    if (isStableAsset(upper)) return;
    const lookup = canonicalOnChainAsset(norm);
    const key = lookup.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      orderedVolatile.push(lookup);
    }
  };

  // A token audit inspects the requested identity even for a stablecoin ticker.
  const auditAsset = ir.mode === "token-audit" ? ir.legs.find((leg) => leg.kind === "spot")?.asset : undefined;
  if (auditAsset && isStableAsset(auditAsset)) orderedVolatile.push(auditAsset);
  if (ir.mode === "compare" && ir.compareSymbols) {
    for (const s of ir.compareSymbols) addSymbol(s);
  }
  if (ir.mode === "whale" && ir.whaleSymbol) {
    addSymbol(ir.whaleSymbol);
  }

  for (const leg of ir.legs) {
    switch (leg.kind) {
      case "spot":
      case "dca":
        addSymbol(leg.asset);
        break;
      case "clmm-lp":
        addSymbol(leg.baseAsset);
        addSymbol(leg.quoteAsset);
        break;
      case "stake":
        addSymbol(leg.inputAsset);
        break;
      case "supply":
        addSymbol(leg.asset);
        break;
      case "borrow":
        addSymbol(leg.borrowAsset);
        break;
      case "conditional-trigger":
        addSymbol(leg.watchAsset);
        break;
      case "reserve":
        break;
    }
  }

  if (ir.capital.denomination === "token") {
    addSymbol(ir.capital.symbol);
  }

  const needsMultiPoolScan = isLossBudgetMode(ir);

  if (needsMultiPoolScan) {
    addSymbol("SOL");
    addSymbol("PAXG");
  }

  // Prefer a volatile crypto asset as primaryAsset over low-beta Gold RWA when both exist
  // (e.g. Kamino USDC + PAXG + SOL -> shock SOL, apply gold low beta to PAXG).
  const firstCrypto = orderedVolatile.find((sym) => !isGoldRwaAsset(sym));
  const primaryAsset = firstCrypto ?? orderedVolatile[0] ?? "SOL";
  if (orderedVolatile.length === 0) {
    orderedVolatile.push("SOL");
  }

  return {
    poolSymbols: orderedVolatile,
    primaryAsset,
    needsJupiterQuote: ir.mode === "token-audit",
    needsRiskAudit: ir.mode === "token-audit",
    needsOhlcv90d: ir.wantsBacktest90d || ir.mode === "token-audit" || needsMultiPoolScan,
    needsMultiPoolScan,
  };
}

export function defaultLiqThresholdForAsset(asset: string): number {
  const upper = asset.trim().toUpperCase();
  if (isStableAsset(upper)) return 90;
  if (upper === "SOL" || upper === "JITOSOL" || upper === "MSOL" || upper === "BSOL") return 80;
  return 75;
}

export function normalizeLegFields(leg: StrategyLeg): StrategyLeg {
  const id = sanitizeLegId(leg.id);
  const normFunding = (f: LegFunding): LegFunding =>
    f.source === "leg"
      ? { source: "leg", legId: sanitizeLegId(f.legId), sharePct: f.sharePct }
      : { source: "wallet", weightPct: f.weightPct };

  switch (leg.kind) {
    case "spot": {
      const funding = normFunding(leg.funding);
      const effectiveW =
        funding.source === "wallet" && funding.weightPct === 0 && leg.weightPct && leg.weightPct > 0
          ? leg.weightPct
          : funding.source === "wallet"
            ? funding.weightPct
            : undefined;
      return {
        ...leg,
        id,
        asset: normalizeAssetSymbol(leg.asset),
        funding:
          funding.source === "wallet" && effectiveW !== undefined
            ? { source: "wallet", weightPct: effectiveW }
            : funding,
        ...(leg.stopLossPct !== undefined ? { stopLossPct: Math.abs(leg.stopLossPct) } : {}),
      };
    }
    case "stake":
      return { ...leg, id, outputAsset: normalizeAssetSymbol(leg.outputAsset), funding: normFunding(leg.funding) };
    case "supply":
      return { ...leg, id, asset: normalizeAssetSymbol(leg.asset), funding: normFunding(leg.funding) };
    case "borrow":
      return {
        ...leg,
        id,
        collateralLegId: sanitizeLegId(leg.collateralLegId),
        borrowAsset: normalizeAssetSymbol(leg.borrowAsset),
        loopIterations: leg.loopIterations ?? 1,
      };
    case "clmm-lp": {
      const rawBase = normalizeAssetSymbol(leg.baseAsset);
      const rawQuote = normalizeAssetSymbol(leg.quoteAsset);
      // Model replays are directional. Flipping a saved pool on translation
      // would also require inverting all of its historical price bars.
      const flipped = leg.dex !== "model" && isStableAsset(rawBase) && !isStableAsset(rawQuote);
      return {
        ...leg,
        id,
        baseAsset: flipped ? rawQuote : rawBase,
        quoteAsset: flipped ? rawBase : rawQuote,
        lowerPct: Math.abs(leg.lowerPct),
        upperPct: Math.abs(leg.upperPct),
        ...(flipped && leg.swapRatioToBasePct !== undefined
          ? { swapRatioToBasePct: Math.round((100 - leg.swapRatioToBasePct) * 100) / 100 }
          : {}),
        funding: normFunding(leg.funding),
      };
    }
    case "dca":
      return {
        ...leg,
        id,
        asset: normalizeAssetSymbol(leg.asset),
        funding: normFunding(leg.funding),
        ...(leg.stopLossPct !== undefined ? { stopLossPct: Math.abs(leg.stopLossPct) } : {}),
      };
    case "reserve":
      return { ...leg, id, funding: normFunding(leg.funding) };
    case "conditional-trigger": {
      const mag = Math.abs(leg.triggerPct);
      const signedTrigger = leg.direction === "drop" ? -mag : mag;
      return {
        ...leg,
        id,
        watchAsset: normalizeAssetSymbol(leg.watchAsset),
        triggerPct: Object.is(signedTrigger, -0) ? 0 : signedTrigger,
        sourceLegId: sanitizeLegId(leg.sourceLegId),
        ...(leg.targetLegId !== undefined ? { targetLegId: sanitizeLegId(leg.targetLegId) } : {}),
      };
    }
  }
}
