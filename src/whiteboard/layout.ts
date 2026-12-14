import { grossFeeApr } from "@/lib/market-risk/pool-fees";
import { graphlib, layout as dagreLayout } from "@dagrejs/dagre";
import { computeExecutionQuality } from "@/lib/quant";
import { computeClmmSmoothEffectiveApr } from "@/lib/harness/quant-calculator";
import type { SolanaPool } from "@/lib/types";
import type {
  CustomCalcConfig,
  CustomCalcSlider,
  WhiteboardEdgeItem,
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
  WhiteboardNodeParams,
} from "./types";

export const NODE_WIDTH = 380;
export const NODE_HEIGHT = 248;
export const POOL_ROOT_WIDTH = 420;
export const POOL_ROOT_HEIGHT = 272;
export const CUSTOM_CALC_WIDTH = 292;
export const CUSTOM_CALC_HEIGHT = 248;
export const GENUI_APP_WIDTH = 420;
export const GENUI_APP_HEIGHT = 286;
export const EXPANDED_POOL_WIDTH = 1180;
export const EXPANDED_POOL_HEIGHT = 820;
export const EXPANDED_GENUI_WIDTH = 1120;
export const EXPANDED_GENUI_HEIGHT = 640;
export const COMPACT_INTEL_WIDTH = 420;
export const COMPACT_INTEL_HEIGHT = 272;
export const COMPACT_BOARD_CARD_HEIGHT = 246;
export const COMPACT_CARD_MIN_WIDTH = 340;
export const COMPACT_CARD_MAX_WIDTH = 540;
export const COMPACT_CARD_MIN_HEIGHT = 210;
export const COMPACT_CARD_MAX_HEIGHT = 310;
export const NODE_COLLAPSED_HEIGHT = 56;

export function getMinNodeDimensions(kind: WhiteboardNodeKind): {
  minWidth: number;
  minHeight: number;
} {
  if (kind === "pool-root") {
    return { minWidth: 520, minHeight: 380 };
  }
  return { minWidth: 360, minHeight: 260 };
}

export function getBoardPanelDimensions(
  node: Pick<
    WhiteboardNodeItem,
    "kind" | "collapsed" | "expanded" | "boardExpanded" | "width" | "height"
  >
): { width: number; height: number } {
  const isBoardExpanded = Boolean(node.boardExpanded);

  if (!isBoardExpanded) {
    const isWideCompact =
      node.kind === "pool-root" ||
      node.kind === "genui-app" ||
      node.kind === "whale-catalyst" ||
      node.kind === "multi-compare" ||
      node.kind === "execution-flow";
    const defaultW = isWideCompact ? POOL_ROOT_WIDTH : NODE_WIDTH;
    const defaultH =
      node.kind === "pool-root"
        ? 246
        : node.kind === "genui-app" || node.kind === "execution-flow"
          ? 254
          : node.kind === "whale-catalyst"
            ? 234
            : node.kind === "multi-compare"
              ? 248
              : 236;
    const validCompactW =
      typeof node.width === "number" &&
      Number.isFinite(node.width) &&
      node.width >= COMPACT_CARD_MIN_WIDTH &&
      node.width <= COMPACT_CARD_MAX_WIDTH;
    const validCompactH =
      typeof node.height === "number" &&
      Number.isFinite(node.height) &&
      node.height >= COMPACT_CARD_MIN_HEIGHT &&
      node.height <= COMPACT_CARD_MAX_HEIGHT;
    return {
      width: validCompactW ? Math.round(node.width as number) : defaultW,
      height: validCompactH ? Math.round(node.height as number) : defaultH,
    };
  }

  const defaultDims =
    node.kind === "pool-root"
      ? { width: EXPANDED_POOL_WIDTH, height: EXPANDED_POOL_HEIGHT }
      : node.kind === "genui-app" ||
          node.kind === "whale-catalyst" ||
          node.kind === "multi-compare" ||
          node.kind === "execution-flow"
        ? { width: EXPANDED_GENUI_WIDTH, height: EXPANDED_GENUI_HEIGHT }
        : { width: 500, height: 400 };

  const { minWidth, minHeight } = getMinNodeDimensions(node.kind);
  const width =
    typeof node.width === "number" && Number.isFinite(node.width)
      ? Math.max(minWidth, Math.round(node.width))
      : defaultDims.width;
  const height =
    typeof node.height === "number" && Number.isFinite(node.height)
      ? Math.max(minHeight, Math.round(node.height))
      : defaultDims.height;

  return { width, height };
}

export function getNodeDimensions(
  node: Pick<
    WhiteboardNodeItem,
    "kind" | "collapsed" | "expanded" | "boardExpanded" | "width" | "height"
  >
): {
  width: number;
  height: number;
} {
  const customW =
    !node.collapsed &&
    typeof node.width === "number" &&
    Number.isFinite(node.width) &&
    node.width >= 200
      ? Math.round(node.width)
      : null;
  const customH =
    !node.collapsed &&
    typeof node.height === "number" &&
    Number.isFinite(node.height) &&
    node.height >= 160
      ? Math.round(node.height)
      : null;

  if (!node.collapsed && Boolean(node.boardExpanded)) {
    if (
      node.kind === "pool-root" ||
      node.kind === "whale-catalyst" ||
      node.kind === "multi-compare"
    ) {
      return {
        width: customW ?? EXPANDED_POOL_WIDTH,
        height: customH ?? EXPANDED_POOL_HEIGHT,
      };
    }
    if (node.kind === "genui-app" || node.kind === "execution-flow") {
      return {
        width: customW ?? EXPANDED_GENUI_WIDTH,
        height: customH ?? EXPANDED_GENUI_HEIGHT,
      };
    }
    return {
      width: customW ?? 500,
      height: customH ?? 400,
    };
  }

  const defaultWidth =
    node.kind === "genui-app" || node.kind === "execution-flow"
      ? GENUI_APP_WIDTH
      : node.kind === "whale-catalyst" || node.kind === "multi-compare"
        ? COMPACT_INTEL_WIDTH
        : node.kind === "pool-root"
          ? POOL_ROOT_WIDTH
          : node.kind === "custom-calc"
            ? CUSTOM_CALC_WIDTH
            : NODE_WIDTH;

  if (node.collapsed) {
    return { width: defaultWidth, height: NODE_COLLAPSED_HEIGHT };
  }

  const defaultHeight =
    node.kind === "genui-app"
      ? GENUI_APP_HEIGHT
      : node.kind === "whale-catalyst" || node.kind === "multi-compare"
        ? COMPACT_INTEL_HEIGHT
        : node.kind === "pool-root"
          ? POOL_ROOT_HEIGHT
          : node.kind === "custom-calc"
            ? CUSTOM_CALC_HEIGHT
            : NODE_HEIGHT;

  // Compact cards strictly ignore stale oversized localStorage widths/heights (>540x310)
  const compactCustomW =
    customW !== null &&
    customW >= COMPACT_CARD_MIN_WIDTH &&
    customW <= COMPACT_CARD_MAX_WIDTH
      ? customW
      : null;
  const compactCustomH =
    customH !== null &&
    customH >= COMPACT_CARD_MIN_HEIGHT &&
    customH <= COMPACT_CARD_MAX_HEIGHT
      ? customH
      : null;

  return {
    width: compactCustomW ?? defaultWidth,
    height: compactCustomH ?? defaultHeight,
  };
}

export const DEFAULT_NODE_PARAMS: WhiteboardNodeParams = {
  capitalUsd: 5000,
  rangeMinPct: -15,
  rangeMaxPct: 20,
  shockPct: -20,
  hedgeShiftPct: 25,
  goldWeightPct: 30,
  usdcWeightPct: 20,
  horizonDays: 30,
};

export const NODE_KIND_META: Record<
  WhiteboardNodeKind,
  {
    shortLabel: string;
    defaultTitle: string;
    idPrefix: string;
    accent?: "sky" | "amber" | "cyan" | "emerald" | "rose";
    description: string;
  }
> = {
  "pool-root": {
    shortLabel: "Chart Card",
    defaultTitle: "Solana Pool Chart",
    idPrefix: "node_pool",
    accent: "sky",
    description: "Live CoinGecko Pro mini-chart card with full-screen expand",
  },
  "safety-xray": {
    shortLabel: "Safety X-Ray",
    defaultTitle: "On-Chain Safety X-Ray",
    idPrefix: "node_safety",
    accent: "amber",
    description: "SPL / Token-2022 authorities, holders & whale tape",
  },
  "jupiter-routing": {
    shortLabel: "Jupiter Route",
    defaultTitle: "Jupiter Slippage & Route",
    idPrefix: "node_jupiter",
    accent: "cyan",
    description: "Multi-hop Jupiter quote vs single-pool depth curve",
  },
  "clmm-monte-carlo": {
    shortLabel: "CLMM Lab",
    defaultTitle: "CLMM Monte Carlo Lab",
    idPrefix: "node_clmm",
    accent: "emerald",
    description: "Concentrated liquidity range, APR, IL & 1,000-path fan",
  },
  "rwa-basket": {
    shortLabel: "RWA Basket",
    defaultTitle: "RWA & Gold Basket",
    idPrefix: "node_rwa",
    accent: "amber",
    description: "Multi-asset 90d correlation, VaR/CVaR & Gold hedge",
  },
  "stress-hedge": {
    shortLabel: "Stress Shield",
    defaultTitle: "Crash Shockwave & Shield",
    idPrefix: "node_stress",
    accent: "rose",
    description: "SOL crash domino impact & PAXG/USDC hedge shield",
  },
  "custom-calc": {
    shortLabel: "Custom Calc",
    defaultTitle: "Bespoke Quant Calculator",
    idPrefix: "node_calc",
    accent: "cyan",
    description: "AI-synthesized Goal-Seek, Recovery & RWA Spread calculator",
  },
  "genui-app": {
    shortLabel: "Simulation",
    defaultTitle: "Simulation",
    idPrefix: "node_genui",
    accent: "sky",
    description: "Interactive calculator, formula engine, tables & charts",
  },
  "whale-catalyst": {
    shortLabel: "Whale & Catalyst",
    defaultTitle: "Cá voi & Nến đột biến",
    idPrefix: "node_whale",
    accent: "emerald",
    description: "Synchronized candle spikes, catalyst timeline & Top-3 net-accumulating whale wallets",
  },
  "multi-compare": {
    shortLabel: "Multi-Compare",
    defaultTitle: "So sánh đa token",
    idPrefix: "node_compare",
    accent: "cyan",
    description: "3 live candlestick charts side-by-side + sortable RSI-14, liquidity & provenance matrix",
  },
  "new-tab": {
    shortLabel: "Tab mới",
    defaultTitle: "Tab mới",
    idPrefix: "node_newtab",
    accent: "sky",
    description: "Arc/Raycast minimalist launcher for Solana charts, slash commands & simulations",
  },
  portfolio: {
    shortLabel: "Danh mục",
    defaultTitle: "Danh mục",
    idPrefix: "node_portfolio",
    accent: "emerald",
    description: "Visual Solana portfolio allocation, live positions PnL, order history & Rebalance",
  },
  "execution-flow": {
    shortLabel: "Execution Flow",
    defaultTitle: "Luồng thực thi",
    idPrefix: "node_flow",
    accent: "emerald",
    description: "Multi-protocol Solana Mainnet simulation & execution pipeline (Jupiter, Orca, Raydium, Meteora, Kamino, Jito)",
  },
};

export interface CustomCalcEvaluation {
  primaryPill: string;
  kpis: [
    { label: string; value: string; tone: "neutral" | "positive" | "negative" | "warning" | "info" },
    { label: string; value: string; tone: "neutral" | "positive" | "negative" | "warning" | "info" },
    { label: string; value: string; tone: "neutral" | "positive" | "negative" | "warning" | "info" },
  ];
  detailLine: string;
}

function clampNum(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function getSliderValue(config: CustomCalcConfig, key: "varA" | "varB" | "varC", fallback: number): number {
  const fromValues = config.values?.[key];
  if (typeof fromValues === "number" && Number.isFinite(fromValues)) return fromValues;
  const slider = config.sliders.find((s) => s.key === key);
  return slider && Number.isFinite(slider.defaultValue) ? slider.defaultValue : fallback;
}

export function createDefaultCustomCalcConfig(
  mode: CustomCalcConfig["mode"],
  pool: SolanaPool | null,
  overrides?: Partial<Record<"varA" | "varB" | "varC", number>>
): CustomCalcConfig {
  const spot = pool && pool.priceUsd > 0 ? pool.priceUsd : 100;

  if (mode === "bag-recovery") {
    const entryDefault = Number((spot * 1.45).toPrecision(4));
    const entryMax = Number((spot * 3.5).toPrecision(4));
    const entryMin = Number((spot * 0.5).toPrecision(4));
    const step = spot < 1 ? Number((spot * 0.02).toPrecision(2)) || 0.01 : spot < 50 ? 0.5 : 2;
    const varA = overrides?.varA ?? entryDefault;
    const varB = overrides?.varB ?? 10000;
    const varC = overrides?.varC ?? 3000;
    const sliders: CustomCalcSlider[] = [
      {
        key: "varA",
        label: "Entry Price",
        min: Math.min(entryMin, varA * 0.8),
        max: Math.max(entryMax, varA * 1.25),
        step,
        defaultValue: varA,
        unit: "$",
      },
      {
        key: "varB",
        label: "Stuck Size",
        min: 500,
        max: Math.max(50000, varB * 2),
        step: 500,
        defaultValue: varB,
        unit: "$",
      },
      {
        key: "varC",
        label: "Fresh USDC",
        min: 0,
        max: Math.max(25000, varC * 2),
        step: 250,
        defaultValue: varC,
        unit: "$",
      },
    ];
    return {
      mode,
      formulaNote: "Compares LP Fee Breakeven Days vs DCA New Avg Entry using live pool fee yield",
      sliders,
      values: { varA, varB, varC },
    };
  }

  if (mode === "rwa-weekend-arb") {
    const refDefault = Number((spot * 0.992).toPrecision(4));
    const varA = overrides?.varA ?? refDefault;
    const varB = overrides?.varB ?? 10000;
    const step = spot < 10 ? 0.05 : spot < 500 ? 0.5 : 5;
    const sliders: CustomCalcSlider[] = [
      {
        key: "varA",
        label: "TradFi Ref Close",
        min: Number((spot * 0.85).toPrecision(4)),
        max: Number((spot * 1.15).toPrecision(4)),
        step,
        defaultValue: varA,
        unit: "$",
      },
      {
        key: "varB",
        label: "Trade Size",
        min: 500,
        max: Math.max(50000, varB * 2),
        step: 500,
        defaultValue: varB,
        unit: "$",
      },
    ];
    return {
      mode,
      formulaNote: "Computes live On-Chain vs TradFi spread net of AMM fee & price impact",
      sliders,
      values: { varA, varB },
    };
  }

  // Default: goal-seek-lp (Inverted Goal-Seek)
  const varA = overrides?.varA ?? 400;
  const varB = overrides?.varB ?? 20;
  const sliders: CustomCalcSlider[] = [
    {
      key: "varA",
      label: "Target Monthly Fee",
      min: 50,
      max: Math.max(3000, varA * 2.5),
      step: 50,
      defaultValue: varA,
      unit: "$",
    },
    {
      key: "varB",
      label: "Max Out-of-Range Risk",
      min: 5,
      max: 60,
      step: 5,
      defaultValue: varB,
      unit: "%",
    },
  ];
  return {
    mode: "goal-seek-lp",
    formulaNote: "Solves backwards for Minimum Required Capital & Optimal ±Range from live 24h Vol/TVL yield",
    sliders,
    values: { varA, varB },
  };
}

/**
 * Deterministic math solver for Bespoke `custom-calc` nodes.
 */
export function evaluateCustomCalc(
  config: CustomCalcConfig,
  pool: SolanaPool | null
): CustomCalcEvaluation {
  const spot = pool && pool.priceUsd > 0 ? pool.priceUsd : 100;
  const gross = pool && grossFeeApr(pool.volume24hUsd, pool.reserveUsd, pool.feeTierBps);
  const baseAprPct = clampNum(gross ?? 0, 0, 240);

  if (config.mode === "bag-recovery") {
    const entryPrice = Math.max(getSliderValue(config, "varA", spot * 1.4), spot * 0.01);
    const stuckSize = Math.max(getSliderValue(config, "varB", 10000), 100);
    const freshUsdc = Math.max(getSliderValue(config, "varC", 3000), 0);

    const stuckTokens = stuckSize / entryPrice;
    const currentValueUsd = stuckTokens * spot;
    const unrealizedLossUsd = Math.max(0, stuckSize - currentValueUsd);

    const totalTokens = stuckTokens + freshUsdc / spot;
    const newAvgEntry = (stuckSize + freshUsdc) / Math.max(totalTokens, 1e-9);
    const neededPumpPct = ((newAvgEntry - spot) / spot) * 100;

    // Moderate CLMM fee boost (2.2x base APR) deployed across combined recovery capital
    const effAprPct = clampNum(baseAprPct * 2.2, 0, 220);
    const dailyFeeUsd = ((currentValueUsd + freshUsdc) * (effAprPct / 100)) / 365;
    const daysToBreakeven =
      unrealizedLossUsd === 0 ? 0 : dailyFeeUsd > 0 ? Math.ceil(unrealizedLossUsd / dailyFeeUsd) : null;
    const recovery = daysToBreakeven == null ? "—" : daysToBreakeven === 0 ? "In Profit" : `${daysToBreakeven}d`;

    const fmtPrice = (p: number) =>
      p >= 100
        ? `$${p.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
        : p >= 1
          ? `$${p.toFixed(2)}`
          : `$${p.toFixed(4)}`;

    return {
      primaryPill: `Avg ${fmtPrice(newAvgEntry)} · ${recovery} LP`,
      kpis: [
        {
          label: "DCA Avg Entry",
          value: fmtPrice(newAvgEntry),
          tone: "info",
        },
        {
          label: "LP Breakeven",
          value: recovery,
          tone: daysToBreakeven == null ? "neutral" : daysToBreakeven <= 90 ? "positive" : daysToBreakeven <= 240 ? "warning" : "negative",
        },
        {
          label: "Pump Needed",
          value: `${neededPumpPct >= 0 ? "+" : ""}${neededPumpPct.toFixed(1)}%`,
          tone: neededPumpPct <= 0 ? "positive" : neededPumpPct <= 25 ? "warning" : "negative",
        },
      ],
      detailLine: gross === null ? "LP fee data unavailable" : `Unrealized gap $${Math.round(unrealizedLossUsd).toLocaleString("en-US")} · Est. LP yield ${effAprPct.toFixed(1)}% APR ($${dailyFeeUsd.toFixed(1)}/d)`,
    };
  }

  if (config.mode === "rwa-weekend-arb") {
    const tradFiRef = Math.max(getSliderValue(config, "varA", spot * 0.992), 1e-6);
    const tradeSize = Math.max(getSliderValue(config, "varB", 10000), 100);

    const spreadPct = ((spot - tradFiRef) / tradFiRef) * 100;
    const exec = pool
      ? computeExecutionQuality(pool, tradeSize)
      : { estimatedSlippagePct: null };
    const frictionPct = exec.estimatedSlippagePct;
    if (frictionPct == null) return {
      primaryPill: "Net —",
      kpis: [
        { label: "Spread", value: pool ? `${spreadPct.toFixed(2)}%` : "—", tone: "neutral" },
        { label: "Fee + Slip", value: "—", tone: "neutral" },
        { label: "Net Arb", value: "—", tone: "neutral" },
      ],
      detailLine: "Pool fee or depth unavailable",
    };
    const netEdgePct = Math.abs(spreadPct) - frictionPct;
    const netArbUsd = (tradeSize * netEdgePct) / 100;

    const directionLabel =
      Math.abs(spreadPct) < 0.05
        ? "At Parity"
        : spreadPct > 0
          ? "On-Chain Premium"
          : "On-Chain Discount";

    return {
      primaryPill: `${spreadPct >= 0 ? "+" : ""}${spreadPct.toFixed(2)}% · Net ${netArbUsd >= 0 ? "+" : "-"}$${Math.abs(netArbUsd).toFixed(0)}`,
      kpis: [
        {
          label: "Spread",
          value: `${spreadPct >= 0 ? "+" : ""}${spreadPct.toFixed(2)}%`,
          tone: Math.abs(spreadPct) >= 0.4 ? "info" : "neutral",
        },
        {
          label: "Fee + Slip",
          value: `${frictionPct.toFixed(2)}%`,
          tone: frictionPct < 0.5 ? "positive" : "warning",
        },
        {
          label: "Net Arb",
          value: `${netArbUsd >= 0 ? "+" : "-"}$${Math.abs(netArbUsd).toFixed(1)}`,
          tone: netArbUsd > 0 ? "positive" : "negative",
        },
      ],
      detailLine: `${directionLabel} vs $${tradFiRef.toLocaleString("en-US", { maximumFractionDigits: 2 })} ref · ${netArbUsd > 0 ? "Positive net edge" : "Below fee/slippage hurdle"}`,
    };
  }

  // goal-seek-lp (Inverted Goal-Seek)
  const targetMonthlyFee = Math.max(getSliderValue(config, "varA", 400), 10);
  const maxOorRiskPct = clampNum(getSliderValue(config, "varB", 20), 5, 60);

  // Lower out-of-range risk requires a wider symmetric ±range
  const optimalHalfRangePct = Math.round(clampNum(10 + (60 - maxOorRiskPct) * 0.42, 8, 42));
  const minRatio = Math.max(1 - optimalHalfRangePct / 100, 0.25);
  const maxRatio = 1 + optimalHalfRangePct / 100;
  const clmmSmooth = computeClmmSmoothEffectiveApr({
    spotPrice: 1,
    lowerPrice: minRatio,
    upperPrice: maxRatio,
    baseAprPct,
  });
  const inRangeFraction = clampNum(1 - maxOorRiskPct / 100, 0.35, 0.95);
  const effectiveFeeAprPct = clampNum(clmmSmooth.effectiveAprPct * inRangeFraction, 0, 260);

  if (effectiveFeeAprPct <= 0) return {
    primaryPill: gross === null ? "LP fee data unavailable" : "No modeled fee income",
    kpis: [
      { label: "Min Capital", value: "—", tone: "neutral" },
      { label: "Optimal Range", value: "—", tone: "neutral" },
      { label: "Eff. Fee APR", value: gross === null ? "—" : "0%", tone: "neutral" },
    ],
    detailLine: "A positive fee estimate is required to size an LP income target.",
  };
  const requiredCapitalUsd = Math.round(
    (targetMonthlyFee * 12) / (effectiveFeeAprPct / 100)
  );

  const fmtCap = (v: number) =>
    v >= 1_000_000
      ? `$${(v / 1_000_000).toFixed(2)}M`
      : v >= 10_000
        ? `$${(v / 1_000).toFixed(1)}K`
        : `$${v.toLocaleString("en-US")}`;

  return {
    primaryPill: `Need ${fmtCap(requiredCapitalUsd)} · ±${optimalHalfRangePct}%`,
    kpis: [
      {
        label: "Min Capital",
        value: fmtCap(requiredCapitalUsd),
        tone: "info",
      },
      {
        label: "Optimal Range",
        value: `±${optimalHalfRangePct}%`,
        tone: "positive",
      },
      {
        label: "Eff. Fee APR",
        value: `${effectiveFeeAprPct.toFixed(1)}%`,
        tone: "positive",
      },
    ],
    detailLine: `Goal $${targetMonthlyFee.toLocaleString("en-US")}/mo at ≤${maxOorRiskPct}% OOR risk (Base APR ${baseAprPct.toFixed(1)}%, ${clmmSmooth.rawConcentration.toFixed(1)}x eff)`,
  };
}

const UAX31_STRICT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Ensures any node or edge identifier is a valid UAX #31 ASCII identifier
 * (letters, digits, underscores only, never starting with a digit).
 */
export function sanitizeNodeId(raw: string, fallbackPrefix = "node"): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!cleaned) {
    return `${fallbackPrefix}_1`;
  }
  const prefixed = /^[0-9]/.test(cleaned) ? `${fallbackPrefix}_${cleaned}` : cleaned;
  return UAX31_STRICT_RE.test(prefixed) ? prefixed : `${fallbackPrefix}_1`;
}

export function isValidUax31Id(id: string): boolean {
  return UAX31_STRICT_RE.test(id);
}

export function createUniqueNodeId(
  prefix: string,
  existingIds: Iterable<string>
): string {
  const safePrefix = sanitizeNodeId(prefix, "node");
  const used = new Set(existingIds);
  let idx = 1;
  while (used.has(`${safePrefix}_${idx}`)) {
    idx += 1;
  }
  return `${safePrefix}_${idx}`;
}

export function normalizeNodeParams(
  partial?: Partial<WhiteboardNodeParams>
): WhiteboardNodeParams {
  const merged = { ...DEFAULT_NODE_PARAMS, ...(partial ?? {}) };
  const clamp = (val: number, min: number, max: number, fallback: number) =>
    Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback;

  const rangeMinPct = clamp(merged.rangeMinPct, -75, -1, DEFAULT_NODE_PARAMS.rangeMinPct);
  const rangeMaxPct = clamp(merged.rangeMaxPct, 1, 150, DEFAULT_NODE_PARAMS.rangeMaxPct);

  return {
    capitalUsd: Math.round(clamp(merged.capitalUsd, 50, 1_000_000, DEFAULT_NODE_PARAMS.capitalUsd)),
    rangeMinPct,
    rangeMaxPct,
    shockPct: clamp(merged.shockPct, -60, 60, DEFAULT_NODE_PARAMS.shockPct),
    hedgeShiftPct: Math.round(clamp(merged.hedgeShiftPct, 0, 80, DEFAULT_NODE_PARAMS.hedgeShiftPct)),
    goldWeightPct: Math.round(clamp(merged.goldWeightPct, 0, 70, DEFAULT_NODE_PARAMS.goldWeightPct)),
    usdcWeightPct: Math.round(clamp(merged.usdcWeightPct, 0, 70, DEFAULT_NODE_PARAMS.usdcWeightPct)),
    horizonDays: Math.round(clamp(merged.horizonDays, 7, 180, DEFAULT_NODE_PARAMS.horizonDays)),
  };
}

/**
 * Computes crisp non-overlapping DAG positions using @dagrejs/dagre.
 */
export function applyDagreLayout(
  graph: WhiteboardGraphState,
  direction: "LR" | "TB" = "LR"
): WhiteboardGraphState {
  if (graph.nodes.length === 0) {
    return { nodes: [], edges: [] };
  }

  const g = new graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "LR" ? 56 : 72,
    ranksep: direction === "LR" ? 96 : 84,
    marginx: 40,
    marginy: 40,
  });

  const nodeIds = new Set<string>();
  const dimsById = new Map<string, { width: number; height: number }>();

  for (const node of graph.nodes) {
    const dims = getNodeDimensions(node);
    nodeIds.add(node.id);
    dimsById.set(node.id, dims);
    g.setNode(node.id, dims);
  }

  const validEdges: WhiteboardEdgeItem[] = [];
  const seenEdgeKeys = new Set<string>();
  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) continue;
    if (edge.source === edge.target) continue;
    const key = `${edge.source}->${edge.target}`;
    if (seenEdgeKeys.has(key)) continue;
    seenEdgeKeys.add(key);
    validEdges.push(edge);
    g.setEdge(edge.source, edge.target);
  }

  dagreLayout(g);

  const positionedNodes: WhiteboardNodeItem[] = graph.nodes.map((node, idx) => {
    const layoutNode = g.node(node.id) as { x?: number; y?: number } | undefined;
    const dims = dimsById.get(node.id) ?? getNodeDimensions(node);

    const x =
      layoutNode && Number.isFinite(layoutNode.x)
        ? Math.round((layoutNode.x as number) - dims.width / 2)
        : idx * (POOL_ROOT_WIDTH + 96);
    const y =
      layoutNode && Number.isFinite(layoutNode.y)
        ? Math.round((layoutNode.y as number) - dims.height / 2)
        : 40;

    return {
      ...node,
      position: { x, y },
    };
  });

  return {
    nodes: positionedNodes,
    edges: validEdges,
  };
}

/**
 * Sleek 3-node starter DAG: node_pool_root -> node_clmm_1 -> node_stress_1,
 * laid out left-to-right via dagre.
 */
export function createInitialWhiteboardGraph(
  poolAddress = ""
): WhiteboardGraphState {
  const baseParams: WhiteboardNodeParams = { ...DEFAULT_NODE_PARAMS };

  const starter: WhiteboardGraphState = {
    nodes: [
      {
        id: "node_pool_root",
        kind: "pool-root",
        title: "Solana Pool Chart",
        poolAddress,
        collapsed: false,
        expanded: true,
        params: { ...baseParams },
      },
      {
        id: "node_clmm_1",
        kind: "clmm-monte-carlo",
        title: "CLMM Monte Carlo Lab",
        poolAddress,
        collapsed: false,
        params: { ...baseParams },
      },
      {
        id: "node_stress_1",
        kind: "stress-hedge",
        title: "Crash Shockwave & Shield",
        poolAddress,
        collapsed: false,
        params: { ...baseParams },
      },
    ],
    edges: [
      {
        id: "edge_root_clmm_1",
        source: "node_pool_root",
        target: "node_clmm_1",
        label: "LP Range",
      },
      {
        id: "edge_clmm_stress_1",
        source: "node_clmm_1",
        target: "node_stress_1",
        label: "Shock Test",
      },
    ],
  };

  return applyDagreLayout(starter, "LR");
}
