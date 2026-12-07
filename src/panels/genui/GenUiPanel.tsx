"use client";

import { useMemo, useState } from "react";
import {
  ArrowRight,
  GitBranch,
  SlidersHorizontal,
  Sparkles,
  Workflow,
} from "lucide-react";
import {
  DynamicGenUiRenderer,
  MathVerifiedPopoverBadge,
} from "@/components/genui/DynamicGenUiRenderer";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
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
import type { ExecutionProtocol } from "@/lib/protocol-simulate";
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

function shortProtocolStepTag(
  protocol: ExecutionProtocol,
  outputSymbol: string,
  amountUsd: number,
  rangePct: number | undefined,
  lowerRangePct: number | undefined,
  upperRangePct: number | undefined,
  actionKind: string | undefined,
  inputSymbol: string,
  isVi: boolean
): string {
  const amt = `$${Math.round(amountUsd).toLocaleString("en-US")}`;
  const rangeTag =
    lowerRangePct !== undefined &&
    upperRangePct !== undefined &&
    Math.abs(lowerRangePct - upperRangePct) > 0.05
      ? `-${Math.round(lowerRangePct)}%/+${Math.round(upperRangePct)}%`
      : rangePct
        ? `±${Math.round(rangePct)}%`
        : amt;
  switch (protocol) {
    case "solana-audit":
      return isVi ? `Kiểm toán ${outputSymbol}` : `Audit ${outputSymbol}`;
    case "jupiter":
      return actionKind === "sell"
        ? `${isVi ? "Bán" : "Sell"} ${amt} ${inputSymbol}`
        : `${isVi ? "Mua" : "Swap"} ${amt} ${outputSymbol}`;
    case "orca":
      return `LP Orca ${rangeTag}`;
    case "raydium":
      return `LP Raydium ${rangeTag}`;
    case "meteora":
      return `LP Meteora ${rangeTag}`;
    case "kamino":
      return `Kamino ${amt}`;
    case "jito":
      return isVi ? `Staking ${amt} JitoSOL` : `Stake ${amt} JitoSOL`;
    case "reserve":
      return isVi ? `Giữ ${amt} ${outputSymbol}` : `Hold ${amt} ${outputSymbol}`;
  }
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

  const strategyRuns = useWorkbenchStore((s) => s.strategyRuns);
  const allPools = useWorkbenchStore((s) => s.pools);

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

  const drillDownActions = useMemo(
    () =>
      buildContextualDrillDowns({
        spec: effectiveSpec,
        values,
        pool: livePool,
        flowConfig,
        isVi,
      }),
    [effectiveSpec, values, livePool, flowConfig, isVi]
  );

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
      {
        label: "GeckoTerminal",
        href:
          pool?.geckoTerminalUrl ??
          "https://www.geckoterminal.com/solana/pools",
        detail: t("Dữ liệu pool & APR trực tiếp", "Live pool telemetry & APR"),
      },
      {
        label: "Solana RPC / Solscan",
        href: pool?.baseMint
          ? `https://solscan.io/token/${pool.baseMint}`
          : "https://solscan.io",
        detail: pool?.baseMint
          ? `${pool.baseSymbol} SPL mint`
          : t("Dữ liệu on-chain Solana", "Solana on-chain telemetry"),
      },
    ];
    return list;
  }, [pool, t]);

  // Docked Stage 1 Footer: Live Connected Pipeline Strip + Drill-Down Chain Actions
  const stage1Footer = (
    <div
      data-testid="genui-workflow-footer"
      className="nodrag nopan shrink-0 border-t border-border bg-surface-0 px-3.5 py-2"
    >
      {/* Row 1: Live Slider-Synced Multi-Step Pipeline Preview + Primary Emerald CTA */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
          <span className="inline-flex shrink-0 items-center gap-1 font-semibold uppercase tracking-[0.04em] text-zinc-400">
            <Workflow className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>{t("Chuỗi liên kết:", "Linked Chain:")}</span>
          </span>
          {liveStepsPreview.map(({ step, live }, idx) => (
            <div key={step.id} className="inline-flex items-center gap-1">
              {idx > 0 && (
                <ArrowRight
                  className="h-3 w-3 shrink-0 text-zinc-600"
                  aria-hidden="true"
                />
              )}
              <span className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-zinc-200">
                <span className="text-accent">{idx + 1}.</span>
                <span>
                  {shortProtocolStepTag(
                    step.protocol,
                    step.outputSymbol,
                    live.amountUsd,
                    live.rangePct,
                    live.lowerRangePct,
                    live.upperRangePct,
                    step.actionKind,
                    step.inputSymbol,
                    isVi
                  )}
                </span>
              </span>
            </div>
          ))}
        </div>

        <button
          type="button"
          data-testid="genui-open-workflow-cta"
          onClick={() => setActiveStage("execute")}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] bg-up px-3 text-xs font-semibold text-[#0b090e] transition-colors hover:brightness-105"
        >
          <span>
            {t(
              `Chạy quy trình (${liveStepsPreview.length} bước)`,
              `Run Pipeline (${liveStepsPreview.length} steps)`
            )}
          </span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Row 2: Contextual Drill-Down & Chaining Actions */}
      {(onRunPrompt || onEvolveGenUi) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-1.5 text-[11px]">
          <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-zinc-500">
            <GitBranch className="h-3 w-3 text-accent" aria-hidden="true" />
            <span>{t("Đào sâu & nối bước:", "Drill down & chain:")}</span>
          </span>
          {onRunPrompt &&
            drillDownActions.map((act) => (
              <button
                key={act.id}
                type="button"
                data-testid={act.id}
                onClick={() => onRunPrompt(act.prompt)}
                className="inline-flex h-6 items-center rounded-[3px] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-accent-solid/50 hover:bg-accent-solid/10 hover:text-zinc-50"
              >
                {act.label}
              </button>
            ))}
          {onEvolveGenUi && (
            <button
              type="button"
              data-testid="genui-evolve-ai-btn"
              onClick={onEvolveGenUi}
              className="inline-flex h-6 items-center gap-1 rounded-[3px] border border-accent-solid/35 bg-accent-solid/12 px-2 text-[11px] font-medium text-accent transition-colors hover:bg-accent-solid/20 hover:text-zinc-50"
            >
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              <span>{t("Tùy chỉnh bằng AI", "Evolve with AI")}</span>
            </button>
          )}
        </div>
      )}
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
      {/* Crisp 38px Flat Hairline Sub-Header with 2-Stage Switcher */}
      <div
        className={`flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-0 px-3 ${
          mode === "board" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-accent-solid/35 bg-accent-solid/15 text-accent">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h3 className="hidden min-w-0 truncate text-xs font-semibold tracking-tight text-zinc-50 @[540px]:block">
            {localizedTitle}
          </h3>

          {/* 2-Stage Segmented Flow Switcher: [1. Phân tích] -> [2. Quy trình · N bước] */}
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
              className={`inline-flex h-full items-center gap-1 rounded-[3px] px-2 transition-colors ${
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
              className={`inline-flex h-full items-center gap-1 rounded-[3px] px-2 transition-colors ${
                activeStage === "execute"
                  ? "bg-accent-solid font-semibold text-white"
                  : "text-zinc-300 hover:text-zinc-50"
              }`}
            >
              <Workflow className="h-3 w-3" aria-hidden="true" />
              <span>
                {t(
                  `2. Quy trình · ${liveStepsPreview.length} bước`,
                  `2. Pipeline · ${liveStepsPreview.length} steps`
                )}
              </span>
              {latestLinkedRun && latestRunDoneSteps > 0 && (
                <span className="ml-0.5 rounded-[2px] bg-up/20 px-1 font-mono text-[10px] font-semibold text-up">
                  {latestRunDoneSteps}/{latestLinkedRun.steps.length}
                </span>
              )}
            </button>
          </div>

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
          <ProvenancePopover
            sources={provenanceSources}
            updatedAt={liveTick.updatedAt}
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
