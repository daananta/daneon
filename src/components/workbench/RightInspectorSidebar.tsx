"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUp,
  BookmarkCheck,
  Calculator,
  Check,
  CheckCircle2,
  ClipboardList,
  Code2,
  Copy,
  ExternalLink,
  GitBranch,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Route,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  DecisionLogEntry,
  PoolPreset,
  SolanaPool,
  TokenSafetyIntel,
} from "@/lib/types";
import type {
  JupiterComparisonPoint,
  JupiterLiveQuote,
  SolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import type {
  CorrelationMatrixResult,
  MonteCarloResult,
  ProPortfolioAnalyticsResult,
} from "@/lib/quant-pro";
import { computeExecutionQuality, computeLpSimulation, computeShockwave } from "@/lib/quant";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import type {
  AgentToolStep,
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
  WhiteboardNodeParams,
} from "@/whiteboard/types";
import {
  buildA2uiGraphMessages,
  createA2uiGraphInspectorSnapshot,
} from "@/whiteboard/a2ui-bridge";
import { evaluateCustomCalc } from "@/whiteboard/layout";
import { DynamicGenUiRenderer } from "@/components/genui/DynamicGenUiRenderer";
import { NODE_KIND_LABELS_I18N, useLanguage } from "@/lib/i18n";
import {
  detectInstantCommandFromNaturalPrompt,
  parseSlashCommand,
  type ParsedSlashCommand,
} from "@/lib/commands";

export type RightSidebarTab = "ai" | "inspector" | "saved";

export interface PlannerTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  toolTrace?: AgentToolStep[];
  plannerSource?: "llm" | "local";
  action?: string;
  nodeCount?: number;
  newlyAddedCount?: number;
  timestamp: string;
}

export interface WhiteboardPlanResponse {
  reply: string;
  toolTrace?: AgentToolStep[];
  followUpPrompts?: string[];
  newlyAddedNodeIds?: string[];
  nextGraph: WhiteboardGraphState;
  action?: string;
  suggestedPreset?: PoolPreset;
  filterQuery?: string;
  plannerSource?: "llm" | "local";
}

interface RightInspectorSidebarProps {
  open: boolean;
  activeTab: RightSidebarTab;
  onTabChange: (tab: RightSidebarTab) => void;
  onClose: () => void;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  pools: SolanaPool[];
  selectedNode: WhiteboardNodeItem | null;
  onSelectNode: (nodeId: string) => void;
  onUpdateNodeParams: (nodeId: string, patch: Partial<WhiteboardNodeParams>) => void;
  onUpdateCustomCalc?: (
    nodeId: string,
    values: Partial<Record<"varA" | "varB" | "varC", number>>
  ) => void;
  onUpdateGenUiValue?: (nodeId: string, key: string, value: number) => void;
  onResetGenUiValues?: (nodeId: string) => void;
  onToggleExpandNode?: (nodeId: string) => void;
  onBranchFromNode: (nodeId: string) => void;
  externalPrompt?: { id: number; text: string } | null;
  prefillPrompt?: { id: number; text: string } | null;
  onPlanApplied: (result: WhiteboardPlanResponse, prompt: string) => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => string | boolean | void;
  onRunningChange?: (running: boolean) => void;
  decisionLog: DecisionLogEntry[];
  onSavePaperTrade: (node: WhiteboardNodeItem, pool: SolanaPool, estFeeApr: number) => void;
  onRemovePaperTrade: (id: string) => void;
  onClearPaperTrades: () => void;
  justSavedTrade: boolean;
}

// --- Canonical backend telemetry response types ---

interface SolanaCriticalAlert {
  level: "danger" | "warn" | "ok";
  title: string;
  detail: string;
}

interface SolanaIntelApiResponse {
  coingecko?: TokenSafetyIntel | null;
  onChain?: SolanaMintOnChainIntel | null;
  riskScore?: number;
  verdict?: string;
  criticalAlerts?: SolanaCriticalAlert[];
  fetchedAt?: string;
}

interface JupiterQuoteApiResponse {
  quote?: JupiterLiveQuote | null;
  comparisonCurve?: JupiterComparisonPoint[];
  fetchedAt?: string;
}

interface QuantApiResponse {
  monteCarlo?: MonteCarloResult | null;
  portfolio?: ProPortfolioAnalyticsResult | null;
  correlation?: CorrelationMatrixResult | null;
  candleCount?: number;
  alignedDays?: number;
  feeAprUsedPct?: number;
  source?: string;
  computedAt?: string;
}

function upsertToolStep(
  steps: AgentToolStep[],
  incoming: AgentToolStep
): AgentToolStep[] {
  const idx = steps.findIndex((s) => s.id === incoming.id);
  if (idx === -1) return [...steps, incoming];
  const next = [...steps];
  next[idx] = { ...next[idx], ...incoming };
  return next;
}

function summarizeToolSources(
  steps?: AgentToolStep[],
  plannerSource?: "llm" | "local"
): string {
  const tags: string[] = [];
  const push = (tag: string) => {
    if (!tags.includes(tag)) tags.push(tag);
  };
  for (const step of steps ?? []) {
    const raw = `${step.tool} ${step.label}`.toLowerCase();
    if (raw.includes("coingecko") || raw.includes("pool") || raw.includes("market")) {
      push("CoinGecko Pro");
    }
    if (raw.includes("solana") || raw.includes("rpc") || raw.includes("safety") || raw.includes("token-2022")) {
      push("Solana RPC");
    }
    if (raw.includes("jupiter") || raw.includes("quote") || raw.includes("route")) {
      push("Jupiter");
    }
    if (raw.includes("quant") || raw.includes("monte") || raw.includes("backtest")) {
      push("Quant");
    }
  }
  if (tags.length > 0) return tags.slice(0, 3).join(" · ");
  return plannerSource === "llm" ? "DeepSeek Flash" : "CoinGecko Pro";
}

const CUSTOM_CALC_MODE_LABELS_I18N: Record<
  "goal-seek-lp" | "bag-recovery" | "rwa-weekend-arb",
  { vi: string; en: string }
> = {
  "goal-seek-lp": { vi: "Giải mục tiêu LP", en: "Goal-Seek LP Solver" },
  "bag-recovery": { vi: "Phục hồi vị thế âm", en: "Underwater Bag Recovery" },
  "rwa-weekend-arb": { vi: "Chênh lệch RWA cuối tuần", en: "RWA Reference Spread Arb" },
};

function formatSliderUnitValue(
  val: number,
  unit: "$" | "%" | "days" | "x",
  daysSuffix: string
): string {
  if (unit === "$") {
    return val >= 10
      ? `$${val.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
      : formatTokenPrice(val);
  }
  if (unit === "%") return `${val.toFixed(val % 1 === 0 ? 0 : 1)}%`;
  if (unit === "days") return `${Math.round(val)}${daysSuffix}`;
  return `${val.toFixed(1)}x`;
}

function shortAddress(addr?: string | null, revokedLabel = "Revoked"): string {
  if (!addr) return revokedLabel;
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function extractExtensionInfo(onChain?: SolanaMintOnChainIntel | null) {
  const exts = onChain?.extensions;
  return {
    permanentDelegate: exts?.permanentDelegate ?? null,
    transferFeeBps: exts?.transferFeeConfig?.transferFeeBasisPoints ?? null,
    transferHook: exts?.transferHook?.programId ?? null,
    closeAuthority: exts?.mintCloseAuthority ?? null,
    paused: Boolean(exts?.pausableConfig?.paused),
  };
}

function getCorrelationCellStyle(val: number): string {
  if (val >= 0.85) return "bg-sky-400/25 text-sky-200";
  if (val >= 0.45) return "bg-sky-400/12 text-sky-300";
  if (val <= -0.35) return "bg-emerald-400/20 text-emerald-200";
  if (val < 0) return "bg-emerald-400/10 text-emerald-300";
  return "bg-white/[0.03] text-zinc-300";
}

export function RightInspectorSidebar({
  open,
  activeTab,
  onTabChange,
  onClose,
  graph,
  activePoolAddress,
  pools,
  selectedNode,
  onSelectNode,
  onUpdateNodeParams,
  onUpdateCustomCalc,
  onUpdateGenUiValue,
  onResetGenUiValues,
  onToggleExpandNode,
  onBranchFromNode,
  externalPrompt,
  prefillPrompt,
  onPlanApplied,
  onRunSlashCommand,
  onRunningChange,
  decisionLog,
  onSavePaperTrade,
  onRemovePaperTrade,
  onClearPaperTrades,
  justSavedTrade,
}: RightInspectorSidebarProps) {
  const { locale, t } = useLanguage();
  const getNodeKindLabel = useCallback(
    (kind: WhiteboardNodeKind): string => NODE_KIND_LABELS_I18N[kind]?.[locale] ?? kind,
    [locale]
  );
  const daysSuffix = locale === "vi" ? "n" : "d";

  // Dedicated Right AI Chat state (moved from BottomChatDock)
  const [aiInput, setAiInput] = useState("");
  const [aiSubmitting, setAiSubmitting] = useState(false);
  const [aiErrorMsg, setAiErrorMsg] = useState<string | null>(null);
  const [aiTurns, setAiTurns] = useState<PlannerTurn[]>([]);
  const [activeTraceSteps, setActiveTraceSteps] = useState<AgentToolStep[]>([]);
  const aiEndRef = useRef<HTMLDivElement | null>(null);
  const aiTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const turnSeqRef = useRef(0);
  const lastExternalIdRef = useRef<number>(0);
  const lastPrefillIdRef = useRef<number>(0);

  const aiTurnsRef = useRef(aiTurns);
  const currentGraphRef = useRef(graph);
  const activePoolRef = useRef(activePoolAddress);
  const aiSubmittingRef = useRef(aiSubmitting);
  const onPlanAppliedRef = useRef(onPlanApplied);
  const onRunSlashCommandRef = useRef(onRunSlashCommand);
  const onRunningChangeRef = useRef(onRunningChange);
  const localeRef = useRef(locale);

  useEffect(() => {
    aiTurnsRef.current = aiTurns;
  }, [aiTurns]);

  useEffect(() => {
    currentGraphRef.current = graph;
  }, [graph]);

  useEffect(() => {
    activePoolRef.current = activePoolAddress;
  }, [activePoolAddress]);

  useEffect(() => {
    aiSubmittingRef.current = aiSubmitting;
  }, [aiSubmitting]);

  useEffect(() => {
    onPlanAppliedRef.current = onPlanApplied;
  }, [onPlanApplied]);

  useEffect(() => {
    onRunSlashCommandRef.current = onRunSlashCommand;
  }, [onRunSlashCommand]);

  useEffect(() => {
    onRunningChangeRef.current = onRunningChange;
  }, [onRunningChange]);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  // Telemetry fetch states
  const [solanaIntel, setSolanaIntel] = useState<SolanaIntelApiResponse | null>(null);
  const [solanaLoading, setSolanaLoading] = useState(false);
  const [solanaError, setSolanaError] = useState<string | null>(null);

  const [jupiterData, setJupiterData] = useState<JupiterQuoteApiResponse | null>(null);
  const [jupiterLoading, setJupiterLoading] = useState(false);
  const [jupiterError, setJupiterError] = useState<string | null>(null);

  const [quantData, setQuantData] = useState<QuantApiResponse | null>(null);
  const [quantLoading, setQuantLoading] = useState(false);
  const [quantError, setQuantError] = useState<string | null>(null);

  const [reloadNonce, setReloadNonce] = useState(0);

  // A2UI JSON copy state
  const [copiedA2ui, setCopiedA2ui] = useState(false);

  const selectedPoolAddress = selectedNode?.poolAddress ?? "";
  const resolvedPool = useMemo(() => {
    if (pools.length === 0) return null;
    if (selectedPoolAddress) {
      const exact = pools.find((p) => p.address === selectedPoolAddress);
      if (exact) return exact;
    }
    return pools[0];
  }, [pools, selectedPoolAddress]);

  // Fast local deterministic preview (always instantaneous while backend engines stream)
  const localLp = useMemo(() => {
    if (!resolvedPool || !selectedNode) return null;
    return computeLpSimulation({
      pool: resolvedPool,
      candles: [],
      capitalUsd: selectedNode.params.capitalUsd,
      rangeMinPct: selectedNode.params.rangeMinPct,
      rangeMaxPct: selectedNode.params.rangeMaxPct,
    });
  }, [resolvedPool, selectedNode]);

  const localExec = useMemo(() => {
    if (!resolvedPool || !selectedNode) return null;
    return computeExecutionQuality(resolvedPool, selectedNode.params.capitalUsd);
  }, [resolvedPool, selectedNode]);

  const localShock = useMemo(() => {
    if (!resolvedPool || !selectedNode) return null;
    return computeShockwave({
      pool: resolvedPool,
      capitalUsd: selectedNode.params.capitalUsd,
      shockPct: selectedNode.params.shockPct,
      hedgeShiftPct: selectedNode.params.hedgeShiftPct,
      rangeMinPct: selectedNode.params.rangeMinPct,
      rangeMaxPct: selectedNode.params.rangeMaxPct,
    });
  }, [resolvedPool, selectedNode]);

  // --- Lazy backend telemetry fetching keyed by node kind & debounced params ---
  const needSolanaIntel =
    open &&
    activeTab === "inspector" &&
    Boolean(selectedNode) &&
    (selectedNode?.kind === "safety-xray" || selectedNode?.kind === "pool-root");

  const needJupiterQuote =
    open &&
    activeTab === "inspector" &&
    Boolean(selectedNode) &&
    (selectedNode?.kind === "jupiter-routing" || selectedNode?.kind === "pool-root");

  const needQuantEngine =
    open &&
    activeTab === "inspector" &&
    Boolean(selectedNode) &&
    (selectedNode?.kind === "clmm-monte-carlo" ||
      selectedNode?.kind === "rwa-basket" ||
      selectedNode?.kind === "stress-hedge");

  // Extract stable primitives from resolvedPool for exhaustive effect dependencies
  const poolAddress = resolvedPool?.address ?? "";
  const poolBaseMint = resolvedPool?.baseMint ?? "";
  const poolBaseSymbol = resolvedPool?.baseSymbol ?? "";
  const poolPriceUsd = resolvedPool?.priceUsd ?? 0;
  const poolReserveUsd = resolvedPool?.reserveUsd ?? 0;
  const poolVolume24hUsd = resolvedPool?.volume24hUsd ?? 0;
  const poolFeeTierBps = resolvedPool?.feeTierBps ?? 25;

  // 1. Fetch GET /api/solana-intel
  useEffect(() => {
    if (!needSolanaIntel || !poolAddress || !poolBaseMint) return;
    const controller = new AbortController();

    const timer = setTimeout(() => {
      setSolanaLoading(true);
      setSolanaError(null);

      const qs = new URLSearchParams({
        mint: poolBaseMint,
        pool: poolAddress,
        symbol: poolBaseSymbol,
      });

      fetch(`/api/solana-intel?${qs.toString()}`, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error(`Solana Intel HTTP ${res.status}`);
          return res.json();
        })
        .then((data: SolanaIntelApiResponse) => {
          setSolanaIntel(data);
        })
        .catch((err) => {
          if ((err as Error)?.name !== "AbortError") {
            setSolanaError(
              err instanceof Error
                ? err.message
                : t("Không tải được dữ liệu Solana", "Failed to load Solana Intel")
            );
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setSolanaLoading(false);
        });
    }, 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [needSolanaIntel, poolAddress, poolBaseMint, poolBaseSymbol, reloadNonce, t]);

  // 2. Fetch GET /api/jupiter-quote (debounced for capitalUsd slider)
  const capitalUsdParam = selectedNode?.params.capitalUsd ?? 5000;
  useEffect(() => {
    if (!needJupiterQuote || !poolBaseMint) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setJupiterLoading(true);
      setJupiterError(null);

      const qs = new URLSearchParams({
        outputMint: poolBaseMint,
        amountUsd: String(Math.round(capitalUsdParam)),
        poolReserveUsd: String(Math.round(poolReserveUsd)),
        feeBps: String(poolFeeTierBps),
      });

      fetch(`/api/jupiter-quote?${qs.toString()}`, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error(`Jupiter HTTP ${res.status}`);
          return res.json();
        })
        .then((data: JupiterQuoteApiResponse) => {
          setJupiterData(data);
        })
        .catch((err) => {
          if ((err as Error)?.name !== "AbortError") {
            setJupiterError(
              err instanceof Error
                ? err.message
                : t("Không tải được báo giá Jupiter", "Failed to load Jupiter quote")
            );
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setJupiterLoading(false);
        });
    }, 260);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [needJupiterQuote, poolBaseMint, poolReserveUsd, poolFeeTierBps, capitalUsdParam, reloadNonce, t]);

  // 3. Fetch POST /api/quant (debounced for slider changes)
  const rangeMinParam = selectedNode?.params.rangeMinPct ?? -15;
  const rangeMaxParam = selectedNode?.params.rangeMaxPct ?? 20;
  const goldWeightParam = selectedNode?.params.goldWeightPct ?? 30;
  const usdcWeightParam = selectedNode?.params.usdcWeightPct ?? 20;
  const horizonDaysParam = selectedNode?.params.horizonDays ?? 30;

  useEffect(() => {
    if (!needQuantEngine || !poolAddress || poolPriceUsd <= 0) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setQuantLoading(true);
      setQuantError(null);

      fetch("/api/quant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          poolAddress,
          baseSymbol: poolBaseSymbol,
          spotPrice: poolPriceUsd,
          capitalUsd: capitalUsdParam,
          rangeMinPct: rangeMinParam,
          rangeMaxPct: rangeMaxParam,
          feeTierBps: poolFeeTierBps,
          volume24hUsd: poolVolume24hUsd,
          reserveUsd: poolReserveUsd,
          goldWeightPct: goldWeightParam,
          usdcWeightPct: usdcWeightParam,
          horizonDays: horizonDaysParam,
        }),
      })
        .then((res) => {
          if (!res.ok) throw new Error(`Quant API HTTP ${res.status}`);
          return res.json();
        })
        .then((data: QuantApiResponse) => {
          setQuantData(data);
        })
        .catch((err) => {
          if ((err as Error)?.name !== "AbortError") {
            setQuantError(
              err instanceof Error
                ? err.message
                : t("Không chạy được mô phỏng Quant", "Failed to run Quant simulation")
            );
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setQuantLoading(false);
        });
    }, 320);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    needQuantEngine,
    poolAddress,
    poolBaseSymbol,
    poolPriceUsd,
    poolFeeTierBps,
    poolVolume24hUsd,
    poolReserveUsd,
    capitalUsdParam,
    rangeMinParam,
    rangeMaxParam,
    goldWeightParam,
    usdcWeightParam,
    horizonDaysParam,
    reloadNonce,
    t,
  ]);

  // --- Streaming NDJSON AI Chat (/api/whiteboard-plan) ---
  useEffect(() => {
    if (open && activeTab === "ai") {
      aiEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [aiTurns, activeTraceSteps, open, activeTab]);

  const submitAiPrompt = useCallback(async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || aiSubmittingRef.current) return;

    // Zero-latency (<30ms) instant fast-path for slash commands & obvious compare/whale natural prompts
    const instantCmd =
      parseSlashCommand(prompt) ?? detectInstantCommandFromNaturalPrompt(prompt);
    if (instantCmd && onRunSlashCommandRef.current) {
      setAiErrorMsg(null);
      setAiInput("");
      const nowTime = new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      });
      turnSeqRef.current += 1;
      const uTurn: PlannerTurn = {
        id: `u-${turnSeqRef.current}`,
        role: "user",
        text: prompt,
        timestamp: nowTime,
      };
      const outcome = onRunSlashCommandRef.current(instantCmd);
      const isVi = localeRef.current === "vi";
      const fallbackReply =
        instantCmd.kind === "compare"
          ? instantCmd.preset === "ai-meme"
            ? isVi
              ? "Đã mở ngay bảng so sánh Top 3 Memecoin hệ AI Solana."
              : "Opened Top 3 Solana AI meme live comparison grid."
            : instantCmd.preset === "rwa"
              ? isVi
                ? "Đã mở bảng so sánh Top 3 tài sản RWA Solana."
                : "Opened Top 3 Solana RWA live comparison grid."
              : isVi
                ? `Đã mở bảng so sánh trực tiếp ${instantCmd.symbols.join(" · ") || "Top Solana"}.`
                : `Opened live multi-token comparison for ${instantCmd.symbols.join(" · ") || "Top Solana"}.`
          : instantCmd.kind === "whale"
            ? isVi
              ? `Đã mở bảng phân tích Cá voi & Nến đột biến ${instantCmd.symbol || "hiện tại"}.`
              : `Opened Whale Accumulators & Candle Spikes for ${instantCmd.symbol || "active pool"}.`
            : instantCmd.kind === "save"
              ? isVi
                ? `Đã lưu workspace "${instantCmd.name}".`
                : `Saved workspace "${instantCmd.name}".`
              : instantCmd.kind === "load"
                ? isVi
                  ? `Đã khôi phục workspace "${instantCmd.name}".`
                  : `Loaded workspace "${instantCmd.name}".`
                : isVi
                  ? "Đã đặt lại bảng về SOL/USDC mặc định."
                  : "Reset whiteboard to default SOL/USDC layout.";

      turnSeqRef.current += 1;
      const aTurn: PlannerTurn = {
        id: `a-${turnSeqRef.current}`,
        role: "assistant",
        text: typeof outcome === "string" && outcome.trim() ? outcome : fallbackReply,
        plannerSource: "local",
        timestamp: nowTime,
      };
      setAiTurns((prev) => [...prev.slice(-14), uTurn, aTurn]);
      return;
    }

    aiSubmittingRef.current = true;
    setAiSubmitting(true);
    onRunningChangeRef.current?.(true);
    setAiErrorMsg(null);
    setAiInput("");
    setActiveTraceSteps([]);

    const conversationHistory = aiTurnsRef.current.slice(-6).map((turn) => ({
      role: turn.role,
      content: turn.text,
    }));

    turnSeqRef.current += 1;
    const userTurn: PlannerTurn = {
      id: `u-${turnSeqRef.current}`,
      role: "user",
      text: prompt,
      timestamp: new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };
    setAiTurns((prev) => [...prev.slice(-15), userTurn]);

    try {
      const res = await fetch("/api/whiteboard-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          currentGraph: currentGraphRef.current,
          activePoolAddress: activePoolRef.current || undefined,
          conversationHistory,
          stream: true,
        }),
      });

      if (!res.ok) {
        throw new Error(
          localeRef.current === "vi"
            ? `Lỗi máy chủ AI (HTTP ${res.status})`
            : `AI Planner returned HTTP ${res.status}`
        );
      }

      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      let finalPayload: Partial<WhiteboardPlanResponse> | null = null;
      let streamedTrace: AgentToolStep[] = [];

      if (res.body && contentType.includes("ndjson")) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const processLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let event: Record<string, unknown>;
          try {
            event = JSON.parse(trimmed) as Record<string, unknown>;
          } catch {
            return;
          }
          if (event.type === "trace" && event.step && typeof event.step === "object") {
            const step = event.step as AgentToolStep;
            streamedTrace = upsertToolStep(streamedTrace, step);
            setActiveTraceSteps(streamedTrace);
          } else if (
            event.type === "result" &&
            event.data &&
            typeof event.data === "object"
          ) {
            finalPayload = event.data as Partial<WhiteboardPlanResponse>;
          } else if (event.type === "error") {
            throw new Error(
              typeof event.error === "string"
                ? event.error
                : typeof event.message === "string"
                  ? event.message
                  : "Agent streaming error"
            );
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            processLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processLine(buffer);
        }
      } else {
        finalPayload = (await res.json()) as Partial<WhiteboardPlanResponse>;
      }

      if (!finalPayload?.nextGraph || !Array.isArray(finalPayload.nextGraph.nodes)) {
        throw new Error(
          localeRef.current === "vi"
            ? "Dữ liệu sơ đồ trả về không hợp lệ."
            : "Invalid graph payload from agent"
        );
      }

      const mergedTrace =
        Array.isArray(finalPayload.toolTrace) && finalPayload.toolTrace.length > 0
          ? finalPayload.toolTrace
          : streamedTrace;

      const newlyAddedNodeIds = Array.isArray(finalPayload.newlyAddedNodeIds)
        ? finalPayload.newlyAddedNodeIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0
          )
        : [];

      const result: WhiteboardPlanResponse = {
        reply:
          finalPayload.reply ||
          (localeRef.current === "vi"
            ? "Đã cập nhật bảng phân tích DaNeon."
            : "Updated the DaNeon quant whiteboard."),
        toolTrace: mergedTrace,
        newlyAddedNodeIds,
        nextGraph: finalPayload.nextGraph,
        action: typeof finalPayload.action === "string" ? finalPayload.action : undefined,
        suggestedPreset:
          finalPayload.suggestedPreset === "top-solana" ||
          finalPayload.suggestedPreset === "rwa" ||
          finalPayload.suggestedPreset === "meme"
            ? finalPayload.suggestedPreset
            : undefined,
        filterQuery:
          typeof finalPayload.filterQuery === "string" ? finalPayload.filterQuery : undefined,
        plannerSource: finalPayload.plannerSource === "llm" ? "llm" : "local",
      };

      onPlanAppliedRef.current(result, prompt);
      setActiveTraceSteps([]);

      turnSeqRef.current += 1;
      const aiTurn: PlannerTurn = {
        id: `a-${turnSeqRef.current}`,
        role: "assistant",
        text: result.reply,
        toolTrace: mergedTrace,
        plannerSource: result.plannerSource,
        action: result.action,
        nodeCount: result.nextGraph.nodes.length,
        newlyAddedCount: newlyAddedNodeIds.length,
        timestamp: new Date().toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };
      setAiTurns((prev) => [...prev.slice(-15), aiTurn]);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : localeRef.current === "vi"
            ? "Không thể cập nhật bảng trắng."
            : "Failed to update whiteboard";
      setAiErrorMsg(msg);
      setActiveTraceSteps([]);
    } finally {
      aiSubmittingRef.current = false;
      setAiSubmitting(false);
      onRunningChangeRef.current?.(false);
    }
  }, []);

  // Trigger submission when Demo Flows / Wallet Simulate / Whiteboard triggers externalPrompt
  useEffect(() => {
    if (!externalPrompt || !externalPrompt.text.trim()) return;
    if (externalPrompt.id === lastExternalIdRef.current) return;
    lastExternalIdRef.current = externalPrompt.id;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void submitAiPrompt(externalPrompt.text);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [externalPrompt, submitAiPrompt]);

  // Prefill & focus composer when user clicks "Nâng cấp AI"
  useEffect(() => {
    if (!prefillPrompt || !prefillPrompt.text) return;
    if (prefillPrompt.id === lastPrefillIdRef.current) return;
    lastPrefillIdRef.current = prefillPrompt.id;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setAiInput(prefillPrompt.text);
      requestAnimationFrame(() => {
        const el = aiTextareaRef.current;
        if (el) {
          el.focus();
          const len = prefillPrompt.text.length;
          el.setSelectionRange(len, len);
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [prefillPrompt]);

  const handleAiKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitAiPrompt(aiInput);
    }
  };

  const liveStatusLabel = useMemo(() => {
    const runningStep = [...activeTraceSteps]
      .reverse()
      .find((s) => s.status === "running");
    const latest = runningStep ?? activeTraceSteps[activeTraceSteps.length - 1];
    return latest?.label ?? t("Đang đọc CoinGecko Pro...", "Reading CoinGecko Pro...");
  }, [activeTraceSteps, t]);

  // --- A2UI v1.0 Wire JSON ---
  const a2uiWireJson = useMemo(() => {
    try {
      const snapshot = createA2uiGraphInspectorSnapshot(graph);
      const wireMessages = buildA2uiGraphMessages(graph, false);
      return JSON.stringify(
        {
          protocol: `Google A2UI v${snapshot.specVersion}`,
          surfaceId: snapshot.surfaceId,
          catalogId: snapshot.catalogId,
          allIdsValidUax31: snapshot.allIdsValidUax31,
          nodeCount: snapshot.nodeCount,
          edgeCount: snapshot.edgeCount,
          messages: wireMessages,
        },
        null,
        2
      );
    } catch {
      return JSON.stringify({ protocol: "Google A2UI v1.0", graph }, null, 2);
    }
  }, [graph]);

  const handleCopyA2ui = async () => {
    try {
      await navigator.clipboard.writeText(a2uiWireJson);
      setCopiedA2ui(true);
      setTimeout(() => setCopiedA2ui(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  // --- Derived charts data ---
  const jupiterCurveData = useMemo(() => {
    const raw = jupiterData?.comparisonCurve;
    if (!Array.isArray(raw) || raw.length === 0) return [];
    return raw.map((pt) => {
      const size = pt.sizeUsd ?? pt.orderSizeUsd ?? 0;
      return {
        label: formatUsdCompact(size),
        jupiter: Number((pt.jupiterPriceImpactPct ?? 0).toFixed(3)),
        pool: Number((pt.singlePoolImpactPct ?? 0).toFixed(3)),
      };
    });
  }, [jupiterData]);

  const extInfo = useMemo(() => extractExtensionInfo(solanaIntel?.onChain), [solanaIntel]);

  // --- Sub-renderers for Inspector sections ---
  const renderCustomCalcSection = () => {
    if (!selectedNode || selectedNode.kind !== "custom-calc" || !selectedNode.customCalc) {
      return null;
    }

    const cfg = selectedNode.customCalc;
    const evaluation = evaluateCustomCalc(cfg, resolvedPool);

    const getVal = (key: "varA" | "varB" | "varC", fallback: number) => {
      const override = cfg.values?.[key];
      if (typeof override === "number" && Number.isFinite(override)) return override;
      const slider = cfg.sliders.find((s) => s.key === key);
      return slider ? slider.defaultValue : fallback;
    };

    return (
      <section className="rounded-xl border border-sky-400/20 bg-[#0e1017] p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-sky-200">
            <Calculator className="h-3.5 w-3.5 text-sky-400" />
            <span>{CUSTOM_CALC_MODE_LABELS_I18N[cfg.mode][locale]}</span>
          </div>
          <span className="rounded bg-sky-400/10 px-1.5 py-0.5 font-mono text-[9px] text-sky-300">
            {t("GenUI Tùy biến", "Bespoke GenUI")}
          </span>
        </div>

        {cfg.formulaNote && (
          <p className="mb-2.5 rounded-lg border border-white/[0.05] bg-[#090a0f] px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-400">
            {cfg.formulaNote}
          </p>
        )}

        {/* Deterministic Solved Outputs (single source of truth with Whiteboard card) */}
        <div className="mb-2 grid grid-cols-3 gap-1.5 font-mono text-[11px] tabular-nums">
          {evaluation.kpis.map((item) => (
            <div
              key={item.label}
              className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2"
            >
              <div className="truncate text-[9px] text-zinc-500">{item.label}</div>
              <div
                className={`mt-0.5 truncate font-semibold ${
                  item.tone === "positive"
                    ? "text-emerald-400"
                    : item.tone === "negative"
                      ? "text-rose-400"
                      : item.tone === "warning"
                        ? "text-amber-300"
                        : item.tone === "info"
                          ? "text-sky-300"
                          : "text-zinc-200"
                }`}
              >
                {item.value}
              </div>
            </div>
          ))}
        </div>

        {evaluation.detailLine && (
          <p className="mb-3 font-mono text-[10px] leading-snug text-zinc-400">
            {evaluation.detailLine}
          </p>
        )}

        {/* Custom Interactive Sliders syncing directly into node.customCalc.values */}
        <div className="space-y-3 text-xs">
          {cfg.sliders.map((slider) => {
            const currentVal = getVal(slider.key, slider.defaultValue);
            return (
              <div key={slider.key}>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">{slider.label}</span>
                  <span className="font-mono font-medium tabular-nums text-zinc-100">
                    {formatSliderUnitValue(currentVal, slider.unit, daysSuffix)}
                  </span>
                </div>
                <input
                  type="range"
                  min={slider.min}
                  max={slider.max}
                  step={slider.step}
                  value={currentVal}
                  onChange={(e) =>
                    onUpdateCustomCalc?.(selectedNode.id, {
                      [slider.key]: Number(e.target.value),
                    })
                  }
                  className="daneon-slider w-full"
                />
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  const renderGenUiAppSection = () => {
    if (!selectedNode || selectedNode.kind !== "genui-app" || !selectedNode.genUiApp) {
      return null;
    }

    return (
      <DynamicGenUiRenderer
        spec={selectedNode.genUiApp}
        values={selectedNode.genUiValues ?? {}}
        pool={resolvedPool}
        mode="expanded"
        onChangeValue={(key, val) => onUpdateGenUiValue?.(selectedNode.id, key, val)}
        onResetValues={() => onResetGenUiValues?.(selectedNode.id)}
        onExpand={
          onToggleExpandNode ? () => onToggleExpandNode(selectedNode.id) : undefined
        }
      />
    );
  };

  const renderSliders = () => {
    if (!selectedNode || selectedNode.kind === "custom-calc" || selectedNode.kind === "genui-app") {
      return null;
    }
    const { params, kind } = selectedNode;
    const update = (patch: Partial<WhiteboardNodeParams>) =>
      onUpdateNodeParams(selectedNode.id, patch);

    const showRange =
      kind === "clmm-monte-carlo" || kind === "stress-hedge" || kind === "pool-root";
    const showShock = kind === "stress-hedge";
    const showBasket = kind === "rwa-basket";
    const showHorizon = kind === "clmm-monte-carlo";

    const activeAssetWeight = Math.max(0, 100 - params.goldWeightPct - params.usdcWeightPct);

    return (
      <section className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-3">
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
            <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
            <span>{t("Tham số", "Parameters")}</span>
          </div>
        </div>

        <div className="space-y-3 text-xs">
          {/* Capital USD */}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-zinc-400">{t("Vốn phân bổ", "Capital Allocation")}</span>
              <span className="font-mono font-medium tabular-nums text-zinc-100">
                ${params.capitalUsd.toLocaleString("en-US")}
              </span>
            </div>
            <input
              type="range"
              min={250}
              max={50000}
              step={250}
              value={params.capitalUsd}
              onChange={(e) => update({ capitalUsd: Number(e.target.value) })}
              className="daneon-slider w-full"
            />
          </div>

          {showRange && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">{t("Biên dưới", "Range Min")}</span>
                  <span className="font-mono tabular-nums text-rose-300">
                    {params.rangeMinPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={-50}
                  max={-3}
                  step={1}
                  value={params.rangeMinPct}
                  onChange={(e) => update({ rangeMinPct: Number(e.target.value) })}
                  className="daneon-slider-coral w-full"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">{t("Biên trên", "Range Max")}</span>
                  <span className="font-mono tabular-nums text-emerald-300">
                    +{params.rangeMaxPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={3}
                  max={80}
                  step={1}
                  value={params.rangeMaxPct}
                  onChange={(e) => update({ rangeMaxPct: Number(e.target.value) })}
                  className="daneon-slider-emerald w-full"
                />
              </div>
            </div>
          )}

          {showHorizon && (
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <span className="text-zinc-400">{t("Chu kỳ Monte Carlo", "Monte Carlo Horizon")}</span>
                <span className="font-mono tabular-nums text-sky-300">
                  {params.horizonDays} {t("ngày", "days")}
                </span>
              </div>
              <input
                type="range"
                min={7}
                max={90}
                step={1}
                value={params.horizonDays}
                onChange={(e) => update({ horizonDays: Number(e.target.value) })}
                className="daneon-slider w-full"
              />
            </div>
          )}

          {showShock && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">{t("Cú sốc SOL", "SOL Shock")}</span>
                  <span className="font-mono tabular-nums text-rose-300">
                    {formatSignedPct(params.shockPct)}
                  </span>
                </div>
                <input
                  type="range"
                  min={-45}
                  max={30}
                  step={1}
                  value={params.shockPct}
                  onChange={(e) => update({ shockPct: Number(e.target.value) })}
                  className="daneon-slider-coral w-full"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">{t("Tỷ lệ phòng vệ", "Hedge Shift")}</span>
                  <span className="font-mono tabular-nums text-emerald-300">
                    {params.hedgeShiftPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={60}
                  step={5}
                  value={params.hedgeShiftPct}
                  onChange={(e) => update({ hedgeShiftPct: Number(e.target.value) })}
                  className="daneon-slider-emerald w-full"
                />
              </div>
            </div>
          )}

          {showBasket && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <span className="text-zinc-400">{t("Vàng PAXG", "PAXG Gold")}</span>
                    <span className="font-mono tabular-nums text-amber-300">
                      {params.goldWeightPct}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={60}
                    step={5}
                    value={params.goldWeightPct}
                    onChange={(e) => {
                      const nextGold = Number(e.target.value);
                      const maxUsdc = Math.max(0, 90 - nextGold);
                      update({
                        goldWeightPct: nextGold,
                        usdcWeightPct: Math.min(params.usdcWeightPct, maxUsdc),
                      });
                    }}
                    className="daneon-slider w-full"
                  />
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <span className="text-zinc-400">{t("Tiền mặt USDC", "USDC Cash")}</span>
                    <span className="font-mono tabular-nums text-sky-300">
                      {params.usdcWeightPct}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={50}
                    step={5}
                    value={params.usdcWeightPct}
                    onChange={(e) => {
                      const nextUsdc = Number(e.target.value);
                      const maxGold = Math.max(0, 90 - nextUsdc);
                      update({
                        usdcWeightPct: nextUsdc,
                        goldWeightPct: Math.min(params.goldWeightPct, maxGold),
                      });
                    }}
                    className="daneon-slider-emerald w-full"
                  />
                </div>
              </div>
              <div className="flex h-1.5 overflow-hidden rounded-full bg-white/[0.05]">
                <div
                  className="bg-sky-400"
                  style={{ width: `${activeAssetWeight}%` }}
                  title={`${resolvedPool?.baseSymbol ?? "Asset"} ${activeAssetWeight}%`}
                />
                <div
                  className="bg-amber-400"
                  style={{ width: `${params.goldWeightPct}%` }}
                  title={`PAXG ${params.goldWeightPct}%`}
                />
                <div
                  className="bg-emerald-400"
                  style={{ width: `${params.usdcWeightPct}%` }}
                  title={`USDC ${params.usdcWeightPct}%`}
                />
              </div>
              <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-400">
                <span className="text-sky-300">
                  {resolvedPool?.baseSymbol ?? "Core"} {activeAssetWeight}%
                </span>
                <span className="text-amber-300">PAXG {params.goldWeightPct}%</span>
                <span className="text-emerald-300">USDC {params.usdcWeightPct}%</span>
              </div>
            </div>
          )}
        </div>
      </section>
    );
  };

  const renderSolanaIntelSection = () => {
    if (!needSolanaIntel) return null;
    const cg = solanaIntel?.coingecko;
    const onChain = solanaIntel?.onChain;
    const isToken2022 = onChain?.tokenProgram === "token-2022";
    const riskScore = solanaIntel?.riskScore;

    return (
      <section className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-3">
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-200">
            <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />
            <span>{t("Bảo mật & Bytecode Solana", "Solana RPC Bytecode & Safety")}</span>
          </div>
          {solanaLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
          ) : (
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="rounded p-0.5 text-zinc-500 hover:text-zinc-200"
              title={t("Tải lại", "Reload")}
              aria-label={t("Tải lại dữ liệu Solana", "Reload Solana Intel")}
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          )}
        </div>

        {solanaError && (
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 p-2 text-[11px] text-rose-300">
            {solanaError}
          </div>
        )}

        {solanaLoading && !solanaIntel ? (
          <div className="space-y-2">
            <div className="h-12 animate-pulse rounded-lg bg-white/[0.04]" />
            <div className="h-20 animate-pulse rounded-lg bg-white/[0.04]" />
          </div>
        ) : solanaIntel ? (
          <div className="space-y-3 text-xs">
            {/* Risk Score + Token Standard Banner */}
            <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#090a0f] px-2.5 py-2">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                  {t("Điểm an toàn tổng hợp", "Unified Security Score")}
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span
                    className={`font-mono text-base font-semibold tabular-nums ${
                      (riskScore ?? 0) >= 75
                        ? "text-emerald-400"
                        : (riskScore ?? 0) >= 50
                          ? "text-amber-300"
                          : "text-rose-400"
                    }`}
                  >
                    {typeof riskScore === "number" ? `${riskScore}/100` : "—"}
                  </span>
                  <span className="text-[11px] text-zinc-300">
                    {solanaIntel.verdict ?? cg?.verdict ?? t("Đã phân tích", "Analyzed")}
                  </span>
                </div>
              </div>

              <span
                className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium ${
                  isToken2022
                    ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
                    : "border-sky-400/25 bg-sky-400/10 text-sky-300"
                }`}
              >
                {isToken2022
                  ? "Token-2022"
                  : onChain?.tokenProgram === "spl-token"
                    ? "SPL Token"
                    : onChain?.tokenProgram || "SPL"}
              </span>
            </div>

            {/* Bytecode Authorities & Token-2022 Extensions Grid */}
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px]">
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-zinc-500">{t("Quyền đúc (Mint)", "Mint Authority")}</div>
                <div
                  className={`mt-0.5 truncate ${
                    onChain?.mintAuthority ? "text-amber-300" : "text-emerald-400"
                  }`}
                >
                  {onChain?.mintAuthority
                    ? shortAddress(onChain.mintAuthority)
                    : t("Đã thu hồi ✓", "Revoked ✓")}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-zinc-500">{t("Quyền đóng băng", "Freeze Authority")}</div>
                <div
                  className={`mt-0.5 truncate ${
                    onChain?.freezeAuthority ? "text-amber-300" : "text-emerald-400"
                  }`}
                >
                  {onChain?.freezeAuthority
                    ? shortAddress(onChain.freezeAuthority)
                    : t("Đã thu hồi ✓", "Revoked ✓")}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-zinc-500">PermanentDelegate</div>
                <div
                  className={`mt-0.5 truncate ${
                    extInfo.permanentDelegate ? "text-rose-400" : "text-zinc-400"
                  }`}
                >
                  {extInfo.permanentDelegate
                    ? shortAddress(extInfo.permanentDelegate)
                    : t("Không có", "None")}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-zinc-500">{t("Phí chuyển / Hook", "TransferFee / Hook")}</div>
                <div
                  className={`mt-0.5 truncate tabular-nums ${
                    (extInfo.transferFeeBps ?? 0) > 0 || extInfo.transferHook
                      ? "text-amber-300"
                      : "text-zinc-400"
                  }`}
                >
                  {extInfo.transferFeeBps !== null
                    ? `${(extInfo.transferFeeBps / 100).toFixed(2)}%`
                    : "0%"}
                  {extInfo.transferHook ? " · Hook!" : ""}
                </div>
              </div>
            </div>

            {/* Critical Alerts */}
            {Array.isArray(solanaIntel.criticalAlerts) && solanaIntel.criticalAlerts.length > 0 && (
              <div className="space-y-1.5">
                {solanaIntel.criticalAlerts.slice(0, 5).map((alert, i) => (
                  <div
                    key={i}
                    className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                      alert.level === "danger"
                        ? "border-rose-500/25 bg-rose-500/[0.07] text-rose-200"
                        : alert.level === "warn"
                          ? "border-amber-500/25 bg-amber-500/[0.07] text-amber-200"
                          : "border-emerald-500/20 bg-emerald-500/[0.06] text-emerald-200"
                    }`}
                  >
                    {alert.level === "danger" ? (
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    ) : alert.level === "warn" ? (
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                    ) : (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    )}
                    <div className="min-w-0">
                      <div className="font-medium leading-tight">{alert.title}</div>
                      <div className="mt-0.5 text-[10px] opacity-80">{alert.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* On-Chain Top Holders Concentration */}
            {onChain &&
              (typeof onChain.top10SupplyPct === "number" ||
                (Array.isArray(onChain.largestAccounts) && onChain.largestAccounts.length > 0)) && (
                <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2.5">
                  <div className="mb-2 flex items-center justify-between text-[11px]">
                    <span className="text-zinc-400">
                      {t("Tập trung nguồn cung On-Chain", "On-Chain Supply Concentration")}
                    </span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      Top 10:{" "}
                      <span
                        className={
                          (onChain.top10SupplyPct ?? 0) > 50 ? "text-rose-400" : "text-sky-300"
                        }
                      >
                        {typeof onChain.top10SupplyPct === "number"
                          ? `${onChain.top10SupplyPct.toFixed(1)}%`
                          : "—"}
                      </span>
                    </span>
                  </div>
                  {Array.isArray(onChain.largestAccounts) &&
                    onChain.largestAccounts.length > 0 && (
                      <div className="space-y-1.5">
                        {onChain.largestAccounts.slice(0, 5).map((acc) => (
                          <div key={acc.address} className="space-y-0.5">
                            <div className="flex items-center justify-between font-mono text-[10px] tabular-nums">
                              <span className="text-zinc-400">{shortAddress(acc.address)}</span>
                              <span className="text-zinc-300">{acc.sharePct.toFixed(2)}%</span>
                            </div>
                            <div className="h-1 overflow-hidden rounded-full bg-white/[0.05]">
                              <div
                                className="h-full rounded-full bg-sky-400/70"
                                style={{ width: `${Math.min(100, Math.max(2, acc.sharePct))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                </div>
              )}

            {/* CoinGecko GT Score & Whale Tape */}
            {cg && (
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2.5">
                <div className="mb-2 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">
                    {t("Điểm GT & Lệnh cá voi", "CoinGecko GT & Whale Tape")}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-zinc-300">
                    GT {cg.gtScore !== null ? cg.gtScore.toFixed(0) : "N/A"} · {t("Mua", "Buy")}{" "}
                    {cg.buyVolumeSharePct.toFixed(0)}%
                  </span>
                </div>
                {cg.recentTrades && cg.recentTrades.length > 0 ? (
                  <div className="space-y-1">
                    {cg.recentTrades.slice(0, 5).map((tr, idx) => (
                      <div
                        key={`${tr.txHash}-${idx}`}
                        className="flex items-center justify-between rounded bg-white/[0.02] px-2 py-1 font-mono text-[10px] tabular-nums"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded px-1 py-0.5 text-[9px] font-semibold uppercase ${
                              tr.kind === "buy"
                                ? "bg-emerald-400/15 text-emerald-300"
                                : "bg-rose-400/15 text-rose-300"
                            }`}
                          >
                            {tr.kind === "buy" ? t("MUA", "BUY") : t("BÁN", "SELL")}
                          </span>
                          <span className="text-zinc-300">{formatUsdCompact(tr.volumeUsd)}</span>
                          {tr.isAnomalous && (
                            <span className="rounded bg-amber-400/15 px-1 text-[9px] text-amber-300">
                              {t("Bất thường", "Anomaly")}
                            </span>
                          )}
                        </div>
                        <span className="text-zinc-500">{formatTokenPrice(tr.priceUsd)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-zinc-500">
                    {t("Chưa có giao dịch cá voi gần đây.", "No recent whale swaps returned.")}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : null}
      </section>
    );
  };

  const renderJupiterSection = () => {
    if (!needJupiterQuote) return null;
    const quote = jupiterData?.quote;
    const hops = quote?.routePlan ?? [];
    const jupImpact = quote?.priceImpactPct ?? quote?.jupiterPriceImpactPct;
    const singlePoolImpact = localExec?.estimatedSlippagePct;

    return (
      <section className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-3">
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-200">
            <Route className="h-3.5 w-3.5 text-sky-400" />
            <span>{t("Định tuyến Jupiter vs Pool đơn", "Jupiter Multi-Hop vs Single Pool")}</span>
          </div>
          {jupiterLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />}
        </div>

        {jupiterError && (
          <div className="mb-2 rounded-lg border border-rose-500/25 bg-rose-500/10 p-2 text-[11px] text-rose-300">
            {jupiterError}
          </div>
        )}

        {jupiterLoading && !jupiterData ? (
          <div className="space-y-2">
            <div className="h-12 animate-pulse rounded-lg bg-white/[0.04]" />
            <div className="h-36 animate-pulse rounded-lg bg-white/[0.04]" />
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            {/* Multi-Hop Route Chips */}
            <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2.5">
              <div className="mb-1.5 text-[10px] uppercase tracking-wider text-zinc-500">
                {t("Tuyến thực tế", "Live Aggregator Route")} (${capitalUsdParam.toLocaleString("en-US")} USDC)
              </div>
              <div className="flex flex-wrap items-center gap-1 font-mono text-[10px]">
                <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-zinc-200">USDC</span>
                {hops.length > 0 ? (
                  hops.map((hop, idx) => (
                    <span key={idx} className="inline-flex items-center gap-1">
                      <ArrowRight className="h-2.5 w-2.5 text-zinc-600" />
                      <span className="rounded border border-sky-400/25 bg-sky-400/10 px-1.5 py-0.5 text-sky-200">
                        {hop.dexLabel || "Solana DEX"}
                        {typeof hop.percent === "number" && hop.percent < 100
                          ? ` ${hop.percent}%`
                          : ""}
                      </span>
                    </span>
                  ))
                ) : (
                  <>
                    <ArrowRight className="h-2.5 w-2.5 text-zinc-600" />
                    <span className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-zinc-300">
                      {resolvedPool?.dexName || t("Pool trực tiếp", "Direct AMM")}
                    </span>
                  </>
                )}
                <ArrowRight className="h-2.5 w-2.5 text-zinc-600" />
                <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 text-emerald-300">
                  {resolvedPool?.baseSymbol ?? "TOKEN"}
                </span>
              </div>
            </div>

            {/* KPI Comparison Strip */}
            <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px] tabular-nums">
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-[10px] text-zinc-500">
                  {t("Trượt giá Jupiter", "Jupiter Impact")}
                </div>
                <div
                  className={`mt-0.5 font-semibold ${
                    (jupImpact ?? 0) < 0.5
                      ? "text-emerald-400"
                      : (jupImpact ?? 0) < 2
                        ? "text-amber-300"
                        : "text-rose-400"
                  }`}
                >
                  {typeof jupImpact === "number" ? `${jupImpact.toFixed(3)}%` : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-[10px] text-zinc-500">{t("Pool đơn", "Single Pool")}</div>
                <div className="mt-0.5 font-semibold text-zinc-200">
                  {typeof quote?.singlePoolImpactPct === "number"
                    ? `${quote.singlePoolImpactPct.toFixed(2)}%`
                    : typeof singlePoolImpact === "number"
                      ? `${singlePoolImpact.toFixed(2)}%`
                      : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-[10px] text-zinc-500">{t("Nhận dự kiến", "Est. Output")}</div>
                <div className="mt-0.5 truncate font-semibold text-sky-300">
                  {typeof quote?.outAmountUi === "number"
                    ? quote.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 3 })
                    : quote?.outAmount
                      ? String(quote.outAmount).slice(0, 9)
                      : "—"}
                </div>
              </div>
            </div>

            {quote?.verdictDetail && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-[#090a0f] px-2.5 py-1.5 text-[10px] text-zinc-400">
                <span className="truncate">{quote.verdictDetail}</span>
                {quote.slippageSavingsUsd > 0 && (
                  <span className="shrink-0 font-mono text-emerald-400 tabular-nums">
                    {t("Tiết kiệm", "Save")} ${quote.slippageSavingsUsd.toFixed(2)}
                  </span>
                )}
              </div>
            )}

            {/* Comparison Bar Chart */}
            {jupiterCurveData.length > 0 && (
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="mb-1.5 flex items-center justify-between text-[10px] text-zinc-500">
                  <span>{t("Trượt giá % theo cỡ lệnh", "Price Impact % by Order Size")}</span>
                  <div className="flex items-center gap-2">
                    <span className="flex items-center gap-1 text-sky-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-sky-400" /> Jupiter
                    </span>
                    <span className="flex items-center gap-1 text-zinc-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-zinc-500" /> {t("Pool đơn", "Pool AMM")}
                    </span>
                  </div>
                </div>
                <div className="h-36 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={jupiterCurveData} margin={{ top: 6, right: 6, left: -20, bottom: 0 }}>
                      <CartesianGrid stroke="rgba(255,255,255,0.05)" vertical={false} />
                      <XAxis dataKey="label" tick={{ fill: "#71717a", fontSize: 10 }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fill: "#71717a", fontSize: 10 }} axisLine={false} tickLine={false} unit="%" />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0e1017",
                          border: "1px solid rgba(255,255,255,0.1)",
                          borderRadius: "8px",
                          fontSize: "11px",
                        }}
                      />
                      <Bar
                        dataKey="jupiter"
                        name="Jupiter %"
                        fill="#38bdf8"
                        radius={[3, 3, 0, 0]}
                        isAnimationActive={false}
                      />
                      <Bar
                        dataKey="pool"
                        name={t("Pool đơn %", "Single Pool %")}
                        fill="#52525b"
                        radius={[3, 3, 0, 0]}
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    );
  };

  const renderQuantSection = () => {
    if (!needQuantEngine || !selectedNode) return null;
    const mc = quantData?.monteCarlo;
    const port = quantData?.portfolio;
    const corr = quantData?.correlation;
    const kind = selectedNode.kind;

    const spot = resolvedPool?.priceUsd ?? 1;
    const minPrice = spot * (1 + selectedNode.params.rangeMinPct / 100);
    const maxPrice = spot * (1 + selectedNode.params.rangeMaxPct / 100);

    return (
      <div className="space-y-3">
        {/* Stress & Hedge deterministic Domino Cascade */}
        {kind === "stress-hedge" && localShock && (
          <section className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-200">
                <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                <span>{t("Hiệu ứng Domino & Lá chắn phòng vệ", "Domino Shockwave & Hedge Shield")}</span>
              </div>
              {localShock.outOfRangeTriggered && (
                <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[9px] text-rose-300">
                  {t("NGOÀI BIÊN ĐỘ", "OUT OF RANGE")}
                </span>
              )}
            </div>

            <div className="mb-2.5 grid grid-cols-3 gap-1.5 font-mono text-[11px] tabular-nums">
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-[10px] text-zinc-500">{t("Không phòng vệ", "Unhedged")}</div>
                <div className="mt-0.5 font-semibold text-rose-400">
                  {formatSignedUsd(localShock.unhedgedPnlUsd)}
                </div>
                <div className="text-[10px] text-zinc-500">
                  {formatSignedPct(localShock.unhedgedImpactPct)}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-[10px] text-zinc-500">{t("Có phòng vệ", "Hedged")}</div>
                <div className="mt-0.5 font-semibold text-sky-300">
                  {formatSignedUsd(localShock.hedgedPnlUsd)}
                </div>
                <div className="text-[10px] text-zinc-500">
                  {formatSignedPct(localShock.hedgedImpactPct)}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                <div className="text-[10px] text-zinc-500">{t("Giảm lỗ", "Saved")}</div>
                <div className="mt-0.5 font-semibold text-emerald-400">
                  +{formatUsdCompact(localShock.drawdownSavedUsd)}
                </div>
                <div className="text-[10px] text-zinc-500">
                  {selectedNode.params.hedgeShiftPct}% {t("lá chắn", "shield")}
                </div>
              </div>
            </div>

            <div className="space-y-1">
              {localShock.nodes.map((n, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between rounded-md bg-[#090a0f] px-2 py-1 text-[11px]"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-zinc-200">{n.symbol}</span>
                    <span className="ml-1.5 text-[10px] text-zinc-500">{n.note}</span>
                  </div>
                  <span
                    className={`shrink-0 font-mono text-[10px] tabular-nums ${
                      n.impactPct >= 0 ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {formatSignedPct(n.impactPct)}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 1,000-Path Monte Carlo Engine (primary for clmm-monte-carlo) */}
        {kind === "clmm-monte-carlo" && (
          <section className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-200">
                <Activity className="h-3.5 w-3.5 text-sky-400" />
                <span>{t("Monte Carlo 1,000 đường & Chạm biên", "1,000-Path Monte Carlo & Barriers")}</span>
              </div>
              {quantLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
              ) : (
                <span className="font-mono text-[10px] text-zinc-500">
                  {quantData?.candleCount ?? 90}{t("n mẫu lịch sử", "d Bootstrap")}
                </span>
              )}
            </div>

            {quantError && (
              <div className="mb-2 rounded-lg border border-rose-500/25 bg-rose-500/10 p-2 text-[11px] text-rose-300">
                {quantError}
              </div>
            )}

            {quantLoading && !mc ? (
              <div className="space-y-2">
                <div className="h-44 animate-pulse rounded-lg bg-white/[0.04]" />
                <div className="h-16 animate-pulse rounded-lg bg-white/[0.04]" />
              </div>
            ) : mc ? (
              <div className="space-y-3">
                {/* Fan Chart */}
                {Array.isArray(mc.fanChart) && mc.fanChart.length > 0 && (
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-500">
                      <span>{t("Quạt giá (P5 / P25 / P50 / P75 / P95)", "Price Fan (P5 / P25 / P50 / P75 / P95)")}</span>
                      <span className="font-mono tabular-nums text-zinc-400">
                        [{formatTokenPrice(minPrice)} – {formatTokenPrice(maxPrice)}]
                      </span>
                    </div>
                    <div className="h-44 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart
                          data={mc.fanChart}
                          margin={{ top: 6, right: 6, left: -12, bottom: 0 }}
                        >
                          <CartesianGrid stroke="rgba(255,255,255,0.05)" vertical={false} />
                          <XAxis
                            dataKey="day"
                            tick={{ fill: "#71717a", fontSize: 10 }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={(v) => `D${v}`}
                          />
                          <YAxis
                            domain={["auto", "auto"]}
                            tick={{ fill: "#71717a", fontSize: 10 }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={(v) =>
                              v >= 100 ? `$${Math.round(v)}` : `$${Number(v).toFixed(2)}`
                            }
                          />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "#0e1017",
                              border: "1px solid rgba(255,255,255,0.1)",
                              borderRadius: "8px",
                              fontSize: "11px",
                            }}
                            labelFormatter={(d) => `${t("Ngày", "Day")} ${d}`}
                          />
                          <ReferenceLine
                            y={maxPrice}
                            stroke="#34d399"
                            strokeDasharray="3 3"
                            strokeOpacity={0.65}
                          />
                          <ReferenceLine
                            y={minPrice}
                            stroke="#fb7185"
                            strokeDasharray="3 3"
                            strokeOpacity={0.65}
                          />
                          <Area
                            type="monotone"
                            dataKey="p95"
                            name="P95"
                            stroke="#38bdf8"
                            strokeOpacity={0.35}
                            fill="#38bdf8"
                            fillOpacity={0.07}
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Area
                            type="monotone"
                            dataKey="p75"
                            name="P75"
                            stroke="#38bdf8"
                            strokeOpacity={0.55}
                            fill="#38bdf8"
                            fillOpacity={0.08}
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="p50"
                            name="Median P50"
                            stroke="#38bdf8"
                            strokeWidth={2}
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="p25"
                            name="P25"
                            stroke="#94a3b8"
                            strokeOpacity={0.55}
                            strokeDasharray="2 2"
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="p5"
                            name="Tail P5"
                            stroke="#fb7185"
                            strokeOpacity={0.75}
                            strokeDasharray="3 2"
                            dot={false}
                            isAnimationActive={false}
                          />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {/* First-Passage Barrier Probabilities */}
                <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px] tabular-nums">
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">{t("Trong biên độ", "Stay In Range")}</div>
                    <div className="mt-0.5 font-semibold text-emerald-400">
                      {typeof mc.probStayInRangePct === "number"
                        ? `${mc.probStayInRangePct.toFixed(1)}%`
                        : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">{t("Chạm biên dưới", "Touch Lower")}</div>
                    <div className="mt-0.5 font-semibold text-rose-400">
                      {typeof mc.probTouchLowerPct === "number"
                        ? `${mc.probTouchLowerPct.toFixed(1)}%`
                        : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">{t("Chạm biên trên", "Touch Upper")}</div>
                    <div className="mt-0.5 font-semibold text-sky-300">
                      {typeof mc.probTouchUpperPct === "number"
                        ? `${mc.probTouchUpperPct.toFixed(1)}%`
                        : "—"}
                    </div>
                  </div>
                </div>

                {/* Expected LP Distribution vs HODL */}
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">{t("LP ròng dự kiến", "Expected LP Net")}</div>
                    <div
                      className={`mt-0.5 font-semibold ${
                        (mc.expectedLpNetUsd ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {typeof mc.expectedLpNetUsd === "number"
                        ? formatSignedUsd(mc.expectedLpNetUsd)
                        : "—"}
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      {t("so với giữ", "vs HODL")}{" "}
                      {typeof mc.expectedHodlNetUsd === "number"
                        ? formatSignedUsd(mc.expectedHodlNetUsd)
                        : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">{t("Biên độ P5 / P95", "P5 / P95 Envelope")}</div>
                    <div className="mt-0.5 text-[11px] text-zinc-200">
                      <span className="text-rose-400">
                        {typeof mc.p5LpNetUsd === "number" ? formatSignedUsd(mc.p5LpNetUsd) : "—"}
                      </span>{" "}
                      /{" "}
                      <span className="text-emerald-400">
                        {typeof mc.p95LpNetUsd === "number" ? formatSignedUsd(mc.p95LpNetUsd) : "—"}
                      </span>
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      {t("APR ước tính", "Est. APR")} {localLp ? `${localLp.estFeeApr.toFixed(1)}%` : "—"}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </section>
        )}

        {/* Real 90d Multi-Asset Backtest Chart (for rwa-basket) */}
        {kind === "rwa-basket" && (
          <section className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-200">
                <Activity className="h-3.5 w-3.5 text-emerald-400" />
                <span>{t("Kiểm thử đa tài sản 90 ngày", "Real 90d Multi-Asset Backtest")}</span>
              </div>
              {quantLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />}
            </div>

            {quantError && (
              <div className="mb-2 rounded-lg border border-rose-500/25 bg-rose-500/10 p-2 text-[11px] text-rose-300">
                {quantError}
              </div>
            )}

            {quantLoading && !port ? (
              <div className="h-44 animate-pulse rounded-lg bg-white/[0.04]" />
            ) : port?.backtestSeries && port.backtestSeries.length > 0 ? (
              <div className="space-y-2.5">
                <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                  <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-500">
                    <span>{t("Chuẩn hóa gốc 100 (CoinGecko Pro)", "Indexed to 100 (Real CoinGecko Pro)")}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-emerald-400">● {t("Rổ RWA", "Basket")}</span>
                      <span className="text-zinc-400">● 100% {resolvedPool?.baseSymbol}</span>
                    </div>
                  </div>
                  <div className="h-44 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart
                        data={port.backtestSeries}
                        margin={{ top: 6, right: 6, left: -16, bottom: 0 }}
                      >
                        <CartesianGrid stroke="rgba(255,255,255,0.05)" vertical={false} />
                        <XAxis
                          dataKey="dateLabel"
                          tick={{ fill: "#71717a", fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                          minTickGap={22}
                        />
                        <YAxis
                          domain={["auto", "auto"]}
                          tick={{ fill: "#71717a", fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: "#0e1017",
                            border: "1px solid rgba(255,255,255,0.1)",
                            borderRadius: "8px",
                            fontSize: "11px",
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey="basketIndex"
                          name="RWA Basket"
                          stroke="#34d399"
                          strokeWidth={1.75}
                          fill="#34d399"
                          fillOpacity={0.08}
                          dot={false}
                          isAnimationActive={false}
                        />
                        <Line
                          type="monotone"
                          dataKey="benchmarkIndex"
                          name={`100% ${resolvedPool?.baseSymbol ?? "Asset"}`}
                          stroke="#71717a"
                          strokeWidth={1.25}
                          strokeDasharray="3 3"
                          dot={false}
                          isAnimationActive={false}
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            ) : null}
          </section>
        )}

        {/* Institutional Tail Risk (VaR 95%, CVaR 95%, Sharpe, Sortino) + Correlation Matrix */}
        <section className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-medium text-zinc-200">
              {t("Rủi ro đuôi & Ma trận tương quan", "Empirical Risk & Correlation Matrix")}
            </span>
            {quantLoading && <Loader2 className="h-3 w-3 animate-spin text-sky-400" />}
          </div>

          {quantLoading && !port ? (
            <div className="h-28 animate-pulse rounded-lg bg-white/[0.04]" />
          ) : (
            <div className="space-y-3">
              {port && (
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">{t("VaR ngày 95%", "Daily VaR 95%")}</div>
                    <div className="mt-0.5 font-semibold text-amber-300">
                      {typeof port.var95Pct === "number" ? `${port.var95Pct.toFixed(2)}%` : "—"}
                    </div>
                    {typeof port.var95Usd === "number" && (
                      <div className="text-[10px] text-zinc-500">
                        {formatSignedUsd(port.var95Usd)}
                      </div>
                    )}
                  </div>
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">CVaR 95% (ES)</div>
                    <div className="mt-0.5 font-semibold text-rose-400">
                      {typeof port.cvar95Pct === "number" ? `${port.cvar95Pct.toFixed(2)}%` : "—"}
                    </div>
                    {typeof port.cvar95Usd === "number" && (
                      <div className="text-[10px] text-zinc-500">
                        {formatSignedUsd(port.cvar95Usd)}
                      </div>
                    )}
                  </div>
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">Sharpe / Sortino</div>
                    <div className="mt-0.5 font-semibold text-zinc-100">
                      {typeof port.sharpeRatio === "number" ? port.sharpeRatio.toFixed(2) : "—"} /{" "}
                      {typeof port.sortinoRatio === "number" ? port.sortinoRatio.toFixed(2) : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                    <div className="text-[10px] text-zinc-500">{t("Sụt giảm / Alpha", "Max DD / Alpha")}</div>
                    <div className="mt-0.5 font-semibold">
                      <span className="text-rose-400">
                        {typeof port.maxDrawdownPct === "number"
                          ? `${port.maxDrawdownPct.toFixed(1)}%`
                          : "—"}
                      </span>{" "}
                      <span className="text-zinc-600">/</span>{" "}
                      <span
                        className={
                          (port.alphaPct ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"
                        }
                      >
                        {typeof port.alphaPct === "number" ? formatSignedPct(port.alphaPct) : "—"}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* NxN Pearson Correlation Heatmap */}
              {corr?.labels && corr.labels.length > 0 && Array.isArray(corr.matrix) && (
                <div className="rounded-lg border border-white/[0.05] bg-[#090a0f] p-2">
                  <div className="mb-1.5 text-[10px] text-zinc-500">
                    {t("Ma trận tương quan Pearson (lợi suất ngày 90 ngày)", "Pearson Correlation Matrix (90d Daily Returns)")}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-separate border-spacing-1 font-mono text-[10px] tabular-nums">
                      <thead>
                        <tr>
                          <th className="p-1 text-left text-zinc-600" />
                          {corr.labels.map((lbl) => (
                            <th key={lbl} className="p-1 text-center font-medium text-zinc-400">
                              {lbl}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {corr.labels.map((rowLbl, rIdx) => (
                          <tr key={rowLbl}>
                            <td className="p-1 font-medium text-zinc-400">{rowLbl}</td>
                            {(corr.matrix?.[rIdx] ?? []).map((val, cIdx) => (
                              <td
                                key={cIdx}
                                className={`rounded px-1.5 py-1 text-center ${getCorrelationCellStyle(val)}`}
                              >
                                {val.toFixed(2)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    );
  };

  return (
    <aside
      aria-label={t("Trợ lý AI, Chi tiết và Lệnh đã lưu", "AI Chat, Inspector and Saved")}
      className={`${
        open ? "flex" : "hidden"
      } h-full w-[320px] shrink-0 flex-col border-l border-white/[0.07] bg-[#0b0c10]`}
    >
      {/* Slim Top 3-Tab Switcher (AI | Chi tiết | Lưu) + Close Button */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.07] px-2">
        <div className="flex items-center gap-0.5" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "ai"}
            onClick={() => onTabChange("ai")}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
              activeTab === "ai"
                ? "bg-white/[0.08] text-zinc-100"
                : "text-zinc-500 hover:bg-white/[0.03] hover:text-zinc-300"
            }`}
          >
            {aiSubmitting ? (
              <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
            ) : (
              <Sparkles className="h-3 w-3 text-sky-400/90" />
            )}
            <span>AI</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "inspector"}
            onClick={() => onTabChange("inspector")}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
              activeTab === "inspector"
                ? "bg-white/[0.08] text-zinc-100"
                : "text-zinc-500 hover:bg-white/[0.03] hover:text-zinc-300"
            }`}
          >
            {t("Chi tiết", "Inspector")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "saved"}
            onClick={() => onTabChange("saved")}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
              activeTab === "saved"
                ? "bg-white/[0.08] text-zinc-100"
                : "text-zinc-500 hover:bg-white/[0.03] hover:text-zinc-300"
            }`}
          >
            <span>{t("Lưu", "Saved")}</span>
            {decisionLog.length > 0 && (
              <span className="rounded bg-white/[0.09] px-1 font-mono text-[9px] tabular-nums text-zinc-200">
                {decisionLog.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label={t("Đóng thanh bên phải", "Close right sidebar")}
          className="rounded-md p-1 text-zinc-500 transition hover:bg-white/[0.06] hover:text-zinc-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* TAB 1: DEDICATED MINIMALIST AI CHAT */}
      {open && activeTab === "ai" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="daneon-scroll flex-1 overflow-y-auto p-3 text-xs">
            {aiTurns.length === 0 && !aiSubmitting && !aiErrorMsg ? (
              <div className="flex h-full items-center justify-center px-4 text-center">
                <p className="text-[11px] leading-relaxed text-zinc-500">
                  {t(
                    "Hỏi AI về bất kỳ đồng coin Solana hoặc kịch bản nào.",
                    "Ask AI about any Solana token or strategy."
                  )}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {aiTurns.map((turn) => (
                  <div
                    key={turn.id}
                    className={`flex flex-col gap-1 ${
                      turn.role === "user" ? "items-end" : "items-start"
                    }`}
                  >
                    <div
                      className={`max-w-[92%] whitespace-pre-wrap rounded-xl px-3 py-2 text-[12px] leading-relaxed ${
                        turn.role === "user"
                          ? "bg-sky-400/15 text-sky-100"
                          : "border border-white/[0.07] bg-[#0e1017] text-zinc-200"
                      }`}
                    >
                      {turn.text}
                    </div>
                    {turn.role === "assistant" && (
                      <div className="flex items-center gap-1.5 px-1 font-mono text-[9.5px] text-zinc-500">
                        <span className="truncate">
                          {summarizeToolSources(turn.toolTrace, turn.plannerSource)}
                        </span>
                        {turn.action === "update_genui" ? (
                          <>
                            <span>·</span>
                            <span className="text-violet-300">
                              {t("Đã nâng cấp", "Updated")}
                            </span>
                          </>
                        ) : (
                          typeof turn.newlyAddedCount === "number" &&
                          turn.newlyAddedCount > 0 && (
                            <>
                              <span>·</span>
                              <span className="text-sky-400/90">
                                +{turn.newlyAddedCount}
                              </span>
                            </>
                          )
                        )}
                        <span>·</span>
                        <span>{turn.timestamp}</span>
                      </div>
                    )}
                  </div>
                ))}

                {/* Compact single-line live streaming trace */}
                {aiSubmitting && (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/20 bg-sky-400/[0.05] px-2.5 py-1.5 text-[11px] text-sky-200/90">
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                    <span className="truncate">{liveStatusLabel}</span>
                  </div>
                )}

                {aiErrorMsg && (
                  <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
                    {aiErrorMsg}
                  </div>
                )}
                <div ref={aiEndRef} />
              </div>
            )}
          </div>

          {/* Minimal Bottom Composer docked inside Right Sidebar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitAiPrompt(aiInput);
            }}
            className="shrink-0 border-t border-white/[0.07] bg-[#0b0c10] p-2.5"
          >
            <div className="flex items-end gap-2 rounded-xl border border-white/[0.09] bg-[#13151d] px-2.5 py-2 focus-within:border-sky-400/40">
              <textarea
                ref={aiTextareaRef}
                rows={2}
                value={aiInput}
                onChange={(e) => setAiInput(e.target.value)}
                onKeyDown={handleAiKeyDown}
                disabled={aiSubmitting}
                placeholder={t("Hỏi AI...", "Ask AI...")}
                aria-label={t("Hỏi trợ lý AI", "Ask AI assistant")}
                className="min-w-0 flex-1 resize-none bg-transparent text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={aiSubmitting || aiInput.trim().length === 0}
                aria-label={t("Gửi câu hỏi cho AI", "Send AI prompt")}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sky-400 text-zinc-950 transition hover:bg-sky-300 disabled:bg-zinc-800 disabled:text-zinc-500"
              >
                {aiSubmitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowUp className="h-3.5 w-3.5 stroke-[2.5]" />
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 2: INSPECTOR */}
      {open && activeTab === "inspector" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="daneon-scroll flex-1 space-y-3 overflow-y-auto p-3">
            {!selectedNode ? (
              <div className="space-y-3">
                <p className="py-4 text-center text-[11px] text-zinc-500">
                  {t(
                    "Chọn một nút trên bảng để xem chi tiết.",
                    "Select a node on the canvas to inspect."
                  )}
                </p>

                {graph.nodes.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      {t("Nút trên bảng", "Canvas Nodes")} ({graph.nodes.length})
                    </div>
                    {graph.nodes.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => onSelectNode(n.id)}
                        className="flex w-full items-center justify-between rounded-lg border border-white/[0.06] bg-[#0e1017] px-2.5 py-2 text-left text-xs transition hover:border-sky-400/30 hover:bg-white/[0.04]"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-zinc-200">{n.title}</div>
                          <div className="text-[10px] text-zinc-500">
                            {getNodeKindLabel(n.kind)}
                            {n.branchLabel ? ` · ${n.branchLabel}` : ""}
                          </div>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <>
                {/* Selected Node Context Header (compact, icon-only actions) */}
                <div className="space-y-2 rounded-xl border border-white/[0.07] bg-[#0e1017] p-3">
                  {/* Row 1: Kind badge + branch badge + icon-only Expand/Collapse & Branch actions */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                          selectedNode.kind === "genui-app"
                            ? "bg-violet-400/15 text-violet-300"
                            : "bg-sky-400/10 text-sky-300"
                        }`}
                      >
                        {getNodeKindLabel(selectedNode.kind)}
                      </span>
                      {selectedNode.branchLabel && (
                        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                          {selectedNode.branchLabel}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {onToggleExpandNode &&
                        (selectedNode.kind === "pool-root" ||
                          selectedNode.kind === "whale-catalyst" ||
                          selectedNode.kind === "multi-compare" ||
                          (selectedNode.kind === "genui-app" &&
                            Boolean(selectedNode.genUiApp))) && (
                          <button
                            type="button"
                            onClick={() => onToggleExpandNode(selectedNode.id)}
                            title={
                              selectedNode.expanded
                                ? t("Thu gọn", "Collapse")
                                : t("Mở rộng", "Expand")
                            }
                            aria-label={
                              selectedNode.expanded
                                ? t("Thu gọn", "Collapse")
                                : t("Mở rộng", "Expand")
                            }
                            className={`flex h-6 w-6 items-center justify-center rounded-md border transition ${
                              selectedNode.kind === "genui-app"
                                ? "border-violet-400/25 bg-violet-400/10 text-violet-300 hover:border-violet-400/50 hover:bg-violet-400/20 hover:text-white"
                                : "border-sky-400/25 bg-sky-400/10 text-sky-300 hover:border-sky-400/50 hover:bg-sky-400/20 hover:text-white"
                            }`}
                          >
                            {selectedNode.expanded ? (
                              <Minimize2 className="h-3 w-3" />
                            ) : (
                              <Maximize2 className="h-3 w-3" />
                            )}
                          </button>
                        )}

                      <button
                        type="button"
                        onClick={() => onBranchFromNode(selectedNode.id)}
                        title={t("Tách nhánh", "Branch")}
                        aria-label={t("Tách nhánh", "Branch")}
                        className="flex h-6 w-6 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.03] text-zinc-300 transition hover:border-sky-400/35 hover:bg-sky-400/10 hover:text-sky-200"
                      >
                        <GitBranch className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Full untruncated node title */}
                  <h2 className="text-sm font-semibold leading-snug text-zinc-100">
                    {selectedNode.title}
                  </h2>

                  {resolvedPool && (
                    <div className="flex items-center justify-between border-t border-white/[0.06] pt-2 text-[11px]">
                      <div className="min-w-0">
                        <span className="font-medium text-zinc-200">{resolvedPool.name}</span>
                        <span className="ml-1.5 text-zinc-500">{resolvedPool.dexName}</span>
                      </div>
                      <div className="shrink-0 font-mono tabular-nums">
                        <span className="text-zinc-100">
                          {formatTokenPrice(resolvedPool.priceUsd)}
                        </span>
                        <span
                          className={`ml-1.5 ${
                            resolvedPool.priceChange24h >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {formatSignedPct(resolvedPool.priceChange24h)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {renderGenUiAppSection()}
                {renderCustomCalcSection()}
                {renderSliders()}
                {renderSolanaIntelSection()}
                {renderJupiterSection()}
                {renderQuantSection()}
              </>
            )}
          </div>

          {/* Sticky Action Footer for Selected Node */}
          {selectedNode && resolvedPool && (
            <div className="shrink-0 border-t border-white/[0.07] bg-[#0b0c10] p-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    onSavePaperTrade(
                      selectedNode,
                      resolvedPool,
                      localLp?.estFeeApr ?? resolvedPool.estimatedBaseApr
                    )
                  }
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-400 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-sky-300"
                >
                  {justSavedTrade ? (
                    <>
                      <BookmarkCheck className="h-3.5 w-3.5" />
                      {t("Đã lưu!", "Saved!")}
                    </>
                  ) : (
                    <>
                      <ClipboardList className="h-3.5 w-3.5" />
                      {t("Lưu lệnh giấy", "Save Paper Trade")}
                    </>
                  )}
                </button>
                <a
                  href={resolvedPool.jupiterSwapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 transition hover:bg-white/[0.08]"
                >
                  Jupiter <ExternalLink className="h-3 w-3 text-sky-400" />
                </a>
                <a
                  href={resolvedPool.geckoTerminalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1.5 text-[11px] text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-200"
                  title={t("Mở pool trên GeckoTerminal", "Open pool on GeckoTerminal")}
                >
                  GT <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SAVED PAPER TRADES & A2UI */}
      {open && activeTab === "saved" && (
        <div className="daneon-scroll flex-1 space-y-3 overflow-y-auto p-3">
          {/* Saved Paper Trades List */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <ClipboardList className="h-3.5 w-3.5 text-sky-400" />
                <span>
                  {t("Lệnh giấy", "Paper Trades")} ({decisionLog.length})
                </span>
              </div>
              {decisionLog.length > 0 && (
                <button
                  type="button"
                  onClick={onClearPaperTrades}
                  title={t("Xóa hết", "Clear all")}
                  aria-label={t("Xóa hết", "Clear all")}
                  className="rounded p-1 text-zinc-500 transition hover:bg-white/[0.06] hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {decisionLog.length === 0 ? (
              <p className="py-4 text-center text-[11px] text-zinc-500">
                {t("Chưa có lệnh giấy nào.", "No paper trades saved.")}
              </p>
            ) : (
              <div className="space-y-2">
                {decisionLog.map((entry) => {
                  const livePool = pools.find((p) => p.address === entry.poolAddress);
                  const currentPrice = livePool?.priceUsd ?? entry.entryPriceUsd;
                  const liveDeltaPct =
                    entry.entryPriceUsd > 0
                      ? ((currentPrice - entry.entryPriceUsd) / entry.entryPriceUsd) * 100
                      : 0;
                  const isInRange =
                    currentPrice >= entry.rangeMinPrice && currentPrice <= entry.rangeMaxPrice;

                  return (
                    <article
                      key={entry.id}
                      className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-2.5 text-xs"
                    >
                      <div className="mb-2 flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                            <span className="truncate">{entry.poolName}</span>
                            <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9px] text-zinc-400">
                              {entry.labMode}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[10px] text-zinc-500">
                            {entry.dexName} · {new Date(entry.createdAt).toLocaleString("en-US")}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onRemovePaperTrade(entry.id)}
                          aria-label={t("Xóa lệnh đã lưu", "Delete saved trade")}
                          className="rounded p-1 text-zinc-500 hover:bg-white/[0.06] hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="mb-2 grid grid-cols-2 gap-1.5 rounded-lg bg-[#090a0f] p-2 font-mono text-[10px] tabular-nums">
                        <div>
                          <span className="text-zinc-500">{t("Vốn", "Capital")} </span>
                          <span className="text-zinc-200">
                            ${entry.capitalUsd.toLocaleString("en-US")}
                          </span>
                        </div>
                        <div>
                          <span className="text-zinc-500">APR </span>
                          <span className="text-emerald-400">{entry.estFeeApr.toFixed(1)}%</span>
                        </div>
                        <div>
                          <span className="text-zinc-500">{t("Giá vào", "Entry")} </span>
                          <span className="text-zinc-200">
                            {formatTokenPrice(entry.entryPriceUsd)}
                          </span>
                        </div>
                        <div>
                          <span className="text-zinc-500">{t("Biến động", "Mark")} </span>
                          <span
                            className={liveDeltaPct >= 0 ? "text-emerald-400" : "text-rose-400"}
                          >
                            {formatSignedPct(liveDeltaPct)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[10px]">
                        <span className={isInRange ? "text-emerald-400" : "text-rose-400"}>
                          {isInRange
                            ? t("Trong biên độ", "In Range")
                            : t("Ngoài biên độ", "Out of Range")}{" "}
                          · {entry.hedgeShiftPct}% {t("phòng vệ", "hedge")}
                        </span>
                        <div className="flex items-center gap-2.5">
                          <a
                            href={entry.jupiterSwapUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-sky-300 hover:underline"
                          >
                            Jupiter <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                          <a
                            href={entry.geckoTerminalUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-zinc-400 hover:text-zinc-200"
                          >
                            Pool <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Collapsible A2UI v1.0 JSON */}
          <section className="rounded-xl border border-white/[0.07] bg-[#0e1017] p-2.5">
            <details className="daneon-disclosure">
              <summary className="text-[11px] font-medium text-zinc-300">
                <Code2 className="h-3.5 w-3.5 text-sky-400" />
                <span>A2UI v1.0</span>
                <span className="ml-auto font-mono text-[10px] text-zinc-500">
                  {graph.nodes.length}
                </span>
              </summary>

              <div className="mt-2 space-y-2">
                <div className="flex items-center justify-between text-[10px] text-zinc-500">
                  <span>UAX #31 DAG</span>
                  <button
                    type="button"
                    onClick={handleCopyA2ui}
                    title={t("Sao chép JSON", "Copy JSON")}
                    aria-label={t("Sao chép JSON", "Copy JSON")}
                    className="flex h-6 w-6 items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] text-zinc-300 transition hover:bg-white/[0.08]"
                  >
                    {copiedA2ui ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </div>

                <pre className="daneon-scroll max-h-72 overflow-auto rounded-lg border border-white/[0.06] bg-[#090a0f] p-2.5 font-mono text-[10px] leading-relaxed text-zinc-300">
                  {a2uiWireJson}
                </pre>
              </div>
            </details>
          </section>
        </div>
      )}
    </aside>
  );
}
