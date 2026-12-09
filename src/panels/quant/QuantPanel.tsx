"use client";

import { useMemo } from "react";
import {
  Activity,
  AlertTriangle,
  Calculator,
  Flame,
  PieChart,
  Route,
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
import type { OhlcvCandle, SolanaPool } from "@/lib/types";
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

function buildDeterministicCandles(
  pool: SolanaPool,
  horizonDays: number
): OhlcvCandle[] {
  const days = Math.min(Math.max(Math.round(horizonDays), 7), 90);
  const spot = pool.priceUsd > 0 ? pool.priceUsd : 1;
  const clamped24h = Math.min(Math.max(pool.priceChange24h, -25), 35);
  const impliedStart = spot / Math.max(1 + (clamped24h / 100) * 1.4, 0.35);
  const candles: OhlcvCandle[] = [];

  for (let i = 0; i < days; i += 1) {
    const frac = days > 1 ? i / (days - 1) : 1;
    const close = impliedStart + (spot - impliedStart) * frac;
    candles.push({
      timestamp: i * 86_400_000,
      dateLabel: `D${i + 1}`,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: pool.volume24hUsd,
    });
  }
  return candles;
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
        const total = effectivePool.buys24h + effectivePool.sells24h;
        const buyShare =
          total > 0 ? Math.round((effectivePool.buys24h / total) * 100) : 50;
        const exec = computeExecutionQuality(effectivePool, params.capitalUsd);
        const liqTone: QuantKpiTone =
          effectivePool.reserveUsd >= 100_000
            ? "positive"
            : effectivePool.reserveUsd >= 10_000
              ? "warning"
              : "negative";
        const rawHealth: string = effectivePool.healthLabel;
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
              value: `${buyShare}%`,
              tone: (buyShare >= 50 ? "positive" : "negative") as QuantKpiTone,
            },
            {
              label: t("Lệnh an toàn 1%", "1% Safe Order"),
              value: formatUsdCompact(exec.maxSafeOrder1PctUsd),
              tone: "info" as QuantKpiTone,
            },
            {
              label: t("Trượt giá ước tính", "Est. Impact"),
              value: `${exec.estimatedSlippagePct.toFixed(2)}%`,
              tone: (exec.estimatedSlippagePct < 1
                ? "positive"
                : exec.estimatedSlippagePct < 2.5
                  ? "warning"
                  : "negative") as QuantKpiTone,
            },
          ],
          detail: `${localizedHealthLabel} · ${effectivePool.dexName} · ${t("Phí pool", "Pool fee")} ${(effectivePool.feeTierBps / 100).toFixed(2)}%`,
          buySharePct: buyShare,
        };
      }

      case "jupiter-routing": {
        const exec = computeExecutionQuality(effectivePool, params.capitalUsd);
        const slipTone: QuantKpiTone =
          exec.estimatedSlippagePct < 0.85
            ? "positive"
            : exec.estimatedSlippagePct < 2.5
              ? "warning"
              : "negative";
        return {
          kpis: [
            {
              label: t("Trượt giá dự kiến", "Est. Impact"),
              value: `${exec.estimatedSlippagePct.toFixed(2)}%`,
              tone: slipTone,
            },
            {
              label: t("Trần lệnh 1%", "1% Safe Cap"),
              value: formatUsdCompact(exec.maxSafeOrder1PctUsd),
              tone: "info" as QuantKpiTone,
            },
            {
              label: t("Khuyến nghị chia lệnh", "Rec. Splits"),
              value: `${exec.recommendedSplits}×`,
              tone: (exec.recommendedSplits === 1
                ? "positive"
                : "warning") as QuantKpiTone,
            },
            {
              label: t("Quy mô lệnh", "Order Size"),
              value: formatUsdCompact(params.capitalUsd),
              tone: "neutral" as QuantKpiTone,
            },
          ],
          detail: `${t("Cỡ lệnh chia mỗi lần", "Per-split order")}: ${formatUsdCompact(params.capitalUsd / Math.max(1, exec.recommendedSplits))} · TVL ${formatUsdCompact(effectivePool.reserveUsd)}`,
        };
      }

      case "clmm-monte-carlo": {
        const lp = computeLpSimulation({
          pool: effectivePool,
          candles: [],
          capitalUsd: params.capitalUsd,
          rangeMinPct: params.rangeMinPct,
          rangeMaxPct: params.rangeMaxPct,
        });
        return {
          kpis: [
            {
              label: t("Phí APR ước tính", "Est. Fee APR"),
              value: `${lp.estFeeApr.toFixed(1)}%`,
              tone: "positive" as QuantKpiTone,
            },
            {
              label: t("Lãi ròng 30N", "30d Net PnL"),
              value: formatSignedUsd(lp.net30dExpectedUsd),
              tone: (lp.net30dExpectedUsd >= 0
                ? "positive"
                : "negative") as QuantKpiTone,
            },
            {
              label: t("Hiệu suất vốn", "Capital Eff."),
              value: `${lp.capitalEfficiency.toFixed(1)}×`,
              tone: "info" as QuantKpiTone,
            },
            {
              label: t("Khung giá", "Price Range"),
              value: `${params.rangeMinPct}% / +${params.rangeMaxPct}%`,
              tone: "neutral" as QuantKpiTone,
            },
          ],
          detail: `${t("Phí 30N", "30d Fees")}: +${formatUsdCompact(lp.estFees30dUsd)} · ${t("IL biên dưới", "IL at min")}: ${formatSignedPct(lp.ilAtMinPct)}`,
        };
      }

      case "rwa-basket": {
        const effGoldWeight = Math.min(100, Math.max(0, params.goldWeightPct));
        const effUsdcWeight = Math.min(
          Math.max(0, 100 - effGoldWeight),
          Math.max(0, params.usdcWeightPct)
        );
        const activeWeight = Math.max(0, 100 - effGoldWeight - effUsdcWeight);
        const candles = buildDeterministicCandles(
          effectivePool,
          params.horizonDays
        );
        const basket = computeBasketBacktest({
          candles,
          activeWeightPct: activeWeight,
          goldWeightPct: effGoldWeight,
          usdcWeightPct: effUsdcWeight,
        });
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
          detail: `${t("Kỳ hạn mô phỏng", "Horizon")}: ${params.horizonDays}d · ${effectivePool.baseSymbol} ${activeWeight}% + PAXG ${effGoldWeight}% + USDC ${effUsdcWeight}%`,
          syntheticNotice: t(
            "Mô phỏng rổ RWA sử dụng chuỗi giá nội suy tổng hợp từ biến động 24h (không phải dữ liệu OHLCV lịch sử đầy đủ).",
            "RWA basket backtest uses synthetic price interpolation from 24h change (not full historical OHLCV candles)."
          ),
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
  }, [node, effectivePool, isVi, t]);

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
