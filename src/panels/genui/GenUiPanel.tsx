"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowRight, Crosshair, Lock, Redo2, Undo2 } from "lucide-react";
import {
  DynamicGenUiRenderer,
  MathVerifiedPopoverBadge,
} from "@/components/genui/DynamicGenUiRenderer";
import type { GenUiInspectProps } from "@/components/genui/GenUiElementCommentPopover";
import { walletAuditPrompt } from "@/lib/genui/assistant-starters";
import {
  buildContextualDrillDowns,
  buildExecutionFlowFromGenUi,
  buildExecutionScopeKey,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";
import { formatTokenPrice } from "@/lib/format";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  resolveSpecCoupledPool,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  areSpecsStructurallyEqual,
  buildPinnedElementEditPrompt,
  createEmptySpecHistory,
  GENUI_LOCAL_PATCH_EVENT,
  GENUI_SPEC_HISTORY_LIMIT,
  pushSpecHistorySnapshot,
  redoSpecHistory,
  tryApplyLocalGenUiPatch,
  undoSpecHistory,
  type GenUiLocalPatchEventDetail,
  type GenUiSpecHistoryState,
  type PinnedGenUiTarget,
} from "@/lib/genui/element-patch";
import {
  localizeGenUiSpecForLocale,
  localizeGenUiTitle,
} from "@/lib/genui/localize-spec";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import { isValidSolDomain, type SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import { explicitReplayPair, replayCapitalSide, singleLpReplay } from "@/lib/strategy-ir/lp-replay";
import { recompileGenUiSpecForLocale } from "@/lib/strategy-ir/recompile";
import { validateStrategyIR } from "@/lib/strategy-ir/validator";
import { findLatestStrategyRunForNode } from "@/lib/strategy-runs";
import type { SolanaPool } from "@/lib/types";
import { capturedMarket, executionIssue, projectionNotice } from "@/lib/strategy-ir/execution-availability";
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
  onApplyAmountToSwap?: import("@/terminal/swap-prefill").ApplyUsdcBuy;
  onRunPrompt?: (prompt: string) => void;
  onOpenPortfolio?: () => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  headerActions?: React.ReactNode;
  isAiRunning?: boolean;
  onPatchGenUiSpec?: (nextSpec: GenUiAppSpec) => void;
  onSubmitPinnedEdit?: (target: PinnedGenUiTarget, comment: string) => void;
}

function isEditableKeyboardTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  return Boolean(
    el.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
    )
  );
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

// Older workspaces have no original prompt. Only replay unambiguous, self-contained requests.
function buildFallbackRefreshPrompt(
  spec: GenUiAppSpec,
  values: Record<string, number>,
  isVi: boolean,
): string | null {
  const audit = spec.widgets.find(w => w.type === "holdings-audit");
  if (audit) {
    const label = audit.walletLabel?.trim();
    return label && (label === "Demo" || isValidSolDomain(label))
      ? walletAuditPrompt(label, isVi ? "vi" : "en")
      : null;
  }

  const { ir } = validateStrategyIR(spec.strategySource?.ir);
  if (!ir) return null;
  const input = (key: string) => values[key] ?? spec.inputs.find(i => i.key === key)?.defaultValue;
  const inTokens = ir.capital.denomination === "token";
  const principal = input(inTokens ? "capitalQty" : "capitalUsd") ?? ir.capital.amount;
  const days = input("horizonDays") ?? ir.horizonDays;
  if (!Number.isFinite(principal) || principal <= 0 || !Number.isInteger(days) || days < 1) return null;
  // The Vietnamese intent parser treats exactly three fractional digits as a thousands group.
  const raw = String(principal);
  if (raw.includes("e")) return null;
  const amount = isVi && /\.\d{3}$/.test(raw) ? raw + "0" : raw;

  const [leg] = ir.legs;
  if (ir.mode === "token-audit" && ir.legs.length === 1 && leg.kind === "spot" &&
      ir.capital.symbol === "USDC" && /^[a-z][a-z0-9_]{1,19}$/i.test(leg.asset)) {
    const sl = input("stopLossPct") ?? leg.stopLossPct;
    const tp = input("takeProfitPct") ?? leg.takeProfitPct;
    const request = isVi
      ? `Mô phỏng mua ${leg.asset} với ${amount} USDC trong ${days} ngày`
      : `Simulate buying ${leg.asset} with ${amount} USDC for ${days} days`;
    return request + (sl ? `, SL ${Math.abs(sl)}%` : "") + (tp ? `, TP ${tp}%` : "");
  }

  if (!inTokens && !["USDC", "USD", "USDT"].includes(ir.capital.symbol)) return null;
  const capital = inTokens || ir.capital.symbol === "USDT" ? `${amount} ${ir.capital.symbol}` : `$${amount}`;
  if (ir.mode === "strategy" && ir.maxLossUsd && !ir.legs.length && !inTokens) {
    const loss = input("maxLossBudgetUsd") ?? ir.maxLossUsd;
    const cards = spec.widgets.find(w => w.type === "strategy-cards");
    const crash = Math.abs(cards?.crashShockPct ?? ir.crashShockPct ?? ir.shockRange.minPct);
    if (!Number.isInteger(loss) || loss <= 0 || !Number.isInteger(crash) || crash < 5 || crash > 95) return null;
    return isVi
      ? `Mô phỏng dòng tiền ${days} ngày với ${capital}, lỗ tối đa $${loss} khi thị trường sập ${crash}%`
      : `Model ${days} days of cashflow with ${capital}, max loss $${loss} on a ${crash}% crash`;
  }

  const lp = singleLpReplay(ir);
  if (!lp || lp.swapRatioToBasePct !== undefined || Math.abs(lp.lowerPct) !== lp.upperPct) return null;
  const range = input("rangePct") ?? lp.upperPct;
  if (!Number.isInteger(range) || range < 2 || range > 85) return null;
  const pair = `${lp.baseAsset}/${lp.quoteAsset}`;
  const parsed = explicitReplayPair(pair);
  if (parsed?.baseAsset !== lp.baseAsset.toUpperCase() || parsed.quoteAsset !== lp.quoteAsset.toUpperCase() ||
      (inTokens && !replayCapitalSide(ir))) return null;
  return isVi
    ? `Backtest ${days} ngày LP ${pair} ±${range}% vốn ${capital}`
    : `Backtest ${pair} CLMM LP ±${range}% for ${days} days with ${capital}`;
}

export function GenUiPanel(props: GenUiPanelProps) {
  const { t } = useLanguage();
  if (
    !props.spec ||
    !Array.isArray(props.spec.inputs) ||
    !Array.isArray(props.spec.widgets)
  ) {
    return (
      <div role="status" className="flex h-full items-center justify-center p-4 text-center">
        {t("Không có dữ liệu mô phỏng cho tab này.", "Simulation unavailable for this tab.")}
      </div>
    );
  }
  return <SimulationPanel {...props} spec={props.spec} />;
}

function SimulationPanel({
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
  isAiRunning = false,
  onPatchGenUiSpec,
  onSubmitPinnedEdit,
}: GenUiPanelProps & { spec: GenUiAppSpec }) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const [selectedStage, setActiveStage] = useState<"analyze" | "execute">(
    "analyze"
  );
  const [useLiveSpot, setUseLiveSpot] = useState(false);
  const [inspectMode, setInspectMode] = useState(false);
  const [pinnedTarget, setPinnedTarget] = useState<PinnedGenUiTarget | null>(
    null
  );
  const [updatingTargetId, setUpdatingTargetId] = useState<string | null>(null);
  const [lastPatchedNotice, setLastPatchedNotice] = useState<{
    targetId: string;
    summary: string;
  } | null>(null);
  const [historyByNode, setHistoryByNode] = useState<
    Record<string, GenUiSpecHistoryState>
  >({});
  const panelContainerRef = useRef<HTMLDivElement | null>(null);
  const updatingSpecRef = useRef(spec);
  const prevAiRunningRef = useRef<boolean>(isAiRunning);

  const strategyRuns = useWorkbenchStore((s) => s.strategyRuns);
  const allPools = useWorkbenchStore((s) => s.pools);
  const selectedNodeId = useWorkbenchStore((s) => s.selectedNodeId);
  const updateNode = useWorkbenchStore((s) => s.updateNode);

  const nodeIdProp = node?.id;
  const historyNodeKey = nodeIdProp ?? "inline";
  const trackedSpecRef = useRef<{
    nodeKey: string;
    spec: GenUiAppSpec;
  }>({
    nodeKey: historyNodeKey,
    spec,
  });
  const historyByNodeRef = useRef(historyByNode);

  useEffect(() => {
    historyByNodeRef.current = historyByNode;
  });

  const applySpecUpdate = useCallback(
    (nextSpec: GenUiAppSpec) => {
      if (onPatchGenUiSpec) {
        onPatchGenUiSpec(nextSpec);
      } else if (nodeIdProp) {
        updateNode(nodeIdProp, (prev) => ({
          ...prev,
          genUiApp: nextSpec,
        }));
      }
    },
    [onPatchGenUiSpec, nodeIdProp, updateNode]
  );

  const nodeHistory = historyByNode[historyNodeKey] ?? createEmptySpecHistory();
  const pastCount = nodeHistory.pastSpecs.length;
  const futureCount = nodeHistory.futureSpecs.length;
  const canUndo = pastCount > 0;
  const canRedo = futureCount > 0;

  const localizedSpecResult = useMemo(() => {
    const irRecompiled = recompileGenUiSpecForLocale(spec, locale);
    if (irRecompiled.recompiled) {
      return {
        spec: irRecompiled.spec,
        title: irRecompiled.title ?? localizeGenUiTitle(title, locale),
      };
    }
    return {
      spec: localizeGenUiSpecForLocale(spec, locale),
      title: localizeGenUiTitle(title, locale),
    };
  }, [spec, locale, title]);
  const effectiveSpec = localizedSpecResult.spec;
  const localizedTitle = localizedSpecResult.title;

  const allStorePools = useWorkbenchStore((s) => s.pools);

  // Single Source of Truth: couple `(symbol, mint, priceUsd)` directly to this tab/spec's
  // target asset so the top-right price pill & live ticks NEVER pair `SOL` with `WIF`'s price!
  const coupledTarget = useMemo(
    () => resolveSpecCoupledPool(spec, pool, allStorePools),
    [spec, pool, allStorePools]
  );
  const coupledBasePool = coupledTarget.pool;
  const liveTick = useLiveMintTick(coupledTarget.mint);
  const specEvaluatedSpot =
    typeof spec.evaluatedSpotPriceUsd === "number" &&
    Number.isFinite(spec.evaluatedSpotPriceUsd) &&
    spec.evaluatedSpotPriceUsd > 0
      ? spec.evaluatedSpotPriceUsd
      : null;
  const liveTickSpot =
    liveTick.priceUsd !== null &&
    Number.isFinite(liveTick.priceUsd) &&
    liveTick.priceUsd > 0
      ? liveTick.priceUsd
      : null;
  const poolSpot =
    coupledBasePool &&
    Number.isFinite(coupledBasePool.priceUsd) &&
    coupledBasePool.priceUsd > 0
      ? coupledBasePool.priceUsd
      : null;
  const preferredSnapshotSpot = specEvaluatedSpot ?? liveTickSpot ?? poolSpot;
  const snapshotKey = `${node?.id ?? "inline"}::${spec.specId ?? ""}::${coupledTarget.symbol}::${coupledBasePool?.address ?? ""}::${spec.mathAudit?.verifiedAt ?? ""}::${specEvaluatedSpot ?? ""}`;
  const [lockedSpot, setLockedSpot] = useState<{
    key: string;
    priceUsd: number | null;
  }>(() => ({
    key: snapshotKey,
    priceUsd: preferredSnapshotSpot,
  }));

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setLockedSpot((prev) => {
        if (
          prev.key === snapshotKey &&
          (prev.priceUsd !== null || preferredSnapshotSpot === null)
        ) {
          return prev;
        }
        return { key: snapshotKey, priceUsd: preferredSnapshotSpot };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [snapshotKey, preferredSnapshotSpot]);

  const effectiveLockedPrice =
    specEvaluatedSpot ??
    (lockedSpot.key === snapshotKey && lockedSpot.priceUsd !== null
      ? lockedSpot.priceUsd
      : preferredSnapshotSpot);

  const livePool = useMemo(() => {
    if (!coupledBasePool) return null;
    if (useLiveSpot && liveTickSpot !== null) {
      return { ...coupledBasePool, priceUsd: liveTickSpot };
    }
    if (effectiveLockedPrice !== null && effectiveLockedPrice > 0) {
      return { ...coupledBasePool, priceUsd: effectiveLockedPrice };
    }
    return coupledBasePool;
  }, [coupledBasePool, useLiveSpot, liveTickSpot, effectiveLockedPrice]);

  const analysisPool = livePool ?? capturedMarket(effectiveSpec);
  const evaluated = useMemo(() => {
    const marketCtx = buildGenUiMarketContext(analysisPool);
    return evaluateGenUiApp(effectiveSpec, values, marketCtx);
  }, [effectiveSpec, values, analysisPool]);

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
        preEvaluated: evaluated,
      }),
    [liveLinkedNode, livePool, allPools, isVi, evaluated]
  );

  const liveStepsPreview = useMemo(
    () =>
      flowConfig.steps
        .map((step) => ({
          step,
          live: resolveLiveStepMetrics(step, liveLinkedNode, livePool, evaluated),
        }))
        .filter((entry) => entry.live.active),
    [flowConfig.steps, liveLinkedNode, livePool, evaluated]
  );

  const drillDownActions = useMemo(() => {
    const isAlreadyClmmLpSpec =
      flowConfig.steps.some(
        (s) =>
          s.actionKind === "lp-deposit" ||
          s.protocol === "orca" ||
          s.protocol === "raydium" ||
          s.protocol === "meteora"
      ) ||
      effectiveSpec.inputs.some((inp) =>
        /^(?:rangePct|lowerRangePct|upperRangePct|lpCapitalUsd|lpPct|lpAllocPct|timeInRangePct)$/i.test(
          inp.key
        )
      ) ||
      /\b(?:clmm|whirlpool|concentrated\s+lp|lp\s+vs\s+hodl|lp\s+vs\s+spot)\b/i.test(
        `${localizedTitle} ${effectiveSpec.badge ?? ""} ${effectiveSpec.subtitle ?? ""}`
      ) ||
      effectiveSpec.widgets.some(
        (w) => w.type === "historical-backtest" && w.strategy === "clmm-lp"
      );

    const baseActions = buildContextualDrillDowns({
      spec: effectiveSpec,
      values,
      pool: livePool,
      flowConfig,
      isVi,
    }).filter((act) => !(isAlreadyClmmLpSpec && act.id === "drill-clmm-lp"));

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
  }, [effectiveSpec, localizedTitle, values, livePool, flowConfig, isVi]);

  const nodeId = node?.id ?? flowConfig.sourceGenUiNodeId;
  const liveStepIds = useMemo(
    () => liveStepsPreview.map((entry) => entry.step.id),
    [liveStepsPreview]
  );
  const executionScopeKey = useMemo(
    () => buildExecutionScopeKey(flowConfig),
    [flowConfig]
  );
  const latestLinkedRun = useMemo(() => {
    if (!nodeId) return null;
    return findLatestStrategyRunForNode(strategyRuns, {
      nodeId,
      specId: flowConfig.specId,
      stepIds: liveStepIds,
    });
  }, [nodeId, flowConfig.specId, strategyRuns, liveStepIds]);

  const latestRunDoneSteps = latestLinkedRun
    ? latestLinkedRun.steps.filter((s) => s.state === "executed").length
    : 0;
  const totalFlowSteps = liveStepsPreview.length;
  const projection = executionIssue(effectiveSpec, livePool);
  const refreshPrompt = projection === "stale"
    ? node?.sourcePrompt?.trim() || buildFallbackRefreshPrompt(effectiveSpec, values, isVi)
    : null;
  const hasPipeline = !projection && !!livePool && flowConfig.steps.length > 0;
  const activeStage = hasPipeline ? selectedStage : "analyze";
  const latestRunTotalSteps = latestLinkedRun
    ? latestLinkedRun.steps.length
    : totalFlowSteps;
  const allPipelineStepsDone = Boolean(
    latestLinkedRun &&
      latestRunTotalSteps > 0 &&
      latestRunDoneSteps >= latestRunTotalSteps
  );
  const isConnectorActive =
    activeStage === "execute" || latestRunDoneSteps > 0;

  // Track per-node spec history (capped at 5) for external spec updates
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const prev = trackedSpecRef.current;
      if (prev.nodeKey !== historyNodeKey) {
        trackedSpecRef.current = { nodeKey: historyNodeKey, spec };
        return;
      }
      if (areSpecsStructurallyEqual(prev.spec, spec)) {
        trackedSpecRef.current = { nodeKey: historyNodeKey, spec };
        return;
      }
      const snapshotToRecord = prev.spec;
      trackedSpecRef.current = { nodeKey: historyNodeKey, spec };
      setHistoryByNode((curr) => ({
        ...curr,
        [historyNodeKey]: pushSpecHistorySnapshot(
          curr[historyNodeKey] ?? createEmptySpecHistory(),
          snapshotToRecord,
          GENUI_SPEC_HISTORY_LIMIT
        ),
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [historyNodeKey, spec]);

  const handleUndo = useCallback(() => {
    const currentHistory =
      historyByNodeRef.current[historyNodeKey] ?? createEmptySpecHistory();
    const currentSpec = trackedSpecRef.current.spec;
    const transition = undoSpecHistory(
      currentHistory,
      currentSpec,
      GENUI_SPEC_HISTORY_LIMIT
    );
    if (!transition.nextSpec) return;

    const nextMap = {
      ...historyByNodeRef.current,
      [historyNodeKey]: transition.history,
    };
    historyByNodeRef.current = nextMap;
    trackedSpecRef.current = {
      nodeKey: historyNodeKey,
      spec: transition.nextSpec,
    };
    setHistoryByNode(nextMap);
    setPinnedTarget(null);
    applySpecUpdate(transition.nextSpec);
  }, [historyNodeKey, applySpecUpdate]);

  const handleRedo = useCallback(() => {
    const currentHistory =
      historyByNodeRef.current[historyNodeKey] ?? createEmptySpecHistory();
    const currentSpec = trackedSpecRef.current.spec;
    const transition = redoSpecHistory(
      currentHistory,
      currentSpec,
      GENUI_SPEC_HISTORY_LIMIT
    );
    if (!transition.nextSpec) return;

    const nextMap = {
      ...historyByNodeRef.current,
      [historyNodeKey]: transition.history,
    };
    historyByNodeRef.current = nextMap;
    trackedSpecRef.current = {
      nodeKey: historyNodeKey,
      spec: transition.nextSpec,
    };
    setHistoryByNode(nextMap);
    setPinnedTarget(null);
    applySpecUpdate(transition.nextSpec);
  }, [historyNodeKey, applySpecUpdate]);

  // Keyboard shortcuts: Cmd/Ctrl+Z (Undo), Cmd/Ctrl+Shift+Z or Ctrl+Y (Redo) when panel is active
  useEffect(() => {
    if (!canUndo && !canRedo) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.altKey) return;
      const hasMod = e.metaKey || e.ctrlKey;
      if (!hasMod) return;
      const key = e.key.toLowerCase();
      const isUndoShortcut = key === "z" && !e.shiftKey;
      const isRedoShortcut =
        (key === "z" && e.shiftKey) ||
        (key === "y" && e.ctrlKey && !e.metaKey && !e.shiftKey);
      if (!isUndoShortcut && !isRedoShortcut) return;

      // Never hijack typing inside editable form fields or contenteditable regions
      if (
        isEditableKeyboardTarget(e.target) ||
        isEditableKeyboardTarget(document.activeElement)
      ) {
        return;
      }

      const containerEl = panelContainerRef.current;
      const isPanelVisible =
        !containerEl ||
        typeof containerEl.checkVisibility !== "function" ||
        containerEl.checkVisibility();
      const isActiveNode =
        !nodeIdProp ||
        !selectedNodeId ||
        selectedNodeId === nodeIdProp ||
        Boolean(
          containerEl &&
            document.activeElement instanceof Node &&
            containerEl.contains(document.activeElement)
        );
      if (!isPanelVisible || !isActiveNode) return;

      if (isUndoShortcut && canUndo) {
        e.preventDefault();
        e.stopPropagation();
        handleUndo();
      } else if (isRedoShortcut && canRedo) {
        e.preventDefault();
        e.stopPropagation();
        handleRedo();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [canUndo, canRedo, handleUndo, handleRedo, nodeIdProp, selectedNodeId]);

  // Escape dismisses open comment popover first, then exits Inspect Mode (without closing AI sidebar)
  useEffect(() => {
    if (!inspectMode && !pinnedTarget) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;

      const targetEl = e.target instanceof Element ? e.target : null;
      const activeEl =
        document.activeElement instanceof Element ? document.activeElement : null;

      const isInsideInspectPopover = Boolean(
        targetEl?.closest('[data-genui-inspect-popover="true"]') ||
          activeEl?.closest('[data-genui-inspect-popover="true"]')
      );

      const containerEl = panelContainerRef.current;
      const isPanelVisible =
        !containerEl ||
        typeof containerEl.checkVisibility !== "function" ||
        containerEl.checkVisibility();
      const isActiveNode =
        !nodeIdProp ||
        !selectedNodeId ||
        selectedNodeId === nodeIdProp ||
        Boolean(
          containerEl &&
            document.activeElement instanceof Node &&
            containerEl.contains(document.activeElement)
        );

      const canBypassActiveGuard =
        Boolean(pinnedTarget) && isPanelVisible && isInsideInspectPopover;
      if (!canBypassActiveGuard && (!isPanelVisible || !isActiveNode)) {
        return;
      }

      if (pinnedTarget) {
        if (!isInsideInspectPopover) {
          const inOtherOverlay = Boolean(
            targetEl?.closest('[role="dialog"], [role="menu"], [role="listbox"]') ||
              activeEl?.closest('[role="dialog"], [role="menu"], [role="listbox"]')
          );
          if (inOtherOverlay) return;
        }
        e.preventDefault();
        e.stopPropagation();
        setPinnedTarget(null);
        return;
      }

      if (inspectMode) {
        const targetInsidePanel = Boolean(
          containerEl &&
            ((e.target instanceof Node && containerEl.contains(e.target)) ||
              (document.activeElement instanceof Node &&
                containerEl.contains(document.activeElement)))
        );
        const editableOutsidePanel =
          !targetInsidePanel &&
          (isEditableKeyboardTarget(e.target) ||
            isEditableKeyboardTarget(document.activeElement));
        const inOverlay = Boolean(
          targetEl?.closest('[role="dialog"], [role="menu"], [role="listbox"]') ||
            activeEl?.closest('[role="dialog"], [role="menu"], [role="listbox"]')
        );
        if (editableOutsidePanel || inOverlay) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setInspectMode(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [inspectMode, pinnedTarget, nodeIdProp, selectedNodeId]);

  // Clear updating pill once spec updates or AI run finishes
  useEffect(() => {
    const aiJustFinished = prevAiRunningRef.current && !isAiRunning;
    prevAiRunningRef.current = isAiRunning;
    if (!updatingTargetId) return;
    const specChanged = spec !== updatingSpecRef.current;
    if (!specChanged && !aiJustFinished) return;

    const completedTargetId = updatingTargetId;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setUpdatingTargetId(null);
      if (specChanged) {
        setLastPatchedNotice({
          targetId: completedTargetId,
          summary: isVi ? "Đã cập nhật" : "Updated",
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [spec, isAiRunning, updatingTargetId, isVi]);

  // Auto-clear confirmation badge after 3.2s
  useEffect(() => {
    if (!lastPatchedNotice) return;
    const timer = setTimeout(() => {
      setLastPatchedNotice(null);
    }, 3_200);
    return () => clearTimeout(timer);
  }, [lastPatchedNotice]);

  const handleSubmitElementComment = useCallback(
    (target: PinnedGenUiTarget, rawComment: string) => {
      const comment = rawComment.trim();
      if (!comment) return;

      // 1. Try 0ms deterministic local patcher first
      const localPatched = target.kind === "execution-step" && effectiveSpec.specId?.startsWith("sim_")
        ? { applied: false as const } : tryApplyLocalGenUiPatch(
        effectiveSpec,
        target,
        comment,
        livePool,
        isVi,
        values
      );
      if (localPatched.applied) {
        const prevSpecSnapshot = trackedSpecRef.current.spec;
        const nextHistory = pushSpecHistorySnapshot(
          historyByNodeRef.current[historyNodeKey] ?? createEmptySpecHistory(),
          prevSpecSnapshot,
          GENUI_SPEC_HISTORY_LIMIT
        );
        const nextMap = {
          ...historyByNodeRef.current,
          [historyNodeKey]: nextHistory,
        };
        historyByNodeRef.current = nextMap;
        trackedSpecRef.current = {
          nodeKey: historyNodeKey,
          spec: localPatched.nextSpec,
        };
        setHistoryByNode(nextMap);
        applySpecUpdate(localPatched.nextSpec);
        if (target.kind === "input" && target.inputKey) {
          const updatedInp = localPatched.nextSpec.inputs.find(
            (i) => i.key === target.inputKey
          );
          const prevInp = effectiveSpec.inputs.find(
            (i) => i.key === target.inputKey
          );
          if (updatedInp) {
            const curVal =
              values[updatedInp.key] ??
              prevInp?.defaultValue ??
              updatedInp.defaultValue;
            if (prevInp && updatedInp.defaultValue !== prevInp.defaultValue) {
              onChangeValue(updatedInp.key, updatedInp.defaultValue);
            } else if (curVal < updatedInp.min || curVal > updatedInp.max) {
              const clamped = Math.min(
                updatedInp.max,
                Math.max(updatedInp.min, curVal)
              );
              onChangeValue(updatedInp.key, clamped);
            }
          }
        }
        setPinnedTarget(null);
        setInspectMode(false);
        setLastPatchedNotice({
          targetId: target.id,
          summary: localPatched.summary,
        });
        if (typeof window !== "undefined") {
          const detail: GenUiLocalPatchEventDetail = {
            nodeId: nodeIdProp,
            prompt: buildPinnedElementEditPrompt(target, comment, isVi),
            summaryVi: localPatched.summaryVi ?? localPatched.summary,
            summaryEn: localPatched.summaryEn ?? localPatched.summary,
            mathAudit: localPatched.nextSpec.mathAudit ?? null,
          };
          window.dispatchEvent(
            new CustomEvent<GenUiLocalPatchEventDetail>(
              GENUI_LOCAL_PATCH_EVENT,
              { detail }
            )
          );
        }
        return;
      }

      // 2. Let the planner validate the pinned edit against the current session.
      setPinnedTarget(null);
      setInspectMode(false);
      updatingSpecRef.current = spec;
      setUpdatingTargetId(target.id);
      onSubmitPinnedEdit?.(target, comment);
    },
    [
      effectiveSpec,
      historyNodeKey,
      livePool,
      isVi,
      applySpecUpdate,
      values,
      onChangeValue,
      spec,
      nodeIdProp,
      onSubmitPinnedEdit,
    ]
  );

  const inspectProps = useMemo<GenUiInspectProps>(
    () => ({
      inspectMode,
      pinnedTarget,
      updatingTargetId,
      lastPatchedNotice,
      onSelectInspectTarget: (target) => setPinnedTarget(target),
      onDismissPinnedTarget: () => setPinnedTarget(null),
      onSubmitElementComment: handleSubmitElementComment,
    }),
    [
      inspectMode,
      pinnedTarget,
      updatingTargetId,
      lastPatchedNotice,
      handleSubmitElementComment,
    ]
  );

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
              className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-[3px] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-surface-2 hover:text-zinc-50"
            >
              {compactDrillDownLabel(act, isVi)}
            </button>
          ))}
        {onEvolveGenUi && (
          <button
            type="button"
            data-testid="genui-evolve-ai-btn"
            onClick={onEvolveGenUi}
            className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-[3px] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-surface-2 hover:text-zinc-50"
          >
            <span>{t("Chỉnh sửa", "Edit")}</span>
          </button>
        )}
      </div>

      {hasPipeline ? <button
        type="button"
        data-testid="genui-open-workflow-cta"
        onClick={() => {
          setPinnedTarget(null);
          setActiveStage("execute");
        }}
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] bg-btn-primary px-3 text-xs font-semibold text-btn-primary-fg transition-colors hover:bg-btn-primary-hover"
      >
        <span>
          {t(
            `Thực thi (${totalFlowSteps} bước)`,
            `Execute (${totalFlowSteps} steps)`
          )}
        </span>
        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
      </button> : (
        <span className="shrink-0 text-xs text-zinc-400">{t("Chỉ mô phỏng", "Simulation only")}</span>
      )}
    </div>
  );

  // Embedded Stage 2 Workflow Runner (shares the exact same live left Parameter Rail!)
  const stage2Runner =
    activeStage === "execute" && livePool ? (
      <ExecutionPipelineRunner
        key={executionScopeKey}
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
        inspect={inspectProps}
      />
    ) : undefined;

  return (
    <div
      ref={panelContainerRef}
      data-panel-mode={mode}
      className="@container flex h-full w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Guided 2-Step Journey Header (44px) */}
      <div
        className={`flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-1 border-b border-border bg-surface-0 px-2 py-1 @[540px]:gap-2.5 @[540px]:px-3.5 ${
          mode === "board" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {mode === "board" && (
            <h3 className="hidden min-w-0 truncate text-xs font-semibold tracking-tight text-zinc-100 @[540px]:block">
              {localizedTitle}
            </h3>
          )}

          {/* Clean 2-Step Terminal Flow Stepper: ① Mô phỏng ───▶ ② Thực thi */}
          <div
            role="tablist"
            aria-label={t("Các giai đoạn chiến lược", "Strategy workflow stages")}
            className="nodrag nopan flex min-w-0 items-center gap-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeStage === "analyze"}
              data-testid="genui-stage-analyze"
              onClick={() => {
                setPinnedTarget(null);
                setActiveStage("analyze");
              }}
              className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition-colors @[680px]:text-[13px] ${
                activeStage === "analyze"
                  ? "border-zinc-600 bg-surface-2 font-semibold text-zinc-50"
                  : "border-transparent bg-transparent text-zinc-400 hover:bg-surface-2/60 hover:text-zinc-100"
              }`}
            >
              <span
                aria-hidden="true"
                className={`hidden h-4.5 w-4.5 shrink-0 items-center justify-center @[490px]:flex rounded-full font-mono text-[10.5px] font-semibold transition-colors ${
                  activeStage === "analyze"
                    ? "border border-zinc-500/70 bg-surface-3 text-zinc-50"
                    : "border border-up/45 bg-up/15 text-up"
                }`}
              >
                {activeStage === "execute" ? "✓" : "1"}
              </span>
              <span>{t("Mô phỏng", "Simulate")}</span>
            </button>

            {hasPipeline && <>
            <div
              aria-hidden="true"
              data-testid="genui-stage-connector"
              className="hidden @[490px]:flex shrink-0 items-center"
            >
              <span
                className={`h-px w-4 transition-colors @[680px]:w-7 @3xl:w-9 ${
                  isConnectorActive ? "bg-up/70" : "bg-zinc-700"
                }`}
              />
              <ArrowRight
                className={`-ml-1 h-3 w-3 shrink-0 transition-colors ${
                  isConnectorActive ? "text-up" : "text-zinc-500"
                }`}
              />
            </div>

            <button
              type="button"
              role="tab"
              aria-selected={activeStage === "execute"}
              data-testid="genui-stage-execute"
              onClick={() => {
                setPinnedTarget(null);
                setActiveStage("execute");
              }}
              className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition-colors @[680px]:text-[13px] ${
                activeStage === "execute"
                  ? "border-zinc-600 bg-surface-2 font-semibold text-zinc-50"
                  : "border-transparent bg-transparent text-zinc-400 hover:bg-surface-2/60 hover:text-zinc-100"
              }`}
            >
              <span
                aria-hidden="true"
                className={`hidden h-4.5 w-4.5 shrink-0 items-center justify-center @[490px]:flex rounded-full font-mono text-[10.5px] font-semibold transition-colors ${
                  allPipelineStepsDone
                    ? "border border-up/45 bg-up/15 text-up"
                    : activeStage === "execute"
                      ? "border border-zinc-500/70 bg-surface-3 text-zinc-50"
                      : "border border-zinc-700 bg-surface-1 text-zinc-400"
                }`}
              >
                {allPipelineStepsDone ? "✓" : "2"}
              </span>
              <span>{t("Thực thi", "Execute")}</span>
              {latestLinkedRun && latestRunDoneSteps > 0 ? (
                <span className="font-mono text-[11px] font-medium tabular-nums text-up">
                  · {latestRunDoneSteps}/{latestLinkedRun.steps.length}
                </span>
              ) : (
                <span className="hidden font-mono text-[11px] font-normal tabular-nums text-zinc-500 @[490px]:inline">
                  · {totalFlowSteps}
                </span>
              )}
            </button>
            </>}
          </div>
        </div>

        <div className="nodrag nopan flex min-w-0 shrink-0 items-center gap-1.5">
          <div
            role="group"
            aria-label={t("Lịch sử chỉnh sửa", "Edit history")}
            className={`${canUndo || canRedo ? "flex" : "hidden @[520px]:flex"} shrink-0 items-center gap-0.5`}
          >
            <button
              type="button"
              data-testid="genui-undo-btn"
              disabled={!canUndo}
              onClick={handleUndo}
              title={
                canUndo
                  ? t(
                      `Hoàn tác (${pastCount}/${GENUI_SPEC_HISTORY_LIMIT}) · Cmd/Ctrl+Z`,
                      `Undo (${pastCount}/${GENUI_SPEC_HISTORY_LIMIT}) · Cmd/Ctrl+Z`
                    )
                  : t("Hoàn tác (Cmd/Ctrl+Z)", "Undo (Cmd/Ctrl+Z)")
              }
              aria-label={
                canUndo
                  ? t(`Hoàn tác (${pastCount})`, `Undo (${pastCount})`)
                  : t("Hoàn tác", "Undo")
              }
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-transparent px-1.5 text-[11px] font-medium text-zinc-400 transition-colors hover:border-border hover:bg-surface-2 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-transparent disabled:hover:bg-transparent disabled:hover:text-zinc-400"
            >
              <Undo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {pastCount > 0 && (
                <span className="font-mono text-[10px] tabular-nums text-zinc-400">
                  {pastCount}
                </span>
              )}
            </button>
            <button
              type="button"
              data-testid="genui-redo-btn"
              disabled={!canRedo}
              onClick={handleRedo}
              title={
                canRedo
                  ? t(
                      `Làm lại (${futureCount}/${GENUI_SPEC_HISTORY_LIMIT}) · Cmd/Ctrl+Shift+Z`,
                      `Redo (${futureCount}/${GENUI_SPEC_HISTORY_LIMIT}) · Cmd/Ctrl+Shift+Z`
                    )
                  : t("Làm lại (Cmd/Ctrl+Shift+Z)", "Redo (Cmd/Ctrl+Shift+Z)")
              }
              aria-label={
                canRedo
                  ? t(`Làm lại (${futureCount})`, `Redo (${futureCount})`)
                  : t("Làm lại", "Redo")
              }
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-transparent px-1.5 text-[11px] font-medium text-zinc-400 transition-colors hover:border-border hover:bg-surface-2 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-transparent disabled:hover:bg-transparent disabled:hover:text-zinc-400"
            >
              <Redo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {futureCount > 0 && (
                <span className="font-mono text-[10px] tabular-nums text-zinc-400">
                  {futureCount}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            data-testid="genui-inspect-toggle"
            aria-pressed={inspectMode}
            title={t(
              "Chọn phần tử để comment sửa trực tiếp (Esc để thoát)",
              "Pick an element to comment & edit (Esc to exit)"
            )}
            aria-label={t("Chọn sửa phần tử", "Inspect element to edit")}
            onClick={() => {
              setInspectMode((prev) => {
                if (prev) setPinnedTarget(null);
                return !prev;
              });
            }}
            className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border px-2 text-[11px] font-medium transition-colors ${
              inspectMode
                ? "border-sky-400/55 bg-sky-500/15 text-sky-300"
                : "border-transparent text-zinc-400 hover:border-border hover:bg-surface-2 hover:text-zinc-100"
            }`}
          >
            <Crosshair className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden @[640px]:inline">
              {t("Chọn sửa", "Inspect")}
            </span>
          </button>

          {(() => {
            const pillSymbol = livePool?.baseSymbol || coupledTarget.symbol;
            const pillPrice =
              livePool && Number.isFinite(livePool.priceUsd) && livePool.priceUsd > 0
                ? livePool.priceUsd
                : useLiveSpot && liveTickSpot !== null
                  ? liveTickSpot
                  : effectiveLockedPrice;
            if (!pillSymbol || pillPrice === null || !Number.isFinite(pillPrice) || pillPrice <= 0) {
              return null;
            }
            return (
              <button
                type="button"
                data-testid="genui-live-spot-toggle"
                aria-pressed={useLiveSpot}
                onClick={() => setUseLiveSpot((prev) => !prev)}
                title={
                  useLiveSpot
                    ? t(
                        "Giá cập nhật trực tiếp · Bấm để khóa giá tham chiếu",
                        "Live market price · Click to lock reference price"
                      )
                    : t(
                        "Giá tham chiếu cố định · Bấm để mở khóa",
                        "Fixed reference price · Click to unlock live ticks"
                      )
                }
                className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2 font-mono text-[11px] font-medium tabular-nums transition-colors ${
                  useLiveSpot
                    ? "text-zinc-200 hover:bg-surface-2"
                    : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-200"
                }`}
              >
                {useLiveSpot ? (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-up"
                  />
                ) : (
                  <Lock className="h-3 w-3 shrink-0 text-zinc-500" aria-hidden="true" />
                )}
                <span>
                  {pillSymbol} {formatTokenPrice(pillPrice)}
                </span>
              </button>
            );
          })()}
          <MathVerifiedPopoverBadge
            spec={effectiveSpec}
            evaluatedComputed={evaluated.computed}
          />
          {headerActions}
        </div>
      </div>

      {/* Slim 28px Inspect Mode Guide Bar */}
      {inspectMode && (
        <div
          data-testid="genui-inspect-banner"
          role="status"
          className="nodrag nopan flex h-7 shrink-0 items-center justify-between gap-2 border-b border-sky-400/25 bg-sky-500/[0.08] px-3.5 text-[11px] text-sky-200"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400"
            />
            <span className="truncate">
              {t(
                "Di chuột khoanh vùng rồi nhấp để sửa · Esc để thoát",
                "Hover to highlight a block, click to edit · Esc to exit"
              )}
            </span>
          </div>
          <button
            type="button"
            data-testid="genui-inspect-banner-done"
            onClick={() => {
              setPinnedTarget(null);
              setInspectMode(false);
            }}
            className="inline-flex h-5 shrink-0 cursor-pointer items-center rounded-[3px] border border-sky-400/40 bg-surface-0/80 px-2 text-[10.5px] font-medium text-sky-200 transition-colors hover:border-sky-400/70 hover:bg-surface-2 hover:text-white"
          >
            {t("Xong", "Done")}
          </button>
        </div>
      )}

      {projection && <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
        {projectionNotice(projection, isVi)}
        {projection === "stale" && onRunPrompt && refreshPrompt && (
          <button
            type="button"
            data-testid="genui-refresh-plan-btn"
            disabled={isAiRunning}
            onClick={() => onRunPrompt(refreshPrompt)}
            className="shrink-0 rounded border border-amber-300/40 bg-amber-400/15 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-400/25 disabled:opacity-50"
          >
            {t("Cập nhật dữ liệu", "Refresh plan")}
          </button>
        )}
      </div>}
      {/* Edge-to-Edge Full-Bleed Workspace (Left Parameter Rail persists across BOTH Stage 1 & Stage 2!) */}
      <div className="min-h-0 flex-1 overflow-y-auto daneon-scroll @[520px]:overflow-hidden">
        <DynamicGenUiRenderer
          spec={effectiveSpec}
          values={values}
          pool={analysisPool}
          priceEvidence={useLiveSpot && liveTickSpot !== null
            ? { live: true, source: liveTick.source, observedAt: liveTick.updatedAt }
            : undefined}
          mode="expanded"
          onChangeValue={onChangeValue}
          onResetValues={onResetValues}
          onApplyAmountToSwap={projection || !onApplyAmountToSwap ? undefined : (...args) => {
            const issue = executionIssue(effectiveSpec, livePool);
            if (issue) toast.warning(projectionNotice(issue, isVi));
            else onApplyAmountToSwap(...args);
          }}
          onOpenExecutionFlow={hasPipeline ? () => {
            setPinnedTarget(null);
            setActiveStage("execute");
          } : undefined}
          rightContentOverride={stage2Runner}
          rightFooter={stage1Footer}
          inspect={inspectProps}
        />
      </div>
    </div>
  );
}

export default GenUiPanel;
