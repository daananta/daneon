import { isMultiStepExecutionPrompt } from "@/lib/execution-flow";
import { formatUsdCompact } from "@/lib/format";
import { evaluateGenUiApp } from "@/lib/genui-engine";
import type { SolanaPool } from "@/lib/types";
import {
  DEFAULT_NODE_PARAMS,
  NODE_KIND_META,
  evaluateCustomCalc,
} from "@/whiteboard/layout";
import type { WhiteboardGraphState } from "@/whiteboard/types";
import {
  classifyPromptIntent,
  customCalcTitleForMode,
  extractTargetTokenSymbol,
  inferFollowUpNodeKind,
  isMultiBranchAllocationPrompt,
  isMultiProtocolChainPrompt,
  isRwaTokenSymbol,
  isUnleveragedLpVsHodlPrompt,
  isVietnamesePrompt,
  resolveIntentWithMarketPrices,
  type PromptIntentContext,
} from "./intent";
import { materializeActionPlan } from "./materialize";
import {
  buildEvidenceMarketContext,
  buildQuickVerdictGenUiSpec,
  detectBespokeGenUiFallback,
  detectCustomCalcFromPrompt,
} from "./presets";
import { type AgentToolRunner, resolvePoolByAddress } from "./tools";
import type {
  AgentGenUiResponse,
  ExtractedOverrides,
  FallbackNotice,
  LlmActionPlan,
} from "./types";

export {
  KNOWN_STOPWORDS,
  clamp,
  customCalcTitleForMode,
  extractCompareSymbolsFromPrompt,
  extractParamOverrides,
  extractTargetTokenSymbol,
  getTailLeafNode,
  inferFollowUpNodeKind,
  isRwaTokenSymbol,
  isVietnamesePrompt,
  resolveNodeCompareConfig,
  resolveNodeWhaleConfig,
} from "./intent";

export async function runDataFirstLocalFallback(params: {
  prompt: string;
  currentGraph: WhiteboardGraphState;
  activePoolAddress: string;
  runner: AgentToolRunner;
  overrides: ExtractedOverrides;
  intentCtx?: PromptIntentContext;
  fallbackNotice?: FallbackNotice | null;
  isVi?: boolean;
}): Promise<AgentGenUiResponse> {
  const { prompt, currentGraph, activePoolAddress, runner, overrides } = params;
  const lower = prompt.toLowerCase();
  const isVi = params.isVi ?? isVietnamesePrompt(prompt);

  const baseIntentCtx =
    params.intentCtx ??
    classifyPromptIntent(prompt, currentGraph, { locale: isVi ? "vi" : "en" });
  const mentionedToken =
    baseIntentCtx.primarySymbol ?? extractTargetTokenSymbol(prompt);
  const currentRootAddress =
    activePoolAddress ||
    currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress ||
    "";
  const currentPoolMeta = currentRootAddress
    ? await resolvePoolByAddress(currentRootAddress)
    : null;

  let matchedExistingBoardPool: SolanaPool | null = null;
  if (mentionedToken && currentGraph.nodes.length > 0) {
    const rootAddrs = Array.from(
      new Set(
        currentGraph.nodes
          .filter((n) => n.kind === "pool-root" && n.poolAddress)
          .map((n) => n.poolAddress)
      )
    );
    const resolvedRoots = await Promise.all(
      rootAddrs.map((addr) => resolvePoolByAddress(addr))
    );
    matchedExistingBoardPool =
      resolvedRoots.find(
        (p) =>
          p !== null && p.baseSymbol.toUpperCase() === mentionedToken.toUpperCase()
      ) ?? null;
  }

  const isSwitchingToken =
    Boolean(mentionedToken) &&
    matchedExistingBoardPool === null &&
    currentPoolMeta !== null &&
    mentionedToken!.toUpperCase() !== currentPoolMeta.baseSymbol.toUpperCase() &&
    !/sập|crash|shock|phòng vệ/i.test(lower);

  const isEmptyOrNewAnalysis = currentGraph.nodes.length === 0 || isSwitchingToken;

  const explicitForkIntent =
    /tách\s*(?:thêm\s*)?2\s*nhánh|2\s*nhánh|rẽ nhánh|what[\s-]?if|\bbranch(?:es)?\b|\bfork\b|tight\s+vs\s+wide|spot\s+vs\s+lp|mua thẳng\s+vs|đọ\s+mua/i.test(
      lower
    );
  const rawBranchIntent = explicitForkIntent || /so sánh|\bcompare\b/i.test(lower);

  // 1. Ensure live pool data is fetched first (and prefer primary mentionedToken over secondary hedge pools like PAXG)
  if (
    mentionedToken &&
    runner.evidence.primaryPool &&
    runner.evidence.primaryPool.baseSymbol.toUpperCase() !== mentionedToken.toUpperCase()
  ) {
    const cachedPrimary = runner.evidence.pools.find(
      (p) => p.baseSymbol.toUpperCase() === mentionedToken.toUpperCase(),
    );
    if (cachedPrimary) {
      runner.evidence.primaryPool = cachedPrimary;
    } else if (isSwitchingToken || isEmptyOrNewAnalysis) {
      await runner.searchCoinGeckoPools({
        query: mentionedToken,
        preset: isRwaTokenSymbol(mentionedToken) ? "rwa" : "top-solana",
      });
    }
  }

  if (!runner.evidence.primaryPool) {
    if (matchedExistingBoardPool) {
      runner.evidence.primaryPool = matchedExistingBoardPool;
      runner.evidence.pools = [matchedExistingBoardPool];
    } else if (isEmptyOrNewAnalysis && mentionedToken) {
      await runner.searchCoinGeckoPools({
        query: mentionedToken,
        preset: isRwaTokenSymbol(mentionedToken) ? "rwa" : "top-solana",
      });
    } else if (currentPoolMeta) {
      runner.evidence.primaryPool = currentPoolMeta;
      runner.evidence.pools = [currentPoolMeta];
    } else {
      await runner.searchCoinGeckoPools({
        query: mentionedToken || "SOL",
        preset: "top-solana",
      });
    }
  }

  const pool = runner.evidence.primaryPool;
  const priceMap: Record<string, number> = {};
  for (const p of runner.evidence.pools) {
    if (p.baseSymbol && Number.isFinite(p.priceUsd) && p.priceUsd > 0) {
      priceMap[p.baseSymbol.toUpperCase()] = p.priceUsd;
    }
  }
  if (currentPoolMeta?.baseSymbol && currentPoolMeta.priceUsd > 0) {
    priceMap[currentPoolMeta.baseSymbol.toUpperCase()] = currentPoolMeta.priceUsd;
  }
  if (pool?.baseSymbol && pool.priceUsd > 0) {
    priceMap[pool.baseSymbol.toUpperCase()] = pool.priceUsd;
  }
  const resolvedIntentCtx = resolveIntentWithMarketPrices(baseIntentCtx, priceMap);
  const effectiveOverrides: ExtractedOverrides = {
    ...overrides,
    ...resolvedIntentCtx.overrides,
  };
  const capitalUsd =
    effectiveOverrides.capitalUsd ??
    currentGraph.nodes[0]?.params.capitalUsd ??
    DEFAULT_NODE_PARAMS.capitalUsd;

  const isMultiProtocolChain =
    resolvedIntentCtx.primaryIntent === "multi-protocol-chain" ||
    isMultiProtocolChainPrompt(prompt, resolvedIntentCtx.params);
  const isMultiBranch =
    resolvedIntentCtx.primaryIntent === "multi-branch-allocation" ||
    isMultiBranchAllocationPrompt(prompt, resolvedIntentCtx.params);
  const isMultiStepFlow = isMultiStepExecutionPrompt(prompt);

  const buildFallbackNotice = (
    tierOverride?: FallbackNotice["tier"],
  ): FallbackNotice | undefined => {
    if (!params.fallbackNotice) return undefined;
    return {
      ...params.fallbackNotice,
      ...(tierOverride ? { tier: tierOverride } : {}),
    };
  };

  const buildHonestGenUiReply = (opts: {
    title: string;
    pillSummary: string;
    tier: FallbackNotice["tier"];
    emptyBoard: boolean;
  }): string => {
    const notice = buildFallbackNotice(opts.tier);
    const symLabel = pool?.baseSymbol || mentionedToken || "SOL";
    if (notice?.isFallback) {
      if (opts.tier === "composable-fallback") {
        return isVi
          ? `Đã dựng mô hình tổ hợp cục bộ "${opts.title}" theo đúng chuỗi giao thức & thông số của bạn (${opts.pillSummary}).`
          : `Built local composable chain "${opts.title}" honoring your exact protocols & parameters (${opts.pillSummary}).`;
      }
      return isVi
        ? `AI Planner tạm gián đoạn nên đã mở mô hình dự phòng cục bộ "${opts.title}" (${opts.pillSummary}). Bấm "Thử lại AI" để tổng hợp lại bằng LLM.`
        : `AI Planner was unavailable, so opened local fallback model "${opts.title}" (${opts.pillSummary}). Click "Retry AI" to regenerate with LLM.`;
    }
    if (opts.emptyBoard) {
      return isVi
        ? `Đã đọc dữ liệu thực của ${symLabel} (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}, giá $${pool?.priceUsd.toLocaleString("en-US") ?? "0"}) và tổng hợp Micro-App "${opts.title}"${isMultiStepFlow ? " kèm quy trình thực thi on-chain tích hợp" : ""} (${opts.pillSummary}).`
        : `Inspected live ${symLabel} pool data (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}) and synthesized Micro-App "${opts.title}"${isMultiStepFlow ? " paired with a live On-Chain Execution Flow" : ""} (${opts.pillSummary}).`;
    }
    return isVi
      ? `Đã tổng hợp Micro-App "${opts.title}"${isMultiStepFlow ? " kèm quy trình thực thi on-chain tích hợp" : ""} từ dữ liệu thực của ${symLabel} (${opts.pillSummary}).`
      : `Synthesized Micro-App "${opts.title}"${isMultiStepFlow ? " paired with a live On-Chain Execution Flow" : ""} using real ${symLabel} telemetry (${opts.pillSummary}).`;
  };

  const bespokeMatch = detectBespokeGenUiFallback(
    prompt,
    pool,
    runner.evidence,
    resolvedIntentCtx,
  );
  const isBranchIntent =
    rawBranchIntent &&
    !isUnleveragedLpVsHodlPrompt(prompt, resolvedIntentCtx.params) &&
    !isMultiProtocolChain &&
    !isMultiBranch &&
    !isMultiStepFlow &&
    (explicitForkIntent || bespokeMatch === null);

  // 2. Branch comparison
  if (isBranchIntent) {
    if (pool && !runner.evidence.volatility) {
      await runner.analyzeOhlcvVolatility90d({
        poolAddress: pool.address,
        spotPrice: pool.priceUsd,
        capitalUsd,
      });
    }
    const isSpotVsLp = /mua thẳng|spot\s+vs|buy\s+vs|jupiter\s+vs|đọ mua/i.test(lower);
    const vol = runner.evidence.volatility;
    const plan: LlmActionPlan = {
      action: "branch",
      reply: isVi
        ? `Đã tách 2 nhánh What-If song song từ dữ liệu thực của ${pool?.baseSymbol ?? "SOL"} (vốn $${capitalUsd.toLocaleString("en-US")}${vol ? `, biến động 90d σ=${vol.sigmaAnnualPct}%/năm` : ""}).`
        : `Forked 2 parallel What-If branches using live ${pool?.baseSymbol ?? "SOL"} telemetry ($${capitalUsd.toLocaleString("en-US")}${vol ? `, 90d σ=${vol.sigmaAnnualPct}%/yr` : ""}).`,
      newNodes: isSpotVsLp
        ? [
            {
              kind: "jupiter-routing",
              title: "Spot Buy via Jupiter",
              branchLabel: "Branch A · Spot Buy",
              edgeLabel: "Spot Buy",
              agentReasoning: `Spot route audit for ${formatUsdCompact(capitalUsd)}`,
              params: { capitalUsd },
            },
            {
              kind: "stress-hedge",
              title: "Spot Crash Shield",
              branchLabel: "Branch A · Spot Buy",
              edgeLabel: "Shock",
              agentReasoning: `Stress ${overrides.shockPct ?? -25}% SOL · 30% Hedge`,
              params: { capitalUsd, shockPct: overrides.shockPct ?? -25, hedgeShiftPct: 30 },
            },
            {
              kind: "clmm-monte-carlo",
              title: "CLMM LP Position",
              branchLabel: "Branch B · CLMM LP",
              edgeLabel: "CLMM LP",
              agentReasoning: vol
                ? `90d σ ${vol.sigmaAnnualPct}% → [${vol.suggestedRangeMinPct}%, +${vol.suggestedRangeMaxPct}%]`
                : `CLMM range [-15%, +20%]`,
              params: {
                capitalUsd,
                rangeMinPct: vol?.suggestedRangeMinPct ?? -15,
                rangeMaxPct: vol?.suggestedRangeMaxPct ?? 20,
              },
            },
            {
              kind: "stress-hedge",
              title: "LP Shockwave Shield",
              branchLabel: "Branch B · CLMM LP",
              edgeLabel: "Shock",
              agentReasoning: `Stress ${overrides.shockPct ?? -25}% SOL · 20% Hedge`,
              params: { capitalUsd, shockPct: overrides.shockPct ?? -25, hedgeShiftPct: 20 },
            },
          ]
        : [
            {
              kind: "clmm-monte-carlo",
              title: "Tight CLMM Range",
              branchLabel: "Branch A · Tight LP",
              edgeLabel: "Tight -8/+10%",
              agentReasoning: "Tight range: higher APR, higher barrier touch",
              params: { capitalUsd, rangeMinPct: -8, rangeMaxPct: 10 },
            },
            {
              kind: "stress-hedge",
              title: "Tight LP Shockwave",
              branchLabel: "Branch A · Tight LP",
              edgeLabel: "Shock",
              params: { capitalUsd, rangeMinPct: -8, rangeMaxPct: 10, hedgeShiftPct: 20 },
            },
            {
              kind: "clmm-monte-carlo",
              title: "Wide CLMM Range",
              branchLabel: "Branch B · Wide LP",
              edgeLabel: "Wide -25/+35%",
              agentReasoning: "Wide range: higher 30d survival probability",
              params: { capitalUsd, rangeMinPct: -25, rangeMaxPct: 35 },
            },
            {
              kind: "stress-hedge",
              title: "Wide LP Shockwave",
              branchLabel: "Branch B · Wide LP",
              edgeLabel: "Shock",
              params: { capitalUsd, rangeMinPct: -25, rangeMaxPct: 35, hedgeShiftPct: 35 },
            },
          ],
    };

    return materializeActionPlan({
      plan,
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides: effectiveOverrides,
      intentCtx: resolvedIntentCtx,
      fallbackNotice: buildFallbackNotice("preset-fallback"),
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
  }

  // 3. Tail-Chaining follow-up on non-empty board
  if (!isEmptyOrNewAnalysis && currentGraph.nodes.length > 0) {
    const isPureCapitalOnly =
      Object.keys(effectiveOverrides).length > 0 &&
      /^(đổi|tăng|giảm|chỉnh|set|change|update)\s+(vốn|capital|size)/i.test(lower.trim());

    if (isPureCapitalOnly) {
      return materializeActionPlan({
        plan: {
          action: "mutate_params",
          reply: isVi
            ? `Đã cập nhật vốn đầu tư toàn bộ chuỗi lên $${capitalUsd.toLocaleString("en-US")}.`
            : `Updated capital across the active chain to $${capitalUsd.toLocaleString("en-US")}.`,
          newNodes: [],
          paramUpdates: effectiveOverrides,
        },
        currentGraph,
        activePoolAddress,
        evidence: runner.evidence,
        prompt,
        overrides: effectiveOverrides,
        intentCtx: resolvedIntentCtx,
        fallbackNotice: buildFallbackNotice("preset-fallback"),
        plannerSource: "local",
        toolTrace: runner.trace,
        isVi,
      });
    }

    const bespokeGenUi =
      bespokeMatch ??
      (isMultiStepFlow
        ? {
            spec: buildQuickVerdictGenUiSpec({
              pool,
              evidence: runner.evidence,
              capitalUsd,
              isVi,
            }),
            title: isVi
              ? `Chiến lược ${pool?.baseSymbol ?? "SOL"}`
              : `${pool?.baseSymbol ?? "SOL"} Strategy Model`,
            edgeLabel: isVi ? "Chiến lược" : "Strategy",
          }
        : null);
    if (bespokeGenUi) {
      const resolvedTier: FallbackNotice["tier"] = isMultiProtocolChain
        ? "composable-fallback"
        : bespokeMatch
          ? "preset-fallback"
          : "generic-fallback";
      if (
        pool &&
        !runner.evidence.volatility &&
        (!resolvedIntentCtx.flags.hasLeverageOrBorrow ||
          resolvedIntentCtx.flags.hasHistoricalBacktest)
      ) {
        await runner.analyzeOhlcvVolatility90d({
          poolAddress: pool.address,
          spotPrice: pool.priceUsd,
          capitalUsd,
        });
      }
      const marketCtx = buildEvidenceMarketContext(runner.evidence, pool);
      const evaluated = evaluateGenUiApp(bespokeGenUi.spec, undefined, marketCtx);
      const pillSummary = evaluated.primaryPill
        ? `${evaluated.primaryPill.label}: ${evaluated.primaryPill.value}`
        : bespokeGenUi.spec.badge;
      const genUiPlan: LlmActionPlan = {
        action: "tail_chain",
        reply: buildHonestGenUiReply({
          title: bespokeGenUi.title,
          pillSummary,
          tier: resolvedTier,
          emptyBoard: false,
        }),
        newNodes: [
          {
            kind: "genui-app",
            title: bespokeGenUi.title,
            edgeLabel: bespokeGenUi.edgeLabel,
            agentReasoning: `AI Micro-App: ${pillSummary}`,
            poolAddress: pool?.address || currentRootAddress,
            params: { capitalUsd },
            genUiApp: bespokeGenUi.spec,
          },
        ],
      };

      return materializeActionPlan({
        plan: genUiPlan,
        currentGraph,
        activePoolAddress,
        evidence: runner.evidence,
        prompt,
        overrides: effectiveOverrides,
        intentCtx: resolvedIntentCtx,
        fallbackNotice: buildFallbackNotice(resolvedTier),
        plannerSource: "local",
        toolTrace: runner.trace,
        isVi,
      });
    }

    const promptCalc = detectCustomCalcFromPrompt(prompt, pool);
    if (promptCalc) {
      if (pool && !runner.evidence.volatility) {
        await runner.analyzeOhlcvVolatility90d({
          poolAddress: pool.address,
          spotPrice: pool.priceUsd,
          capitalUsd,
        });
      }
      const solved = evaluateCustomCalc(promptCalc, pool);
      const calcTitle = customCalcTitleForMode(promptCalc.mode);
      const calcPlan: LlmActionPlan = {
        action: "tail_chain",
        reply: isVi
          ? `Đã tạo máy tính chuyên biệt ${calcTitle} nối vào đuôi sơ đồ dựa trên dữ liệu thực của ${pool?.baseSymbol ?? "SOL"}: ${solved.primaryPill} (${solved.detailLine}). Bạn có thể kéo các thanh trượt trực tiếp trên thẻ để thử các mục tiêu khác.`
          : `Spawned bespoke ${calcTitle} onto your board using live ${pool?.baseSymbol ?? "SOL"} yield data: ${solved.primaryPill} (${solved.detailLine}). Drag the sliders on the card to re-solve instantly.`,
        newNodes: [
          {
            kind: "custom-calc",
            title: calcTitle,
            edgeLabel:
              promptCalc.mode === "goal-seek-lp"
                ? "Goal-Seek"
                : promptCalc.mode === "bag-recovery"
                  ? "Recovery"
                  : "Spread Arb",
            agentReasoning: `Bespoke Solver: ${solved.primaryPill}`,
            poolAddress: pool?.address || currentRootAddress,
            params: { capitalUsd },
            customCalc: promptCalc,
          },
        ],
      };

      return materializeActionPlan({
        plan: calcPlan,
        currentGraph,
        activePoolAddress,
        evidence: runner.evidence,
        prompt,
        overrides: effectiveOverrides,
        intentCtx: resolvedIntentCtx,
        fallbackNotice: buildFallbackNotice("preset-fallback"),
        plannerSource: "local",
        toolTrace: runner.trace,
        isVi,
      });
    }

    const followKind = inferFollowUpNodeKind(lower);
    if (pool) {
      if (followKind === "safety-xray" && !runner.evidence.risk) {
        await runner.inspectTokenAndOnChainRisk({
          mint: pool.baseMint,
          poolAddress: pool.address,
          symbol: pool.baseSymbol,
        });
      } else if (followKind === "jupiter-routing" && !runner.evidence.jupiter) {
        await runner.checkJupiterExecution({
          outputMint: pool.baseMint,
          amountUsd: capitalUsd,
          poolReserveUsd: pool.reserveUsd,
          feeBps: pool.feeTierBps,
        });
      } else if (!runner.evidence.volatility) {
        await runner.analyzeOhlcvVolatility90d({
          poolAddress: pool.address,
          spotPrice: pool.priceUsd,
          capitalUsd,
        });
      }
    }

    const vol = runner.evidence.volatility;
    const nodeTitle =
      followKind === "clmm-monte-carlo"
        ? "30d CLMM Barrier Lab"
        : NODE_KIND_META[followKind].defaultTitle;

    const tailPlan: LlmActionPlan = {
      action: "tail_chain",
      reply: isVi
        ? `Đã đọc dữ liệu thực từ CoinGecko Pro${vol ? ` (σ 90d = ${vol.sigmaAnnualPct}%/năm, VaR95 = ${vol.var95Pct}%)` : ""} và nối thêm bảng ${nodeTitle} vào đuôi sơ đồ hiện tại.`
        : `Inspected live CoinGecko Pro data${vol ? ` (90d σ = ${vol.sigmaAnnualPct}%/yr, VaR95 = ${vol.var95Pct}%)` : ""} and tail-chained ${nodeTitle} onto your current board.`,
      newNodes: [
        {
          kind: followKind,
          title: nodeTitle,
          edgeLabel:
            followKind === "stress-hedge"
              ? `Shock ${overrides.shockPct ?? -25}%`
              : NODE_KIND_META[followKind].shortLabel,
          poolAddress: pool?.address || currentRootAddress,
          params: {
            capitalUsd,
            ...(vol
              ? {
                  rangeMinPct: overrides.rangeMinPct ?? vol.suggestedRangeMinPct,
                  rangeMaxPct: overrides.rangeMaxPct ?? vol.suggestedRangeMaxPct,
                }
              : {}),
            ...(overrides.shockPct !== undefined ? { shockPct: overrides.shockPct } : {}),
            ...(overrides.hedgeShiftPct !== undefined
              ? { hedgeShiftPct: overrides.hedgeShiftPct }
              : {}),
            horizonDays: overrides.horizonDays ?? 30,
          },
        },
      ],
    };

    return materializeActionPlan({
      plan: tailPlan,
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides: effectiveOverrides,
      intentCtx: resolvedIntentCtx,
      fallbackNotice: buildFallbackNotice("generic-fallback"),
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
  }

  // 4. Data-First Empty-Board / New Token Analysis: run live audits in parallel
  if (pool) {
    await Promise.all([
      runner.evidence.risk
        ? Promise.resolve(null)
        : runner.inspectTokenAndOnChainRisk({
            mint: pool.baseMint,
            poolAddress: pool.address,
            symbol: pool.baseSymbol,
          }),
      runner.evidence.jupiter
        ? Promise.resolve(null)
        : runner.checkJupiterExecution({
            outputMint: pool.baseMint,
            amountUsd: capitalUsd,
            poolReserveUsd: pool.reserveUsd,
            feeBps: pool.feeTierBps,
          }),
      runner.evidence.volatility
        ? Promise.resolve(null)
        : runner.analyzeOhlcvVolatility90d({
            poolAddress: pool.address,
            spotPrice: pool.priceUsd,
            capitalUsd,
          }),
    ]);
  }

  const risk = runner.evidence.risk;
  const jup = runner.evidence.jupiter;
  const vol = runner.evidence.volatility;
  const sym = pool?.baseSymbol || mentionedToken || "SOL";

  const enrichedBespokeMatch =
    isMultiProtocolChain && bespokeMatch
      ? bespokeMatch
      : detectBespokeGenUiFallback(prompt, pool, runner.evidence, resolvedIntentCtx);
  const emptyBespokeGenUi =
    enrichedBespokeMatch ??
    (isMultiStepFlow
      ? {
          spec: buildQuickVerdictGenUiSpec({
            pool,
            evidence: runner.evidence,
            capitalUsd,
            isVi,
          }),
          title: isVi ? `Chiến lược ${sym}` : `${sym} Strategy Model`,
          edgeLabel: isVi ? "Chiến lược" : "Strategy",
        }
      : null);
  if (emptyBespokeGenUi) {
    const resolvedTier: FallbackNotice["tier"] = isMultiProtocolChain
      ? "composable-fallback"
      : enrichedBespokeMatch
        ? "preset-fallback"
        : "generic-fallback";
    const marketCtx = buildEvidenceMarketContext(runner.evidence, pool);
    const evaluated = evaluateGenUiApp(emptyBespokeGenUi.spec, undefined, marketCtx);
    const pillSummary = evaluated.primaryPill
      ? `${evaluated.primaryPill.label}: ${evaluated.primaryPill.value}`
      : emptyBespokeGenUi.spec.badge;
    return materializeActionPlan({
      plan: {
        action: "replace",
        reply: buildHonestGenUiReply({
          title: emptyBespokeGenUi.title,
          pillSummary,
          tier: resolvedTier,
          emptyBoard: true,
        }),
        newNodes: [
          {
            kind: "pool-root",
            title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
            agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
          {
            kind: "genui-app",
            title: emptyBespokeGenUi.title,
            edgeLabel: emptyBespokeGenUi.edgeLabel,
            agentReasoning: `AI Micro-App: ${pillSummary}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
            genUiApp: emptyBespokeGenUi.spec,
          },
        ],
      },
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides: effectiveOverrides,
      intentCtx: resolvedIntentCtx,
      fallbackNotice: buildFallbackNotice(resolvedTier),
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
  }

  const emptyPromptCalc = detectCustomCalcFromPrompt(prompt, pool);
  if (emptyPromptCalc) {
    const solved = evaluateCustomCalc(emptyPromptCalc, pool);
    const calcTitle = customCalcTitleForMode(emptyPromptCalc.mode);
    return materializeActionPlan({
      plan: {
        action: "replace",
        reply: isVi
          ? `Đã dựng Chart Card ${sym} và máy tính chuyên biệt ${calcTitle}: ${solved.primaryPill} (${solved.detailLine}).`
          : `Spawned ${sym} Chart Card and bespoke ${calcTitle}: ${solved.primaryPill} (${solved.detailLine}).`,
        newNodes: [
          {
            kind: "pool-root",
            title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
            agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
          {
            kind: "custom-calc",
            title: calcTitle,
            edgeLabel:
              emptyPromptCalc.mode === "goal-seek-lp"
                ? "Goal-Seek"
                : emptyPromptCalc.mode === "bag-recovery"
                  ? "Recovery"
                  : "Spread Arb",
            agentReasoning: `Bespoke Solver: ${solved.primaryPill}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
            customCalc: emptyPromptCalc,
          },
        ],
      },
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides: effectiveOverrides,
      intentCtx: resolvedIntentCtx,
      fallbackNotice: buildFallbackNotice("preset-fallback"),
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
  }

  const emptyFollowKind = inferFollowUpNodeKind(lower);
  if (emptyFollowKind === "whale-catalyst" || emptyFollowKind === "multi-compare") {
    const isWhale = emptyFollowKind === "whale-catalyst";
    const nodeTitle = isWhale
      ? `Cá voi & Nến đột biến · ${sym}`
      : NODE_KIND_META["multi-compare"].defaultTitle;
    return materializeActionPlan({
      plan: {
        action: "replace",
        reply: isWhale
          ? isVi
            ? `Đã mở bảng phân tích đa nguồn Cá voi & Nến đột biến cho ${sym} (Top 3 ví gom ròng + mốc nến đột biến 15m + nguồn kiểm chứng trực tiếp).`
            : `Opened Cross-Tab Whale & Spike Radar for ${sym} (Top-3 net-accumulating whales + 15m candle spikes + verifiable source links).`
          : isVi
            ? `Đã mở bảng So sánh trực tiếp đa token Solana (3 biểu đồ nến chạy thực, RSI-14, Vol/TVL, Top-10 Holders và nguồn kiểm chứng).`
            : `Opened Multi-Token Live Comparison Grid (3 live mini charts, RSI-14, Vol/TVL, Top-10 Holders & source provenance).`,
        newNodes: [
          {
            kind: "pool-root",
            title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
            agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
          {
            kind: emptyFollowKind,
            title: nodeTitle,
            edgeLabel: NODE_KIND_META[emptyFollowKind].shortLabel,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
        ],
      },
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides: effectiveOverrides,
      intentCtx: resolvedIntentCtx,
      fallbackNotice: buildFallbackNotice("preset-fallback"),
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
  }

  const isToken2022OrRwa =
    risk?.onChain.tokenProgram === "token-2022" ||
    Boolean(risk?.onChain.permanentDelegate) ||
    Boolean(risk?.onChain.transferFeeBps && risk.onChain.transferFeeBps > 0) ||
    isRwaTokenSymbol(sym, risk?.coingecko.categories);

  const isThinOrHighSlippage =
    (jup?.quote.jupiterPriceImpactPct ?? 0) >= 0.5 ||
    (jup?.quote.singlePoolImpactPct ?? 0) >= 1.0 ||
    (pool?.reserveUsd ?? 0) < 1_000_000 ||
    (risk?.coingecko.anomalousTradesCount ?? 0) > 0 ||
    risk?.unified.verdict === "High Risk" ||
    (vol?.sigmaAnnualPct ?? 0) > 120;

  let plan: LlmActionPlan;

  if (isToken2022OrRwa) {
    const delegateNote = risk?.onChain.permanentDelegate
      ? "Token-2022 PermanentDelegate ACTIVE"
      : `Token-2022 · ${risk?.unified.verdict ?? "Caution"}`;
    const top10Note =
      risk?.effectiveTop10Pct !== null && risk?.effectiveTop10Pct !== undefined
        ? ` · Top-10 ${risk.effectiveTop10Pct.toFixed(1)}%`
        : "";
    plan = {
      action: "replace",
      suggestedPreset: "rwa",
      reply: isVi
        ? `Phát hiện dữ liệu thực của ${sym}: ${delegateNote}${top10Note} (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}). Agent tự động dựng chuỗi Safety X-Ray → RWA Basket để kiểm soát rủi ro lưu ký và phân bổ phòng thủ cùng PAXG/USDC.`
        : `Live inspection of ${sym} detected ${delegateNote}${top10Note} (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}). Spawned Safety X-Ray → RWA Basket to audit custody risk and diversify with PAXG/USDC.`,
      newNodes: [
        {
          kind: "pool-root",
          title: `${sym} Pool Anchor`,
          agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)} · ${risk?.onChain.tokenProgram ?? "Token-2022"}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "safety-xray",
          title: `${sym} Token-2022 X-Ray`,
          edgeLabel: "Bytecode Audit",
          agentReasoning: `Auto-spawned: ${delegateNote}${top10Note}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "rwa-basket",
          title: `${sym} + PAXG RWA Basket`,
          edgeLabel: "90d Basket",
          agentReasoning: `Auto-spawned: RWA hedge 30% PAXG / 20% USDC`,
          poolAddress: pool?.address,
          params: { capitalUsd, goldWeightPct: 30, usdcWeightPct: 20 },
        },
      ],
    };
  } else if (isThinOrHighSlippage) {
    const jupPct = jup?.quote.jupiterPriceImpactPct ?? 0;
    const poolPct = jup?.quote.singlePoolImpactPct ?? 0;
    const splits = jup?.recommendedSplits ?? 1;
    plan = {
      action: "replace",
      suggestedPreset: "meme",
      filterQuery: sym,
      reply: isVi
        ? `Cảnh báo thanh khoản mỏng / biến động mạnh trên ${sym}: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}, trượt giá lệnh $${capitalUsd.toLocaleString("en-US")} ước tính ${jupPct.toFixed(2)}% qua Jupiter (${poolPct.toFixed(2)}% single-pool${splits > 1 ? `, nên chia ${splits} lệnh` : ""}). Agent ưu tiên dựng Safety X-Ray → Jupiter Route.`
        : `Thin liquidity / elevated risk detected on ${sym}: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}, $${capitalUsd.toLocaleString("en-US")} impact ${jupPct.toFixed(2)}% via Jupiter (${poolPct.toFixed(2)}% single-pool${splits > 1 ? `, split ${splits}x` : ""}). Spawned Safety X-Ray → Jupiter Route.`,
      newNodes: [
        {
          kind: "pool-root",
          title: `${sym} Pool Anchor`,
          agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)} · Vol ${formatUsdCompact(pool?.volume24hUsd ?? 0)}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "safety-xray",
          title: `${sym} Safety & Whale X-Ray`,
          edgeLabel: "Risk X-Ray",
          agentReasoning: `Auto-spawned: ${risk?.unified.verdict ?? "Caution"} · TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "jupiter-routing",
          title: `Jupiter Route (${formatUsdCompact(capitalUsd)})`,
          edgeLabel: `Impact ${jupPct.toFixed(2)}%`,
          agentReasoning: `Auto-spawned: Slippage ${jupPct.toFixed(2)}% (pool ${poolPct.toFixed(2)}%)${splits > 1 ? ` · Split ${splits}x` : ""}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
      ],
    };
  } else {
    const minPct = vol?.suggestedRangeMinPct ?? -16;
    const maxPct = vol?.suggestedRangeMaxPct ?? 22;
    const jupPct = jup?.quote.jupiterPriceImpactPct ?? 0.04;
    plan = {
      action: "replace",
      suggestedPreset: "top-solana",
      reply: isVi
        ? `${sym}/${pool?.quoteSymbol ?? "USDC"} có thanh khoản sâu (${formatUsdCompact(pool?.reserveUsd ?? 0)}), SPL chuẩn sạch và trượt giá Jupiter chỉ ${jupPct.toFixed(2)}% cho $${capitalUsd.toLocaleString("en-US")}. Agent bỏ qua các bảng cảnh báo thừa và mở thẳng CLMM Monte Carlo hiệu chỉnh theo biến động 90 ngày (σ=${vol?.sigmaAnnualPct ?? 72}%/năm, khung [${minPct}%, +${maxPct}%]).`
        : `${sym}/${pool?.quoteSymbol ?? "USDC"} has deep liquidity (${formatUsdCompact(pool?.reserveUsd ?? 0)}), clean SPL bytecode, and negligible ${jupPct.toFixed(2)}% Jupiter impact on $${capitalUsd.toLocaleString("en-US")}. Skipped noisy safety/slippage alerts and spawned a 90d-vol calibrated CLMM Monte Carlo Lab ([${minPct}%, +${maxPct}%]).`,
      newNodes: [
        {
          kind: "pool-root",
          title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Anchor`,
          agentReasoning: `Clean SPL · TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)} · Impact ${jupPct.toFixed(2)}%`,
          poolAddress: pool?.address,
          params: { capitalUsd, rangeMinPct: minPct, rangeMaxPct: maxPct },
        },
        {
          kind: "clmm-monte-carlo",
          title: `${sym} CLMM Monte Carlo Lab`,
          edgeLabel: `${minPct}%/+${maxPct}% LP`,
          agentReasoning: `Auto-spawned: Clean deep major · 90d σ ${vol?.sigmaAnnualPct ?? 72}% → [${minPct}%, +${maxPct}%]`,
          poolAddress: pool?.address,
          params: { capitalUsd, rangeMinPct: minPct, rangeMaxPct: maxPct, horizonDays: 30 },
        },
      ],
    };
  }

  return materializeActionPlan({
    plan,
    currentGraph,
    activePoolAddress,
    evidence: runner.evidence,
    prompt,
    overrides: effectiveOverrides,
    intentCtx: resolvedIntentCtx,
    fallbackNotice: buildFallbackNotice("generic-fallback"),
    plannerSource: "local",
    toolTrace: runner.trace,
    isVi,
  });
}
