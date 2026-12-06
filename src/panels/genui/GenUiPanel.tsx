"use client";

import { useMemo } from "react";
import { ArrowRightLeft, Sparkles, Workflow } from "lucide-react";
import {
  DynamicGenUiRenderer,
  MathVerifiedPopoverBadge,
} from "@/components/genui/DynamicGenUiRenderer";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
import { UiTooltip } from "@/components/ui/Tooltip";
import { formatTokenPrice } from "@/lib/format";
import {
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  localizeGenUiSpecForLocale,
  localizeGenUiTitle,
} from "@/lib/genui/localize-spec";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import type { SolanaPool } from "@/lib/types";

export interface GenUiPanelProps {
  title: string;
  spec?: GenUiAppSpec;
  values: Record<string, number>;
  pool: SolanaPool | null;
  mode: "dock" | "board";
  onChangeValue: (key: string, value: number) => void;
  onResetValues?: () => void;
  onEvolveGenUi?: () => void;
  onOpenExecutionFlow?: () => void;
  onApplyAmountToSwap?: (amountUsd: number, poolAddress?: string, symbol?: string) => void;
  headerActions?: React.ReactNode;
}

const PRIMARY_CAPITAL_KEYS = [
  "entryUsd",
  "capitalUsd",
  "totalBudgetUsd",
  "equityUsd",
  "portfolioUsd",
  "positionUsd",
] as const;

export function GenUiPanel({
  title,
  spec,
  values,
  pool,
  mode,
  onChangeValue,
  onResetValues,
  onEvolveGenUi,
  onOpenExecutionFlow,
  onApplyAmountToSwap,
  headerActions,
}: GenUiPanelProps) {
  const { locale, t } = useLanguage();
  const baseSpec = useMemo(
    () => spec ?? buildLeverageLpCashflowFallbackSpec(pool),
    [spec, pool]
  );
  const effectiveSpec = useMemo(
    () => localizeGenUiSpecForLocale(baseSpec, locale),
    [baseSpec, locale]
  );
  const localizedTitle = useMemo(
    () => localizeGenUiTitle(title, locale),
    [title, locale]
  );

  const liveTick = useLiveMintTick(pool?.baseMint ?? null);
  const livePool = useMemo(() => {
    if (!pool) return null;
    if (liveTick.priceUsd !== null && liveTick.priceUsd > 0) {
      return { ...pool, priceUsd: liveTick.priceUsd };
    }
    return pool;
  }, [pool, liveTick.priceUsd]);

  const evaluatedComputed = useMemo(() => {
    const marketCtx = buildGenUiMarketContext(livePool);
    return evaluateGenUiApp(effectiveSpec, values, marketCtx).computed;
  }, [effectiveSpec, values, livePool]);

  const primaryCapitalUsd = useMemo<number | null>(() => {
    for (const key of PRIMARY_CAPITAL_KEYS) {
      const inp = effectiveSpec.inputs.find((i) => i.key === key);
      if (inp) {
        const val = values[inp.key] ?? inp.defaultValue;
        if (typeof val === "number" && Number.isFinite(val) && val >= 1) {
          return val;
        }
      }
    }
    const usdSlider = effectiveSpec.inputs.find(
      (i) => i.unit === "$" || i.unit?.toUpperCase() === "USD"
    );
    if (usdSlider) {
      const val = values[usdSlider.key] ?? usdSlider.defaultValue;
      if (typeof val === "number" && Number.isFinite(val) && val >= 1) {
        return val;
      }
    }
    const computedShift = evaluatedComputed.shiftUsd;
    if (typeof computedShift === "number" && Number.isFinite(computedShift) && computedShift >= 1) {
      return Math.round(computedShift);
    }
    return null;
  }, [effectiveSpec.inputs, values, evaluatedComputed.shiftUsd]);

  const provenanceSources = useMemo<ProvenancePopoverSource[]>(() => {
    const list: ProvenancePopoverSource[] = [
      {
        label: "CoinGecko API",
        href: "https://www.coingecko.com/en/api",
        detail: t(
          "Dữ liệu giá & thanh khoản thị trường Solana",
          "Live Solana market price & liquidity data"
        ),
      },
    ];
    list.push({
      label: "GeckoTerminal",
      href: pool?.geckoTerminalUrl ?? "https://www.geckoterminal.com/solana/pools",
      detail: t("Dữ liệu pool & APR trực tiếp", "Live pool telemetry & APR"),
    });
    list.push({
      label: "Solana RPC / Solscan",
      href: pool?.baseMint
        ? `https://solscan.io/token/${pool.baseMint}`
        : "https://solscan.io",
      detail: pool?.baseMint
        ? `${pool.baseSymbol} SPL mint`
        : t("Dữ liệu on-chain Solana", "Solana on-chain telemetry"),
    });
    return list;
  }, [pool, t]);

  const swapTargetSymbol =
    effectiveSpec.swapTargetSymbol || livePool?.baseSymbol || undefined;
  const swapTargetPoolAddress =
    effectiveSpec.swapTargetPoolAddress || livePool?.address || undefined;

  return (
    <div
      data-panel-mode={mode}
      className="@container flex h-full w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Crisp 38px Flat Hairline Sub-Header (Hearted Design #2 — AI Lab) */}
      <div
        className={`flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-0 px-3 ${
          mode === "board" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-accent-solid/35 bg-accent-solid/15 text-accent">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h3 className="hidden min-w-0 truncate text-xs font-semibold tracking-tight text-zinc-50 @[480px]:block">
            {localizedTitle}
          </h3>
          {effectiveSpec.badge &&
            effectiveSpec.badge.trim().toLowerCase() !==
              localizedTitle.trim().toLowerCase() && (
              <span className="hidden shrink-0 rounded-[3px] border border-accent-solid/30 bg-accent-solid/12 px-1.5 py-0.5 text-[10.5px] font-medium text-accent @3xl:inline-block">
                {effectiveSpec.badge}
              </span>
            )}
          {livePool && (
            <span className="hidden shrink-0 rounded-[3px] border border-border bg-surface-2 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300 @5xl:inline-block">
              {livePool.baseSymbol}/{livePool.quoteSymbol}{" "}
              {formatTokenPrice(livePool.priceUsd)}
            </span>
          )}
        </div>

        <div className="nodrag nopan flex min-w-0 shrink-0 items-center gap-1.5">
          <MathVerifiedPopoverBadge
            spec={effectiveSpec}
            evaluatedComputed={evaluatedComputed}
          />
          {onOpenExecutionFlow && (
            <button
              type="button"
              data-testid="genui-open-flow-btn"
              onClick={(e) => {
                e.stopPropagation();
                onOpenExecutionFlow();
              }}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-3 px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:text-zinc-50"
            >
              <Workflow className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span className="hidden whitespace-nowrap @[520px]:inline">
                {t("Mô phỏng luồng", "Simulate Flow")}
              </span>
              <span className="hidden whitespace-nowrap @[440px]:inline @[520px]:hidden">
                {t("Luồng", "Flow")}
              </span>
            </button>
          )}
          {onApplyAmountToSwap && primaryCapitalUsd !== null && (
            <UiTooltip
              content={t(
                `Đẩy $${Math.round(primaryCapitalUsd).toLocaleString("en-US")}${swapTargetSymbol ? ` mua ${swapTargetSymbol}` : ""} sang khung Hoán đổi Jupiter`,
                `Push $${Math.round(primaryCapitalUsd).toLocaleString("en-US")}${swapTargetSymbol ? ` ${swapTargetSymbol} buy` : ""} to Jupiter Swap`
              )}
            >
              <button
                type="button"
                data-testid="genui-apply-swap-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onApplyAmountToSwap(
                    primaryCapitalUsd,
                    swapTargetPoolAddress,
                    swapTargetSymbol
                  );
                }}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] bg-up px-2 text-[11px] font-semibold text-[#0b090e] transition-colors hover:brightness-105"
              >
                <ArrowRightLeft
                  className="h-3 w-3 shrink-0"
                  aria-hidden="true"
                />
                <span className="whitespace-nowrap font-mono tabular-nums">
                  <span className="hidden @[480px]:inline">
                    {t("Đổi ", "Push ")}
                  </span>
                  {`$${Math.round(primaryCapitalUsd).toLocaleString("en-US")}`}
                  {swapTargetSymbol && (
                    <span className="hidden @[580px]:inline">{` ${swapTargetSymbol}`}</span>
                  )}
                </span>
              </button>
            </UiTooltip>
          )}
          <ProvenancePopover
            sources={provenanceSources}
            updatedAt={liveTick.updatedAt}
          />
          {onEvolveGenUi && (
            <UiTooltip content={t("Nâng cấp bằng AI", "Evolve with AI")}>
              <button
                type="button"
                aria-label={t("Nâng cấp bằng AI", "Evolve with AI")}
                onClick={(e) => {
                  e.stopPropagation();
                  onEvolveGenUi();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-accent transition-colors hover:border-border-focus hover:bg-surface-3"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </UiTooltip>
          )}
          {headerActions}
        </div>
      </div>

      {/* Edge-to-Edge Full-Bleed Hairline Micro-App Workspace */}
      <div className="min-h-0 flex-1 overflow-y-auto daneon-scroll @[520px]:overflow-hidden">
        <DynamicGenUiRenderer
          spec={effectiveSpec}
          values={values}
          pool={livePool}
          mode="expanded"
          onChangeValue={onChangeValue}
          onResetValues={onResetValues}
          onApplyAmountToSwap={onApplyAmountToSwap}
          onOpenExecutionFlow={onOpenExecutionFlow}
        />
      </div>
    </div>
  );
}

export default GenUiPanel;
