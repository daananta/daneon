"use client";

import { useMemo, useState } from "react";
import {
  ArrowRight,
  Lock,
  SlidersHorizontal,
  Sparkles,
  Workflow,
} from "lucide-react";
import {
  DynamicGenUiRenderer,
  MathVerifiedPopoverBadge,
} from "@/components/genui/DynamicGenUiRenderer";
import {
  buildContextualDrillDowns,
  buildExecutionFlowFromGenUi,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";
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
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";
import { ExecutionPipelineRunner } from "@/panels/execution/ExecutionFlowPanel";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";

export interface GenUiPanelProps {
  node?: WhiteboardNodeItem;
  title: string;
  spec?: GenUiAppSpec;
  values: Record<string, number>;
  pool: SolanaPool | null;
  mode: "dock" | "board";
  onChangeValue: (key: string, value: number) => void;
  onResetValues?: () => void;
  onEvolveGenUi?: () => void;
  onOpenExecutionFlow?: () => void;
  onApplyAmountToSwap?: (
    amountUsd: number,
    poolAddress?: string,
    symbol?: string
  ) => void;
  onRunPrompt?: (prompt: string) => void;
  onOpenPortfolio?: () => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  headerActions?: React.ReactNode;
}

function compactDrillDownLabel(
  act: { id: string; label: string },
  isVi: boolean
): string {
  if (act.id === "drill-paxg-hedge") {
    return isVi ? "+ Vàng PAXG" : "+ PAXG Shield";
  }
  if (act.id === "drill-liquidation-stress") {
    return "+ Stress -50%";
  }
  return act.label;
}

export function GenUiPanel({
  node,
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
  onRunPrompt,
  onOpenPortfolio,
  walletAddress,
  walletProvider,
  onOpenWalletConnect,
  headerActions,
}: GenUiPanelProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const [activeStage, setActiveStage] = useState<"analyze" | "execute">(
    "analyze"
  );
  const [useLiveSpot, setUseLiveSpot] = useState(false);

  const strategyRuns = useWorkbenchStore((s) => s.strategyRuns);
  const allPools = useWorkbenchStore((s) => s.pools);

  const baseSpec = useMemo(
    () => spec ?? buildLeverageLpCashflowFallbackSpec(pool, isVi),
    [spec, pool, isVi]
  );
  const effectiveSpec = useMemo(
    () => localizeGenUiSpecForLocale(baseSpec, locale),
    [baseSpec, locale]
  );
  const localizedTitle = useMemo(
    () => localizeGenUiTitle(title, locale),
    [title, locale]
  );

  // Lock initial entrySpotPrice snapshot per Micro-App instance so Stage 1 KPIs match
  // the AI chat summary with $0.00 drift until the trader explicitly opts into Live ticks.
  const liveTick = useLiveMintTick(pool?.baseMint ?? null);
  const specEvaluatedSpot =
    typeof baseSpec.evaluatedSpotPriceUsd === "number" &&
    Number.isFinite(baseSpec.evaluatedSpotPriceUsd) &&
    baseSpec.evaluatedSpotPriceUsd > 0
      ? baseSpec.evaluatedSpotPriceUsd
      : null;
  const liveTickSpot =
    liveTick.priceUsd !== null &&
    Number.isFinite(liveTick.priceUsd) &&
    liveTick.priceUsd > 0
      ? liveTick.priceUsd
      : null;
  const poolSpot =
    pool && Number.isFinite(pool.priceUsd) && pool.priceUsd > 0
      ? pool.priceUsd
      : null;
  const preferredSnapshotSpot = specEvaluatedSpot ?? liveTickSpot ?? poolSpot;
  const snapshotKey = `${node?.id ?? "inline"}::${pool?.address ?? ""}::${spec?.mathAudit?.verifiedAt ?? ""}::${specEvaluatedSpot ?? ""}`;
  const [lockedSpot, setLockedSpot] = useState<{
    key: string;
    priceUsd: number | null;
  }>(() => ({
    key: snapshotKey,
    priceUsd: preferredSnapshotSpot,
  }));

  if (
    lockedSpot.key !== snapshotKey ||
    (lockedSpot.priceUsd === null && preferredSnapshotSpot !== null)
  ) {
    setLockedSpot({ key: snapshotKey, priceUsd: preferredSnapshotSpot });
  }

  const effectiveLockedPrice =
    specEvaluatedSpot ??
    (lockedSpot.key === snapshotKey && lockedSpot.priceUsd !== null
      ? lockedSpot.priceUsd
      : preferredSnapshotSpot);

  const livePool = useMemo(() => {
    if (!pool) return null;
    if (useLiveSpot && liveTickSpot !== null) {
      return { ...pool, priceUsd: liveTickSpot };
    }
    if (effectiveLockedPrice !== null && effectiveLockedPrice > 0) {
      return { ...pool, priceUsd: effectiveLockedPrice };
    }
    return pool;
  }, [pool, useLiveSpot, liveTickSpot, effectiveLockedPrice]);

  const evaluatedComputed = useMemo(() => {
    const marketCtx = buildGenUiMarketContext(livePool);
    return evaluateGenUiApp(effectiveSpec, values, marketCtx).computed;
  }, [effectiveSpec, values, livePool]);

  // Build synthetic linked node so live slider edits update every pipeline step instantaneously
  const liveLinkedNode = useMemo<WhiteboardNodeItem>(
    () => ({
      id: node?.id ?? "genui_inline",
      kind: "genui-app",
      title: localizedTitle,
      poolAddress: node?.poolAddress ?? livePool?.address ?? "",
      collapsed: false,
      expanded: true,
      params: node?.params ?? { ...DEFAULT_NODE_PARAMS },
      genUiApp: effectiveSpec,
      genUiValues: values,
    }),
    [node, localizedTitle, livePool?.address, effectiveSpec, values]
  );

  const flowConfig = useMemo(
    () =>
      buildExecutionFlowFromGenUi({
        genUiNode: liveLinkedNode,
        pool: livePool,
        allPools,
        isVi,
      }),
    [liveLinkedNode, livePool, allPools, isVi]
  );

  const liveStepsPreview = useMemo(
    () =>
      flowConfig.steps
        .map((step) => ({
          step,
          live: resolveLiveStepMetrics(step, liveLinkedNode, livePool),
        }))
        .filter((entry) => entry.live.active),
    [flowConfig.steps, liveLinkedNode, livePool]
  );

  const drillDownActions = useMemo(() => {
    const baseActions = buildContextualDrillDowns({
      spec: effectiveSpec,
      values,
      pool: livePool,
      flowConfig,
      isVi,
    });

    // Detect token-denominated principal (e.g. 100 SOL) so drill-downs preserve exact
    // token units ("100 SOL") instead of mislabeling USD notional as "$6,193 jitoSOL".
    const tokenPrincipalInput = effectiveSpec.inputs.find(
      (inp) =>
        inp.unit &&
        inp.unit !== "$" &&
        inp.unit !== "%" &&
        !/^(?:usd|usdc|x|d|days?|ngày)$/i.test(inp.unit.trim()) &&
        /qty|sol|token|principal|collateral/i.test(inp.key)
    );
    const firstTokenStep = flowConfig.steps.find(
      (s) => s.tokenAmountUi && s.tokenAmountUi > 0 && s.tokenAmountUnit
    );
    const tokenQty = tokenPrincipalInput
      ? (values[tokenPrincipalInput.key] ?? tokenPrincipalInput.defaultValue)
      : firstTokenStep?.tokenAmountUi ?? null;
    const tokenSym = tokenPrincipalInput?.unit?.trim() || firstTokenStep?.tokenAmountUnit?.trim() || null;

    if (!tokenQty || tokenQty <= 0 || !tokenSym) {
      return baseActions;
    }

    const qtyText = tokenQty.toLocaleString("en-US", { maximumFractionDigits: 4 });
    const rangeInp = effectiveSpec.inputs.find((inp) => /range|band/i.test(inp.key));
    const rangeVal = rangeInp ? Math.round(values[rangeInp.key] ?? rangeInp.defaultValue) : null;
    const rangeText = rangeVal && rangeVal >= 1 && rangeVal <= 95 ? ` ±${rangeVal}%` : "";
    const daysInp = effectiveSpec.inputs.find((inp) => /day|horizon/i.test(inp.key));
    const daysVal = daysInp ? Math.round(values[daysInp.key] ?? daysInp.defaultValue) : null;
    const daysText =
      daysVal && daysVal >= 1
        ? isVi
          ? ` trong ${daysVal} ngày`
          : ` over ${daysVal}d`
        : "";
    const ltvInp = effectiveSpec.inputs.find((inp) => /^ltv/i.test(inp.key));
    const curLtv = ltvInp ? Math.round(values[ltvInp.key] ?? ltvInp.defaultValue) : 40;
    const saferLtv = Math.max(15, curLtv - 15);

    return baseActions.map((act) => {
      if (act.id === "drill-paxg-hedge") {
        return {
          ...act,
          prompt: isVi
            ? `Từ kế hoạch ${qtyText} ${tokenSym}${rangeText}${daysText}, chia thêm 25% sang khiên phòng vệ vàng PAXG và xây chuỗi thực thi nhiều bước.`
            : `Extend this ${qtyText} ${tokenSym}${rangeText}${daysText} plan by adding a 25% PAXG gold defensive shield with a multi-step execution pipeline.`,
        };
      }
      if (act.id === "drill-liquidation-stress") {
        return {
          ...act,
          prompt: isVi
            ? `Với ${qtyText} ${tokenSym}${rangeText}${daysText}, chạy stress-test sốc mạnh -50% đến +60% và so sánh hạ LTV Kamino từ ${curLtv}% xuống ${saferLtv}% để tăng vùng đệm an toàn cho chuỗi Jito → Kamino → Orca.`
            : `For ${qtyText} ${tokenSym}${rangeText}${daysText}, run a deep -50% to +60% crash stress-test comparing Kamino ${curLtv}% LTV vs ${saferLtv}% LTV safety buffers for this Jito → Kamino → Orca chain.`,
        };
      }
      return act;
    });
  }, [effectiveSpec, values, livePool, flowConfig, isVi]);

  const nodeId = node?.id;
  const latestLinkedRun = useMemo(() => {
    if (!nodeId) return null;
    return (
      strategyRuns.find(
        (r) =>
          r.sourceGenUiNodeId === nodeId &&
          r.status !== "closed" &&
          r.baseSymbol.toUpperCase() === flowConfig.baseSymbol.toUpperCase() &&
          r.steps.length === liveStepsPreview.length
      ) ?? null
    );
  }, [nodeId, strategyRuns, flowConfig.baseSymbol, liveStepsPreview.length]);

  const latestRunDoneSteps = latestLinkedRun
    ? latestLinkedRun.steps.filter((s) => s.state === "executed").length
    : 0;

  // Docked Stage 1 Footer: Single clean 40px bar (Quick Drill-Down Chips + Primary Pipeline CTA)
  const stage1Footer = (
    <div
      data-testid="genui-workflow-footer"
      className="nodrag nopan flex min-h-[40px] shrink-0 items-center justify-between gap-2 border-t border-border bg-surface-0 px-3.5 py-1.5"
    >
      <div className="daneon-scroll flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto whitespace-nowrap text-[11px]">
        {onRunPrompt &&
          drillDownActions.map((act) => (
            <button
              key={act.id}
              type="button"
              data-testid={act.id}
              title={act.label}
              onClick={() => onRunPrompt(act.prompt)}
              className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-[3px] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-accent-solid/50 hover:bg-accent-solid/10 hover:text-zinc-50"
            >
              {compactDrillDownLabel(act, isVi)}
            </button>
          ))}
        {onEvolveGenUi && (
          <button
            type="button"
            data-testid="genui-evolve-ai-btn"
            onClick={onEvolveGenUi}
            className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[3px] border border-accent-solid/35 bg-accent-solid/12 px-2 text-[11px] font-medium text-accent transition-colors hover:bg-accent-solid/20 hover:text-zinc-50"
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            <span>{t("Tùy chỉnh AI", "Evolve AI")}</span>
          </button>
        )}
      </div>

      <button
        type="button"
        data-testid="genui-open-workflow-cta"
        onClick={() => setActiveStage("execute")}
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] bg-up px-3 text-xs font-semibold text-[#0b090e] transition-colors hover:brightness-105"
      >
        <span>
          {t(
            `Quy trình ${liveStepsPreview.length} bước`,
            `${liveStepsPreview.length}-Step Pipeline`
          )}
        </span>
        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );

  // Embedded Stage 2 Workflow Runner (shares the exact same live left Parameter Rail!)
  const stage2Runner =
    activeStage === "execute" && livePool ? (
      <ExecutionPipelineRunner
        embedded
        config={flowConfig}
        linkedGenUiNode={liveLinkedNode}
        resolvedPool={livePool}
        walletAddress={walletAddress}
        walletProvider={walletProvider}
        onOpenWalletConnect={onOpenWalletConnect}
        onApplyAmountToSwap={onApplyAmountToSwap}
        onOpenPortfolio={onOpenPortfolio}
        onPopOutTab={onOpenExecutionFlow}
      />
    ) : undefined;

  return (
    <div
      data-panel-mode={mode}
      className="@container flex h-full w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Crisp 36px Flat Hairline Sub-Header: 3 Calm Groups */}
      <div
        className={`flex h-[36px] shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-0 px-3 ${
          mode === "board" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {mode === "board" && (
            <>
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-accent-solid/35 bg-accent-solid/15 text-accent">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <h3 className="hidden min-w-0 truncate text-xs font-semibold tracking-tight text-zinc-50 @[540px]:block">
                {localizedTitle}
              </h3>
            </>
          )}

          {/* 2-Stage Segmented Switcher: [1. Phân tích | 2. Quy trình · N] */}
          <div
            role="tablist"
            aria-label={t("Các giai đoạn chiến lược", "Strategy workflow stages")}
            className="nodrag nopan inline-flex h-6 shrink-0 items-center rounded-[var(--radius-control)] border border-border bg-surface-2 p-0.5 text-[11px] font-medium"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeStage === "analyze"}
              data-testid="genui-stage-analyze"
              onClick={() => setActiveStage("analyze")}
              className={`inline-flex h-full cursor-pointer items-center gap-1 rounded-[3px] px-2 transition-colors ${
                activeStage === "analyze"
                  ? "bg-accent-solid font-semibold text-white"
                  : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
              <span>{t("1. Phân tích", "1. Analyze")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeStage === "execute"}
              data-testid="genui-stage-execute"
              onClick={() => setActiveStage("execute")}
              className={`inline-flex h-full cursor-pointer items-center gap-1 rounded-[3px] px-2 transition-colors ${
                activeStage === "execute"
                  ? "bg-accent-solid font-semibold text-white"
                  : "text-zinc-300 hover:text-zinc-50"
              }`}
            >
              <Workflow className="h-3 w-3" aria-hidden="true" />
              <span>
                {t(
                  `2. Quy trình · ${liveStepsPreview.length}`,
                  `2. Pipeline · ${liveStepsPreview.length}`
                )}
              </span>
              {latestLinkedRun && latestRunDoneSteps > 0 && (
                <span className="ml-0.5 rounded-[2px] bg-up/20 px-1 font-mono text-[10px] font-semibold text-up">
                  {latestRunDoneSteps}/{latestLinkedRun.steps.length}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="nodrag nopan flex min-w-0 shrink-0 items-center gap-1.5">
          {livePool && (
            <button
              type="button"
              data-testid="genui-live-spot-toggle"
              aria-pressed={useLiveSpot}
              onClick={() => setUseLiveSpot((prev) => !prev)}
              title={
                useLiveSpot
                  ? t(
                      "Đang cập nhật giá trực tiếp mỗi giây · Bấm để khóa giá theo báo cáo AI",
                      "Streaming live 1s ticks · Click to lock to analysis snapshot price"
                    )
                  : t(
                      "Đang khóa giá tại thời điểm phân tích (khớp báo cáo AI) · Bấm để bật giá trực tiếp",
                      "Locked to analysis snapshot price (matches AI summary) · Click to enable Live ticks"
                    )
              }
              className={`inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[3px] border px-2 font-mono text-[10.5px] font-medium tabular-nums transition-colors ${
                useLiveSpot
                  ? "border-up/40 bg-up/12 text-up hover:bg-up/20"
                  : "border-border bg-surface-2 text-zinc-300 hover:border-border-focus hover:text-zinc-100"
              }`}
            >
              {useLiveSpot ? (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-up"
                />
              ) : (
                <Lock className="h-2.5 w-2.5 shrink-0 text-zinc-400" aria-hidden="true" />
              )}
              <span>
                {livePool.baseSymbol} {formatTokenPrice(livePool.priceUsd)}
              </span>
            </button>
          )}
          <MathVerifiedPopoverBadge
            spec={effectiveSpec}
            evaluatedComputed={evaluatedComputed}
          />
          {headerActions}
        </div>
      </div>

      {/* Edge-to-Edge Full-Bleed Workspace (Left Parameter Rail persists across BOTH Stage 1 & Stage 2!) */}
      <div className="min-h-0 flex-1 overflow-y-auto daneon-scroll @[520px]:overflow-hidden">
        <DynamicGenUiRenderer
          spec={effectiveSpec}
          values={values}
          pool={livePool}
          mode="expanded"
          onChangeValue={onChangeValue}
          onResetValues={onResetValues}
          onApplyAmountToSwap={onApplyAmountToSwap}
          onOpenExecutionFlow={() => setActiveStage("execute")}
          rightContentOverride={stage2Runner}
          rightFooter={stage1Footer}
        />
      </div>
    </div>
  );
}

export default GenUiPanel;
