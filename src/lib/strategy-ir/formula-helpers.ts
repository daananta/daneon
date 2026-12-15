import Decimal from "decimal.js";
import { fresh } from "../market-risk/policy";
import { retainedFraction } from "./allocation";
import { MIN_RWA_RESERVE_USD } from "@/lib/genui/types";
import { KNOWN_SYMBOL_MINTS } from "@/lib/execution-flow";
import type { GenUiExecutionStepProtocol } from "@/lib/genui-engine";
import {
  CLMM_APR_ANCHOR_KNEE,
  CLMM_APR_KNEE_HEADROOM,
  CLMM_APR_SMOOTH_CAP,
  CLMM_REF_CONC_20PCT,
} from "@/lib/harness/quant-calculator";
import type { SolanaPool } from "@/lib/types";
import { defaultLiqThresholdForAsset, sameOnChainAsset } from "./assets";
import type { BorrowLeg, StrategyIR } from "./schema";
import type { PrimaryAssetBinding } from "./types";
import { isGoldRwaAsset, isStableAsset, LST_TO_UNDERLYING_MAP } from "./validator";

export function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) end -= 1;
  return url.slice(0, end);
}

export function findLoopingBorrowForCollateral(
  ir: StrategyIR,
  collateralLegId: string,
): BorrowLeg | undefined {
  return ir.legs.find(
    (l): l is BorrowLeg =>
      l.kind === "borrow" &&
      l.collateralLegId === collateralLegId &&
      (l.loopIterations ?? 1) >= 2,
  );
}

export function collectRepayTermsForSource(
  legId: string,
  repayTriggerByBorrowId: ReadonlyMap<
    string,
    { triggerLegId: string; reserveLegId: string; triggerVar: string; priorRepayVars: string[] }
  >,
): string[] {
  const terms: string[] = [];
  for (const [borrowId, info] of repayTriggerByBorrowId.entries()) {
    if (info.reserveLegId === legId) terms.push(`${borrowId}_repayUsed`);
  }
  return terms;
}

export function resolveBorrowDescendantBudgetExpr(
  ir: StrategyIR,
  legId: string,
  downstreamShareByLegId: ReadonlyMap<string, number>,
): { borrowLegId: string; expr: string } | null {
  const byId = new Map(ir.legs.map((l) => [l.id, l]));
  let cur = byId.get(legId);
  let mult = new Decimal(retainedFraction(downstreamShareByLegId.get(legId) ?? 0));
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.kind === "borrow") {
      const f = mult.toFixed();
      return {
        borrowLegId: cur.id,
        expr: f === "0" ? "0" : f === "1" ? `${cur.id}_debt0` : `(${cur.id}_debt0 * ${f})`,
      };
    }
    if (cur.kind === "conditional-trigger" || cur.funding.source !== "leg") return null;
    mult = mult.times(cur.funding.sharePct).div(100);
    cur = byId.get(cur.funding.legId);
  }
  return null;
}

/** Stop compilation when a price cannot be tied to the requested asset. */
export class MissingMarketEvidence extends Error {
  constructor(readonly asset: string, readonly reserveUsd?: number | null) {
    super(`Missing verified pool or price for ${asset}`);
  }

  describe(isVi: boolean) {
    if (this.asset === "capital") return isVi ? "Hãy nhập số vốn lớn hơn 0." : "Enter a positive starting amount.";
    if (this.asset === "PAXG" && typeof this.reserveUsd === "number" &&
        Number.isFinite(this.reserveUsd) && this.reserveUsd >= 0 && this.reserveUsd < MIN_RWA_RESERVE_USD) {
      const liquidity = Math.floor(this.reserveUsd).toLocaleString("en-US");
      const minimum = MIN_RWA_RESERVE_USD.toLocaleString("en-US");
      return isVi
        ? `Thanh khoản pool PAXG đạt $${liquidity}, dưới mức $${minimum} cần cho chiến lược này. Chưa tạo lệnh. Thử lại khi thanh khoản tăng hoặc chọn mô phỏng SOL/USDC.`
        : `PAXG pool liquidity is $${liquidity}, below the $${minimum} required for this strategy. No orders created. Retry when liquidity rises or try the SOL/USDC simulation.`;
    }
    return isVi
      ? `Chưa có dữ liệu giá đáng tin cậy cho ${this.asset}. Đã dừng tính lãi/lỗ và tạo lệnh. Hãy chọn đúng pool hoặc thử lại.`
      : `No reliable price for ${this.asset}. P&L and orders are unavailable. Select the correct pool or retry.`;
  }
}

/** Amounts in stable tokens are quantities. Only a matching mint can price them. */
export function stableMark(symbol: string, pools: Iterable<SolanaPool>, now = Date.now()) {
  const upper = symbol.trim().toUpperCase();
  const mint = resolveKnownMint(upper === "USD" ? "USDC" : upper);
  if (!mint || !isStableAsset(upper)) throw new MissingMarketEvidence(upper);
  const seen = new Set<string>();
  const candidates: SolanaPool[] = [];
  for (const p of pools) {
    if (!p || p.suspiciousFlags?.length || !p.address || p.baseMint === p.quoteMint) continue;
    const key = `${p.address}:${p.baseMint}:${p.quoteMint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(p);
  }
  const observations: Array<{
    usd: number;
    side: "base" | "quote";
    address: string;
    observedAt: number | undefined;
    deviation: Decimal;
  }> = [];
  for (const side of ["base", "quote"] as const) {
    for (const pool of candidates) {
      if ((side === "base" ? pool.baseMint : pool.quoteMint) !== mint) continue;
      const usd = side === "base" ? pool.priceUsd : pool.quotePriceUsd;
      if (usd === undefined) continue;
      if (!Number.isFinite(usd) || usd <= 0 || (pool.observation && !fresh(pool.observation.observedAt, now))) {
        throw new MissingMarketEvidence(upper);
      }
      observations.push({
        usd,
        side,
        address: pool.address,
        observedAt: pool.observation?.observedAt,
        deviation: new Decimal(usd).minus(1).abs(),
      });
    }
  }
  if (!observations.length) {
    return { symbol: upper, mint, usd: 1, side: "assumed" as const, conflict: false };
  }
  let chosen = observations[0];
  let minUsd = observations[0].usd;
  let maxUsd = observations[0].usd;
  for (let i = 1; i < observations.length; i += 1) {
    const obs = observations[i];
    if (obs.usd < minUsd) minUsd = obs.usd;
    if (obs.usd > maxUsd) maxUsd = obs.usd;
    if (obs.deviation.gt(chosen.deviation)) chosen = obs;
  }
  const conflict = observations.length >= 2 && new Decimal(maxUsd).minus(minUsd).gt("0.005");
  return {
    symbol: upper,
    mint,
    usd: chosen.usd,
    side: chosen.side,
    address: chosen.address,
    observedAt: chosen.observedAt,
    conflict,
  };
}

export function stableMarkText(mark: ReturnType<typeof stableMark>, isVi: boolean) {
  const source = mark.side === "assumed" ? (isVi ? "giả định" : "assumed") : (isVi ? "giá pool" : "pool mark");
  return `1 ${mark.symbol} = $${mark.usd} (${source})`;
}

export function resolveAssetPriceUsd(
  symbol: string,
  primary: PrimaryAssetBinding,
  poolBySymbol: ReadonlyMap<string, SolanaPool>,
  now = Date.now(),
): number {
  const upper = symbol.trim().toUpperCase();
  if (isStableAsset(upper)) return stableMark(upper, poolBySymbol.values(), now).usd;
  if (sameOnChainAsset(upper, primary.symbol)) return primary.priceUsd;
  const pool = poolBySymbol.get(upper) ?? (upper === "SOL" ? poolBySymbol.get("WSOL")
    : upper === "WSOL" ? poolBySymbol.get("SOL") : undefined);
  if (pool && Number.isFinite(pool.priceUsd) && pool.priceUsd > 0) return pool.priceUsd;
  throw new MissingMarketEvidence(upper);
}

export function resolveAssetPriceExpr(
  symbol: string,
  primary: PrimaryAssetBinding,
  poolBySymbol: ReadonlyMap<string, SolanaPool>,
  now = Date.now(),
): string {
  const upper = symbol.trim().toUpperCase();
  if (isStableAsset(upper)) return String(resolveAssetPriceUsd(upper, primary, poolBySymbol, now));
  if (sameOnChainAsset(upper, primary.symbol)) return "spotPrice";
  const price = resolveAssetPriceUsd(symbol, primary, poolBySymbol, now);
  return String(Number(price.toPrecision(8)));
}

export function clampNum(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}

export function resolveKnownMint(symbol: string): string | undefined {
  const upper = symbol.trim().toUpperCase();
  return KNOWN_SYMBOL_MINTS[upper];
}

export function modeledThreshold(leg: BorrowLeg, collateral: string) {
  return leg.liquidationThresholdPct ?? defaultLiqThresholdForAsset(collateral);
}

export function underlyingOf(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  return LST_TO_UNDERLYING_MAP[upper] ?? upper;
}

/**
 * Deterministic price multiplier expression for an asset under `shockPct` of `primaryAsset`.
 * - Stables = 1
 * - Gold RWA (PAXG/XAUT) = low beta (0.10 on crash, 0.25 on rally, exact 1 at 0% shock)
 * - Same underlying as primaryAsset = exact `shockRatio`
 * - Other volatile crypto = 0.85 beta to primaryAsset shock
 */
export function assetShockMultiplierFormula(
  asset: string,
  primaryAsset: string,
): string {
  const uAsset = underlyingOf(asset);
  const uPrimary = underlyingOf(primaryAsset);
  if (isStableAsset(uAsset)) return "1";
  if (isGoldRwaAsset(uAsset) && !isGoldRwaAsset(uPrimary)) {
    return "max(1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25), 0.2)";
  }
  if (uAsset === uPrimary) return "shockRatio";
  return "max(1 + (shockPct / 100) * 0.85, 0.05)";
}

/**
 * Generates exact Uniswap V3 / Orca / Raydium / Meteora CLMM computed variables for a leg.
 * Guarantees by mathematical construction:
 * - Scale-invariant initial base share `wBase`
 * - Exact piecewise V3 value V_lp(shockRatio)
 * - Exact `ilUsd = lpValueNoFees - hodlValue <= 0` for all shockRatio > 0
 * - C1-smooth monotonic effective APR strictly decreasing as range widens
 * - Fees accrue when inside [pa, pb] (0 out of range)
 */
export function buildClmmComputedVars(params: {
  prefix: string;
  capitalExpr: string;
  lowerPctExpr: string;
  upperPctExpr: string;
  baseAprExpr: string;
  shockRatioExpr: string;
  quoteShockRatioExpr?: string;
  horizonDaysExpr: string;
  assetPriceExpr?: string;
}): Array<{ key: string; formula: string }> {
  const {
    prefix: p,
    capitalExpr,
    lowerPctExpr,
    upperPctExpr,
    baseAprExpr,
    shockRatioExpr,
    quoteShockRatioExpr,
    horizonDaysExpr,
    assetPriceExpr = "spotPrice",
  } = params;
  const refConc = CLMM_REF_CONC_20PCT;
  const k = CLMM_APR_ANCHOR_KNEE;
  const h = CLMM_APR_KNEE_HEADROOM;
  const cap = CLMM_APR_SMOOTH_CAP;

  const hasQuoteShock = Boolean(quoteShockRatioExpr && quoteShockRatioExpr !== "1");
  const needsQmVar = hasQuoteShock && quoteShockRatioExpr !== "shockRatio";
  const qm = hasQuoteShock ? (needsQmVar ? `${p}_qm` : "shockRatio") : "";
  const needsShockVar = hasQuoteShock || shockRatioExpr !== "shockRatio";
  const sr = needsShockVar ? `${p}_sr` : shockRatioExpr;
  const srFormula = hasQuoteShock ? `safeDiv(${shockRatioExpr}, max(${qm}, 0.05))` : shockRatioExpr;
  const capVal = hasQuoteShock ? `(${capitalExpr} * ${qm})` : capitalExpr;

  return [
    ...(needsQmVar ? [{ key: qm, formula: quoteShockRatioExpr! }] : []),
    ...(needsShockVar ? [{ key: sr, formula: srFormula }] : []),
    { key: `${p}_d`, formula: `clamp(${lowerPctExpr} / 100, 0.01, 0.95)` },
    { key: `${p}_u`, formula: `clamp(${upperPctExpr} / 100, 0.01, 5)` },
    { key: `${p}_pa`, formula: `${assetPriceExpr} * (1 - ${p}_d)` },
    { key: `${p}_pb`, formula: `${assetPriceExpr} * (1 + ${p}_u)` },
    { key: `${p}_sqA`, formula: `sqrt(max(1 - ${p}_d, 0.01))` },
    { key: `${p}_sqB`, formula: `sqrt(1 + ${p}_u)` },
    {
      key: `${p}_u0`,
      formula: `max((1 - safeDiv(1, ${p}_sqB)) + (1 - ${p}_sqA), 0.0001)`,
    },
    {
      key: `${p}_wBase`,
      formula: `safeDiv(1 - safeDiv(1, ${p}_sqB), ${p}_u0)`,
    },
    {
      key: `${p}_relMult`,
      formula: `safeDiv(safeDiv(2, max(2 - ${p}_sqA - safeDiv(1, ${p}_sqB), 0.04)), ${refConc})`,
    },
    {
      key: `${p}_effApr`,
      formula: `safeDiv(${cap} * if(${baseAprExpr} <= ${k}, max(${baseAprExpr}, 0), ${k} + safeDiv(${h} * (${baseAprExpr} - ${k}), ${h} + (${baseAprExpr} - ${k}))) * ${p}_relMult, max(${cap} - if(${baseAprExpr} <= ${k}, max(${baseAprExpr}, 0), ${k} + safeDiv(${h} * (${baseAprExpr} - ${k}), ${h} + (${baseAprExpr} - ${k}))) * (1 - ${p}_relMult), 0.0001))`,
    },
    {
      key: `${p}_lpNoFee`,
      formula: `${capVal} * safeDiv(if(${sr} <= 1 - ${p}_d, (1 / ${p}_sqA - 1 / ${p}_sqB) * ${sr}, if(${sr} >= 1 + ${p}_u, ${p}_sqB - ${p}_sqA, 2 * sqrt(max(${sr}, 0.0001)) - ${p}_sqA - ${sr} / ${p}_sqB)), ${p}_u0)`,
    },
    // IL is strictly <= 0 by Jensen's inequality; min(..., 0) guards IEEE-754 +1e-16 rounding
    {
      key: `${p}_ilUsd`,
      formula: `min(${p}_lpNoFee - ${capVal} * (${p}_wBase * ${sr} + (1 - ${p}_wBase)), 0)`,
    },
    {
      key: `${p}_feesUsd`,
      formula: `${capitalExpr} * (${p}_effApr / 100) * (${horizonDaysExpr} / 365) * if(${sr} > (1 - ${p}_d) && ${sr} < (1 + ${p}_u), 1, 0)`,
    },
    {
      key: `${p}_totalVal`,
      formula: `${p}_lpNoFee + ${p}_feesUsd`,
    },
  ];
}

export function mapLendingProtocol(
  protocol: "kamino" | "marginfi" | "drift",
): { execProtocol: GenUiExecutionStepProtocol; deepLinkUrl: string; label: string } {
  if (protocol === "kamino") {
    return {
      execProtocol: "kamino",
      deepLinkUrl: "https://app.kamino.finance/lending",
      label: "Kamino Lend",
    };
  }
  if (protocol === "marginfi") {
    return {
      execProtocol: "reserve",
      deepLinkUrl: "https://app.marginfi.com/",
      label: "marginfi",
    };
  }
  return {
    execProtocol: "reserve",
    deepLinkUrl: "https://app.drift.trade/",
    label: "Drift",
  };
}

export function mapStakeProtocol(
  protocol: "jito" | "marinade" | "blazestake",
): { execProtocol: GenUiExecutionStepProtocol; deepLinkUrl: string; label: string; defaultApy: number } {
  if (protocol === "jito") {
    return {
      execProtocol: "jito",
      deepLinkUrl: "https://www.jito.network/staking/",
      label: "Jito",
      defaultApy: 7.2,
    };
  }
  if (protocol === "marinade") {
    return {
      execProtocol: "jupiter",
      deepLinkUrl: "https://marinade.finance/app/",
      label: "Marinade",
      defaultApy: 6.8,
    };
  }
  return {
    execProtocol: "jupiter",
    deepLinkUrl: "https://stake.solblaze.org/",
    label: "BlazeStake",
    defaultApy: 6.5,
  };
}

export function mapDexProtocol(
  dex: "orca" | "raydium" | "meteora",
): { execProtocol: GenUiExecutionStepProtocol; deepLinkUrl: string; label: string } {
  if (dex === "raydium") {
    return {
      execProtocol: "raydium",
      deepLinkUrl: "https://raydium.io/clmm/pools/",
      label: "Raydium CLMM",
    };
  }
  if (dex === "meteora") {
    return {
      execProtocol: "meteora",
      deepLinkUrl: "https://app.meteora.ag/dlmm",
      label: "Meteora DLMM",
    };
  }
  return {
    execProtocol: "orca",
    deepLinkUrl: "https://www.orca.so/pools",
    label: "Orca Whirlpool",
  };
}

export function buildShockRowValues(
  minPct: number,
  maxPct: number,
  extraPoints: number[] = [],
): number[] {
  const lo = Math.round(clampNum(minPct, -90, -5));
  const hi = Math.round(clampNum(maxPct, 5, 300));
  const midNeg = Math.round(lo / 2);
  const midPos = Math.round(hi / 2);
  const set = new Set<number>([lo, midNeg, 0, midPos, hi]);
  for (const pt of extraPoints) {
    if (Number.isFinite(pt) && pt >= lo - 10 && pt <= hi + 10) {
      set.add(Math.round(pt));
    }
  }
  return Array.from(set)
    .sort((a, b) => a - b)
    .slice(0, 10);
}

export function addInventoryConstraint(
  computed: Array<{ key: string; formula: string }>,
  p: string, budgetVar: string, valBudgetVar: string, swapRatioExpr: string,
  shockMult: string, quoteShockMult: string,
): void {
  // A V3 deposit must fit BOTH inventories. Excess tokens stay in the wallet,
  // receive the appropriate price shock, and never earn LP fees.
  const deployed = `${p}_deployed`;
  const w = `${p}_wBase`;
  const f = `${p}_investedFraction`;
  const i = computed.findIndex((item) => item.key === w);
  computed.splice(i + 1, 0,
    { key: f, formula: `clamp(min(safeDiv(${swapRatioExpr}, ${w}), safeDiv(1 - ${swapRatioExpr}, 1 - ${w})), 0, 1)` },
    { key: deployed, formula: `${budgetVar} * ${f}` },
    { key: `${p}_idle`, formula: `${valBudgetVar} * (max(${swapRatioExpr} - ${w} * ${f}, 0) * ${shockMult} + max(1 - ${swapRatioExpr} - (1 - ${w}) * ${f}, 0) * ${quoteShockMult})` },
  );
  const total = computed.find((item) => item.key === `${p}_totalVal`)!;
  total.formula += ` + ${p}_idle`;
}
