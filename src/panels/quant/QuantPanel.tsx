"use client";

import { effectiveFeeBps } from "@/lib/market-risk/pool-fees";
import { readExitQuote } from "@/lib/round-trip-quotes";
import { uiAmountToRawString } from "@/lib/swap-utils";
import { ENTRY_QUOTE_MAX_AGE_MS, isLiveTicketQuote, quoteIsCurrent } from "@/lib/ticket-quote";
import { feePercent } from "@/lib/market-risk/pool-fees";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Flame,
  Loader2,
  PieChart,
  Route,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { PanelState } from "@/components/ui/PanelState";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { NODE_KIND_LABELS_I18N, useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import {
  computeBasketBacktest,
  computeExecutionQuality,
  computeLpSimulation,
  computeShockwave,
} from "@/lib/quant";
import type {
  JupiterLiveQuoteBundle,
  SolanaMintOnChainIntel,
  UnifiedSolanaRiskSummary,
} from "@/lib/solana-onchain";
import { currentBasketHistory, loadBasketHistory } from "@/lib/quant-history";
import type { SolanaPool, TokenSafetyIntel } from "@/lib/types";
import {
  NODE_KIND_META,
  createDefaultCustomCalcConfig,
  evaluateCustomCalc,
} from "@/whiteboard/layout";
import type {
  CustomCalcSlider,
  WhiteboardNodeItem,
  WhiteboardNodeParams,
} from "@/whiteboard/types";

export interface QuantPanelProps {
  node: WhiteboardNodeItem;
  pool: SolanaPool | null;
  mode: "dock" | "board";
  onUpdateNode: (
    nodeId: string,
    updater: (prev: WhiteboardNodeItem) => WhiteboardNodeItem
  ) => void;
  headerActions?: React.ReactNode;
}

type QuantKpiTone = "neutral" | "positive" | "negative" | "warning" | "info";

function kpiToneClass(tone: QuantKpiTone): string {
  switch (tone) {
    case "positive":
      return "text-up";
    case "negative":
      return "text-down";
    case "warning":
      return "text-amber-400";
    case "info":
      return "text-accent";
    default:
      return "text-zinc-100";
  }
}

function sliderFillStyle(
  value: number,
  min: number,
  max: number
): React.CSSProperties {
  const span = Math.max(max - min, 1e-9);
  const pct = Math.min(100, Math.max(0, ((value - min) / span) * 100));
  return { "--slider-pct": `${pct.toFixed(2)}%` } as React.CSSProperties;
}

const CUSTOM_CALC_LABELS_VI: Record<string, string> = {
  "Entry Price": "Giá vào lệnh",
  "Stuck Size": "Quy mô đang kẹt",
  "Fresh USDC": "USDC bổ sung",
  "TradFi Ref Close": "Giá đóng cửa TradFi",
  "Trade Size": "Quy mô lệnh",
  "Target Monthly Fee": "Phí mục tiêu / tháng",
  "Max Out-of-Range Risk": "Rủi ro lệch khung tối đa",
  "DCA Avg Entry": "Giá TB sau DCA",
  "LP Breakeven": "Hòa vốn phí LP",
  "Pump Needed": "Cần tăng thêm",
  Spread: "Chênh lệch",
  "Fee + Slip": "Phí + Trượt giá",
  "Net Arb": "Lãi ròng Arb",
  "Min Capital": "Vốn tối thiểu",
  "Optimal Range": "Khung tối ưu",
  "Eff. Fee APR": "APR phí hiệu dụng",
};

function localizeCustomCalcText(text: string, isVi: boolean): string {
  if (!isVi) return text;
  if (CUSTOM_CALC_LABELS_VI[text]) return CUSTOM_CALC_LABELS_VI[text];
  if (text === "In Profit") return "Đang lãi";
  return text;
}

function localizeCustomCalcDetail(detail: string, isVi: boolean): string {
  if (!isVi) return detail;
  return detail
    .replace("Unrealized gap ", "Lỗ chưa thực hiện ")
    .replace("Est. LP yield ", "Phí LP ước tính ")
    .replace("On-Chain Premium", "Cao hơn TradFi")
    .replace("On-Chain Discount", "Thấp hơn TradFi")
    .replace("At Parity", "Ngang giá TradFi")
    .replace(" ref · ", " tham chiếu · ")
    .replace("Positive net edge", "Biên lợi nhuận ròng dương")
    .replace("Below fee/slippage hurdle", "Thấp hơn phí & trượt giá")
    .replace(/^Goal /, "Mục tiêu ")
    .replace("/mo at ≤", "/tháng ở mức ≤")
    .replace("% OOR risk (Base APR ", "% lệch khung (APR cơ sở ")
    .replace("x eff)", "x hiệu suất)");
}

function formatSliderUnit(
  value: number,
  unit: CustomCalcSlider["unit"]
): string {
  if (unit === "$") {
    return value >= 1000
      ? `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
      : `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }
  if (unit === "%") return `${value.toLocaleString("en-US")}%`;
  if (unit === "days") return `${value.toLocaleString("en-US")}d`;
  return `${value.toLocaleString("en-US")}x`;
}

function QuantKindIcon({
  kind,
  className,
}: {
  kind: WhiteboardNodeItem["kind"];
  className?: string;
}) {
  switch (kind) {
    case "safety-xray":
      return <ShieldCheck className={className} aria-hidden="true" />;
    case "jupiter-routing":
      return <Route className={className} aria-hidden="true" />;
    case "clmm-monte-carlo":
      return <Activity className={className} aria-hidden="true" />;
    case "rwa-basket":
      return <PieChart className={className} aria-hidden="true" />;
    case "stress-hedge":
      return <Flame className={className} aria-hidden="true" />;
    default:
      return <Calculator className={className} aria-hidden="true" />;
  }
}

interface SafetyXRayIntelResponse extends UnifiedSolanaRiskSummary {
  coingecko: TokenSafetyIntel;
  onChain: SolanaMintOnChainIntel;
  fetchedAt: string;
}

const USDC_MINT_ADDR = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function shortMintAddr(addr: string | null | undefined): string {
  if (!addr) return "";
  return addr.length > 10 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr;
}

function parseAuthorityFlag(raw: string | null | undefined): boolean | null {
  if (raw == null) return null;
  const low = raw.trim().toLowerCase();
  if (!low || low === "no" || low === "false" || low === "none" || low === "revoked" || low === "disabled" || low === "null") {
    return false;
  }
  return true;
}

export function QuantPanel({
  node,
  pool,
  mode,
  onUpdateNode,
  headerActions,
}: QuantPanelProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const liveTick = useLiveMintTick(pool?.baseMint ?? null);

  const effectivePool = useMemo(() => {
    if (!pool) return null;
    if (liveTick.priceUsd !== null && liveTick.priceUsd > 0) {
      return { ...pool, priceUsd: liveTick.priceUsd };
    }
    return pool;
  }, [pool, liveTick.priceUsd]);

  // The allocation sliders can reuse the same series until a new UTC day closes.
  const needGold = node.kind === "rwa-basket" && node.params.goldWeightPct > 0;
  const basketQuery = useQuery({
    queryKey: ["basket-history", pool?.address, pool?.baseMint, pool?.quoteMint, needGold],
    enabled: node.kind === "rwa-basket" && !!pool?.address,
    staleTime: 5 * 60_000,
    refetchInterval: () => 86_400_000 - Date.now() % 86_400_000 + 1_000,
    retry: false,
    queryFn: ({ signal }) => loadBasketHistory(pool!, needGold, signal),
  });
  const isSafetyXRay = node.kind === "safety-xray";
  const safetyMint = isSafetyXRay ? (effectivePool?.baseMint ?? "") : "";
  const safetyPoolAddr = isSafetyXRay ? (effectivePool?.address ?? "") : "";
  const safetySymbol = isSafetyXRay ? (effectivePool?.baseSymbol ?? "TOKEN") : "";

  const safetyIntelQuery = useQuery<SafetyXRayIntelResponse>({
    queryKey: ["safety-xray-intel", safetyMint, safetyPoolAddr, safetySymbol],
    enabled: Boolean(isSafetyXRay && safetyMint),
    staleTime: 60_000,
    retry: 1,
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams({
        mint: safetyMint,
        symbol: safetySymbol,
      });
      if (safetyPoolAddr) qs.set("pool", safetyPoolAddr);
      const res = await fetch(`/api/solana-intel?${qs.toString()}`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as SafetyXRayIntelResponse;
    },
  });

  const comparisonFee = effectivePool ? effectiveFeeBps(effectivePool) : null;
  const buyIntent = {
    inputMint: USDC_MINT_ADDR, outputMint: safetyMint,
    amountRaw: uiAmountToRawString(node.params.capitalUsd, 6), slippageBps: 50,
  };
  const safetyQuoteQuery = useQuery<JupiterLiveQuoteBundle>({
    queryKey: [
      "safety-xray-jupiter",
      safetyMint,
      node.params.capitalUsd,
      effectivePool?.reserveUsd ?? 0,
      comparisonFee,
    ],
    enabled: Boolean(isSafetyXRay && safetyMint && safetyMint !== USDC_MINT_ADDR && buyIntent.amountRaw !== "0"),
    staleTime: query => Math.max(0, (Date.parse(query.state.data?.fetchedAt ?? "") || 0)
      + ENTRY_QUOTE_MAX_AGE_MS - query.state.dataUpdatedAt),
    retry: 1,
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams({
        ...buyIntent, inputDecimals: "6", slippageBps: String(buyIntent.slippageBps),
        poolReserveUsd: String(effectivePool?.reserveUsd ?? 0),
      });
      if (comparisonFee !== null) qs.set("feeBps", String(comparisonFee));
      const res = await fetch(`/api/jupiter-quote?${qs.toString()}`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as JupiterLiveQuoteBundle;
    },
  });

  const entry = safetyQuoteQuery.data?.quote;
  const buy = entry && !safetyQuoteQuery.isStale && !safetyQuoteQuery.isError &&
    quoteIsCurrent(entry.observedAt, safetyQuoteQuery.dataUpdatedAt) && entry.inputDecimals === 6 &&
    entry.observedAt === Date.parse(safetyQuoteQuery.data?.fetchedAt ?? "") &&
    isLiveTicketQuote(entry, buyIntent) ? entry : null;
  const exitQuery = useQuery<Awaited<ReturnType<typeof readExitQuote>>>({
    queryKey: ["safety-xray-exit", safetyMint, buy?.inAmount, buy?.outAmount, buy?.outputDecimals,
      buy?.contextSlot, safetyQuoteQuery.data?.fetchedAt],
    enabled: Boolean(isSafetyXRay && buy),
    retry: false,
    staleTime: query => Math.max(0, (query.state.data?.observedAt ?? 0)
      + ENTRY_QUOTE_MAX_AGE_MS - query.state.dataUpdatedAt),
    queryFn: ({ signal }) => buy ? readExitQuote(buy, buyIntent, 6, signal) : Promise.resolve(null),
  });
  const exit = buy && !exitQuery.isStale && !exitQuery.isError ? exitQuery.data : null;

  const kindLabel =
    NODE_KIND_LABELS_I18N[node.kind]?.[locale] ?? node.title;
  const customModeTitle =
    node.kind === "custom-calc"
      ? node.customCalc?.mode === "bag-recovery"
        ? t("Kế hoạch về bờ DCA/LP", "Bag Recovery Plan")
        : node.customCalc?.mode === "rwa-weekend-arb"
          ? t("Chênh lệch RWA cuối tuần", "RWA Weekend Spread")
          : t("Tính vốn LP mục tiêu", "Goal-Seek LP")
      : null;
  const defaultMetaTitle = NODE_KIND_META[node.kind]?.defaultTitle;
  const headerTitle =
    node.kind === "custom-calc" &&
    (!node.title || node.title === defaultMetaTitle || node.title === "Custom Calc")
      ? (customModeTitle ?? kindLabel)
      : node.title === defaultMetaTitle
        ? kindLabel
        : node.title;

  const updateParam = <K extends keyof WhiteboardNodeParams>(
    key: K,
    value: WhiteboardNodeParams[K]
  ) => {
    onUpdateNode(node.id, (prev) => ({
      ...prev,
      params: {
        ...prev.params,
        [key]: value,
      },
    }));
  };

  const updateCustomCalcVal = (
    key: "varA" | "varB" | "varC",
    value: number
  ) => {
    onUpdateNode(node.id, (prev) => {
      const cfg =
        prev.customCalc ??
        createDefaultCustomCalcConfig("goal-seek-lp", effectivePool);
      return {
        ...prev,
        customCalc: {
          ...cfg,
          values: {
            ...(cfg.values ?? {}),
            [key]: value,
          },
        },
      };
    });
  };

  const provenanceSources = useMemo<ProvenancePopoverSource[]>(() => {
    if (!effectivePool) return [];
    const list: ProvenancePopoverSource[] = [
      {
        label: "GeckoTerminal",
        href: effectivePool.geckoTerminalUrl,
        detail: `${effectivePool.dexName} · TVL ${formatUsdCompact(effectivePool.reserveUsd)}`,
      },
      {
        label: "Jupiter Swap",
        href: effectivePool.jupiterSwapUrl,
        detail: t("Định tuyến thanh khoản", "Liquidity routing"),
      },
    ];
    if (effectivePool.baseMint) {
      list.push({
        label: "Solscan",
        href: `https://solscan.io/token/${effectivePool.baseMint}`,
        detail: `${effectivePool.baseSymbol} SPL mint`,
      });
    }
    return list;
  }, [effectivePool, t]);

  const analysis = useMemo(() => {
    if (node.kind === "custom-calc") {
      const cfg =
        node.customCalc ??
        createDefaultCustomCalcConfig("goal-seek-lp", effectivePool);
      const evaluated = evaluateCustomCalc(cfg, effectivePool);
      return {
        kpis: evaluated.kpis.map((kpi) => ({
          ...kpi,
          label: localizeCustomCalcText(kpi.label, isVi),
          value: localizeCustomCalcText(kpi.value, isVi),
        })),
        detail: localizeCustomCalcDetail(evaluated.detailLine, isVi),
        customCfg: cfg,
      };
    }

    if (!effectivePool) return null;
    const { params } = node;

    switch (node.kind) {
      case "safety-xray": {
        const { buys24h, sells24h } = effectivePool;
        const total = buys24h == null || sells24h == null ? null : buys24h + sells24h;
        const buyShare = buys24h != null && total != null && total > 0 ? Math.round((buys24h / total) * 100) : null;
        const exec = computeExecutionQuality(effectivePool, params.capitalUsd);
        const liqTone: QuantKpiTone =
          effectivePool.reserveUsd >= 100_000
            ? "positive"
            : effectivePool.reserveUsd >= 10_000
              ? "warning"
              : "negative";
        const rawHealth: string = effectivePool.healthLabel ?? t("Chưa đủ dữ liệu", "Insufficient data");
        const localizedHealthLabel =
          rawHealth === "Strong"
            ? t("Mạnh", "Strong")
            : rawHealth === "Moderate"
              ? t("Trung bình", "Moderate")
              : rawHealth === "Thin"
                ? t("Mỏng", "Thin")
                : rawHealth === "Risky"
                  ? t("Rủi ro", "Risky")
                  : rawHealth;
        return {
          kpis: [
            {
              label: t("Thanh khoản (TVL)", "Pool Liquidity"),
              value: formatUsdCompact(effectivePool.reserveUsd),
              tone: liqTone,
            },
            {
              label: t("Lực mua 24h", "24h Buy Flow"),
              value: buyShare == null ? total === 0 ? t("Không giao dịch", "No trades") : "—" : `${buyShare}%`,
              tone: (buyShare == null || buyShare === 50 ? "neutral" : buyShare > 50 ? "positive" : "negative") as QuantKpiTone,
            },
            {
              label: t("Mức 1% gồm phí", "1% incl. fee"),
              value: exec.maxSafeOrder1PctUsd == null ? "—" :
                "$" + exec.maxSafeOrder1PctUsd.toLocaleString("en-US", { maximumFractionDigits: 2 }),
              tone: "info" as QuantKpiTone,
            },
            {
              label: t("Tác động + phí", "Impact + fee"),
              value: exec.estimatedSlippagePct == null ? "—" : `${exec.estimatedSlippagePct.toFixed(2)}%`,
              tone: (exec.estimatedSlippagePct == null ? "neutral" : exec.estimatedSlippagePct < 1
                ? "positive"
                : exec.estimatedSlippagePct < 2.5
                  ? "warning"
                  : "negative") as QuantKpiTone,
            },
          ],
          detail: `${localizedHealthLabel} · ${effectivePool.dexName} · ${t("Phí pool", "Pool fee")} ${feePercent(comparisonFee)} · ${t("Mô hình độ sâu 42% TVL", "Modeled depth 42% of TVL")}`,
          buySharePct: buyShare,
        };
      }

      case "jupiter-routing": {
        const exec = computeExecutionQuality(effectivePool, params.capitalUsd);
        const slipTone: QuantKpiTone =
          exec.estimatedSlippagePct == null ? "neutral" : exec.estimatedSlippagePct < 0.85
            ? "positive"
            : exec.estimatedSlippagePct < 2.5
              ? "warning"
              : "negative";
        return {
          kpis: [
            {
              label: t("Tác động + phí", "Impact + fee"),
              value: exec.estimatedSlippagePct == null ? "—" : `${exec.estimatedSlippagePct.toFixed(2)}%`,
              tone: slipTone,
            },
            {
              label: t("Mức 1% gồm phí", "1% incl. fee"),
              value: exec.maxSafeOrder1PctUsd == null ? "—" :
                "$" + exec.maxSafeOrder1PctUsd.toLocaleString("en-US", { maximumFractionDigits: 2 }),
              tone: "info" as QuantKpiTone,
            },
            {
              label: t("Số phần mô phỏng", "Modeled parts"),
              value: exec.recommendedSplits == null ? "—" : `${exec.recommendedSplits}×`,
              tone: (exec.recommendedSplits == null ? "neutral" : exec.recommendedSplits === 1
                ? "positive"
                : "warning") as QuantKpiTone,
            },
            {
              label: t("Quy mô lệnh", "Order Size"),
              value: formatUsdCompact(params.capitalUsd),
              tone: "neutral" as QuantKpiTone,
            },
          ],
          detail: t("Giả định độ sâu phục hồi về 42% TVL giữa các lệnh. Giá khớp có thể khác.",
            "Assumes depth returns to 42% of TVL between trades. Fills may differ."),
        };
      }

      case "clmm-monte-carlo": {
        if (!(effectivePool.priceUsd > 0) || !(params.capitalUsd > 0) ||
            !(params.rangeMinPct > -100 && params.rangeMaxPct > params.rangeMinPct)) {
          return { kpis: [], detail: t("Giá, vốn hoặc biên LP không hợp lệ.", "Invalid spot, capital or LP range.") };
        }
        let lp;
        try {
          lp = computeLpSimulation({
            pool: effectivePool,
            candles: [],
            capitalUsd: params.capitalUsd,
            rangeMinPct: params.rangeMinPct,
            rangeMaxPct: params.rangeMaxPct,
          });
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
          return { kpis: [], detail: t("Không thể định giá chính xác ở thang giá này.",
            "Price or value exceeds numerical precision.") };
        }
        return {
          kpis: [
            {
              label: t("Phí APR ước tính", "Est. Fee APR"),
              value: lp.estFeeApr == null ? "—" : `${lp.estFeeApr.toFixed(1)}%`,
              tone: (lp.estFeeApr ? "positive" : "neutral") as QuantKpiTone,
            },
            {
              label: t("Phí 30N trong khung", "30d in-range fees"),
              value: lp.estFees30dUsd == null ? "—" : formatUsdCompact(lp.estFees30dUsd),
              tone: "neutral" as QuantKpiTone,
            },
            {
              label: t("Hiệu suất mô hình", "Modeled Efficiency"),
              value: `${lp.capitalEfficiency.toFixed(1)}×`,
              tone: "info" as QuantKpiTone,
            },
            {
              label: t("Khung giá", "Price Range"),
              value: `${params.rangeMinPct}% / +${params.rangeMaxPct}%`,
              tone: "neutral" as QuantKpiTone,
            },
          ],
          detail: `${t("IL biên dưới", "IL at min")} ${formatSignedPct(lp.ilAtMinPct)} · ${t("IL biên trên", "IL at max")} ${formatSignedPct(lp.ilAtMaxPct)}`,
          syntheticNotice: lp.estFeeApr == null
            ? t("Thiếu phí hoặc khối lượng. Chỉ tính IL theo mô hình V3. Chưa dùng lịch sử.",
                "Fee or volume unavailable. V3 impermanent loss scenario only. No historical data used.")
            : t("Giả định thanh khoản luôn trong khung và khối lượng 24h lặp lại. Phí chưa trừ IL. Chưa dùng lịch sử.",
                "Assumes the position stays in range and 24h volume repeats. Fees exclude IL. No historical data used."),
        };
      }

      case "rwa-basket": {
        const effGoldWeight = Math.min(100, Math.max(0, params.goldWeightPct));
        const effUsdcWeight = Math.min(
          Math.max(0, 100 - effGoldWeight),
          Math.max(0, params.usdcWeightPct)
        );
        const activeWeight = Math.max(0, 100 - effGoldWeight - effUsdcWeight);
        const history = currentBasketHistory(basketQuery.data, effectivePool, needGold);
        if (!history || basketQuery.isError) return { kpis: [], detail: basketQuery.isPending
          ? t("Đang đối chiếu giá đóng cửa UTC…", "Matching UTC closing prices…")
          : t("Thiếu chuỗi giá đóng cửa liên tiếp cho các tài sản trong rổ.",
            "No continuous series of closed daily prices for the requested assets.") };
        const count = Math.min(Math.round(params.horizonDays) + 1, history.candles.length,
          needGold ? history.goldCandles.length : Infinity);
        const candles = history.candles.slice(-count);
        const isUsdc = effectivePool.baseMint === USDC_MINT_ADDR;
        const basket = computeBasketBacktest({
          candles, goldCandles: history.goldCandles.slice(-count),
          activeWeightPct: activeWeight + (isUsdc ? effUsdcWeight : 0),
          goldWeightPct: effGoldWeight, usdcWeightPct: isUsdc ? 0 : effUsdcWeight,
        });
        if (!basket.available) return { kpis: [], detail: t("Không đủ ngày trùng nhau.", "Insufficient overlapping days.") };
        const sources = Array.from(new Set([history.markets.primary.source, history.markets.gold?.source].filter(Boolean))).join(" + ");
        return {
          kpis: [
            {
              label: t("Tỷ trọng Lõi/Vàng/USD", "Core/Au/USD"),
              value: `${activeWeight}/${effGoldWeight}/${effUsdcWeight}%`,
              tone: "info" as QuantKpiTone,
            },
            {
              label: "Alpha",
              value: formatSignedPct(basket.alphaPct),
              tone: (basket.alphaPct >= 0
                ? "positive"
                : "negative") as QuantKpiTone,
            },
            {
              label: t("Lợi nhuận rổ", "Basket Return"),
              value: formatSignedPct(basket.basketReturnPct),
              tone: (basket.basketReturnPct >= 0
                ? "positive"
                : "negative") as QuantKpiTone,
            },
            {
              label: t("Vốn phân bổ", "Allocated"),
              value: formatUsdCompact(params.capitalUsd),
              tone: "neutral" as QuantKpiTone,
            },
          ],
          detail: `${count - 1}d · ${candles[0].dateLabel} → ${candles[count - 1].dateLabel} UTC · ${sources}`,
          syntheticNotice: t("Tái cân bằng hằng ngày, chưa trừ chi phí. Alpha là chênh lệch lợi suất so với tài sản chính.",
            "Daily rebalancing before costs. Alpha is the return difference versus the primary asset.") +
            (!isUsdc && effUsdcWeight ? t(" Giả định 1 USDC = 1 USD.", " Assumes 1 USDC = 1 USD.") : ""),
        };
      }

      case "stress-hedge": {
        const shock = computeShockwave({
          pool: effectivePool,
          capitalUsd: params.capitalUsd,
          shockPct: params.shockPct,
          hedgeShiftPct: params.hedgeShiftPct,
          rangeMinPct: params.rangeMinPct,
          rangeMaxPct: params.rangeMaxPct,
        });
        return {
          kpis: [
            {
              label: t("Cú sốc giá", "Price Shock"),
              value: formatSignedPct(params.shockPct),
              tone: (params.shockPct < 0
                ? "negative"
                : "positive") as QuantKpiTone,
            },
            {
              label: t("PnL không khiên", "Unhedged PnL"),
              value: formatSignedUsd(shock.unhedgedPnlUsd),
              tone: (shock.unhedgedPnlUsd < 0
                ? "negative"
                : "positive") as QuantKpiTone,
            },
            {
              label: t("PnL có khiên", "Hedged PnL"),
              value: formatSignedUsd(shock.hedgedPnlUsd),
              tone: (shock.hedgedPnlUsd < 0
                ? "negative"
                : "positive") as QuantKpiTone,
            },
            {
              label: t("Cứu lỗ", "Drawdown Saved"),
              value: formatSignedUsd(shock.drawdownSavedUsd),
              tone: (shock.drawdownSavedUsd > 0
                ? "positive"
                : shock.drawdownSavedUsd < 0
                  ? "negative"
                  : "neutral") as QuantKpiTone,
            },
          ],
          detail: `${t("Chuyển phòng thủ", "Hedge shift")}: ${params.hedgeShiftPct}% · ${t("Vốn", "Capital")}: ${formatUsdCompact(params.capitalUsd)}`,
        };
      }

      default:
        return null;
    }
  }, [node, effectivePool, comparisonFee, isVi, t, needGold, basketQuery.data, basketQuery.isError, basketQuery.isPending]);

  return (
    <div
      data-panel-mode={mode}
      className="@container flex h-full w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Clean Neutral Header Bar */}
      <div
        className={`flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 ${
          mode === "board" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-3 text-zinc-200">
            <QuantKindIcon kind={node.kind} className="h-3.5 w-3.5" />
          </span>
          <h3 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
            {headerTitle}
          </h3>
          <span className="hidden shrink-0 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 text-[11px] font-medium text-zinc-400 @sm:inline-block">
            {kindLabel}
          </span>
          {effectivePool && (
            <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-zinc-400 @md:inline-block">
              {effectivePool.baseSymbol}/{effectivePool.quoteSymbol}{" "}
              {formatTokenPrice(effectivePool.priceUsd)}
            </span>
          )}
        </div>

        <div className="nodrag nopan flex shrink-0 items-center gap-1">
          <ProvenancePopover
            sources={provenanceSources}
            updatedAt={liveTick.updatedAt}
            isStale={
              isSafetyXRay &&
              safetyIntelQuery.data?.coingecko?.source === "fallback"
            }
          />
          {headerActions}
        </div>
      </div>

      {/* Body */}
      {!analysis ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <PanelState
            status="empty"
            title={t("Chưa chọn pool Solana", "No Solana pool selected")}
            description={t(
              "Chọn một cặp giao dịch ở thanh trên để chạy phân tích định lượng.",
              "Select a Solana trading pair in the top bar to run quant analysis."
            )}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 daneon-scroll">
          {node.agentReasoning && (
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1.5 text-[11px] text-zinc-300">
              {node.agentReasoning}
            </div>
          )}

          {/* KPI Grid */}
          <div className="grid grid-cols-2 gap-2 @lg:grid-cols-4">
            {analysis.kpis.map((kpi) => (
              <div
                key={kpi.label}
                className="min-w-0 rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2"
              >
                <div className="truncate text-[11px] font-medium text-zinc-400">
                  {kpi.label}
                </div>
                <div
                  className={`mt-1 truncate font-mono text-sm font-semibold tabular-nums ${kpiToneClass(kpi.tone)}`}
                >
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          {/* Optional Order-Flow Bar for Safety X-Ray */}
          {"buySharePct" in analysis && typeof analysis.buySharePct === "number" && (
            <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3">
              <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span className="font-semibold text-up">
                  {t("Mua", "Buy")} {analysis.buySharePct}%
                </span>
                <span className="font-semibold text-down">
                  {t("Bán", "Sell")} {100 - analysis.buySharePct}%
                </span>
              </div>
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-down/30">
                <div
                  className="h-full bg-up"
                  style={{ width: `${analysis.buySharePct}%` }}
                />
              </div>
            </div>
          )}

          {/* On-Chain Security X-Ray Audit (Mint/Freeze Authority, Token-2022, Top-10 Holders, Jupiter Slippage) */}
          {isSafetyXRay && effectivePool && (() => {
            const intel = safetyIntelQuery.data;
            const onChain = intel?.onChain;
            const cg = intel?.coingecko;
            const mintActive = onChain?.ok
              ? Boolean(onChain.mintAuthority)
              : parseAuthorityFlag(cg?.mintAuthority);
            const freezeActive = onChain?.ok
              ? Boolean(onChain.freezeAuthority)
              : parseAuthorityFlag(cg?.freezeAuthority);

            const tokenProgram = onChain?.ok ? onChain.tokenProgram : "unknown";
            const t22Flags: string[] = [];
            if (onChain?.permanentDelegate) {
              t22Flags.push("PermanentDelegate");
            }
            if (
              typeof onChain?.transferFeeBasisPoints === "number" &&
              onChain.transferFeeBasisPoints > 0
            ) {
              t22Flags.push(
                `TransferFee ${(onChain.transferFeeBasisPoints / 100).toFixed(2)}%`
              );
            }
            if (onChain?.transferHook) {
              t22Flags.push("TransferHook");
            }
            if (onChain?.mintCloseAuthority) {
              t22Flags.push("MintCloseAuth");
            }
            if (onChain?.extensions?.pausableConfig?.paused) {
              t22Flags.push("Paused");
            }

            const top10Pct =
              typeof onChain?.top10SupplyPct === "number" &&
              Number.isFinite(onChain.top10SupplyPct)
                ? onChain.top10SupplyPct
                : typeof cg?.top10HolderPct === "number" &&
                    Number.isFinite(cg.top10HolderPct)
                  ? cg.top10HolderPct
                  : null;

            const verdict = intel?.verdict ?? null;
            const verdictClass =
              verdict === "Clean"
                ? "border-up/35 bg-up/10 text-up"
                : verdict === "High Risk"
                  ? "border-down/40 bg-down/10 text-down"
                  : verdict === "Caution"
                    ? "border-amber-400/35 bg-amber-400/10 text-amber-300"
                    : "border-border bg-surface-2 text-zinc-400";
            const verdictLabel =
              verdict === "Clean"
                ? t("An toàn", "Clean")
                : verdict === "High Risk"
                  ? t("Rủi ro cao", "High Risk")
                  : verdict === "Caution"
                    ? t("Lưu ý", "Caution")
                    : t("Đang kiểm tra", "Auditing");

            return (
              <div
                data-testid="safety-xray-onchain-audit"
                className="rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3"
              >
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                    {verdict === "High Risk" ? (
                      <ShieldAlert className="h-3.5 w-3.5 text-down" aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    )}
                    <span>
                      {t("Kiểm định On-Chain X-Ray", "On-Chain Security X-Ray")}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {safetyIntelQuery.isLoading ? (
                      <span className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-0.5 text-[10.5px] text-zinc-400">
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        {t("Đang quét RPC...", "Scanning RPC...")}
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 rounded-[var(--radius-control)] border px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums ${verdictClass}`}
                      >
                        {verdict === "Clean" && (
                          <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                        )}
                        <span>{verdictLabel}</span>
                        {typeof intel?.riskScore === "number" && (
                          <span className="opacity-80">· {intel.riskScore}/100</span>
                        )}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
                  {/* 1. Mint Authority */}
                  <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-zinc-400">
                        {t("Quyền phát hành (Mint)", "Mint Authority")}
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          mintActive === false
                            ? "text-up"
                            : mintActive === true
                              ? "text-down"
                              : "text-zinc-400"
                        }`}
                      >
                        {mintActive === false
                          ? t("Đã thu hồi", "Revoked")
                          : mintActive === true
                            ? t("Đang bật", "Active")
                            : safetyIntelQuery.isLoading
                              ? "…"
                              : t("Chưa rõ", "Unknown")}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                      {onChain?.mintAuthority
                        ? shortMintAddr(onChain.mintAuthority)
                        : mintActive === false
                          ? t("Không thể in thêm cung token", "Fixed supply — cannot mint more")
                          : t("Kiểm tra bytecode Solana Mainnet", "Solana Mainnet mint account")}
                    </div>
                  </div>

                  {/* 2. Freeze Authority */}
                  <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-zinc-400">
                        {t("Quyền đóng băng (Freeze)", "Freeze Authority")}
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          freezeActive === false
                            ? "text-up"
                            : freezeActive === true
                              ? "text-amber-300"
                              : "text-zinc-400"
                        }`}
                      >
                        {freezeActive === false
                          ? t("Đã tắt", "Disabled")
                          : freezeActive === true
                            ? t("Đang bật", "Active")
                            : safetyIntelQuery.isLoading
                              ? "…"
                              : t("Chưa rõ", "Unknown")}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                      {onChain?.freezeAuthority
                        ? shortMintAddr(onChain.freezeAuthority)
                        : freezeActive === false
                          ? t("Không thể khóa tài khoản ví", "Cannot freeze holder accounts")
                          : t("Kiểm tra quyền đóng băng ví", "Account freeze check")}
                    </div>
                  </div>

                  {/* 3. Token-2022 Extensions */}
                  <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-zinc-400">
                        {t("Token-2022 Extensions", "Token-2022 Extensions")}
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          t22Flags.length > 0
                            ? "text-amber-300"
                            : tokenProgram === "spl-token"
                              ? "text-up"
                              : "text-zinc-300"
                        }`}
                      >
                        {tokenProgram === "token-2022"
                          ? t22Flags.length > 0
                            ? `${t22Flags.length} ${t("cờ", "flags")}`
                            : "Token-2022"
                          : tokenProgram === "spl-token"
                            ? "SPL Classic"
                            : safetyIntelQuery.isLoading
                              ? "…"
                              : "SPL"}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-zinc-500">
                      {t22Flags.length > 0
                        ? t22Flags.join(" · ")
                        : tokenProgram === "spl-token"
                          ? t("Không phí chuyển / PermanentDelegate / Hook", "No transfer fee, hook, or delegate")
                          : tokenProgram === "token-2022"
                            ? t("Không phát hiện extension rủi ro", "No risky extensions detected")
                            : t("Đang đọc program owner", "Checking token program bytecode")}
                    </div>
                  </div>

                  {/* 4. Top-10 Holder Concentration */}
                  <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-zinc-400">
                        {t("Top 10 ví nắm giữ", "Top-10 Holders")}
                      </span>
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          top10Pct === null
                            ? "text-zinc-400"
                            : top10Pct >= 60
                              ? "text-down"
                              : top10Pct >= 30
                                ? "text-amber-300"
                                : "text-up"
                        }`}
                      >
                        {top10Pct !== null
                          ? `${top10Pct.toFixed(1)}%`
                          : safetyIntelQuery.isLoading
                            ? "…"
                            : t("Giới hạn RPC", "RPC limited")}
                      </span>
                    </div>
                    {top10Pct !== null ? (
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
                          <div
                            className={`h-full rounded-full ${
                              top10Pct >= 60
                                ? "bg-down"
                                : top10Pct >= 30
                                  ? "bg-amber-400"
                                  : "bg-up"
                            }`}
                            style={{ width: `${Math.min(100, Math.max(2, top10Pct))}%` }}
                          />
                        </div>
                        {typeof cg?.holdersCount === "number" && cg.holdersCount > 0 && (
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-zinc-500">
                            {cg.holdersCount.toLocaleString("en-US")} {t("ví", "holders")}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="mt-0.5 truncate text-[10px] text-zinc-500">
                        {t("Phân bổ nguồn cung trên chuỗi", "On-chain supply concentration")}
                      </div>
                    )}
                  </div>

                  <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2 @md:col-span-2">
                    <div className="flex justify-between gap-2 text-[11px]">
                      <span>{t("Tác động giá mua", "Buy price impact")} · {node.params.capitalUsd.toLocaleString("en-US", { maximumFractionDigits: 6 })} USDC</span>
                      <span className="font-mono">{buy ? `${buy.priceImpactPct.toFixed(2)}%` : "—"}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[11px]">
                      <span>{t("Tác động giá bán lại", "Sell-back price impact")} · {safetySymbol} → USDC</span>
                      <span className="font-mono">{exit ? `${exit.exitImpactPct.toFixed(2)}%` : "—"}</span>
                    </div>
                    <p className="mt-1 text-[10px] text-zinc-400">
                      {exit ? t("Jupiter · bán lại đúng lượng dự kiến nhận khi mua.", "Jupiter · selling the exact expected buy output.")
                        : safetyQuoteQuery.isFetching || exitQuery.isFetching ? t("Đang lấy báo giá…", "Quoting…")
                        : t("Chưa xác minh được đường bán lại.", "Exit route unconfirmed.")}
                    </p>
                  </div>
                </div>

                {/* Critical On-Chain Alerts */}
                {intel?.criticalAlerts && intel.criticalAlerts.length > 0 && (
                  <div className="mt-2.5 space-y-1 border-t border-border pt-2">
                    {intel.criticalAlerts.slice(0, 3).map((alert, idx) => (
                      <div
                        key={`${alert.title}-${idx}`}
                        className="flex items-start gap-1.5 text-[10.5px] leading-snug text-zinc-300"
                      >
                        <span
                          aria-hidden="true"
                          className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                            alert.level === "danger"
                              ? "bg-down"
                              : alert.level === "warn"
                                ? "bg-amber-400"
                                : "bg-up"
                          }`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="font-medium text-zinc-200">{alert.title}:</span>{" "}
                          <span className="text-zinc-400">{alert.detail}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Interactive Parameter Controls */}
          <div className="nodrag nopan rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3">
            <div className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              <SlidersHorizontal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{t("Thông số trực tiếp", "Live Parameters")}</span>
            </div>

            {node.kind === "custom-calc" && "customCfg" in analysis && analysis.customCfg ? (
              <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-3">
                {analysis.customCfg.sliders.map((slider) => {
                  const val =
                    analysis.customCfg?.values?.[slider.key] ??
                    slider.defaultValue;
                  const localizedSliderLabel = localizeCustomCalcText(
                    slider.label,
                    isVi
                  );
                  return (
                    <label key={slider.key} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="truncate text-zinc-400">
                          {localizedSliderLabel}
                        </span>
                        <span className="font-mono font-semibold tabular-nums text-zinc-100">
                          {formatSliderUnit(val, slider.unit)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={slider.min}
                        max={slider.max}
                        step={slider.step}
                        value={val}
                        aria-valuetext={formatSliderUnit(val, slider.unit)}
                        style={sliderFillStyle(val, slider.min, slider.max)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          updateCustomCalcVal(slider.key, Number(e.target.value));
                        }}
                        className="daneon-slider h-1.5 w-full"
                      />
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-400">{t("Vốn mô phỏng", "Capital")}</span>
                    <span className="font-mono font-semibold tabular-nums text-zinc-100">
                      ${node.params.capitalUsd.toLocaleString("en-US")}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={500}
                    max={100_000}
                    step={500}
                    value={node.params.capitalUsd}
                    aria-valuetext={`$${node.params.capitalUsd.toLocaleString("en-US")}`}
                    style={sliderFillStyle(node.params.capitalUsd, 500, 100_000)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      e.stopPropagation();
                      updateParam("capitalUsd", Number(e.target.value));
                    }}
                    className="daneon-slider h-1.5 w-full"
                  />
                </label>

                {node.kind === "clmm-monte-carlo" && (
                  <>
                    <label className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">{t("Biên dưới", "Range Min")}</span>
                        <span className="font-mono font-semibold tabular-nums text-zinc-100">
                          {node.params.rangeMinPct}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-50}
                        max={-2}
                        step={1}
                        value={node.params.rangeMinPct}
                        aria-valuetext={`${node.params.rangeMinPct}%`}
                        style={sliderFillStyle(node.params.rangeMinPct, -50, -2)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          updateParam("rangeMinPct", Number(e.target.value));
                        }}
                        className="daneon-slider h-1.5 w-full"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">{t("Biên trên", "Range Max")}</span>
                        <span className="font-mono font-semibold tabular-nums text-zinc-100">
                          +{node.params.rangeMaxPct}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={2}
                        max={80}
                        step={1}
                        value={node.params.rangeMaxPct}
                        aria-valuetext={`+${node.params.rangeMaxPct}%`}
                        style={sliderFillStyle(node.params.rangeMaxPct, 2, 80)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          updateParam("rangeMaxPct", Number(e.target.value));
                        }}
                        className="daneon-slider h-1.5 w-full"
                      />
                    </label>
                  </>
                )}

                {node.kind === "stress-hedge" && (
                  <>
                    <label className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">{t("Biên độ sốc", "Shock %")}</span>
                        <span className="font-mono font-semibold tabular-nums text-down">
                          {formatSignedPct(node.params.shockPct)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-50}
                        max={-5}
                        step={1}
                        value={node.params.shockPct}
                        aria-valuetext={formatSignedPct(node.params.shockPct)}
                        style={sliderFillStyle(node.params.shockPct, -50, -5)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          updateParam("shockPct", Number(e.target.value));
                        }}
                        className="daneon-slider-coral h-1.5 w-full"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">{t("Khiên phòng thủ", "Hedge Shift")}</span>
                        <span className="font-mono font-semibold tabular-nums text-zinc-100">
                          {node.params.hedgeShiftPct}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={75}
                        step={5}
                        value={node.params.hedgeShiftPct}
                        aria-valuetext={`${node.params.hedgeShiftPct}%`}
                        style={sliderFillStyle(node.params.hedgeShiftPct, 0, 75)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          updateParam("hedgeShiftPct", Number(e.target.value));
                        }}
                        className="daneon-slider h-1.5 w-full"
                      />
                    </label>
                  </>
                )}

                {node.kind === "rwa-basket" && (
                  <>
                    <label className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">{t("Tỷ trọng Vàng PAXG", "PAXG Weight")}</span>
                        <span className="font-mono font-semibold tabular-nums text-zinc-100">
                          {node.params.goldWeightPct}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={60}
                        step={5}
                        value={node.params.goldWeightPct}
                        aria-valuetext={`${node.params.goldWeightPct}%`}
                        style={sliderFillStyle(node.params.goldWeightPct, 0, 60)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          const nextGold = Number(e.target.value);
                          onUpdateNode(node.id, (prev) => ({
                            ...prev,
                            params: {
                              ...prev.params,
                              goldWeightPct: nextGold,
                              usdcWeightPct: Math.min(
                                prev.params.usdcWeightPct,
                                Math.max(0, 100 - nextGold)
                              ),
                            },
                          }));
                        }}
                        className="daneon-slider h-1.5 w-full"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">{t("Tỷ trọng USDC", "USDC Weight")}</span>
                        <span className="font-mono font-semibold tabular-nums text-zinc-100">
                          {Math.min(
                            node.params.usdcWeightPct,
                            Math.max(0, 100 - node.params.goldWeightPct)
                          )}
                          %
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={60}
                        step={5}
                        value={Math.min(
                          node.params.usdcWeightPct,
                          Math.max(0, 100 - node.params.goldWeightPct)
                        )}
                        aria-valuetext={`${Math.min(
                          node.params.usdcWeightPct,
                          Math.max(0, 100 - node.params.goldWeightPct)
                        )}%`}
                        style={sliderFillStyle(
                          Math.min(
                            node.params.usdcWeightPct,
                            Math.max(0, 100 - node.params.goldWeightPct)
                          ),
                          0,
                          60
                        )}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          const nextUsdc = Number(e.target.value);
                          onUpdateNode(node.id, (prev) => ({
                            ...prev,
                            params: {
                              ...prev.params,
                              usdcWeightPct: nextUsdc,
                              goldWeightPct: Math.min(
                                prev.params.goldWeightPct,
                                Math.max(0, 100 - nextUsdc)
                              ),
                            },
                          }));
                        }}
                        className="daneon-slider h-1.5 w-full"
                      />
                    </label>
                  </>
                )}
              </div>
            )}
          </div>

          {"syntheticNotice" in analysis && analysis.syntheticNotice && (
            <div
              role="status"
              data-testid="quant-rwa-synthetic-notice"
              className="flex items-start gap-1.5 rounded-[var(--radius-control)] border-l-2 border-l-amber-400/70 bg-surface-2/80 px-2.5 py-1.5 text-[11px] leading-snug text-zinc-300"
            >
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400"
                aria-hidden="true"
              />
              <span>{analysis.syntheticNotice}</span>
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-zinc-400">
            {analysis.detail}
          </p>
        </div>
      )}
    </div>
  );
}

export default QuantPanel;
